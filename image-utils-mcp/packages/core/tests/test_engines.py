"""Engine registry tests (tasks 2.1)."""

from __future__ import annotations

import pytest
from PIL import Image

from svg_core.config import Config
from svg_core.engines import (
    ModelEngine,
    TraceEngine,
    create_engine,
    register_engine,
)
from svg_core.errors import ConversionError


class FakeModelEngine:
    kind = "mlx"

    def generate(self, image, params):
        return "<svg></svg>"


def test_registered_engine_resolves(monkeypatch):
    import svg_core.engines as engines

    monkeypatch.setitem(engines._REGISTRY, "mlx", lambda cfg: FakeModelEngine())
    engine = create_engine("mlx", Config())
    assert isinstance(engine, ModelEngine)


def test_unknown_kind_rejected_with_valid_list():
    with pytest.raises(ConversionError) as err:
        create_engine("nope", Config())
    assert err.value.category == "backend-unavailable"
    for kind in ("mlx", "transformers_bnb", "openai", "vtracer"):
        assert kind in err.value.message


def test_register_rejects_invalid_kind():
    with pytest.raises(ValueError, match="engine kind"):
        register_engine("not-a-kind", lambda cfg: None)


def test_missing_optional_engine_reports_actionably(monkeypatch):
    import svg_core.engines as engines

    monkeypatch.delitem(engines._REGISTRY, "transformers_bnb", raising=False)
    with pytest.raises(ConversionError) as err:
        create_engine("transformers_bnb", Config())
    assert "optional dependencies" in err.value.message


def test_vtracer_engine_registered_as_trace_engine():
    import svg_core.engines_vtracer  # noqa: F401  (registers)

    engine = create_engine("vtracer", Config())
    assert isinstance(engine, TraceEngine)
    assert isinstance(Image.new("RGB", (4, 4)), Image.Image)
