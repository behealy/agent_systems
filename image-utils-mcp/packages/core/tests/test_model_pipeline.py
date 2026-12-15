"""Model-mode pipeline tests against a mock engine (tasks 3.1-3.4)."""

from __future__ import annotations

import base64
import io
import threading
import time
from xml.etree import ElementTree

import pytest
from PIL import Image, ImageDraw

import svg_core.engines as engines_module
import svg_core.worker as worker_module
from svg_core.config import Config
from svg_core.errors import ConversionError
from svg_core.output import extract_svg
from svg_core.preprocess import flatten_alpha, preprocess
from svg_core.tools import build_registry

VALID_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'


# -- 3.1 preprocessing -----------------------------------------------------


def test_flatten_alpha_onto_white():
    img = Image.new("RGBA", (8, 8), (0, 0, 0, 0))
    flat = flatten_alpha(img)
    assert flat.mode == "RGB"
    assert flat.getpixel((0, 0)) == (255, 255, 255)


def test_pad_is_2048_gray_single_view():
    img = Image.new("RGB", (1000, 500), (10, 20, 30))
    out = preprocess(img)
    assert out.size == (2048, 2048)
    assert out.getpixel((5, 5)) == (127, 127, 127)  # gray padding
    assert out.getpixel((1024, 1024)) == (10, 20, 30)  # content centered


def test_non_square_long_edge_scaled():
    img = Image.new("RGB", (100, 2000), (255, 0, 0))
    out = preprocess(img)
    assert out.size == (2048, 2048)
    # long edge scaled to 2048, short edge 100*2048/2000 = ~102:
    assert out.getpixel((5, 1024)) == (127, 127, 127)
    assert out.getpixel((1024, 1024)) == (255, 0, 0)


def test_exif_orientation_applied():
    # A top-stripe image tagged orientation=6 (rotate 90 CW) must be
    # transposed before padding: the content becomes portrait and the
    # stripe lands on a vertical edge.
    base = Image.new("RGB", (64, 32), (0, 0, 0))
    ImageDraw.Draw(base).rectangle((0, 0, 63, 7), fill=(255, 0, 0))  # top stripe
    buf = io.BytesIO()
    base.save(buf, format="JPEG", quality=100, exif=_jpeg_exif({274: 6}))
    buf.seek(0)
    out = preprocess(Image.open(buf))
    assert out.size == (2048, 2048)
    # landscape source -> portrait content: horizontal gray padding present
    assert out.getpixel((10, 1024)) == (127, 127, 127)
    # stripe is now vertical on one side: red near a left/right content edge
    # and absent from the vertical middle of the content
    red_cols = [
        x for x in range(600, 1250, 25) if out.getpixel((x, 1024))[0] > 150
    ]
    assert not red_cols, "stripe should not cross the middle of a 64x32 canvas"
    edge_red = sum(1 for y in range(200, 1850, 25) if out.getpixel((520, y))[0] > 150)
    other_red = sum(1 for y in range(200, 1850, 25) if out.getpixel((1528, y))[0] > 150)
    assert (edge_red > 10) != (other_red > 10), "stripe must sit on one vertical edge"


def _jpeg_exif(tags: dict[int, int]) -> bytes:
    from PIL.Image import Exif

    ex = Exif()
    for k, v in tags.items():
        ex[k] = v
    return ex.tobytes()


# -- 3.2 generation params ---------------------------------------------------


def test_generation_defaults_and_presets():
    cfg = Config()
    assert cfg.engine.max_tokens == 30000
    assert cfg.engine.temperature == 0.0
    cfg.engine.temperature = "diagram"
    assert cfg.resolve_temperature() == pytest.approx(0.2)


# -- 3.3 output extraction ---------------------------------------------------


def test_extract_clean_svg():
    assert extract_svg(VALID_SVG) == VALID_SVG


def test_extract_svg_with_prose_around():
    raw = f"Sure! Here is the SVG:\n```xml\n{VALID_SVG}\n```\nDone."
    out = extract_svg(raw)
    assert out == VALID_SVG


def test_extract_truncated_raises_invalid_output():
    with pytest.raises(ConversionError) as err:
        extract_svg("<svg xmlns='x'><path d='M0 0' />")
    assert err.value.category == "invalid-output"
    assert err.value.details and "<svg" in err.value.details


