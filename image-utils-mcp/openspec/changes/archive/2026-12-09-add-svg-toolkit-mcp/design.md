# Design

## Context

Greenfield repo. Motivation and scope are in `proposal.md`; behavior contracts are in `specs/`. The constraints that shape this design:

- The model (`baidu/Unlimited-SVG`) is a custom-code DeepSeek-OCR architecture (SAM+CLIP DeepEncoder -> linear projector -> 12-layer DeepSeek-V2 MoE, 3.34B total / ~0.5B active). Its inference recipe is demanding: single 2048x2048 gray-padded view (no tiling), prompt `<image> SVG:`, up to 30k tokens, temperature policy by image type, post-hoc `<svg>` extraction + XML validation.
- Engine ecosystems differ per hardware and cannot be unified at the library level:
  - Apple Silicon: MLX via `mlx-vlm` (released version works) but requires a vendored driver script (preprocess + possibly chunked SAM attention) — community repos (Xylolabs, dennny123) ship bespoke scripts, not stock-server support.
  - CUDA: transformers + bitsandbytes 4-bit works in-process; vLLM works but requires patching constants inside its installed `deepseek_ocr` processor (BASE_SIZE/IMAGE_SIZE=2048, CROP_MODE=False). Blackwell (5060 Ti) needs recent torch/bnb builds.
  - AMD (RDNA4, deferred): llama.cpp with unmerged/patched DeepSeek-OCR support; a field report of the GPU vision path segfaulting, worked around with `--no-mmproj-offload`. GGUF conversions exist (Xylolabs, markldn, Synchopate, Nairod785).
- GGUF cannot be loaded by transformers (dequant-to-fp32 path, architecture unmapped, mmproj unread); transformers quantization (bnb/torchao) cannot export to GGUF. Therefore quants are engine-specific artifacts, not portable files.
- Deployment targets: a Mac laptop (local MCP), an RTX 5060 Ti 16GB box, Radeon AI PRO R9700 boxes (verify-later). Network exposure limited to VPN/LAN; single trusted user.

## Goals / Non-Goals

**Goals:**
- One core implementation of every tool; MCP and HTTP are thin protocol adapters with no business logic.
- Engine selection is pure configuration; adding an engine (e.g., vLLM) must not touch core pipelines or adapters.
- The same OpenAI-compatible request path serves as (a) client engine for remote inference and (b) the seam to third-party servers (llama-server, vLLM, mlx servers).
- Trace mode works on every deployment with zero setup; the MCP server is useful standalone because of it.
- Model artifacts (multi-GB) are managed by the system, not by hand.

**Non-Goals:**
- Multi-GPU parallelism, multi-tenancy, per-user accounts, key rotation, OAuth.
- Throughput optimization (batching, continuous batching) — official recipes themselves run `--max-num-seqs 1`.
- Serving BF16 transformers inference as a first-class path (bnb 4-bit is the CUDA default).
- Non-conversion SVG utilities in v1 (registry must make them cheap to add later).

## Decisions

### D1: Python monorepo, one runtime everywhere

`packages/core`, `packages/mcp-server`, `packages/http-server` in one uv-managed repo.
*Why:* local Mac inference mandates Python (MLX is a Python library); MCP has a first-class Python SDK; vtracer has pip bindings; the HTTP stack (FastAPI/uvicorn) is Python-native. A TS core would add a second runtime + an IPC seam everywhere the ML glue already lives in Python.
*Alternative considered:* TS monorepo with Python sidecars — better `npx` ergonomics for MCP distribution, but two dependency graphs and duplicated preprocessing; rejected because Python is unavoidable on the primary local target anyway.

### D2: Engine abstraction over an OpenAI-compatible seam for anything remote

Core defines `Engine` with a minimal generation surface (prepared prompt/images -> streamed/final text). Implementations: `MlxEngine`, `TransformersBnbEngine` (in-process, own the preprocessing contract), `OpenAIEngine` (client to any chat-completions endpoint; carries per-host flag passthrough such as vision handling for llama.cpp `mmproj` setups), `VtracerEngine` (implements conversion directly, not generation).
*Why:* three hardware ecosystems (MLX/vLLM/llama.cpp) already converge on OpenAI-compatible HTTP as their only common language; every reference recipe in the wild speaks it.
*Alternative considered:* bespoke RPC between our MCP and our http-server — rejected; adds a protocol with less reach than the one every engine already speaks. Our http-server remains a *high-level* service (raw image in, validated SVG out) while `OpenAIEngine` targets *low-level* model servers; both are usable as backends, with the high-level one preferred for MCP remote mode so policy lives in one place.

