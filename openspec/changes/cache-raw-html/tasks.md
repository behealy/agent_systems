# Tasks

Prerequisite: branch `web-search-and-content-upgrades` merged to `main` (deltas assume its synced spec).

## 1. Storage

- [x] 1.1 Add the `documents` table (`tool, url_key, raw, media_type, final_url, fetched_ts`, PK `(tool,url_key)`) to `CacheStore` with a typed get/set API; on a successful HTML-family fetch in `fetchPage`, write the raw body row (upsert on refresh). PDF and non-page fetches MUST NOT create document rows. Verify: unit tests - page fetch stores a raw row with final URL and media type; PDF fetch stores none; re-fetch upserts rather than duplicating.
- [x] 1.2 Confirm legacy compatibility: existing derived-only entries still serve unchanged (fresh hit, stale fallback with no document row). Verify: the entire pre-change test suite passes without edits to existing cache assertions.

## 2. Re-derivation paths

- [x] 2.1 Derived miss + document hit: convert stored raw through the same pipeline (`htmlToMarkdown` with `baseUrl = final_url`, `htmlToText` fallback), truncate to requested `maxLength`, upsert the derived row, serve `cached: false, servedBy: "derived"`; wrap in single-flight; record a distinct `/stats` counter that counts as upstream-saved. Verify: test asserting zero upstream calls (throwing `fetchImpl`) for a never-seen `maxLength` on a stored URL; concurrent new-shape requests convert once.
- [x] 2.2 Stale path upgrade: upstream failure + expired document + raw present -> re-derive at requested shape, `stale: true, cached: true`; expired + no raw (PDF/legacy) -> existing frozen-snapshot behavior. Verify: tests for both branches, including a shape never requested before.
- [x] 2.3 Conversion-throws-on-stored-raw falls back to plain-text extraction; if derivation of raw fails entirely, degrade to the old stale behavior instead of erroring. Verify: mocked-throw test.

## 3. Docs & verification

- [x] 3.1 README cache section: two-tier layout, single-threshold decision (raw size bounded only by `FETCH_MAX_BYTES`), PDFs excluded, still no automatic eviction (purge is a separate change), and a one-liner to inspect cache size via `sqlite3`.
- [x] 3.2 Run `npm test`; live smoke against the dev server: `web_fetch` a page at `maxLength 1000`, then the same URL at `5000`, and confirm via `/stats` exactly one upstream miss occurred and the second request was served without upstream traffic.

## Implementation notes

- `documents` is keyed by `doc_key` (the normalized URL) alone; a `tool` column
  would always hold `web_fetch`, so the artifact's `(tool, url_key)` PK was
  simplified at implementation time.
- Re-derived responses are served as `cached: true, servedBy: "cache"` (not a
  third `servedBy` value) and counted as `hits` in /stats - a re-derivation
  saved upstream exactly like a hit, and no new wire value was needed.
- Unseen shapes re-derive BEFORE any upstream attempt (spec-aligned), so the
  artifact's "upstream failure triggers re-derivation" case is unreachable for
  unseen shapes; seen-but-stale shapes keep serving the stored snapshot.
- Raw storage covers all readable-family types (html, xhtml, plain, xml, json),
  matching the spec delta; re-derivation uses the identical converter pipeline.
