"""Core image_to_svg tool end-to-end tests (task 2.3)."""

from __future__ import annotations

import base64
import io
from xml.etree import ElementTree

import pytest
from PIL import Image, ImageDraw

from svg_core.config import Config
from svg_core.errors import ConversionError
from svg_core.tools import build_registry


@pytest.fixture()
def registry():
    return build_registry(Config())


def png_b64(colors=3) -> str:
    img = Image.new("RGB", (48, 48), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.ellipse((6, 6, 42, 42), fill=(200, 20, 20))
    if colors > 2:
        d.rectangle((16, 16, 32, 32), fill=(20, 20, 200))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def test_trace_call_returns_valid_svg(registry):
    result = registry.call_tool(
        "image_to_svg", {"image_base64": png_b64(), "mode": "trace", "color_mode": "color"}
    )
    ElementTree.fromstring(result["svg"])
    assert "<svg" in result["svg"]


def test_trace_works_with_no_model_backend(registry):
    # default Config has backend=local, engine=vtracer: still fine
    result = registry.call_tool("image_to_svg", {"image_base64": png_b64(), "mode": "trace"})
    assert "<svg" in result["svg"]


def test_undecodable_input_is_input_error(registry):
    junk = base64.b64encode(b"definitely not an image").decode()
    with pytest.raises(ConversionError) as err:
        registry.call_tool("image_to_svg", {"image_base64": junk, "mode": "trace"})
    assert err.value.category == "input"


def test_invalid_base64_is_input_error(registry):
    with pytest.raises(ConversionError) as err:
        registry.call_tool("image_to_svg", {"image_base64": "!!!!", "mode": "trace"})
    assert err.value.category == "input"


def test_both_inputs_given_is_input_error(registry):
    with pytest.raises(ConversionError) as err:
        registry.call_tool(
            "image_to_svg",
            {"image_base64": png_b64(), "image_path": "/tmp/x.png", "mode": "trace"},
        )
    assert err.value.category == "input"


def test_bad_mode_is_input_error(registry):
    with pytest.raises(ConversionError) as err:
        registry.call_tool("image_to_svg", {"image_base64": png_b64(), "mode": "magic"})
    assert err.value.category == "input"


def test_model_mode_without_backend_fails_fast(registry):
    with pytest.raises(ConversionError) as err:
        registry.call_tool("image_to_svg", {"image_base64": png_b64(), "mode": "model"})
    assert err.value.category == "backend-unavailable"


def test_unknown_tool_lists_valid(registry):
    with pytest.raises(ConversionError) as err:
        registry.call_tool("nope", {})
    assert "image_to_svg" in err.value.message
