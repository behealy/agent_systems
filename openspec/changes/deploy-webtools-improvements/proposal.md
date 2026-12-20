# Proposal

## Why

The one piece of `add-webtools-mcp` that could not be verified without a real deployment - the home-server rollout and end-to-end delegated-client checks - was deferred there (original group 7). Six follow-up changes (`improve-web-fetch-and-result-hygiene`, `surface-result-dates`, `tune-brave-search-params`, `add-youcom-search-backend`, `add-fetch-token-estimate`, `handle-non-html-fetch-urls`) will change the fetch pipeline and search chain, so a single deployment verification of the final state belongs after they land rather than as a stale check on the original server.

## What Changes

- No code changes. This is the operational change that owns the post-deploy validation of `web-tools-server` on the home server once the follow-up changes are implemented:
  - Deploy the current image via docker compose with provider keys in env.
  - Verify cross-client shared cache, delegated-client fail-open behavior, and the final fetch/search behavior (Markdown output, current backend chain incl. keyless free backends).
  - Archive `add-webtools-mcp` (whose task list is now fully complete on the implementation side) once these checks pass.

## Capabilities

### New Capabilities

(None - this change verifies existing specified behavior of `webtools-mcp-server` and `web-tool-delegation`; it introduces no new requirements, hence `skip_specs: true`.)

### Modified Capabilities

(None)

## Impact

- Runs against `web-tools-server/` as deployed on the home server (docker compose) and one or more pi agents with the `web-tools` delegation extension enabled.
- Unblocks the archive queue: passing these checks is the point at which `add-webtools-mcp` and the implemented follow-up changes get archived.
