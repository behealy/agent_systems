# web-tool-delegation Specification

## Purpose

Lets pi-based agents route their built-in web search and web fetch tools through the central webtools MCP server when configured, while preserving local operation when the server is not available.

## Requirements

### Requirement: Configuration-gated delegation
The web tools SHALL delegate to the webtools MCP server only when delegation is explicitly enabled in the agent's configuration (server URL, optional per-connection provider key headers, and client identifier). With delegation disabled or unconfigured, the tools SHALL behave exactly as they do today using local backends and local cache.

#### Scenario: Delegation enabled
- **WHEN** an agent's configuration specifies a webtools MCP server URL and delegation is enabled
- **THEN** its `web_search` and `web_fetch` calls are served by the remote server

#### Scenario: Delegation not configured
- **WHEN** an agent has no webtools server configured
- **THEN** its web tools use local backends and local caching with unchanged behavior

### Requirement: Fallback to local operation
When delegation is enabled but the webtools server is unreachable or returns a transport-level failure, the tool SHALL fall back to the agent's local backends and local cache rather than failing the call, and SHALL indicate in the result which path served it.

#### Scenario: Server down during call
- **WHEN** a delegated `web_search` call cannot reach the webtools server
- **THEN** the tool executes the search with local backends and returns results normally available to the agent

### Requirement: Result-shape compatibility
Results returned through delegation SHALL match the shape the agent's built-in web tools already produce (search: titles, URLs, snippets; fetch: page text with length capping), so existing agent-side behaviors such as serving stale cached content on failure continue to work unchanged.

#### Scenario: Delegated results consumed unchanged
- **WHEN** a delegated search result is returned to the agent
- **THEN** it is structurally identical to a locally produced result and requires no agent-side special casing

### Requirement: Keys supplied per connection, hidden from the model
Any provider API key overrides SHALL be sent as connection-level headers configured outside the model's context, and MUST NOT appear in tool arguments, prompts, or tool results.

#### Scenario: Override key configured
- **WHEN** an agent configures an `x-tavily-api-key` header for its webtools connection
- **THEN** the key is transmitted with the connection but never appears in any model-visible tool schema, argument, or result
