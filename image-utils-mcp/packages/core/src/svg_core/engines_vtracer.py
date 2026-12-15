"""vtracer-backed trace engine (inference-backends spec; design D2).

Trace mode is deliberately available on every deployment: vtracer is a
pure-CPU wheel with no model artifacts and no network requirement.
"""

from __future__ import annotations

from typing import Any

import vtracer
from PIL import Image

from .engines import register_engine

#: Public option -> vtracer Config attribute (defaults are vtracer's own).
_SIMPLE_OPTIONS = {
    "binary_threshold": "binary_threshold",
    "color_precision": "color_precision",
    "filter_speckle": "filter_speckle",
    "max_colors": "max_colors",
    "path_precision": "path_precision",
}


class VtracerEngine:
    kind = "vtracer"

    def build_config(self, image: Image.Image, options: dict[str, Any]) -> vtracer.Config:
        color_mode = options.get("color_mode", "auto")
        if color_mode not in ("auto", "binary", "color"):
            raise ValueError(f"color_mode must be auto|binary|color, got {color_mode!r}")
        if color_mode == "auto":
            color_mode = "color" if _looks_colorful(image) else "binary"

        cfg = vtracer.Config()
        cfg.mode = "spline" if options.get("mode", "spline") == "spline" else "polygon"
        if color_mode == "binary":
            cfg.bw()  # preset: thresholded stacked black/white tracing
        else:
            if "number_of_colors" in options:
                n = int(options["number_of_colors"])
                if n < 1:
                    raise ValueError("number_of_colors must be >= 1")
                cfg.max_colors = n
            elif cfg.max_colors is None:
                cfg.max_colors = 16  # sensible color-mode default

        for src, dst in _SIMPLE_OPTIONS.items():
            if src in options:
                setattr(cfg, dst, options[src])
        if "simplify" in options:
            cfg.simplify = float(options["simplify"])
        return cfg

    def trace(self, image: Image.Image, options: dict[str, Any]) -> str:
        from .images import to_png_bytes

        cfg = self.build_config(image, options)
        svg = vtracer.convert_bytes(to_png_bytes(image.convert("RGB")), cfg)
        if not svg or "<svg" not in svg:
            raise RuntimeError("vtracer produced no SVG output")
        return svg


def _looks_colorful(image: Image.Image | None) -> bool:
    """Auto-routing heuristic: >2 distinct colors after quantization."""
    if image is None:
        return True
    small = image.convert("RGB")
    small.thumbnail((256, 256))
    quantized = small.quantize(colors=8, method=Image.MEDIANCUT)
    return len(quantized.getcolors(maxcolors=256) or []) > 2


def _factory(config):  # no engine-specific config needed today
    return VtracerEngine()


register_engine("vtracer", _factory)
