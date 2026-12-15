"""Model-mode preprocessing recipe (image-to-svg spec; design D3).

The recipe is copied from Baidu's reference inference code and MUST match
it; wrong padding silently degrades generation quality. Engines (and any
remote host) apply the same recipe defensively.
"""

from __future__ import annotations

from PIL import Image, ImageOps

MODEL_IMAGE_SIZE = 2048
PADDING_COLOR = (127, 127, 127)  # gray, per the model card
MODEL_PROMPT = "<image> SVG:"


def flatten_alpha(image: Image.Image) -> Image.Image:
    """Composite transparent pixels onto white so they do not turn black."""
    if image.mode not in ("RGBA", "LA", "PA") and "transparency" not in image.info:
        return image.convert("RGB")
    rgba = image.convert("RGBA")
    white = Image.new("RGB", rgba.size, (255, 255, 255))
    white.paste(rgba, mask=rgba.getchannel("A"))
    return white


def preprocess(image: Image.Image) -> Image.Image:
    """EXIF-orient, flatten alpha, pad long edge to 2048 on a gray canvas."""
    oriented = ImageOps.exif_transpose(image)
    return ImageOps.pad(
        flatten_alpha(oriented),
        (MODEL_IMAGE_SIZE, MODEL_IMAGE_SIZE),
        method=Image.Resampling.BICUBIC,
        color=PADDING_COLOR,
    )
