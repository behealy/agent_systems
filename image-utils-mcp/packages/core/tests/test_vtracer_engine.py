"""VtracerEngine behavior tests (tasks 2.2, 2.3)."""

from __future__ import annotations

import re
from xml.etree import ElementTree

import pytest
from PIL import Image, ImageDraw

from svg_core.engines_vtracer import VtracerEngine


def two_tone_logo() -> Image.Image:
    img = Image.new("RGB", (64, 64), (255, 255, 255))
    ImageDraw.Draw(img).ellipse((8, 8, 56, 56), fill=(0, 0, 0))
    return img


def color_logo() -> Image.Image:
    img = Image.new("RGB", (64, 64), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.ellipse((4, 4, 60, 60), fill=(220, 30, 30))
    d.rectangle((20, 20, 44, 44), fill=(30, 90, 220))
    d.line((0, 0, 63, 63), fill=(20, 180, 20), width=3)
    return img


def fills(svg: str) -> set[str]:
    return set(re.findall(r'fill="([^"]+)"', svg))


@pytest.fixture()
def engine():
    return VtracerEngine()


def test_binary_trace_two_tone(engine):
    svg = engine.trace(two_tone_logo(), {"color_mode": "binary"})
    ElementTree.fromstring(svg)  # must parse
    used = {f.upper() for f in fills(svg)}
    assert used <= {"#000000", "#FFFFFF", "NONE"}
    assert len(used & {"#000000", "#FFFFFF"}) >= 1


def test_color_trace_respects_color_limit(engine):
    svg = engine.trace(color_logo(), {"color_mode": "color", "number_of_colors": 3})
    ElementTree.fromstring(svg)
    assert len([f for f in fills(svg) if f.upper() != "NONE"]) <= 3


def test_auto_mode_picks_binary_for_two_tone(engine):
    cfg = engine.build_config(two_tone_logo(), {"color_mode": "auto"})
    assert cfg.hierarchical == "stacked"  # bw() preset applied


def test_auto_mode_picks_color_for_multicolor(engine):
    cfg = engine.build_config(color_logo(), {"color_mode": "auto"})
    assert cfg.max_colors is not None and cfg.max_colors >= 1


def test_options_map_to_config(engine):
    cfg = engine.build_config(
        color_logo(),
        {
            "color_mode": "color",
            "number_of_colors": 5,
            "filter_speckle": 9,
            "simplify": 0.4,
            "path_precision": 3,
        },
    )
    assert cfg.max_colors == 5
    assert cfg.filter_speckle == 9
    assert cfg.simplify == pytest.approx(0.4)
    assert cfg.path_precision == 3


def test_invalid_color_mode_raises_value_error(engine):
    with pytest.raises(ValueError, match="color_mode"):
        engine.build_config(two_tone_logo(), {"color_mode": "sepia"})


def test_invalid_number_of_colors_raises(engine):
    with pytest.raises(ValueError, match="number_of_colors"):
        engine.build_config(color_logo(), {"color_mode": "color", "number_of_colors": 0})
