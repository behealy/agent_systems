# image-to-svg Specification

## Purpose

Defines the behavior of the `image_to_svg` utility: converting a raster image into a vector SVG document, either by generative model inference or by algorithmic tracing, with deterministic output guarantees regardless of which backend served the request.

## Requirements

### Requirement: image_to_svg tool interface

The system SHALL expose an `image_to_svg` operation that accepts a raster image (PNG, JPEG, WebP, GIF, BMP, or TIFF) provided as a file path or as base64-encoded bytes, a conversion `mode` (`model` or `trace`), mode-specific options, and SHALL return a complete SVG document as text.

#### Scenario: Convert via model mode

- **WHEN** `image_to_svg` is called with a valid image and `mode: "model"`
- **THEN** the system returns a string containing one `<svg>...</svg>` document representing the model's vectorized rendering of the input

#### Scenario: Convert via trace mode

- **WHEN** `image_to_svg` is called with a valid image and `mode: "trace"`
- **THEN** the system returns a string containing one `<svg>...</svg>` document produced by algorithmic tracing, without invoking any model backend

#### Scenario: Invalid input image

- **WHEN** `image_to_svg` is called with bytes that are not a decodable supported image
- **THEN** the system returns a clear error identifying the input as undecodable and performs no conversion

### Requirement: Model-mode preprocessing

In model mode the system SHALL normalize the input before inference: apply EXIF orientation, composite transparent pixels onto white, and pad (preserving aspect ratio, bicubic) the image onto a gray 2048x2048 canvas as a single view without tiling.

#### Scenario: Transparent PNG input

- **WHEN** a model-mode request supplies an image with an alpha channel
- **THEN** transparent regions are composited onto white before inference and the result does not contain blackened regions caused by alpha

#### Scenario: Non-square input

- **WHEN** a model-mode request supplies an image whose width and height differ
- **THEN** the long edge is scaled to 2048 with aspect ratio preserved and the image is centered on the gray canvas

### Requirement: Model-mode generation parameters

In model mode the system SHALL use the prompt `<image> SVG:`, decode greedily by default with a maximum of at least 30000 new tokens, and SHALL accept a temperature option with documented presets (0-0.3 for diagrams/CAD/charts, 0.5-0.8 for photos).

#### Scenario: Default deterministic run

- **WHEN** a model-mode request omits temperature
- **THEN** decoding is greedy (temperature 0) and output is deterministic for the same backend and weights

#### Scenario: Photo-oriented run

- **WHEN** a model-mode request sets temperature within 0.5-0.8
- **THEN** sampling is enabled at that temperature for the generation

### Requirement: Model-mode output validation

The system SHALL extract the `<svg>...</svg>` region from generated text and validate it parses as XML before returning it; if no complete, well-formed SVG is present the request SHALL fail with an error indicating incomplete or invalid generation, optionally including the raw output for diagnosis.

#### Scenario: Model emits prose around the SVG

- **WHEN** generated text contains a complete `<svg>...</svg>` block surrounded by other text
- **THEN** only the SVG document is returned

#### Scenario: Generation truncated mid-SVG

- **WHEN** generated text ends without closing the `<svg>` element
- **THEN** the request fails with an incomplete-generation error rather than returning malformed SVG

### Requirement: Trace-mode options

In trace mode the system SHALL default to automatic selection between black-and-white (binary) and color tracing, and SHALL accept options for color mode, maximum color count, speckle filtering, and path simplification/tolerance.

#### Scenario: Logo traced in binary mode

- **WHEN** a trace-mode request specifies binary color mode for a two-tone logo
- **THEN** the returned SVG contains traced paths with at most foreground and background fills

#### Scenario: Color trace with color limit

- **WHEN** a trace-mode request specifies color mode with a color limit of N
- **THEN** the returned SVG uses no more than N distinct fill colors and honors the requested speckle/simplification settings

### Requirement: Trace mode works without model backends

Trace mode SHALL function on any deployment regardless of GPU availability, downloaded model artifacts, or remote backend configuration.

#### Scenario: Minimal deployment

- **WHEN** `image_to_svg` is called in trace mode on a system with no model weights downloaded and no remote configured
- **THEN** the conversion succeeds

### Requirement: Conversion errors and timeouts

Every conversion failure SHALL produce a structured error with a machine-readable category (input, backend-unavailable, timeout, invalid-output, internal) and a human-readable message; slow model-mode requests SHALL be bounded by a configurable timeout that defaults to a value suitable for 10000+ token generations on consumer hardware.

#### Scenario: Backend not ready

- **WHEN** a model-mode request arrives while no engine is configured or reachable
- **THEN** the request fails fast with a `backend-unavailable` error naming the configured engine

#### Scenario: Generation exceeds timeout

- **WHEN** a model-mode generation exceeds the configured timeout
- **THEN** the request fails with a `timeout` error and the backend returns to an idle state for subsequent requests