def test_extract_malformed_raises_invalid_output():
    with pytest.raises(ConversionError) as err:
        extract_svg("<svg><a><b></svg>")
    assert err.value.category == "invalid-output"


# -- 3.4 pipeline vs mock engine ---------------------------------------------


class MockEngine:
    kind = "mlx"

    def __init__(self):
        self.calls: list = []

    def generate(self, image, params):
        self.calls.append((image, params))
        return f"output: {VALID_SVG} end"


@pytest.fixture()
def mock_registry(monkeypatch):
    engine = MockEngine()
    monkeypatch.setitem(engines_module._REGISTRY, "mlx", lambda cfg: engine)
    cfg = Config()
    cfg.engine.kind = "mlx"
    cfg.engine.temperature = "photo"
    cfg.engine.timeout_s = 12.0
    return build_registry(cfg), engine


def png_b64() -> str:
    img = Image.new("RGB", (50, 40), (5, 5, 5))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def test_model_pipeline_end_to_end(mock_registry):
    registry, engine = mock_registry
    result = registry.call_tool("image_to_svg", {"image_base64": png_b64(), "mode": "model"})
    ElementTree.fromstring(result["svg"])
    image, params = engine.calls[0]
    assert image.size == (2048, 2048)  # preprocessed before engine
    assert params.prompt == "<image> SVG:"
    assert params.temperature == pytest.approx(0.65)  # preset resolved
    assert params.max_tokens == 30000
    assert params.timeout_s == 12.0


def test_model_call_overrides(mock_registry):
    registry, engine = mock_registry
    registry.call_tool(
        "image_to_svg",
        {"image_base64": png_b64(), "mode": "model", "temperature": 0.1, "max_tokens": 500},
    )
    _, params = engine.calls[0]
    assert params.temperature == pytest.approx(0.1)
    assert params.max_tokens == 500


def test_model_truncated_output_surfaces_invalid_output(mock_registry, monkeypatch):
    registry, engine = mock_registry

    def truncated(image, params):
        return "<svg><path d='oops'"

    monkeypatch.setattr(engine, "generate", truncated)
    with pytest.raises(ConversionError) as err:
        registry.call_tool("image_to_svg", {"image_base64": png_b64(), "mode": "model"})
    assert err.value.category == "invalid-output"


# -- 3.5 single-flight --------------------------------------------------------


class SlowEngine:
    kind = "mlx"

    def __init__(self):
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def generate(self, image, params):
        with self._lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        time.sleep(0.2)
        with self._lock:
            self.active -= 1
        return VALID_SVG


def test_two_requests_run_sequentially(monkeypatch):
    engine = SlowEngine()
    monkeypatch.setitem(engines_module._REGISTRY, "mlx", lambda cfg: engine)
    cfg = Config()
    cfg.engine.kind = "mlx"
    registry = build_registry(cfg)

    results = []
    threads = [
        threading.Thread(
            target=lambda: results.append(
                registry.call_tool("image_to_svg", {"image_base64": png_b64(), "mode": "model"})
            )
        )
        for _ in range(2)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert len(results) == 2
    assert engine.max_active == 1


def test_timeout_surfaces_as_category(monkeypatch):
    engine = SlowEngine()
    monkeypatch.setitem(engines_module._REGISTRY, "mlx", lambda cfg: engine)
    monkeypatch.setattr(worker_module, "_GRACE_S", 0.0)
    cfg = Config()
    cfg.engine.kind = "mlx"
    cfg.engine.timeout_s = 0.01
    registry = build_registry(cfg)
    with pytest.raises(ConversionError) as err:
        registry.call_tool("image_to_svg", {"image_base64": png_b64(), "mode": "model"})
    assert err.value.category == "timeout"


def test_string_temperature_preset_via_arguments(mock_registry):
    registry, engine = mock_registry
    registry.call_tool(
        "image_to_svg",
        {"image_base64": png_b64(), "mode": "model", "temperature": "diagram"},
    )
    _, params = engine.calls[-1]
    assert params.temperature == pytest.approx(0.2)


def test_unknown_temperature_preset_is_input_error(mock_registry):
    registry, _ = mock_registry
    with pytest.raises(ConversionError) as err:
        registry.call_tool(
            "image_to_svg",
            {"image_base64": png_b64(), "mode": "model", "temperature": "chaos"},
        )
    assert err.value.category == "input"
