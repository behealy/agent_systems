# Adding a new engine

Engines execute conversion work behind two narrow protocols defined in
`svg_core/engines.py`. Adapters (MCP server, HTTP server) and the core
`image_to_svg` pipeline never import engine code directly.

## Protocols

```python
class ModelEngine(Protocol):        # generative conversion
    kind: str
    def generate(self, image: PIL.Image, params: GenerationParams) -> str: ...
    # returns RAW model text; core extracts <svg>...</svg> and validates it

class TraceEngine(Protocol):        # algorithmic vectorization
    kind: str
    def trace(self, image: PIL.Image, options: dict) -> str: ...
    # returns an SVG document string
```

- `image` arrives **already preprocessed** by core (EXIF-oriented, alpha
  flattened onto white, padded to a gray 2048x2048 single view) for model
  engines — do the preprocessing yourself only if you re-verify it (see
  design D3: remote hosts may re-apply it defensively).
- Raise `svg_core.errors.ConversionError` with a category
  (`backend-unavailable`, `timeout`, `invalid-output`, ...) for expected
  failures; anything else surfaces as `internal`.

## Registration

1. Add the kind name to `ENGINE_KINDS` in `svg_core/config.py` (this also
   makes config validation and error messages list it).
2. Create `svg_core/engines_<kind>.py`, implement the protocol, and call
   `register_engine("<kind>", factory)` at module import. The factory takes
   the full `Config` (engine options live under `config.engine`).
3. Import the module from the registry bootstrap (`svg_core.tools` imports
   `engines_vtracer`; heavy engines are imported lazily inside
   `create_engine` paths or installed as extras so a missing
   `mlx`/`torch` wheel doesn't break trace-only deployments).
4. If the engine needs a downloadable artifact, add a catalog entry in
   `svg_core/artifacts.py` and consult it at load time (design D7).

## Conventions

- A model engine loads weights once (startup preload or first use) and
  keeps them resident; the core single-flight worker guarantees it is
  never called concurrently.
- Honor `params.timeout_s`; raise `ConversionError("timeout", ...)`.
- `params.extra` carries config `engine.extra` verbatim (host-specific
  flags such as `no_mmproj_offload` live there).
- Tests: every engine ships protocol tests plus one real-conversion test
  gated on hardware availability (see `tests/test_vtracer_engine.py` for
  the CPU-only pattern).
