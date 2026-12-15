"""Client for this project's own http-server as a remote backend.

remote.target = "service": the MCP server forwards complete tool calls
(raw-ish image + options) to a same-repo svg-http-server, so the full
core pipeline (preprocess, engine, validation, policy) runs server-side
(design D2: preferred remote form).
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

from .config import Config
from .errors import ConversionError


class ServiceBackend:
    def __init__(self, config: Config):
        self.base_url = (config.remote.base_url or "").rstrip("/")
        if not self.base_url:
            raise ConversionError(
                "backend-unavailable",
                "remote backend requires remote.base_url (or env "
                "SVG_MCP_REMOTE_BASE_URL) pointing at an svg-http-server",
            )
        self.api_key = config.remote.api_key
        self.timeout_s = float(config.engine.timeout_s)

    def invoke(self, tool: str, arguments: dict) -> dict:
        url = f"{self.base_url}/v1/tools/{tool}"
        payload = json.dumps(arguments).encode()
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(url, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=self.timeout_s) as response:
                return json.loads(response.read().decode())
        except urllib.error.HTTPError as exc:
            category = "internal"
            try:
                body = json.loads(exc.read().decode())
                category = body.get("error", {}).get("category", category)
                message = body.get("error", {}).get("message", str(exc.reason))
            except Exception:  # noqa: BLE001
                message = f"remote service returned HTTP {exc.code}: {exc.reason}"
            raise ConversionError(category, f"remote service: {message}") from exc
        except urllib.error.URLError as exc:
            raise ConversionError(
                "backend-unavailable",
                f"remote service {url} unreachable: {exc.reason}",
            ) from exc
        except TimeoutError as exc:
            raise ConversionError(
                "timeout", f"remote service {url} did not answer within {self.timeout_s:.0f}s"
            ) from exc
