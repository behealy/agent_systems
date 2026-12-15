"""Single-flight execution (inference-backends spec; design D5).

One worker thread per engine instance: generations run FIFO, never
concurrently. Callers wait with their own deadline and get a timeout
error; the engine keeps draining its queue.
"""

from __future__ import annotations

import queue
import threading
from collections.abc import Callable

from .errors import ConversionError

_GRACE_S = 5.0  # client-side deadline slack over the engine's own timeout


class _Job:
    __slots__ = ("fn", "done")

    def __init__(self, fn: Callable[[], object]):
        self.fn = fn
        self.done: queue.Queue = queue.Queue(1)


class SingleFlight:
    """Serialize submissions to one engine. FIFO, lazily started worker."""

    def __init__(self, name: str = "engine"):
        self.name = name
        self._jobs: queue.Queue[_Job] = queue.Queue()
        self._worker: threading.Thread | None = None
        self._lock = threading.Lock()

    def _ensure_worker(self) -> None:
        with self._lock:
            if self._worker is not None and self._worker.is_alive():
                return
            self._worker = threading.Thread(
                target=self._run, name=f"svg-mcp-{self.name}", daemon=True
            )
            self._worker.start()

    def _run(self) -> None:
        while True:
            job = self._jobs.get()
            try:
                job.done.put(("ok", job.fn()))
            except BaseException as exc:  # noqa: BLE001 - relayed to caller
                job.done.put(("err", exc))

    def submit(self, fn: Callable[[], object], timeout_s: float) -> object:
        """Run fn on the single worker; wait up to timeout_s (+grace)."""
        self._ensure_worker()
        job = _Job(fn)
        self._jobs.put(job)
        try:
            kind, value = job.done.get(timeout=timeout_s + _GRACE_S)
        except queue.Empty:
            raise ConversionError(
                "timeout",
                f"generation on engine {self.name!r} exceeded "
                f"{timeout_s + _GRACE_S:.0f}s (the engine worker will finish "
                "and return to idle)",
            ) from None
        if kind == "err":
            raise value
        return value

    def queue_depth(self) -> int:
        return self._jobs.qsize()
