# Tasks

Inherited verbatim from `add-svg-toolkit-mcp` (archived 2026-12-09) tasks 5.4, 5.5, 9.3, 9.4.

## 1. CUDA box (RTX 5060 Ti 16 GB)

- [ ] 1.1 Implement `TransformersBnbEngine` (4-bit load, pinned CUDA/torch/bnb versions, generation loop mirroring the core recipe) and verify it loads and converts one test image on the CUDA box; record load time, wall-clock, and peak VRAM in `docs/benchmarks.md (inherited 5.4)
- [ ] 1.2 Benchmark bnb generation speed on the 5060 Ti (tokens/sec, wall-clock per test image) and record results in `docs/benchmarks.md` with a recommendation on whether vLLM is needed (design R2) (inherited 5.5)
- [ ] 1.3 Re-run the `scripts/e2e_remote_mcp.py` pattern against the CUDA box with `engine.kind = transformers_bnb` on the server and `backend = remote` on the laptop, asserting the same success, wrong-key, and killed-server outcomes (extends archived task 9.2, which passed with MLX standing in)

## 2. AMD boxes (2x Radeon AI PRO R9700, "should work, prove it later")

- [ ] 2.1 Spike: patched llama.cpp (or a verified standard-ggml conversion) + GGUF behind the `openai` engine; run the `docs/backends.md` smoke test with `--no-mmproj-offload` and record findings (inherited 9.3)

## 3. Install verification

- [ ] 3.1 Fresh-machine dry run of the documented install steps (README.md: `uv sync --all-packages`, extras, MCP config snippets, `svg-http-server server.toml`); fix any doc drift found (inherited 9.4)
