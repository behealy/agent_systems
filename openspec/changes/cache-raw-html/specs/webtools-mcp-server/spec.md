# Spec Delta

## Purpose

Store the raw body of fetched HTML-family pages so cached URLs answer any request shape (new maximum lengths, stale re-derivation) without touching the origin, instead of caching only one frozen, truncated rendering per caller's parameters.

## MODIFIED Requirements

### Requirement: Shared result cache
The server SHALL cache search and fetch results keyed only by tool and normalized request arguments (never by client identity or headers), with a configurable TTL (default 7 days). When a fresh upstream call fails and an expired cache entry exists, the server SHALL serve the expired entry clearly labeled as stale. The cache MUST persist on disk across restarts, and entries MUST be retained indefinitely (no eviction); TTL governs freshness only, never deletion.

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

### Requirement: MCP web fetch tool
The server SHALL expose an MCP `web_fetch` tool that retrieves the content of a web resource at a given URL and returns it as text (Markdown for HTML pages), truncated to a caller-requested maximum length. Markdown conversion MUST preserve headings, lists, links, tables, and fenced code blocks, and MUST drop non-content elements. The server MUST bound every upstream fetch with a configurable wall-clock timeout and a configurable maximum response size enforced against the streamed body.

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
