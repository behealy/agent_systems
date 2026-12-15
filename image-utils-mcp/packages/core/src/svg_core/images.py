"""Image input handling: path or base64 bytes -> PIL image."""

from __future__ import annotations

import base64
import binascii
import io
import os

from PIL import Image, UnidentifiedImageError

from .errors import ConversionError

SUPPORTED_FORMATS = {"PNG", "JPEG", "WEBP", "GIF", "BMP", "TIFF"}


def load_image(
    *,
    path: str | os.PathLike | None = None,
    data_base64: str | None = None,
) -> Image.Image:
    """Decode a supported raster image from a path or base64 string."""
    if bool(path) == bool(data_base64):
        raise ConversionError("input", "exactly one of path or base64 image data is required")
    if path is not None:
        try:
            img = Image.open(os.fspath(path))
        except FileNotFoundError:
            raise ConversionError("input", f"image file not found: {path}") from None
        except (UnidentifiedImageError, OSError) as exc:
            raise ConversionError(
                "input", f"image is not a decodable supported image: {exc}"
            ) from exc
        img.load()
    else:
        try:
            raw = base64.b64decode(data_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ConversionError("input", f"image data is not valid base64: {exc}") from exc
        try:
            img = Image.open(io.BytesIO(raw))
            img.load()
        except (UnidentifiedImageError, OSError) as exc:
            raise ConversionError(
                "input",
                "image is not a decodable supported image "
                f"(expected one of {sorted(SUPPORTED_FORMATS)}): {exc}",
            ) from exc
    if img.format not in SUPPORTED_FORMATS:
        expected = sorted(SUPPORTED_FORMATS)
        raise ConversionError(
            "input", f"unsupported image format {img.format!r}; expected one of {expected}"
        )
    return img


def to_png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
