# Tasks

Prerequisites: `web-search-and-content-upgrades` merged and `cache-raw-html` applied (validators live on the `documents` tier; refresh depends on re-derivation existing).

## 1. Validators

- [ ] 1.1 Store `etag`, `last_modified`, `cache_control_max_age` on `documents` rows (migration adds nullable columns; existing rows keep working). A stored `max-age` shorter than the configured TTL SHALL make the document stale earlier. Verify: unit tests for column round-trip and the max-age freshness override (shorter wins; longer never extends).

## 2. forceRefresh path

- [ ] 2.1 Add `forceRefresh` (boolean, default false) to the `web_fetch` schema/description in `src/app.ts` and thread it through `WebTools.fetchPage`. With a stored document + validators: conditional GET (`If-None-Match` preferred, `If-Modified-Since` fallback). `304` -> bump `fetched_ts`/derived timestamps, serve stored content `cached: true, stale: false`. Verify: tests with a fake fetchImpl for both validator flavors; assert no body processing on 304 and that subsequent normal reads are fresh.
- [ ] 2.2 `200` on revalidation -> replace raw document row and re-derive every existing derived entry for that URL from the new body (same conversion path; conversion failure on the new body falls back per-entry to plain-text extraction). Verify: seed 3 derived variants, force refresh returning changed content, then read all three variants back from cache showing the new content.
- [ ] 2.3 Degradation: revalidation transport failure -> serve stored document `stale: true`; no stored validators (PDF/legacy) -> unconditional refetch of requested args replacing that derived entry; `forceRefresh: false` behavior byte-identical to today. Verify: tests for each branch; the pre-existing fetch test suite passes unchanged for default calls.

## 3. Docs & verification

- [ ] 3.1 README: document `forceRefresh` semantics for agents (when to use it, costs, 304 fast path) and note ordinary reads never revalidate.
- [ ] 3.2 `npm test`; live smoke: fetch a real page, `forceRefresh` immediately (expect 304 or cheap 200 via `/stats` + response flags), fetch a page, wait/alter nothing, request with `forceRefresh` twice and confirm no duplicate full downloads.
