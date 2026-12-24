"""Extra HTTP routes of the live server: the JSON playground page, POST /decide (JSON in -> JSON out), GET /api/latest."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Callable

from ..serving.json_api import JsonDecider, example_request

PLAYGROUND = Path(__file__).with_name("static") / "playground.html"
_JSON = "application/json; charset=utf-8"


def make_routes(decider: JsonDecider, latest_request: Callable[[], dict | None], info: dict | None = None) -> dict:
    """``latest_request()`` returns the newest request dict of the live replay (or None before the first decision)."""

    def page(_body: bytes):
        return 200, "text/html; charset=utf-8", PLAYGROUND.read_bytes()

    def decide(body: bytes):
        return 200, _JSON, decider.decide_json(body.decode("utf-8", "replace")).encode()

    def latest(_body: bytes):
        req = latest_request() or example_request()
        live = latest_request() is not None
        return 200, _JSON, json.dumps({"live": live, "request": req, "info": info or {}}).encode()

    def example(_body: bytes):
        return 200, _JSON, json.dumps(example_request()).encode()

    return {("GET", "/playground"): page, ("POST", "/decide"): decide, ("GET", "/api/latest"): latest,
            ("GET", "/api/example"): example}
