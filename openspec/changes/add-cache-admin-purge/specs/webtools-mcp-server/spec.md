# Spec Delta

## Purpose

Give the operator an explicit, manual lever over cache growth (raw bodies especially) while keeping the agent-observable promise intact: nothing is ever deleted automatically, and purged tiers regenerate without user-visible failure.

## ADDED Requirements

### Requirement: Administered cache purge
The server package SHALL provide an operator-run command-line tool, invoked manually, to report cache contents and delete cache entries by tier. Automatic or scheduled eviction MUST NOT exist. Purging raw document bodies MUST NOT affect the serving of already-stored derived content for those URLs. Purging derived content MUST leave later requests able to regenerate it (re-derived from stored raw without an upstream request where raw exists; otherwise re-fetched subject to normal bounds), possibly labeled as a miss. All destructive options MUST support a dry-run mode that reports what would be deleted and changes nothing.

#### Scenario: Dry run changes nothing
- **WHEN** the operator runs a purge command with the dry-run flag
- **THEN** the tool prints the rows and bytes that match, and a subsequent run without dry-run reports the same set as still present

#### Scenario: Purged raw keeps serving derived
- **WHEN** the operator purges raw bodies older than N days and a client requests one of those URLs at a previously requested maximum length
- **THEN** the server still serves the cached derived content with no upstream request

#### Scenario: Purged derived regenerates from raw
- **WHEN** the operator purges derived rows and a client re-requests one of those URLs at the same arguments
- **THEN** the server serves the content again without an upstream request, having re-derived it from the stored raw body

## MODIFIED Requirements

### Requirement: Shared result cache
The server SHALL cache search and fetch results keyed only by tool and normalized request arguments (never by client identity or headers), with a configurable TTL (default 7 days). When a fresh upstream call fails and an expired cache entry exists, the server SHALL serve the expired entry clearly labeled as stale. The cache MUST persist on disk across restarts, and entries MUST be retained with no automatic eviction; TTL governs freshness only, never deletion. Entries SHALL be removed only by explicit, operator-initiated use of the administered purge tool.

For readable-family documents (HTML/plain-text/XML/JSON types), the server SHALL additionally store the unmodified response body (raw) together with its final URL and media type, under the same retention rules as derived entries. Raw bodies SHALL only exist for documents that passed the fetch size limit (no separate storage limit applies), and MUST NOT be stored for PDFs or any other resource type. When a request matches a stored raw document but has no derived entry for its arguments (for example a previously unrequested maximum length), the server SHALL serve the result by converting the stored raw body without making an upstream request, store it as a new derived entry, and serve it without a stale label (the conversion is deterministic and does not depend on upstream state). When an upstream fetch fails and a derived entry for the requested arguments exists, the server SHALL serve that entry as stale, as before; when it does not exist but a raw document does, the server SHALL serve content derived from the raw body rather than an error.

#### Scenario: Second client hits cache
- **WHEN** client B requests the same URL via `web_fetch` shortly after client A's request completed
- **THEN** the server returns the cached content without making an upstream request

#### Scenario: Stale fallback on failure
- **WHEN** a fetch is requested, its cached entry has expired, and the upstream fetch fails
- **THEN** the server returns the expired cached content with an explicit stale label

#### Scenario: Cache survives restart
- **WHEN** the server restarts and a previously cached URL is requested within TTL
- **THEN** the server serves it from cache without an upstream request

#### Scenario: Expired entries are never deleted
- **WHEN** a cached entry is far past its TTL and the server continues operating
- **THEN** the entry remains stored and eligible to be served as stale

#### Scenario: New maximum length re-derives from stored raw
- **WHEN** a URL whose raw body is cached is requested with a maximum length never requested before
- **THEN** the server returns the converted content for that length without any upstream request

#### Scenario: Re-derivation while upstream is down
- **WHEN** the upstream fetch fails, no derived entry exists for the requested arguments, and a stored raw document does
- **THEN** the server returns content derived from the stored raw body rather than an error
