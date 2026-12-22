# Spec Delta

## Purpose

Let an agent that knows a page has changed get a fresh copy immediately and cheaply (validators, 304s, re-derivation), instead of waiting out the cache TTL or bypassing the cache blindly.

## ADDED Requirements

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

## MODIFIED Requirements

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
