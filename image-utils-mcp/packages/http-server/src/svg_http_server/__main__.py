"""REST service exposing the svg-core toolset (http-interface spec).

Endpoints (versioned):
    GET  /health                  unauthenticated liveness + engine status
    GET  /v1/tools                list tools with input schemas
    POST /v1/tools/{name}         invoke a tool (Authorization: Bearer key)

Concurrency: model-mode calls run on the core's single-flight engine;
trace-mode calls run on a small thread pool and never wait behind model
work. Queue depth is bounded by config (server.queue_depth) -> 503.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from svg_core.config import Config, load_config
from svg_core.errors import ConversionError
from svg_core.tools import ToolRegistry

logger = logging.getLogger("svg_http_server")

STATUS_FOR_CATEGORY = {
    "input": 400,
    "backend-unavailable": 503,
    "timeout": 504,
    "invalid-output": 502,
    "internal": 500,
}


class QueueFull(Exception):
    pass


class Scheduler:
    """Route model-mode work to one slot; trace-mode to a pool."""

    def __init__(self, queue_depth: int):
        self._model_sem = asyncio.Semaphore(1)
        self._model_slots = asyncio.Semaphore(max(1, queue_depth))
        self._model_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="svg-model")
        self._trace_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="svg-trace")
        self.queue_depth = queue_depth

    def shutdown(self) -> None:
        """Release worker threads so the process (and pytest) can exit."""
        self._model_pool.shutdown(wait=False, cancel_futures=True)
        self._trace_pool.shutdown(wait=False, cancel_futures=True)

    async def run(self, registry: ToolRegistry, tool: str, arguments: dict) -> dict:
        mode = arguments.get("mode", "model")
        loop = asyncio.get_running_loop()
        if mode != "model":
            # trace never waits behind model work: dedicated pool
            return await loop.run_in_executor(
                self._trace_pool, registry.call_tool, tool, arguments
            )
        if self._model_slots.locked():
            raise QueueFull(
                f"model queue is full (depth {self.queue_depth}); retry later"
            )
        async with self._model_slots:
            async with self._model_sem:
                return await loop.run_in_executor(
                    self._model_pool, registry.call_tool, tool, arguments
                )


def check_auth(config: Config, request: Request) -> JSONResponse | None:
    if not config.server.api_key:
        return None  # loopback-only mode (enforced at startup)
    header = request.headers.get("authorization", "")
    token = header.removeprefix("Bearer ").strip()
    if token != config.server.api_key:
        return JSONResponse(
            status_code=401,
            content={"error": {"category": "input", "message": "missing or invalid API key"}},
        )
    return None


def create_app(config: Config, registry: ToolRegistry | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        yield
        scheduler.shutdown()

    app = FastAPI(title="image-utils-mcp http server", version="0.1.0", lifespan=lifespan)
    registry = registry or ToolRegistry(config=config)
    scheduler = Scheduler(config.server.queue_depth)
    started = time.monotonic()

    def _preload_state() -> str:
        engine = registry._model_engine
        if config.backend == "remote":
            return "remote"
        if engine is not None:
            return "loaded"
        return "unconfigured" if config.engine.kind == "vtracer" else "lazy"

    @app.get("/health")
    async def health() -> dict:
        return {
            "status": "ok",
            "uptime_s": round(time.monotonic() - started, 1),
            "model_engine": {
                "backend": config.backend,
                "kind": (
                    "openai"
                    if config.backend == "remote" and config.remote.target == "openai"
                    else config.engine.kind
                ),
                "state": _preload_state(),
            },
            "trace_engine": {"kind": "vtracer", "available": True},
        }

    @app.get("/v1/tools")
    async def list_tools(request: Request):
        denied = check_auth(config, request)
        if denied is not None:
            return denied
        return {"tools": registry.list_tools()}

    @app.post("/v1/tools/{name}")
    async def invoke(name: str, request: Request):
        denied = check_auth(config, request)
        if denied is not None:
            return denied
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            return JSONResponse(
                status_code=400,
                content={
                    "error": {"category": "input", "message": "request body must be JSON"}
                },
            )
        if not isinstance(body, dict):
            return JSONResponse(
                status_code=400,
                content={"error": {"category": "input", "message": "request body must be JSON"}},
            )
        if name not in [t["name"] for t in registry.list_tools()]:
            return JSONResponse(
                status_code=404,
                content={
                    "error": {
                        "category": "input",
                        "message": f"unknown tool {name!r}; valid tools: "
                        f"{[t['name'] for t in registry.list_tools()]}",
                    }
                },
            )
        try:
            result = await scheduler.run(registry, name, body)
        except QueueFull as exc:
            return JSONResponse(
                status_code=503,
                content={"error": {"category": "backend-unavailable", "message": str(exc)}},
            )
        except ConversionError as exc:
            status = STATUS_FOR_CATEGORY.get(exc.category, 500)
            logger.info("tool %s failed [%s]: %s", name, exc.category, exc.message)
            return JSONResponse(status_code=status, content={"error": exc.to_dict()})
        return JSONResponse(
            content={**result, "contentType": "image/svg+xml"},
            media_type="application/json",
        )

    return app


def validate_bind(config: Config) -> None:
    """Refuse non-loopback binds without an API key (http-interface spec)."""
    host = config.server.host
    loopback = host in ("127.0.0.1", "localhost", "::1")
    if not loopback and not config.server.api_key:
        raise SystemExit(
            "svg-http-server: refusing to bind to "
            f"{host!r} without an API key. Set server.api_key (or env "
            "SVG_MCP_SERVER_API_KEY), or bind to 127.0.0.1 (default)"
        )


def main(argv: list[str] | None = None) -> int:
    import sys

    import uvicorn

    args = list(argv if argv is not None else sys.argv[1:])
    config_path = os.environ.get("SVG_MCP_CONFIG")
    if args:
        config_path = args[0]
    try:
        config = load_config(config_path)
    except Exception as exc:  # noqa: BLE001
        print(f"svg-http-server: configuration error: {exc}", file=sys.stderr)
        return 2
    validate_bind(config)
    logging.basicConfig(level=logging.INFO)
    registry = ToolRegistry(config=config)
    if config.engine.extra.get("preload", False):
        # preload into the SERVING registry so the first request is fast;
        # a separate throwaway registry would load a duplicate orphan
        try:
            engine = registry._get_model_engine()  # type: ignore[attr-defined]
            if hasattr(engine, "load"):  # in-process engines only
                engine.load()
        except Exception as exc:  # noqa: BLE001
            print(f"svg-http-server: preload failed: {exc}", file=sys.stderr)
            return 3
    uvicorn.run(
        create_app(config, registry=registry),
        host=config.server.host,
        port=config.server.port,
    )
    return 0


if __name__ == "__main__":
    main()
