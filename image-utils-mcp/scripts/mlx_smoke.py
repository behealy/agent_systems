"""Task 5.1 verification: real MLX conversion on this Mac.

usage: .venv/bin/python scripts/mlx_smoke.py IMAGE [OUT]
"""

import sys
import time
from pathlib import Path

import mlx.core as mx

import svg_core.engines_mlx  # noqa: F401  (registers the engine)
from svg_core.config import Config
from svg_core.engines import GenerationParams, create_engine
from svg_core.images import load_image
from svg_core.output import extract_svg
from svg_core.preprocess import MODEL_PROMPT, preprocess

image_path = sys.argv[1]
out = Path(sys.argv[2] if len(sys.argv) > 2 else "output.svg")

cfg = Config()
cfg.engine.kind = "mlx"
cfg.engine.quant = "8bit"
cfg.engine.timeout_s = 3600
engine = create_engine("mlx", cfg)
t0 = time.time()
image = preprocess(load_image(path=image_path))
params = GenerationParams(prompt=MODEL_PROMPT, max_tokens=30000, temperature=0.0, timeout_s=3600)
raw = engine.generate(image, params)
dt = time.time() - t0
svg = extract_svg(raw, engine_kind="mlx")
out.write_text(svg)
peak = mx.get_peak_memory() / 2**30
print(f"OK: {out} | {len(svg)} chars | total {dt:.1f}s | peak {peak:.2f} GB")
