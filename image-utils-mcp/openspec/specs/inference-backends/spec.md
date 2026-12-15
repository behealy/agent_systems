# inference-backends Specification

## Purpose

Defines the pluggable backend layer that executes image-to-SVG work: the engine contract, the concrete engines (in-process MLX, in-process transformers+bitsandbytes, remote OpenAI-compatible, algorithmic tracer), how a deployment selects them by configuration, and how large model artifacts are obtained and cached.

## Requirements

### Requirement: Uniform engine interface

The system SHALL define a single engine abstraction through which all conversion work runs, so that higher layers (MCP, HTTP) are unaware of which engine serves a request, and SHALL support these engine kinds: `mlx`, `transformers_bnb`, `openai`, `vtracer`.

#### Scenario: Engine swap without consumer changes

- **WHEN** a deployment's configuration changes its model engine from `mlx` to `openai`
- **THEN** MCP and HTTP behavior is unchanged except for which engine answers and engine-specific options

#### Scenario: Unknown engine kind in config

- **WHEN** configuration names an engine kind the system does not implement
- **THEN** the process refuses to start with an error naming the invalid kind and listing valid kinds

### Requirement: In-process MLX engine

The system SHALL provide a model engine that runs `baidu/Unlimited-SVG` (or a configured quantized derivative) in-process via MLX on Apple Silicon, keeping weights resident after first load and serializing generations.

#### Scenario: First and subsequent requests

- **WHEN** the MLX engine serves its first request and then a second
- **THEN** weights load only once at startup or first use, and both requests complete against the resident model

#### Scenario: MLX engine on unsupported platform

- **WHEN** a deployment configures the MLX engine on a machine without Apple Silicon
- **THEN** the process fails to start with an explicit platform error rather than degrading silently

### Requirement: In-process CUDA engine with bitsandbytes

The system SHALL provide a model engine that loads `baidu/Unlimited-SVG` via Hugging Face transformers with bitsandbytes 4-bit quantization on CUDA, as the default CUDA deployment, and SHALL pin dependency versions compatible with the target GPU architecture.

#### Scenario: CUDA server startup

- **WHEN** the http-server starts on a CUDA machine with the `transformers_bnb` engine configured
- **THEN** the model loads once in 4-bit and subsequent requests generate without reloading

### Requirement: OpenAI-compatible remote engine

The system SHALL provide a model engine that calls any OpenAI-compatible chat-completions endpoint (e.g., llama.cpp `llama-server`, vLLM, MLX servers, or this project's own http-server acting as a backend), configured by base URL, model name, optional API key, and a passthrough map for host-specific flags, including support for `mmproj`-based vision models.

#### Scenario: Laptop reaches remote GPU box

- **WHEN** a local MCP server is configured with the `openai` engine pointing at a remote endpoint
- **THEN** model-mode requests are served from the remote endpoint with identical request/response behavior to in-process engines

#### Scenario: Remote endpoint unreachable

- **WHEN** the configured endpoint refuses connection or times out at the connection level
- **THEN** the request fails with a `backend-unavailable` error identifying the endpoint URL

### Requirement: vtracer engine for tracing

The system SHALL provide the trace-mode engine backed by an algorithmic tracer (vtracer) available on all platforms with no GPU or model artifact requirement.

#### Scenario: Tracing availability

- **WHEN** any deployment starts with default configuration
- **THEN** trace mode is available immediately even if no model engine is configured

### Requirement: Model artifact acquisition and cache

The system SHALL download required model artifacts (MLX quantized weights, GGUF with its vision projector file, or HF safetensors) on demand into a local cache directory, keyed by artifact identity, and SHALL reuse cached artifacts on subsequent runs; downloads SHALL report progress and resume or re-fetch on corruption.

#### Scenario: Cold cache

- **WHEN** a model-mode request or startup preload requires an artifact not in cache
- **THEN** the artifact is downloaded once with visible progress and subsequent runs use the cache

#### Scenario: Quantization choice

- **WHEN** configuration selects a specific quantization (e.g., MLX 8-bit vs 4-bit, GGUF Q5_K_M vs Q4_K_M)
- **THEN** the corresponding artifact variant is fetched and used, with a documented default per engine

### Requirement: Single-flight model execution

Each model engine SHALL process at most one generation at a time; concurrent requests SHALL wait in order (bounded by their own timeouts) rather than run in parallel.

#### Scenario: Two simultaneous requests

- **WHEN** two model-mode requests arrive concurrently at one engine
- **THEN** they execute sequentially and both eventually complete without corrupting each other's output
