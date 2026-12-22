# webtools-mcp-server Specification

## Purpose

A centralized MCP service on the home network that provides web search and web fetch tools with shared provider API keys, a cross-client result cache, backend fallback, and per-client usage accounting.

## Requirements

### Requirement: MCP web search tool
The server SHALL expose an MCP `web_search` tool that accepts a query and an optional maximum-results parameter and returns structured search results (title, URL, and snippet for each result). When a backend supplies a publication or page-age date for a result, the server SHALL include it as an optional `publishedAt` field normalized to an ISO-8601 date string; date values that cannot be parsed MUST be omitted rather than passed through. Results without a backend-supplied date SHALL have no `publishedAt` field.

Returned results MUST be hygienic: snippets MUST be plain text with collapsed whitespace and bounded in length (truncated with the truncation evident, not ellipsis-hidden), and results with a missing or non-HTTP(S) URL MUST be dropped. Results MUST be deduplicated by URL so the same page appears at most once per response.

#### Scenario: Search returns results
- **WHEN** a client calls `web_search` with a query
- **THEN** the server returns a list of results each containing title, URL, and snippet

#### Scenario: Backend date surfaced
- **WHEN** a SearXNG result carries `publishedDate` `2026-07-01`
- **THEN** the returned result for that page includes `publishedAt` with an ISO-8601 value for that date

#### Scenario: Unparseable date dropped
- **WHEN** a backend supplies a date-like field whose value cannot be parsed as a date
- **THEN** the returned result omits `publishedAt` and the result itself is still returned

#### Scenario: Oversized snippet is bounded
- **WHEN** a backend returns a result whose snippet is a multi-thousand-character page excerpt
- **THEN** the returned snippet is collapsed to plain text and truncated to the configured bound while the title and URL remain intact

#### Scenario: Duplicate and URL-less results removed
- **WHEN** a backend returns two results with the same destination URL and one result with no URL
- **THEN** the response contains that URL at most once and omits the URL-less result

#### Scenario: All backends fail
- **WHEN** every configured search backend fails for a query and no usable cached entry exists
- **THEN** the tool returns a structured error indicating search failure rather than an empty result list

### Requirement: MCP web fetch tool
The server SHALL expose an MCP `web_fetch` tool that retrieves the content of a web resource at a given URL and returns it as text (Markdown for HTML pages), truncated to a caller-requested maximum length. The tool SHALL accept an optional `forceRefresh` boolean (default `false`) that triggers agent-directed revalidation of the stored document as specified by the Agent-directed refresh requirement. Markdown conversion MUST preserve headings, lists, links, tables, and fenced code blocks, and MUST drop non-content elements. The server MUST bound every upstream fetch with a configurable wall-clock timeout and a configurable maximum response size enforced against the streamed body.

Resource handling SHALL be chosen by media type, taken from the response `Content-Type` or, when absent or `application/octet-stream`, inferred from the URL path extension:

- HTML/plain-text/XML/JSON types: processed as pages (JavaScript media types MUST be refused).
- `application/pdf`: the document SHALL be downloaded under the same bounds and its text layer extracted and returned as the response content, with the response labeling its `mediaType`. Extraction failure (corrupt, encrypted, or image-only PDF with no text layer) SHALL return a structured error naming the reason, never an empty success.
- Any other type: a structured error that names the detected media type and states that the type is not fetched by this tool, so the caller can route the URL to a more appropriate tool.

Every response SHALL include content-size metadata (`contentLength`, `estTokens`, and `totalLength` when truncated), including for PDF-served content, which is cached with the same TTL and stale-fallback semantics as pages. For HTML-family pages, any response that the shared cache can serve from a stored raw document (including conversions for newly requested maximum lengths) SHALL be served without an upstream request.

#### Scenario: HTML page fetched as markdown
- **WHEN** a client calls `web_fetch` with the URL of an HTML page
- **THEN** the server returns the page's content as Markdown with tables, links, and headings preserved

#### Scenario: Truncated response reports full size
- **WHEN** a client calls `web_fetch` with a maximum length smaller than the resource's extracted content
- **THEN** the response has `truncated: true`, `contentLength` equal to the returned length, and `totalLength` equal to the full extracted length

#### Scenario: Cache hit carries size metadata
- **WHEN** a `web_fetch` request is served from cache
- **THEN** the response includes `contentLength` and `estTokens` for the served content

#### Scenario: PDF URL returns extracted text
- **WHEN** a client calls `web_fetch` with a URL serving `application/pdf` that has a text layer
- **THEN** the server returns the PDF's extracted text, labeled with `mediaType: "application/pdf"`, subject to the same truncation and size metadata rules as pages

#### Scenario: PDF served with generic content type
- **WHEN** a URL ending `.pdf` responds with `application/octet-stream`
- **THEN** the server treats it as a PDF and extracts its text, or returns a structured extraction error

#### Scenario: Scanned or corrupt PDF fails clearly
- **WHEN** a PDF has no extractable text layer or cannot be parsed
- **THEN** the server returns a structured error stating that reason rather than a success with empty content

#### Scenario: Other binary types refused with type named
- **WHEN** a client calls `web_fetch` for a resource of type `image/png`
- **THEN** the structured error names `image/png` as the detected media type and states the tool does not fetch that type

#### Scenario: Oversized response is aborted
- **WHEN** a response (page or PDF) exceeds the configured maximum size while being streamed
- **THEN** the server aborts reading the body and returns a structured error indicating the resource is too large

