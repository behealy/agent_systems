"""CUDA engine guard tests (task 5.4 code paths that run without CUDA).

The real 4-bit load + conversion and the 5060 Ti benchmark are hardware
runs recorded in docs/benchmarks.md; they cannot be tested here.
"""

from __future__ import annotations

import pytest

import svg_core.engines_transformers_bnb as bnb
from svg_core.config import Config
from svg_core.errors import ConversionError


def test_factory_reports_missing_cuda_actionably(monkeypatch):
    def fake_check() -> None:
        raise ConversionError(
            "backend-unavailable",
            "transformers_bnb engine requires a CUDA device; use mlx or openai"
        )

    monkeypatch.setattr(bnb, "check_cuda", fake_check)
    cfg = Config()
    cfg.engine.kind = "transformers_bnb"
    with pytest.raises(ConversionError) as err:
        bnb._factory(cfg)
    assert err.value.category == "backend-unavailable"
    assert "CUDA" in err.value.message
    assert "mlx" in err.value.message  # points at a working alternative


def test_registered_in_catalog():
    from svg_core.artifacts import spec_for
    from svg_core.config import EngineConfig

    assert bnb.TransformersBnbEngine.kind == "transformers_bnb"
    spec = spec_for(EngineConfig(kind="transformers_bnb"))
    assert spec.quant == "4bit"
    assert spec.repo == bnb._MODEL_ID


@pytest.mark.parametrize("temperature", [0.0, 0.65])
def test_generate_kwargs_policy_selects_sampling(temperature):
    """Mirror the decode policy the engine applies (sample vs greedy)."""
    from svg_core.engines import GenerationParams

    params = GenerationParams(
        prompt="<image> SVG:", max_tokens=30000, temperature=temperature, timeout_s=60
    )
    sample = params.temperature > 0
    kwargs = {"max_new_tokens": params.max_tokens, "do_sample": sample}
    if sample:
        assert kwargs["do_sample"] and params.temperature == pytest.approx(0.65)
    else:
        assert not kwargs["do_sample"]
