# Tasks

Prerequisites: `web-search-and-content-upgrades` merged and `cache-raw-html` applied (validators live on the `documents` tier; refresh depends on re-derivation existing).

## 1. Validators

- [x] 1.1 Store `etag`, `last_modified`, `cache_control_max_age` on `documents` rows (migration adds nullable columns; existing rows keep working). A stored `max-age` shorter than the configured TTL SHALL make the document stale earlier. Verify: unit tests for column round-trip and the max-age freshness override (shorter wins; longer never extends).

## 2. forceRefresh path

- [x] 2.1 Add `forceRefresh` (boolean, default false) to the `web_fetch` schema/description in `src/app.ts` and thread it through `WebTools.fetchPage`. With a stored document + validators: conditional GET (`If-None-Match` preferred, `If-Modified-Since` fallback). `304` -> bump `fetched_ts`/derived timestamps, serve stored content `cached: true, stale: false`. Verify: tests with a fake fetchImpl for both validator flavors; assert no body processing on 304 and that subsequent normal reads are fresh.
- [x] 2.2 `200` on revalidation -> replace raw document row and re-derive every existing derived entry for that URL from the new body (same conversion path; conversion failure on the new body falls back per-entry to plain-text extraction). Verify: seed 3 derived variants, force refresh returning changed content, then read all three variants back from cache showing the new content.
- [x] 2.3 Degradation: revalidation transport failure -> serve stored document `stale: true`; no stored validators (PDF/legacy) -> unconditional refetch of requested args replacing that derived entry; `forceRefresh: false` behavior byte-identical to today. Verify: tests for each branch; the pre-existing fetch test suite passes unchanged for default calls.

## 3. Docs & verification

- [x] 3.1 README: document `forceRefresh` semantics for agents (when to use it, costs, 304 fast path) and note ordinary reads never revalidate.
- [x] 3.2 `npm test`; live smoke: fetch a real page, `forceRefresh` immediately (expect 304 or cheap 200 via `/stats` + response flags), fetch a page, wait/alter nothing, request with `forceRefresh` twice and confirm no duplicate full downloads.

## Implementation notes

- `Cache-Control` is stored parsed (`observed_max_age_ms`), not raw; only
  `max-age` is honored (documented in code).
- Per-row freshness became a `fresh_ms` column on `cache` rows (null = default
  TTL); search rows never set it.
- 304-served responses count as `hit` in /stats (no bytes downloaded); the
  round trip itself still shows in `calls`. No artificial floor on short
  max-age values - origin hints are honored as given.
- The 200 sweep is best-effort (try/catch): a failed sweep leaves other
  shapes serving old content but never eats the successful refresh.
- Live verification (3.2): example.com ETag stored; forceRefresh -> 304 ->
  `cached: true, stale: false`; back-to-back forces produced exactly one full
  download (stats: 1 miss, 1 hit).