### Requirement: Server-held provider keys with per-client override
The server SHALL hold default API keys for paid search backends and SHALL use a client-provided key when the client's connection includes a provider override header (e.g., `x-tavily-api-key`). The server MUST NOT return API key values in any tool result, error, or stats output, and MUST NOT include override header values in cache keys or logs.

#### Scenario: Default key used
- **WHEN** a client calls a search tool without an override header and the server holds a key for the selected backend
- **THEN** the server calls that backend with its default key

#### Scenario: Override key used
- **WHEN** a client's connection includes `x-tavily-api-key` and the Tavily backend is selected
- **THEN** the server calls Tavily with the client-provided key and attributes the usage to that client

### Requirement: Search backend fallback chain
The search tool SHALL try configured backends in the order Tavily, Brave, SearXNG, You.com, DuckDuckGo, moving to the next backend when the current one is unconfigured, errors, or is rate-limited, and SHALL succeed if any backend returns results. The You.com backend requires no API key and SHALL always be present in the chain; any You.com request failure (including quota exhaustion) SHALL be treated as backend unavailability and fall through to DuckDuckGo. A successful-but-empty You.com response SHALL be reported as empty (falling through like any other backend). When the Brave backend is used, the request SHALL disable server-side HTML text decorations, SHALL include the web, discussions, and FAQ facets, and SHALL merge facet results so that organic web results always precede facet results and no single facet can consume more than half of the requested maximum result count.

#### Scenario: Paid backend down falls back to free
- **WHEN** Tavily and Brave are unavailable for a query
- **THEN** the server answers the query from SearXNG, You.com, or DuckDuckGo without surfacing the earlier failures as an error

#### Scenario: Rate-limited backend is skipped
- **WHEN** a backend responds with a rate-limit error
- **THEN** the server tries the next backend in the chain for that request

#### Scenario: You.com quota exhausted falls to DuckDuckGo
- **WHEN** You.com responds 402 (free-tier quota exhausted) for a query
- **THEN** the server answers the query from DuckDuckGo without surfacing the You.com failure as an error

#### Scenario: You.com results normalized like other backends
- **WHEN** You.com returns web and news entries for a query
- **THEN** each result carries title, URL, and plain-text snippet, with web results ordered before news results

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

### Requirement: Single-flight on cache misses
The server SHALL coalesce concurrent identical uncached requests into one upstream call and deliver the same result to all waiters.

#### Scenario: Concurrent identical misses
- **WHEN** two clients request the same uncached URL at the same time
- **THEN** the server makes exactly one upstream fetch and both clients receive its result

### Requirement: Per-client usage accounting and stats endpoint
The server SHALL attribute each tool call to a client identifier supplied by the client and SHALL expose an HTTP `/stats` endpoint reporting per-client usage counts (tool calls, cache hit/miss) over a recent window. The stats output MUST NOT contain API keys.

#### Scenario: Usage tracked per client
- **WHEN** client `hailey` performs 10 search calls and client `pi-main` performs 2
- **THEN** `/stats` reports distinct counts for `hailey` and `pi-main`

#### Scenario: High usage is observable
- **WHEN** an operator checks `/stats` for a client suspected of heavy usage
- **THEN** the response shows that client's call volume and cache hit ratio sufficient to decide whether the client should obtain its own provider keys

### Requirement: LAN/tailnet transport without strong auth
The server SHALL serve MCP over streamable HTTP and SHALL accept connections from any client on the trusted network without requiring authentication; client identifiers are used for accounting only and MUST NOT be treated as authenticated identities.

#### Scenario: Any LAN client connects
- **WHEN** a previously unseen client on the network connects and calls `web_search`
- **THEN** the call succeeds using server default keys with usage attributed to the client's self-declared identifier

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

### Requirement: Agent-directed refresh
The server SHALL store, per cached document, the HTTP validators (`ETag`, `Last-Modified`) and `Cache-Control` from its fetch response; a stricter `Cache-Control: max-age` than the configured TTL SHALL shorten that document's freshness window, and validators SHALL never extend freshness. When `web_fetch` is called with `forceRefresh` and a stored document exists, the server SHALL revalidate with a conditional request instead of serving the stored copy; a `304 Not Modified` SHALL refresh stored timestamps and serve the stored content as fresh without a new body transfer, and a `200 OK` SHALL replace the stored raw document and re-derive all existing derived entries for that URL from the new body. If revalidation fails at the transport level, the server SHALL serve the stored document labeled stale. Requests without `forceRefresh` SHALL NOT perform revalidation; normal TTL-driven behavior is unchanged. For stored entries without validators (PDFs, raw-less legacy entries), `forceRefresh` SHALL perform an unconditional refetch of the requested arguments.

#### Scenario: Forced refresh gets a 304
- **WHEN** a client calls `web_fetch` with `forceRefresh: true` on a URL whose stored document is still current upstream
- **THEN** the server makes a conditional request, receives `304`, and serves the stored content marked fresh with no response body transferred

#### Scenario: Forced refresh observes an update
- **WHEN** a client calls `web_fetch` with `forceRefresh: true` and the upstream returns new content
- **THEN** the stored raw document is replaced and every derived entry for that URL serves content from the new body on subsequent requests

#### Scenario: Forced refresh during an outage serves stale
- **WHEN** `forceRefresh` is requested but the upstream is unreachable
- **THEN** the server serves the stored document labeled stale rather than returning an error

#### Scenario: Normal requests never revalidate
- **WHEN** a client calls `web_fetch` without `forceRefresh` on a fresh cached document
- **THEN** the server answers from cache with no upstream request regardless of validators
