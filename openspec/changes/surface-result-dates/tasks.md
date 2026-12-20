# Tasks

## 1. Type and normalization

- [ ] 1.1 Add optional `publishedAt?: string` (ISO-8601) to `SearchResult` in `src/types.ts`, and add `normalizeDate(value: unknown): string | undefined` (accepts ISO strings and parseable dates, returns UTC ISO-8601, `undefined` on `NaN`/unparseable/empty) exported from `src/backends.ts`. Verify: unit tests in `test/backends.test.ts` covering ISO date, ISO datetime, `Tue, 01 Jul 2026` form, garbage string, empty string, non-string.

## 2. Backend mappers

- [ ] 2.1 In `searxngSearch`, map `publishedDate` through `normalizeDate`; in `tavilySearch`, map `published_date` the same way; omit the key entirely when absent (no `publishedAt: undefined` in serialized output). Verify: mapper tests with fixture payloads asserting present/absent `publishedAt` per case, and JSON output has no null/undefined key.

## 3. Verification

- [ ] 3.1 Run `npm test` and a live dev-server smoke (`web_search` on a news query) confirming at least some results carry `publishedAt` when SearXNG is enabled, and that cached entries written before the change still deserialize cleanly.
