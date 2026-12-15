# Benchmarks & model-run logs

All runs on the deployment host recorded here with date and hardware.

## Apple Silicon local (M1 Pro, 32 GB) — MLX 8-bit engine

Host: macOS arm64, `Xylolabs/Unlimited-SVG-MLX-8bit` via mlx-vlm 0.8.1,
scripts (`mlx_smoke.py`, `e2e_mlx_mcp.py`), 2026-07 (task 5.1 / 9.1):

| run | fixture | temperature | result |
|-----|---------|-------------|--------|
| mlx_smoke (warm) | circle diagram (red disc + blue bar + black stroke) | 0 (greedy) | valid structured SVG (3 paths, named groups, exact colors) — **9.3 s total, 6.14 GB peak** |
| e2e MCP (warm) | same diagram | preset `diagram` (0.2) | valid SVG, 3 paths — **8.6 s** |
| e2e MCP (warm) | synthetic photo (sunset blobs) | preset `photo` (0.65) | valid SVG, 5–6 paths — **9.9 s** |
| e2e remote (MCP -> http-server -> mlx, task 9.2) | circle diagram | default greedy | valid SVG end-to-end — **8.2 s** first call (incl. model load on server); wrong API key -> error; server killed -> `[backend-unavailable] … Connection refused` visible in the MCP tool result |

Notes: 8-bit quant quality is credible for this class of input (publisher
KL/top-1 tables and our own valid-SVG results). Expect 10k+ token complex
images to scale to minutes on M1 Pro; `engine.timeout_s` default is
1800 s. Peak memory ~6.1 GB fits 16 GB Macs (community reports ~5 GB /
125 tok/s on M4 mini 16 GB).

## CUDA (RTX 5060 Ti 16 GB) — transformers + bitsandbytes 4-bit

**PENDING (tasks 5.4 / 5.5): must be run on the CUDA box before these
tasks can be checked.** Planned recording: model load time, tok/s at
greedy 30k, wall-clock for the circle + photo fixtures, peak VRAM, and a
vLLM-needed-or-not recommendation (design risk R2).

## AMD (2x Radeon AI PRO R9700) — llama.cpp ROCm

**PENDING (task 9.3)** — "should work, prove it later". See
docs/backends.md § AMD verification log; known workaround
`--no-mmproj-offload` (CPU vision encoder).
