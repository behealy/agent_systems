# Spec Delta

## Purpose

Hardens `web_fetch` against slow/oversized upstreams and upgrades both fetch and search output quality: Markdown-preserving page extraction, a strict content-type guard, and bounded, deduplicated search results.

## MODIFIED Requirements

### Requirement: MCP web fetch tool
The server SHALL expose an MCP `web_fetch` tool that retrieves the content of a web page at a given URL and returns it as Markdown, truncated to a caller-requested maximum length. Markdown conversion MUST preserve headings, lists, links (`[text](url)` with relative URLs resolved against the page URL), tables, and fenced code blocks, and MUST drop non-content elements (navigation, footer, header, aside, scripts, styles, iframes, SVG, hidden elements, and tracking/badge images).

The server MUST bound every upstream fetch with a configurable wall-clock timeout and a configurable maximum response size, enforced against the streamed body (not only the advertised `Content-Length`). Only responses whose exact media type (after parameter stripping) is an HTML, plain-text, XML, or JSON type SHALL be processed; JavaScript media types MUST be refused even though they are text-like.

#### Scenario: Fetch returns page markdown
- **WHEN** a client calls `web_fetch` with the URL of an HTML page
- **THEN** the server returns the page's content as Markdown with tables, links, and headings preserved and navigation/footer/script content removed

#### Scenario: Slow upstream is aborted
- **WHEN** an upstream server accepts the request but does not finish responding within the configured fetch timeout
- **THEN** the server aborts the request and returns a structured fetch failure (falling back to stale cache if one exists) rather than blocking indefinitely

#### Scenario: Oversized response is aborted
- **WHEN** an upstream response exceeds the configured maximum size while being streamed
- **THEN** the server aborts reading the body and returns a structured error indicating the page is too large

#### Scenario: Fetch of non-text resource
- **WHEN** a client calls `web_fetch` for a resource whose media type is not an HTML/text/XML/JSON type (for example an image or a PDF)
- **THEN** the server returns a structured error indicating the resource type is unsupported

#### Scenario: Script content type refused
- **WHEN** a URL responds with a JavaScript media type such as `text/javascript`
- **THEN** the server refuses the response with a structured error rather than returning script source

### Requirement: MCP web search tool
The server SHALL expose an MCP `web_search` tool that accepts a query and an optional maximum-results parameter and returns structured search results (title, URL, and snippet for each result). Returned results MUST be hygienic: snippets MUST be plain text with collapsed whitespace and bounded in length (truncated with the truncation evident, not ellipsis-hidden), and results with a missing or non-HTTP(S) URL MUST be dropped. Results MUST be deduplicated by URL so the same page appears at most once per response.

#### Scenario: Search returns results
- **WHEN** a client calls `web_search` with a query
- **THEN** the server returns a list of results each containing title, URL, and snippet

#### Scenario: Oversized snippet is bounded
- **WHEN** a backend returns a result whose snippet is a multi-thousand-character page excerpt
- **THEN** the returned snippet is collapsed to plain text and truncated to the configured bound while the title and URL remain intact

#### Scenario: Duplicate and URL-less results removed
- **WHEN** a backend returns two results with the same destination URL and one result with no URL
- **THEN** the response contains that URL at most once and omits the URL-less result

#### Scenario: All backends fail
- **WHEN** every configured search backend fails for a query and no usable cached entry exists
- **THEN** the tool returns a structured error indicating search failure rather than an empty result list
