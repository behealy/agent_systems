# Tasks

## 1. Repository scaffolding

- [x] 1.1 Create uv-managed Python monorepo (`packages/core`, `packages/mcp-server`, `packages/http-server`) with a root workspace pyproject and verify `uv sync` resolves and `python -c "import svg_core"` (etc.) works from a dev venv
- [x] 1.2 Add pytest + ruff setup and verify a trivial placeholder test passes via `uv run pytest`
- [x] 1.3 Define the unified config schema (backend local|remote, engine kind + options, server host/port/key, timeouts, presets) with env overrides and verify unit tests cover parsing, defaults, and rejection of unknown engine kinds (design D8)

## 2. Core: engine contract and trace mode

- [x] 2.1 Define the `Engine` protocol and engine registry in core and verify a fake registered engine is resolvable via config while an unknown kind raises the specified startup error
- [x] 2.2 Implement `VtracerEngine` covering binary/color modes and options (color limit, speckle filter, simplification) and verify unit tests produce parseable SVG for a synthetic two-tone logo and a small color image
- [x] 2.3 Wire trace mode end-to-end in core `image_to_svg(mode="trace")` with structured errors and verify tests cover success, undecodable input, and option propagation (specs: trace-mode options, trace-without-model-backends, errors)
- [x] 2.4 Document engine authoring (how to add a new engine) in `docs/engines.md` and verify instructions match the code's registry API

## 3. Core: model-mode pipeline

- [x] 3.1 Implement the preprocessing recipe (EXIF orient, alpha-flatten onto white, bicubic pad to gray 2048x2048 single view) and verify unit tests on transparent, non-square, and EXIF-rotated fixtures
- [x] 3.2 Implement generation-parameter policy (prompt `<image> SVG:`, greedy default, presets for diagram/photo temperatures, >=30000 max tokens) and verify tests assert defaults and preset resolution
- [x] 3.3 Implement output handling (regex-extract `<svg>...</svg>`, XML validation, incomplete-generation error with raw output attached) and verify tests cover prose-wrapped output, truncated output, and clean output
- [x] 3.4 Implement `image_to_svg(mode="model")` pipeline against a mock engine (preprocess -> generate -> extract/validate -> structured errors incl. timeout category) and verify tests cover each spec scenario for model mode
- [x] 3.5 Implement single-flight execution (one worker per model engine, FIFO queue) and verify a concurrency test shows two mock-engine generations executing sequentially with intact outputs

## 4. Model artifact manager

- [x] 4.1 Build the artifact catalog mapping (engine, quant) -> HF repo/files with documented per-engine defaults (MLX 8-bit, GGUF Q5_K_M + F16 mmproj, HF BF16 for bnb) and verify tests assert catalog lookups and quant override
- [x] 4.2 Implement download-with-progress into a keyed cache dir with reuse and corruption re-fetch, and verify tests using a small fixture artifact (cached second call performs no network)

## 5. In-process model engines

- [x] 5.1 Implement `MlxEngine` (mlx-vlm pinned, vendored driver for 2048 single-view + generation loop, weights resident, serialized generation) and verify a real conversion of one small test image to a valid SVG on the Mac (record runtime)
- [x] 5.2 Add platform guard so `MlxEngine` refuses to start on non-Apple-Silicon with an explicit error and verify via test on this machine's CI-able guard path
- [x] 5.3 Add license/NOTICE attribution files for vendored MLX driver code and community quant artifacts and verify attribution files list sources and MIT license
(5.4/5.5 moved to change `verify-gpu-engines`: hardware-blocked, CUDA box required)

## 6. Remote engine

- [x] 6.1 Implement `OpenAIEngine` (chat-completions client, base_url/model/api_key config, extra-flags passthrough, connection-level `backend-unavailable` errors, timeout honoring) and verify tests against a local mock OpenAI server covering success, 401, unreachable, and truncation scenarios
- [x] 6.2 Write bring-up docs for third-party backends (`docs/backends.md`): llama.cpp patched-build + `--no-mmproj-offload` note for AMD, vLLM constant-patch caveat, MLX server notes, and verify each documented command block matches upstream READMEs at time of writing

## 7. MCP server

- [x] 7.1 Implement the MCP stdio server exposing `image_to_svg` with full input schema and tool descriptions, logs to stderr only, and verify a scripted MCP client handshake lists the tool and a trace-mode call returns valid SVG
- [x] 7.2 Implement local-vs-remote backend wiring (local: instantiate configured in-process engine; remote: `OpenAIEngine`; trace always available) with fail-fast errors for missing URL/engine and verify tests cover the missing-URL and unknown-engine scenarios from the specs
- [x] 7.3 Add agent-facing README section with example MCP client config snippets (local Mac, remote-to-http-server, remote-to-llama-server) and verify one snippet is executed for real during this task

## 8. HTTP server

- [x] 8.1 Implement FastAPI app: `GET /v1/tools`, `POST /v1/tools/{name}` with base64-image JSON (and path input when local), SVG in JSON response, and verify tests cover list + trace invoke + unknown tool 404
- [x] 8.2 Implement static API key auth incl. loopback-default and refuse-non-loopback-without-key guard, and verify auth tests cover 401, valid key, and the insecure-bind startup failure
- [x] 8.3 Implement unauthenticated health endpoint (liveness, engine loaded state) and verify a test asserts payload shape
- [x] 8.4 Map core error categories to 4xx/5xx JSON error bodies and implement bounded queue depth -> 503 with trace requests bypassing model queue, and verify tests cover invalid input 4xx, backend failure 5xx, and concurrent model+trace behavior
- [x] 8.5 Document the HTTP API in `docs/http-api.md` with curl examples and verify each example is executed once against a running server

## 9. Integration and deferred-hardware spikes

- [x] 9.1 End-to-end: MCP (local, MLX) -> core -> valid SVG on a photo and a diagram fixture; record quality notes and timings into `docs/benchmarks.md` and verify both fixtures pass XML validation and the temperature presets were applied per type
- [x] 9.2 End-to-end: MCP (remote) -> http-server (bnb or mlx) -> valid SVG, including API key path and kill-the-server failure showing `backend-unavailable` in the MCP tool error and verify via scripted run
(9.3/9.4 moved to change `verify-gpu-engines`: hardware-blocked, AMD + fresh machines required; README install docs were authored in this change, only the fresh-machine dry run moved)

## Workflow follow-up

- Archive the change after implementation review (`openspec archive`), then verify the archived specs.
