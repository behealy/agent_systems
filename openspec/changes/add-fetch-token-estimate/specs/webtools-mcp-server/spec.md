# Spec Delta

## Purpose

Give `web_fetch` callers size information about returned content so they can make informed re-fetch decisions.

## MODIFIED Requirements

### Requirement: MCP web fetch tool
The server SHALL expose an MCP `web_fetch` tool that retrieves the content of a web page at a given URL and returns it as Markdown, truncated to a caller-requested maximum length. Markdown conversion MUST preserve headings, lists, links (relative URLs resolved against the page URL), tables, and fenced code blocks, and MUST drop non-content elements. The server MUST bound every upstream fetch with a configurable wall-clock timeout and a configurable maximum response size enforced against the streamed body, and SHALL only process HTML/plain-text/XML/JSON media types, refusing JavaScript media types.

Every `web_fetch` response SHALL include content-size metadata: `contentLength` (characters returned), `estTokens` (a clearly-labeled rough token estimate of the returned content), and - when content was truncated - `totalLength` (characters available before truncation) so the caller can choose an adequate maximum length on a retry. Responses served from cache entries written before this capability existed SHALL still include `contentLength` and `estTokens` computed at serve time.

#### Scenario: Fetch returns page markdown
- **WHEN** a client calls `web_fetch` with the URL of an HTML page
- **THEN** the server returns the page's content as Markdown with tables, links, and headings preserved and navigation/footer/script content removed

#### Scenario: Truncated response reports full size
- **WHEN** a client calls `web_fetch` with a maximum length smaller than the page's extracted content
- **THEN** the response has `truncated: true`, `contentLength` equal to the returned length, and `totalLength` equal to the full extracted length

#### Scenario: Cache hit carries size metadata
- **WHEN** a `web_fetch` request is served from cache
- **THEN** the response includes `contentLength` and `estTokens` for the served content

#### Scenario: Slow upstream is aborted
- **WHEN** an upstream server accepts the request but does not finish responding within the configured fetch timeout
- **THEN** the server aborts the request and returns a structured fetch failure (falling back to stale cache if one exists) rather than blocking indefinitely

#### Scenario: Fetch of non-text resource
- **WHEN** a client calls `web_fetch` for a resource whose media type is not an HTML/text/XML/JSON type (for example an image or a PDF)
- **THEN** the server returns a structured error indicating the resource type is unsupported
