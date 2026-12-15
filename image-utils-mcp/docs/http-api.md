# HTTP API

Every example below was executed against a running server on
`127.0.0.1:8321` with `SVG_MCP_SERVER_API_KEY=demo-key` (task 8.5).

## Start a server

```bash
SVG_MCP_SERVER_API_KEY=demo-key uv run python -m svg_http_server            # or: svg-http-server
SVG_MCP_CONFIG=server.toml uv run python -m svg_http_server                # config-file form
```

Non-loopback binds (`0.0.0.0`, LAN IPs) are **refused unless an API key is
set**. `SVG_MCP_SERVER_HOST=0.0.0.0` + key is the VPN/LAN deployment form.

## GET /health (no credentials)

```bash
curl -s http://127.0.0.1:8321/health
```

```json
{"status":"ok","uptime_s":2.8,
 "model_engine":{"backend":"local","kind":"vtracer","state":"unconfigured"},
 "trace_engine":{"kind":"vtracer","available":true}}
```

`state`: `unconfigured` | `lazy` | `loaded` | `remote`.

## Auth

All `/v1/*` endpoints require `Authorization: Bearer <key>`:

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8321/v1/tools   # -> 401
curl -s -H "Authorization: Bearer demo-key" http://127.0.0.1:8321/v1/tools
```

## GET /v1/tools

Returns the tool list with full JSON input schemas (`name`, `description`,
`inputSchema`).

## POST /v1/tools/{name}

Body = tool arguments as JSON (see the schema from `/v1/tools`). Success:

```bash
B64=$(base64 -i scripts/fixtures/circle.png | tr -d '\n')
curl -s -X POST http://127.0.0.1:8321/v1/tools/image_to_svg \
  -H "Authorization: Bearer demo-key" -H "Content-Type: application/json" \
  --data "{\"image_base64\": \"$B64\", \"mode\": \"trace\",
           \"color_mode\": \"color\", \"number_of_colors\": 4}"
```

```json
{"svg": "<svg ...>...</svg>", "contentType": "image/svg+xml"}
```

For a local server, `"image_path": "/abs/path.png"` may replace
`image_base64`.

## Errors

JSON `{"error": {"category": ..., "message": ...}}`; category → status:

| category              | status | example (executed)                                        |
|-----------------------|--------|-----------------------------------------------------------|
| input                 | 400    | `{"image_base64": "not-base64!!"}` → `image data is not valid base64` |
| input (unknown tool)  | 404    | `POST /v1/tools/nope` → `valid tools: ['image_to_svg']`   |
| backend-unavailable   | 503    | `mode:"model"` with no engine configured                  |
| timeout               | 504    | generation exceeded `engine.timeout_s`                    |
| invalid-output        | 502    | model returned no well-formed SVG                         |
| internal              | 500    | anything else                                             |

## Concurrency

- Model-mode requests share one single-flight queue per engine
  (`server.queue_depth`, default 4); saturation returns 503 with
  category `backend-unavailable` ("model queue is full").
- Trace-mode requests run on a dedicated pool and never wait behind
  model work.
