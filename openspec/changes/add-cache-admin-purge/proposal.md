# Proposal

## Why

`cache-raw-html` makes retention expensive: raw bodies + derived text, never deleted. The project's control model is "no automatic eviction — a human decides when and how much." Today that human has no lever except hand-run SQL against a live SQLite file. This change ships the lever: an operator-run CLI for inspecting and purging cache tiers, with dry-run by default and the never-delete promise restated precisely (never *automatic*; manual admin deletion permitted).

## What Changes

- New in-repo CLI (`web-tools-server`: `npm run cache -- <command>`), runs against a stopped or running server (WAL + busy timeout), never scheduled, never automatic:
  - `stats` — row counts and byte totals per tier/tool (the "what do I own" view).
  - `purge raw [--older-than Nd] [--larger-than Nb] [--limit N] [--dry-run]` — delete raw document bodies only; derived text is untouched and keeps serving.
  - `purge derived [--all | --older-than Nd] [--dry-run]` — delete derived rows; they regenerate from stored raw on next request (or re-fetch where no raw exists), so this doubles as the "re-convert with today's converter" lever.
- Spec restatement: the cache requirement's retention clause becomes "no automatic eviction; entries are removed only by explicit admin purge", and a new `Administered cache purge` requirement defines the guarantees (dry-run mutates nothing; purging raw never affects serving of existing derived rows; purging derived never loses the ability to serve).

## Capabilities

### New Capabilities

(None — operator tooling for the existing `webtools-mcp-server` capability.)

### Modified Capabilities

- `webtools-mcp-server`: `Shared result cache` (retention wording now distinguishes automatic vs admin-initiated deletion) and ADDED requirement `Administered cache purge`.

## Impact

- New `src/cli-cache.ts` (+ npm script), `src/cache.ts` gains delete helpers used only by the CLI; server runtime paths unchanged — no new HTTP surface, the LAN-facing app keeps no admin endpoints.
- **Ordering prerequisite**: apply after `cache-raw-html` (its two-tier wording is the base this delta modifies) and after `web-search-and-content-upgrades` merged.
