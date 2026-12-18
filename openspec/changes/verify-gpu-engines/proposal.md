# Proposal

## Why

`add-svg-toolkit-mcp` shipped and Mac-verified the full SVG toolkit, but four verification tasks are hardware-blocked: the `transformers_bnb` CUDA engine was never run on real NVIDIA hardware (design risk R2 is unresolved — its throughput is unmeasured), the AMD/RDNA4 path is an agreed "prove it later" spike, and the install docs were never dry-run on a second machine. This change carries exactly that deferred verification work so the shipped change can be closed.

## What Changes

- Run, benchmark, and record the `transformers_bnb` engine on the RTX 5060 Ti 16 GB box (tasks inherited from the archived change: 5.4, 5.5).
- Exercise the remote deployment against CUDA for real: MCP (remote) -> svg-http-server (bnb engine), including the failure paths already covered with mlx standing in.
- AMD Radeon AI PRO R9700 spike via patched/standard GGUF llama.cpp behind the `openai` engine, recording findings (inherited task 9.3; `--no-mmproj-offload` caveat).
- Fresh-machine dry run of the README install steps on a non-development machine (inherited task 9.4).
- Small fixes discovered by any of the above are in scope only if verification fails against the existing specs; no new spec-level behavior is planned.

## Capabilities

### New Capabilities

(none — this change verifies capabilities already specified in the main specs: `inference-backends`, `image-to-svg`, `mcp-interface`, `http-interface`; no requirement changes are expected. Any real spec-level gap found during verification gets its own change.)

### Modified Capabilities

(none)

This change declares `skip_specs: true`.

## Impact

- No planned code changes; verification runs against `packages/core` engines (`transformers_bnb`, `openai`) and `scripts/` (extend `mlx_smoke`/`e2e_remote_mcp` patterns for CUDA/AMD hosts).
- Docs updated in place: `docs/benchmarks.md` (CUDA section), `docs/backends.md` (AMD verification log checkboxes), `README.md` (install corrections from the dry run).
