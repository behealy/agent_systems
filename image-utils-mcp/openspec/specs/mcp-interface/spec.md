# mcp-interface Specification

## Purpose

Defines the MCP server surface through which agents discover and invoke SVG tools over stdio, including how a single MCP deployment is configured to serve inference either on the local machine or from a remote service.

## Requirements

### Requirement: MCP tool discovery

The MCP server SHALL expose the SVG toolset via standard MCP tool discovery, listing `image_to_svg` with a schema describing the image input (path or base64), `mode` (`model` | `trace`), and mode-specific options, and SHALL include concise usage guidance in tool descriptions.

#### Scenario: Agent lists tools

- **WHEN** an MCP client connects to the server and requests tool lists
- **THEN** `image_to_svg` appears with an input schema sufficient to call it without external documentation

### Requirement: MCP tool invocation mirrors core behavior

Tool calls SHALL map directly onto the core `image_to_svg` operation and return its SVG result as tool content; core errors SHALL surface as MCP tool errors carrying the same error category and message.

#### Scenario: Successful call

- **WHEN** a client calls `image_to_svg` with a valid image and `mode: "trace"`
- **THEN** the tool result contains the SVG document text

#### Scenario: Failure surfaced to agent

- **WHEN** a called tool fails (bad input, backend down, timeout)
- **THEN** the MCP result is an error whose text identifies the category and cause

### Requirement: Local versus remote backend selection

The MCP server SHALL be configured with exactly one model backend: `local` (in-process engine on this machine's hardware) or `remote` (a network endpoint). A remote endpoint SHALL be addressable as either this project's own HTTP service or any OpenAI-compatible server, the own-service form being preferred so that conversion policy lives server-side; trace mode SHALL remain available in both settings and when no model backend is configured.

#### Scenario: Local backend on capable hardware

- **WHEN** the server is configured `backend: local` with a platform-appropriate engine
- **THEN** model-mode calls execute on this machine without network access

#### Scenario: Remote backend pointed at this project's HTTP service

- **WHEN** the server is configured `backend: remote` with the URL of a same-repo http-server instance (and its API key)
- **THEN** model-mode calls are served by that endpoint with preprocessing and output validation applied server-side, and no model weights are loaded locally

#### Scenario: Remote backend pointed at a bare model server

- **WHEN** the server is configured `backend: remote` with the URL of an OpenAI-compatible endpoint (e.g., llama-server or vLLM)
- **THEN** model-mode calls are served through the OpenAI-compatible engine path and no model weights are loaded locally

### Requirement: Fail-fast on invalid remote configuration

When configured for a remote backend, the server SHALL validate at startup (or on first tool call, at the latest) that the endpoint URL is present and well-formed and any required credentials are set, and SHALL report a specific actionable error rather than attempting degraded operation.

#### Scenario: Remote endpoint missing

- **WHEN** the server is configured `backend: remote` with no URL
- **THEN** it reports an actionable configuration error naming the missing setting

### Requirement: Stdio transport readiness

The MCP server SHALL operate over stdio without writing non-MCP output to stdout (logs go to stderr or a file) and SHALL start without interactive prompts so agents can launch it as `image-utils-mcp` (or equivalent one-shot command).

#### Scenario: Launch under an agent

- **WHEN** an agent spawns the server binary and performs the MCP handshake
- **THEN** stdout carries only protocol messages and initialization succeeds
