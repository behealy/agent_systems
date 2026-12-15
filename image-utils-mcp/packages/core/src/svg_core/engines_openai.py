"""OpenAI-compatible remote engine (tasks 6.1; inference-backends spec).

Talks chat/completions to any OpenAI-compatible server: this project's
http-server peers are NOT reached this way (see remote.target 'service'),
but bare llama-server / vLLM / MLX servers are. Designed for vision
servers serving Unlimited-SVG (llama.cpp with --mmproj, vLLM).

Host quirks go through config ``engine.extra``:
  api_key             bearer token
  omit_image_token    send text " SVG:" instead of "<image> SVG:" for
                      servers whose chat template injects the token
  model               served model name override
"""

from __future__ import annotations

import base64
import json
import urllib.error
import urllib.request

from .config import Config
from .engines import GenerationParams, register_engine
from .errors import ConversionError
from .images import to_png_bytes

_MAX_INLINE_BYTES = 64 << 20  # 64 MB base64 image cap for request bodies


class OpenAIEngine:
    kind = "openai"

    def __init__(self, config: Config):
        self.config = config
        self.base_url = (config.remote.base_url or "").rstrip("/")
        if not self.base_url:
            raise ConversionError(
                "backend-unavailable",
                "openai engine requires remote.base_url (or env "
                "SVG_MCP_REMOTE_BASE_URL) pointing at an OpenAI-compatible server",
            )
        extra = config.engine.extra
        self.api_key = config.remote.api_key or str(extra.get("api_key", ""))
        self.model = config.remote.model or str(extra.get("model", "") or "default")
        self.omit_image_token = bool(extra.get("omit_image_token", False))

    def generate(self, image, params: GenerationParams) -> str:
        prompt = params.prompt
        if self.omit_image_token:
            prompt = prompt.replace("<image>", "").strip()
            prompt = f" {prompt}" if prompt else prompt
        data_url = "data:image/png;base64," + base64.b64encode(to_png_bytes(image)).decode()
        if len(data_url) > _MAX_INLINE_BYTES:
            raise ConversionError("input", "prepared image exceeds the inline request limit")
        body = {
            "model": self.model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "image_url", "image_url": {"url": data_url}},
                        {"type": "text", "text": prompt},
                    ],
                }
            ],
            "max_tokens": params.max_tokens,
            "temperature": params.temperature,
            "stream": False,
        }
        payload = json.dumps(body).encode()
        url = f"{self.base_url}/chat/completions"
        request = urllib.request.Request(
            url,
            data=payload,
            headers=self._headers(),
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=params.timeout_s) as response:
                data = json.loads(response.read().decode())
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode(errors="replace")[:500]
            except Exception:  # noqa: BLE001
                pass
            raise ConversionError(
                "backend-unavailable" if exc.code in (401, 403, 404) else "internal",
                f"remote endpoint {url} returned HTTP {exc.code}: {detail or exc.reason}",
            ) from exc
        except urllib.error.URLError as exc:
            raise ConversionError(
                "backend-unavailable",
                f"remote endpoint {url} unreachable: {exc.reason}",
            ) from exc
        except TimeoutError as exc:
            raise ConversionError(
                "timeout",
                f"remote endpoint {url} did not answer within {params.timeout_s:.0f}s",
            ) from exc
        try:
            return data["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, TypeError) as exc:
            raise ConversionError(
                "invalid-output",
                f"unexpected response shape from {url}: {str(data)[:500]}",
            ) from exc

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers


register_engine("openai", OpenAIEngine)
