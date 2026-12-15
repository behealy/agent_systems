# http-interface Specification

## Purpose

Defines the networked REST service that exposes the shared core to clients that are not MCP agents (curl, web apps, other MCP deployments), including payload formats, authentication by static API key, and single-queue execution behavior.

## Requirements

### Requirement: Tool invocation over REST

The HTTP server SHALL expose versioned REST endpoints that list available tools with their parameter schemas and invoke a named tool, with JSON request/response bodies; `image_to_svg` SHALL accept the image as base64 (or a server-readable file path when running locally) and return the SVG document text plus its content type.

#### Scenario: Invoke via curl

- **WHEN** a client POSTs a base64 image and `mode: "trace"` to the `image_to_svg` invoke endpoint with valid credentials
- **THEN** the response is 200 with a JSON body containing the complete SVG document

#### Scenario: Unknown tool name

- **WHEN** a client invokes a tool name that is not registered
- **THEN** the response is 404 with a structured error listing valid tool names

### Requirement: Structured HTTP errors

Error responses SHALL use appropriate HTTP status codes (4xx for client errors such as undecodable input, invalid options, or bad credentials; 5xx for backend failures) and a JSON error body carrying the same machine-readable category and human-readable message the core produces.

#### Scenario: Undecodable image

- **WHEN** a request body carries bytes that do not decode as a supported image
- **THEN** the response is 4xx with error category `input`

#### Scenario: Backend generation fails

- **WHEN** the model backend returns no valid SVG
- **THEN** the response is 5xx with error category `invalid-output` or `backend-unavailable`

### Requirement: Static API key authentication

The HTTP server SHALL require a static API key on every non-health endpoint, supplied via the `Authorization: Bearer` header, configured through environment or config file; requests with a missing or wrong key SHALL receive 401. When no key is configured, the server SHALL bind only to loopback by default and log a warning, and SHALL refuse to bind to a non-loopback address without a key configured.

#### Scenario: Valid key

- **WHEN** a request includes the configured key
- **THEN** the request is processed normally

#### Scenario: Missing key

- **WHEN** a request omits the Authorization header
- **THEN** the response is 401 and no conversion work is performed

#### Scenario: Insecure bind without a key

- **WHEN** the server is asked to listen on a non-loopback address with no API key configured
- **THEN** startup fails with an explicit error explaining how to set a key

### Requirement: Health endpoint without credentials

The server SHALL expose an unauthenticated health endpoint reporting service liveness and whether a model engine is loaded/available and a trace engine is available.

#### Scenario: Readiness check

- **WHEN** a client GETs the health endpoint with no credentials
- **THEN** the response is 200 with engine status summary

### Requirement: Serialized model execution with queued responses

The HTTP server SHALL route model-mode requests to the single-flight engine queue; trace-mode requests SHALL not wait behind model work. Queue saturation beyond a configurable depth SHALL return 503.

#### Scenario: Concurrent model requests

- **WHEN** two model-mode requests arrive simultaneously
- **THEN** both complete (second one later) rather than failing, and neither output is corrupted

#### Scenario: Trace unaffected by model load

- **WHEN** a model-mode generation is in flight and a trace-mode request arrives
- **THEN** the trace-mode request completes without waiting for the model