### D3: Preprocessing lives in core, duplicated defensively at engines

The 2048-pad/alpha-flatten/EXIF recipe is implemented once in core and shipped to engines; engine adapters (MLX driver script, vLLM config patch notes) record where the same recipe is enforced upstream.
*Why:* third-party servers (bare llama-server) cannot be trusted to pad identically; wrong padding silently corrupts output quality.
*Trade-off:* double work for our own server paths; accepted for correctness.

### D4: CUDA default is transformers+bnb; vLLM is an optional engine task

*Why:* bnb avoids patching vLLM's site-packages, fits 16GB at 4-bit, and is in-process Python like MLX. Speed is unknown (risk R2); vLLM remains the escape hatch and is specced as an optional later engine, not v1-critical.

### D5: Single-flight execution via per-engine worker queue

Each model engine owns one worker; adapters enqueue. Trace requests run on a separate small pool. HTTP layer bounds queue depth -> 503.
*Why:* 30k-token greedy generations on consumer VRAM do not parallelize; correctness beats false concurrency. Matches the reference deployments.

### D6: Static bearer key, loopback-by-default

HTTP server: single API key from env/config; refuses non-loopback bind without one. MCP remote config carries the same key. No users/roles.
*Why:* VPN/LAN perimeter + defense-in-depth; matches single-trusted-user constraint.

### D7: Artifact manager with per-engine catalogs

A small module maps `(engine, quant)` -> HF repo + file(s) (e.g., MLX 8-bit repo; GGUF Q5_K_M + F16 mmproj; base BF16 repo id), downloads into `~/.cache/svg-mcp/` with checksum-aware reuse, invoked at startup-preload or first use. Defaults per engine: MLX 8-bit (Mac >=16GB), GGUF Q5_K_M (llama.cpp hosts), bnb 4-bit (CUDA).
*Why:* three quant ecosystems would otherwise be manual `hf download` homework per box; quant quality data (KL/top-1/valid-SVG tables) supports sensible defaults.

### D8: Config surface

One TOML/YAML config file + env overrides: `backend = local|remote`; for `remote`, `remote.target = service|openai` (this project's http-server — preferred — or a bare OpenAI-compatible model server; see D2); `engine = mlx|transformers_bnb|openai|vtracer-only`; engine options (model id/quant, base_url, api_key, extra_flags, timeout, max_tokens, temperature presets); server options (host, port, key, queue depth). Same schema consumed by MCP and HTTP adapters (adapters read the sections they need).

## Risks / Trade-offs

- **R1: Model support churn.** llama.cpp needs patched builds (unmerged PRs); mlx-vlm pin `0.8.1` may regress on upgrade. *Mitigation:* pin versions; prefer engines on released packages (MLX, bnb); treat AMD as verify-later spike with prebuilt community binaries as fallback; keep `OpenAIEngine` generic so any working third-party server is a valid backend even if our own loaders break.
- **R2: bnb throughput on 5060 Ti unproven** (MoE dequant + eager attention). *Mitigation:* benchmark spike early in tasks; vLLM documented as fallback (D4).
- **R3: 30k-token generations are slow and may loop/truncate.** *Mitigation:* timeouts (spec), temperature presets, validation errors surface raw output for tuning; streaming later (open question).
- **R4: Memory sizing mistakes** (4-bit vs 8-bit vs BF16 on 16GB cards incl. KV). *Mitigation:* D7 defaults, startup memory warnings, docs table.
- **R5: Vendored MLX driver scripts carry third-party code** (MIT; must keep NOTICE/license attribution). *Mitigation:* attribution task.
- **Trade-off:** duplication of preprocessing (D3) and two remote backends (our http-server vs raw llama-server) add surface area; accepted for robustness and interoperability.

## Migration Plan

Greenfield: build locally (trace mode first, model mode with smallest quant), then deploy http-server to the CUDA box behind VPN with key; register MCP on laptop pointing remote -> local as needed. Rollback = uninstall service; no state beyond cache dir.

## Open Questions

- Should model-mode support streaming partial SVG to clients (MCP progress / SSE) once generation UX matters?
- Does `trace` mode ever want auto-routing heuristics ("simple logo -> trace, else model") behind a third `mode: "auto"`?
- Multi-image/batch inputs for the HTTP API (nice-to-have later).
