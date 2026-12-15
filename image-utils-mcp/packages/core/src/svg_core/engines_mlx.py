"""MLX model engine for Apple Silicon (inference-backends spec; design D2/D7).

Vendored/adapted from `unlimited_svg_mlx.py` by Xylolabs
(https://huggingface.co/Xylolabs/Unlimited-SVG-MLX-8bit), MIT license —
see NOTICE. Written for mlx-vlm==0.8.1.

Two pieces of the vendored logic are load-bearing and kept as-is:

- the SAM global-attention chunking (builds the 128x128 relative-position
  bias a few rows at a time; same result, far lower peak memory at
  2048x2048), and
- float32 for the vision encoder + projector.
"""

from __future__ import annotations

import platform
import sys
import time

from .artifacts import manager_from, spec_for
from .config import Config
from .engines import GenerationParams, register_engine
from .errors import ConversionError
from .preprocess import MODEL_IMAGE_SIZE

_SIZE = MODEL_IMAGE_SIZE
_ROWS = 8  # query rows of the 128x128 SAM grid per attention chunk
_EOS = 1


def check_platform() -> None:
    """Fail fast with an explicit error on non-Apple-Silicon (task 5.2)."""
    if not (sys.platform == "darwin" and platform.machine() == "arm64"):
        raise ConversionError(
            "backend-unavailable",
            "the mlx engine requires Apple Silicon (arm64 macOS); "
            f"this machine is {sys.platform}/{platform.machine()}. "
            "Use engine openai against a remote endpoint, or vtracer for tracing",
        )


def processor_prompt(prompt: str) -> str:
    """The mlx-vlm processor matches <image> tokens to supplied images."""
    return prompt


class MlxEngine:
    kind = "mlx"

    def __init__(self, config: Config):
        self.config = config
        self._model = None
        self._processor = None
        self._patched = False

    # -- loading -----------------------------------------------------------

    def load(self) -> None:
        check_platform()
        if self._model is not None:
            return
        spec = spec_for(self.config.engine)
        manager = manager_from(
            self.config.engine,
            on_progress=lambda name, done, total: self._progress(name, done, total),
        )
        paths = manager.ensure(spec)
        repo_dir = paths.get("")
        if repo_dir is None:
            raise ConversionError(
                "backend-unavailable", f"mlx artifact {spec.repo!r} could not be resolved"
            )
        try:
            from mlx.utils import tree_map
            from mlx_vlm import load
        except ImportError as exc:
            raise ConversionError(
                "backend-unavailable",
                "mlx engine requires the 'mlx' extra (uv pip install 'svg-core[mlx]')",
            ) from exc

        model, processor = load(str(repo_dir))
        import mlx.core as mx

        for part in (model.sam_model, model.vision_model, model.projector):
            part.update(tree_map(lambda p: p.astype(mx.float32), part.parameters()))
        self._model = model
        self._processor = processor
        self._patch_sam()

    def _progress(self, name: str, done: int, total: int) -> None:
        if total > 0 and done % (64 << 20) < (1 << 20):
            print(
                f"downloading {name}: {done / 2**30:.1f}/{total / 2**30:.1f} GiB",
                file=sys.stderr,
            )

    def _patch_sam(self) -> None:
        """Chunked SAM global attention (vendored from Xylolabs, MIT)."""
        if self._patched:
            return
        import mlx.core as mx
        from mlx_vlm.models.deepseekocr import sam

        stock = sam.Attention.__call__

        def sam_global_attention(self, x):  # noqa: ANN001
            B, H, W, _ = x.shape  # noqa: N806
            N = H * W  # noqa: N806
            if not self.use_rel_pos or N <= 4096:
                return stock(self, x)
            heads = self.num_heads
            qkv = self.qkv(x).reshape(B, N, 3, heads, -1).transpose(2, 0, 3, 1, 4)
            q, k, v = qkv[0], qkv[1], qkv[2]
            dim = q.shape[-1]
            rel_h = sam.get_rel_pos(H, H, self.rel_pos_h)
            rel_w = sam.get_rel_pos(W, W, self.rel_pos_w)
            grid = q.reshape(B, heads, H, W, dim)
            out = []
            for top in range(0, H, _ROWS):
                rows = grid[:, :, top : top + _ROWS]
                n = rows.shape[2]
                bias_h = mx.einsum("bnhwc,hkc->bnhwk", rows, rel_h[top : top + n])
                bias_w = mx.einsum("bnhwc,wkc->bnhwk", rows, rel_w)
                bias = (bias_h[..., :, None] + bias_w[..., None, :]).reshape(
                    B, heads, n * W, N
                )
                part = mx.fast.scaled_dot_product_attention(
                    rows.reshape(B, heads, n * W, dim),
                    k,
                    v,
                    scale=self.scale,
                    mask=bias.astype(q.dtype),
                )
                mx.eval(part)
                out.append(part)
            y = mx.concatenate(out, axis=2)
            y = (
                y.reshape(B, heads, H, W, dim).transpose(0, 2, 3, 1, 4).reshape(B, H, W, -1)
            )
            return self.proj(y)

        sam.Attention.__call__ = sam_global_attention
        self._patched = True

    # -- generation ----------------------------------------------------------

    def generate(self, image, params: GenerationParams) -> str:
        """image: core-preprocessed 2048x2048 PIL image; returns raw text."""
        self.load()
        check_platform()
        import mlx.core as mx
        import numpy as np
        from mlx_vlm.models.cache import KVCache

        model, processor = self._model, self._processor
        prompt = processor_prompt(params.prompt)
        inputs = processor(
            text=prompt,
            images=[image],
            inference_mode=False,
            image_size=_SIZE,
            base_size=_SIZE,
            cropping=False,
        )
        pixels = mx.array(np.asarray(image, dtype=np.float32) / 127.5 - 1.0)
        pixels = pixels.transpose(2, 0, 1)[None]
        embeds = model.get_input_embeddings(
            inputs["input_ids"],
            [inputs["images"][0], pixels],
            inputs["images_spatial_crop"],
            inputs["images_seq_mask"],
        ).inputs_embeds
        mx.eval(embeds)

        cache = [KVCache() for _ in model.language_model.layers]
        logits = model.language_model(
            inputs["input_ids"], inputs_embeds=embeds, cache=cache
        ).logits[:, -1]

        deadline = time.monotonic() + params.timeout_s
        ids: list[int] = []
        temperature = float(params.temperature)
        for _ in range(params.max_tokens):
            if temperature > 0:
                token = mx.random.categorical(logits.astype(mx.float32) / temperature)
            else:
                token = mx.argmax(logits, axis=-1)
            mx.eval(token)
            tid = token.item()
            if tid == _EOS:
                break
            ids.append(tid)
            if time.monotonic() > deadline:
                raise ConversionError(
                    "timeout",
                    f"mlx generation exceeded {params.timeout_s:.0f}s after "
                    f"{len(ids)} tokens",
                )
            logits = model.language_model(token[None], cache=cache).logits[:, -1]
        return processor.tokenizer.decode(ids)


def _factory(config: Config) -> MlxEngine:
    check_platform()  # fail fast at startup, before any download
    engine = MlxEngine(config)
    if config.engine.extra.get("preload", False):
        engine.load()
    return engine


register_engine("mlx", _factory)
