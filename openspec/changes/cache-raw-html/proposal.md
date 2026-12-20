# Proposal

## Why

Today the cache stores only each request's *answer*: converted text already truncated to the caller's `maxLength`, with the raw HTML discarded after conversion. Three consequences hurt in practice:

- A request for the same URL at a different `maxLength` is a guaranteed cache miss — full re-download and re-conversion — even though the server had the complete document minutes ago. Agents that start with a small cap and retry bigger hammer the origin.
- "Stale" today means "whatever one earlier caller's `maxLength` happened to freeze." An expired entry cannot answer any request shape except the one stored.
- Converter improvements (this repo changed the Markdown pipeline three times in one day) can never be applied to already-cached pages.

## What Changes

- Two-tier fetch cache: a per-URL **document row** storing the raw HTML-family body (+ final URL, media type, fetched timestamp), and the existing per-`(url, maxLength)` **derived rows** storing converted text as today.
- Raw is stored on every successful HTML-family fetch. One size threshold only: `FETCH_MAX_BYTES` (a stored raw can never exceed it). Explicitly *no* separate raw-storage limit and *no* PDF raw bodies — the coupling of fetch appetite and raw retention is accepted; a human-driven purge tool (separate change `add-cache-admin-purge`) is the corrective.
- Derived-cache miss + document hit → re-derive from stored raw with no upstream request.
- Stale fallback upgrades: when upstream fails and an expired document exists, serve content re-derived from stored raw at the *requested* shape, labeled stale.
- Retention unchanged in this change: both tiers remain never-deleted, TTL still governs freshness only. (Relaxing that is deliberately deferred to `add-cache-admin-purge`.)
- No migration of pre-existing derived rows: they keep serving as raw-less entries until superseded; new fetches add raw alongside.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `webtools-mcp-server`:
  - `Shared result cache` — two-tier storage, raw retention rules, re-derivation paths (new + stale).
  - `MCP web fetch tool` — serving by re-derivation from stored raw for page requests.

## Impact

- `web-tools-server`: `src/cache.ts` (documents table), `src/tools.ts` (fetch path + re-derivation), `test/`, README cache section.
- SQLite file grows (raw + text per URL, never auto-deleted) — accepted, see design decision 2; `data/` volume sizing is the operator's lever until the purge tool lands.
- **Ordering prerequisite**: deltas are written against the `webtools-mcp-server` spec as merged from branch `web-search-and-content-upgrades` (PDF/media-type + size-metadata requirements). This change must be applied after that branch merges.
