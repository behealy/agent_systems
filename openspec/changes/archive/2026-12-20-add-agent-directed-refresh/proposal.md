# Proposal

## Why

Cache freshness is wall-clock only: a page that changes one minute after being cached is invisible to agents for up to the full TTL, and the response's `ETag`/`Last-Modified` validators — which would make "is it still current?" a free `304` — are read by nothing. Agents that *know* a page changed (they were told, they saw an edit) currently cannot act on that knowledge; the only cache-buster today is changing `maxLength`, which is an accident, not a feature.

## What Changes

- Persist HTTP validators with each stored document: `ETag`, `Last-Modified`, and `Cache-Control` (used only to shorten freshness when stricter than the configured TTL, never to extend it).
- `web_fetch` gains an optional `forceRefresh: boolean` (default `false`). When true, the server bypasses the fresh-cache read and revalidates the stored document with a conditional request (`If-None-Match` / `If-Modified-Since`):
  - `304 Not Modified` → timestamps refreshed, stored content served as fresh (`cached: true`, no new upstream body).
  - `200 OK` → raw document replaced, and **all existing derived variants for that URL re-derived from the new raw** so no caller keeps seeing a stale shape of an updated page.
  - Upstream failure → serve the stored document labeled stale (never fail a request that cache can answer).
- Ordinary (non-`forceRefresh`) hits keep doing zero revalidation — TTL discipline remains the default; this feature is agent-directed, not blanket revalidation.
- PDFs and legacy raw-less entries: `forceRefresh` degrades to an unconditional refetch of the requested shape (no conditional request possible without stored validators), replacing the derived entry.

## Capabilities

### New Capabilities

(None — behavior extends the existing `webtools-mcp-server` fetch/cache requirements.)

### Modified Capabilities

- `webtools-mcp-server`: ADDED requirement `Agent-directed refresh`; MODIFIED `MCP web fetch tool` (new input parameter and validator-aware behavior).

## Impact

- `web-tools-server`: `src/cache.ts` (validator columns on `documents`), `src/tools.ts` (`fetchPage` revalidation path), `src/app.ts` (tool schema + description), tests, README.
- Abuse surface: trusted-LAN agents only (existing transport assumption); each `forceRefresh` costs at most one conditional request per URL, and 304s make it cheaper than the normal refetch it replaces.
- **Ordering prerequisite**: apply after `cache-raw-html` (needs the `documents` tier; re-deriving all variants on refresh is its core payoff).
