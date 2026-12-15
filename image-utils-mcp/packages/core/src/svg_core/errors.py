"""Structured conversion errors (image-to-svg spec: errors and timeouts)."""

from __future__ import annotations

ERROR_CATEGORIES = ("input", "backend-unavailable", "timeout", "invalid-output", "internal")


class ConversionError(RuntimeError):
    """Conversion failure with a machine-readable category.

    Categories:
      input               undecodable/unsupported image or bad options
      backend-unavailable configured engine not usable (down, unconfigured)
      timeout             generation exceeded its deadline
      invalid-output      engine answered but no well-formed SVG resulted
      internal            anything else
    """

    def __init__(self, category: str, message: str, *, details: str | None = None):
        if category not in ERROR_CATEGORIES:
            raise ValueError(f"invalid error category {category!r}")
        super().__init__(message)
        self.category = category
        self.message = message
        self.details = details

    def to_dict(self) -> dict:
        out = {"category": self.category, "message": self.message}
        if self.details:
            out["details"] = self.details
        return out

    def __str__(self) -> str:  # pragma: no cover - cosmetic
        return f"[{self.category}] {self.message}"
