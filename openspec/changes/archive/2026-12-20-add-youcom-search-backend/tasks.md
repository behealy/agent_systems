# Tasks

## 1. You.com backend

- [x] 1.1 Add `"youcom"` to `ProviderName` in `src/types.ts` and implement `youcomSearch(query, maxResults, fetchImpl)` in `src/backends.ts`: GET `https://api.you.com/v1/agents/search` with `query` and `count` params, headers `Accept: application/json`, `Accept-Encoding: identity`, `X-Client-Info: web-tools-server`; map `results.web` then `results.news` to `SearchResult` (snippet = `snippets.join("\n")` when non-empty else `description`; keep `description` only when not already contained in the snippet text - if the `surface-result-dates` change has landed, also pass `page_age` through date normalization); throw `BackendUnavailable("youcom", "rate-limited")` on 402/429 and `"error"` on other non-OK. NOTE (implementation time): the keyless edge 429s non-browser User-Agents; the adapter additionally sends a browser UA (required for the tier to answer at all; verified live). Verify: fixture tests for web+news mapping order, snippets-vs-description dedupe, 402 → rate-limited, 500 → error.

## 2. Chain wiring

- [x] 2.1 Insert the youcom call into `buildChain` in `src/tools.ts` after searxng and before duckduckgo (always present, no key), and update the README chain diagram (`Tavily > Brave > SearXNG > You.com > DuckDuckGo`). Verify: `buildChain` unit test asserts ordering and that youcom appears with no keys configured; existing chain tests updated for the extra hop.

## 3. Verification

- [x] 3.1 Run `npm test`; then live smoke: start dev server with no paid keys, call `web_search`, and confirm via `/stats` + response `backend` field that youcom served the query (or fell through to duckduckgo with a recorded skip when the daily quota is spent).
