# Proposal

## Why

Agents and users need SVG utilities (first: raster image -> SVG) that can run on whatever hardware is available: silently on a laptop's CPU (algorithmic tracing), on a Mac's Apple Silicon GPU (MLX model inference), or on a remote CUDA/AMD box with more memory. Today there is no single project that exposes these as MCP tools AND as a plain HTTP service while sharing one implementation core.

## What Changes

- Create a Python monorepo with three packages: a shared **core** (tool registry + `image_to_svg` pipeline + pluggable engines), an **MCP server** (stdio) that agents configure for either local inference or a remote service, and an **HTTP server** (REST) exposing the same core for networked/thin clients.
- `image_to_svg` supports two modes:
  - `model`: generative conversion via Baidu `baidu/Unlimited-SVG` (3.34B MoE, ~0.5B active, DeepSeek-OCR architecture) — preprocess (alpha flatten, 2048x2048 gray pad), generate (up to ~30k tokens, temperature policy by image type), extract and XML-validate the `<svg>` result.
  - `trace`: algorithmic vectorization via vtracer (binary/color modes, tuning params) — CPU-only, instant, works on every deployment with no model or network.
- Engines behind one interface: `mlx` (in-process, Apple Silicon), `transformers_bnb` (in-process 4-bit via bitsandbytes, CUDA), `openai` (HTTP client to any OpenAI-compatible endpoint — remote llama.cpp/vLLM/our own http-server), `vtracer` (algorithmic).
- Model artifact management: download/cache the right artifact per engine (MLX quantized safetensors, GGUF + mmproj, or HF repo id) instead of requiring manual `hf download`.
- HTTP server: static API key auth (single trusted user behind VPN/LAN), one concurrent request per model engine.
- Out of scope for v1: multi-GPU/multi-tenant/multi-user, auth beyond a static key, additional SVG tools beyond `image_to_svg` (registry must, however, make them trivial to add).

## Capabilities

### New Capabilities

- `image-to-svg`: The conversion behavior itself — input handling, model-mode pipeline (preprocess, generate, temperature policy, extract/validate), trace-mode behavior and parameters, error/timeout semantics, output guarantees (well-formed SVG).
- `inference-backends`: The engine abstraction and its implementations — engine interface, per-deployment engine selection via configuration, in-process MLX and transformers+bitsandbytes engines, OpenAI-compatible remote client engine, vtracer engine, and model artifact download/cache/quantization selection.
- `mcp-interface`: The MCP server surface — tool schemas exposed to agents, local-vs-remote backend configuration (including fail-fast on missing remote/key), stdio transport behavior.
- `http-interface`: The REST service surface — endpoints for listing and invoking tools, request/response payload formats (image in, SVG out), API key authentication, single-queue concurrency behavior.

### Modified Capabilities

(none — this is the project's first change)

## Impact

- New code: entire repo (`core`, `mcp-server`, `http-server` packages, pyproject-based Python project).
- Heavy dependencies: `transformers`, `bitsandbytes` (CUDA), `mlx-vlm==0.8.1` pinned (Apple Silicon), `vtracer`, an MCP SDK, a web framework (FastAPI/uvicorn), image handling (Pillow).
- External artifacts: multi-GB model files from Hugging Face (community GGUF/MLX quantizations of an MIT-licensed base model); patched-build risk concentrated in the llama.cpp path (AMD), deferred to a verify-later spike.
- Operational: the http-server may hold a loaded model in memory for its lifetime (2.7-7 GB depending on engine/quant).
