"""Platform guard + engine shape tests for the MLX engine (tasks 5.1, 5.2).

Hardware-dependent behavior (a real conversion) is verified by
scripts/mlx_smoke.py, not here, so the suite stays runnable everywhere.
"""

from __future__ import annotations

import sys

import pytest

import svg_core.engines_mlx as engines_mlx
from svg_core.config import Config
from svg_core.errors import ConversionError

requires_apple_silicon = pytest.mark.skipif(
    not (sys.platform == "darwin" and __import__("platform").machine() == "arm64"),
    reason="mlx engine requires Apple Silicon",
)


def test_platform_guard_message(monkeypatch):
    monkeypatch.setattr(engines_mlx.sys, "platform", "linux")
    with pytest.raises(ConversionError) as err:
        engines_mlx.check_platform()
    assert err.value.category == "backend-unavailable"
    assert "Apple Silicon" in err.value.message
    assert "openai" in err.value.message  # points at a working alternative


def test_factory_fails_before_downloading_on_bad_platform(monkeypatch):
    monkeypatch.setattr(engines_mlx.sys, "platform", "win32")
    calls = []
    monkeypatch.setattr(engines_mlx, "manager_from", lambda *a, **k: calls.append(1))
    cfg = Config()
    cfg.engine.kind = "mlx"
    with pytest.raises(ConversionError):
        engines_mlx._factory(cfg)
    assert calls == []


@requires_apple_silicon
def test_registered_as_model_engine_on_apple_silicon():
    from svg_core.engines import ModelEngine, create_engine

    cfg = Config()
    cfg.engine.kind = "mlx"
    engine = create_engine("mlx", cfg)
    assert isinstance(engine, ModelEngine)
    assert engine._model is None  # not loaded until load()/generate()


@requires_apple_silicon
def test_prompt_is_normalized_for_processor():
    assert engines_mlx.processor_prompt("<image> SVG:") == "<image> SVG:"
    assert engines_mlx.processor_prompt("SVG:") == "SVG:"
    assert engines_mlx.processor_prompt("<image>") == "<image>"
