"""transformers + bitsandbytes 4-bit CUDA engine (tasks 5.4; design D4).

Loads baidu/Unlimited-SVG BF16 safetensors and quantizes in memory to
4-bit (BNF) via bitsandbytes. Generation mirrors the Baidu HF reference
recipe (prompt, 2048 single-view already applied by core preprocess,
greedy/sampled decode, max_new_tokens).

CUDA-only; heavy imports are lazy so importing this module is always safe.
Version pinning note (Blackwell/sm_120): torch>=2.6+cu128 and
bitsandbytes>=0.45 are required for the 5060 Ti; install with
`uv pip install 'svg-core[cuda]'`.
"""

from __future__ import annotations

import platform
import sys
import time

from .config import Config
from .engines import GenerationParams, register_engine
from .errors import ConversionError
from .preprocess import MODEL_IMAGE_SIZE, MODEL_PROMPT

_EOS_IDS = {1, 151645}
_MODEL_ID = "baidu/Unlimited-SVG"


def check_cuda() -> None:
    try:
        import torch
    except ImportError as exc:
        raise ConversionError(
            "backend-unavailable",
            "transformers_bnb engine requires optional dependencies: the "
            "'cuda' extra (uv pip install 'svg-core[cuda]')",
        ) from exc
    if not torch.cuda.is_available():
        raise ConversionError(
            "backend-unavailable",
            "transformers_bnb engine requires a CUDA device; none available "
            f"on {sys.platform}/{platform.machine()}. Use engine 'mlx' on "
            "Apple Silicon or 'openai' against a remote endpoint",
        )


class TransformersBnbEngine:
    kind = "transformers_bnb"

    def __init__(self, config: Config):
        self.config = config
        self._model = None
        self._tokenizer = None

    def load(self) -> None:
        check_cuda()
        if self._model is not None:
            return
        import torch
        from transformers import AutoModel, AutoTokenizer, BitsAndBytesConfig

        repo = self.config.engine.model or _MODEL_ID
        bnb = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.bfloat16,
            bnb_4bit_use_double_quant=True,
        )
        try:
            self._tokenizer = AutoTokenizer.from_pretrained(repo, trust_remote_code=True)
            self._model = AutoModel.from_pretrained(
                repo,
                quantization_config=bnb,
                trust_remote_code=True,
                torch_dtype=torch.bfloat16,
                device_map="auto",
            ).eval()
        except Exception as exc:  # normalize load failures
            raise ConversionError(
                "backend-unavailable",
                f"could not load {_MODEL_ID!r} with 4-bit quantization: {exc}",
            ) from exc

    def generate(self, image, params: GenerationParams) -> str:
        """image: core-preprocessed PIL image (2048 single view)."""
        self.load()
        import torch

        model, tokenizer = self._model, self._tokenizer
        # Baidu's reference pins generation options hard; mirror that.
        original_generate = model.generate

        def generate(*args, **kwargs):
            kwargs.pop("temperature", None)
            kwargs.update(
                max_new_tokens=params.max_tokens,
                no_repeat_ngram_size=0,
                do_sample=params.temperature > 0,
                **(
                    {"temperature": params.temperature, "top_p": 0.9}
                    if params.temperature > 0
                    else {"repetition_penalty": 1.0}
                ),
            )
            return original_generate(*args, **kwargs)

        model.generate = generate
        try:
            started = time.monotonic()
            with torch.inference_mode():
                raw = model.infer(
                    tokenizer,
                    prompt=MODEL_PROMPT,
                    image_file=_persist(image),
                    output_path=str(_tmpdir()),
                    base_size=MODEL_IMAGE_SIZE,
                    image_size=MODEL_IMAGE_SIZE,
                    crop_mode=False,
                    eval_mode=True,
                )
            if time.monotonic() - started > params.timeout_s:
                raise ConversionError(
                    "timeout",
                    f"bnb generation exceeded {params.timeout_s:.0f}s",
                )
            return raw if isinstance(raw, str) else str(raw)
        finally:
            model.generate = original_generate


_tmp_cache: str | None = None


def _tmpdir() -> str:
    global _tmp_cache
    if _tmp_cache is None:
        import tempfile

        _tmp_cache = tempfile.mkdtemp(prefix="svg-mcp-bnb-")
    return _tmp_cache


def _persist(image) -> str:
    import os

    path = os.path.join(_tmpdir(), "input.png")
    image.save(path, format="PNG")
    return path


def _factory(config: Config) -> TransformersBnbEngine:
    check_cuda()  # fail fast at startup
    engine = TransformersBnbEngine(config)
    if config.engine.extra.get("preload", False):
        engine.load()
    return engine


register_engine("transformers_bnb", _factory)
