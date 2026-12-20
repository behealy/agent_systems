# Tasks

Prerequisites: `web-search-and-content-upgrades` merged and `cache-raw-html` applied (this delta modifies its synced cache requirement text).

## 1. CLI

- [ ] 1.1 Add `src/cli-cache.ts` + `npm run cache` with subcommands `stats` (rows + bytes per tool and tier) and `purge raw` / `purge derived`; flags per the proposal (`--older-than`, `--larger-than`, `--limit`, `--all`, `--dry-run`); default DATA_DIR resolution identical to the server; `busy_timeout` so it works while the server runs; refuse to run against a missing DB with a clear message. Verify: unit tests against a temp DB fixture (seeded rows): dry-run deletes nothing and reports matching counts/bytes; each filter selects correctly; `--limit` bounds deletions.
- [ ] 1.2 Add tier-scoped delete helpers to `CacheStore`, used ONLY by the CLI (server code paths must not be able to call them; enforce by exporting a separate interface/module). Verify: test that server-side modules import no delete API; CLI tests cover the helpers.

## 2. Docs

- [ ] 2.1 README operations section: when to purge (disk growth), raw vs derived semantics (what breaks/what regenerates after each), dry-run-first guidance, the `sqlite3` inspect one-liner, and the explicit statement that no eviction ever runs automatically.

## 3. Verification

- [ ] 3.1 `npm test`; then end-to-end on a dev server: fetch two URLs (fresh + a second maxLength to seed raw), run `stats`, `purge derived --dry-run` then real, re-request both variants confirming no upstream calls (re-derived from raw per `/stats`), `purge raw` then request a new maxLength confirming a normal re-download. Confirm the server never crashed while the CLI ran concurrently.
