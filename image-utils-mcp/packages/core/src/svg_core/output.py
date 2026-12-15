"""Model-mode output handling: extract <svg>...</svg> and validate (spec)."""

from __future__ import annotations

import re
from xml.etree import ElementTree

from .errors import ConversionError

_SVG_RE = re.compile(r"<svg\b.*?</svg>", re.DOTALL)
_RAW_OUTPUT_DETAILS_LIMIT = 4000


def extract_svg(raw: str, *, engine_kind: str = "") -> str:
    """Return the complete, well-formed SVG in `raw`, else raise.

    invalid-output: no complete parseable SVG found (e.g., generation was
    truncated mid-document). The raw text is attached as `details`.
    """
    match = _SVG_RE.search(raw or "")
    if match is None:
        raise ConversionError(
            "invalid-output",
            f"model output contains no complete <svg>...</svg> document "
            f"(generation likely truncated){f' [engine: {engine_kind}]' if engine_kind else ''}",
            details=(raw or "")[-_RAW_OUTPUT_DETAILS_LIMIT:],
        )
    svg = match.group()
    try:
        ElementTree.fromstring(svg)
    except ElementTree.ParseError as exc:
        raise ConversionError(
            "invalid-output",
            f"extracted SVG does not parse as XML: {exc}",
            details=svg[-_RAW_OUTPUT_DETAILS_LIMIT:],
        ) from exc
    return svg
