"""JSON in -> JSON out: ask the saved model for a cache decision.

    python scripts/decide_json.py --example                       # print an example request
    python scripts/decide_json.py --describe                      # explain the 19 inputs
    python scripts/decide_json.py --input request.json            # one request (or a list) -> response on stdout
    type request.json | python scripts/decide_json.py              # same, from stdin
    python scripts/decide_json.py --serve 8088                    # HTTP: POST /decide with the JSON body
    python scripts/decide_json.py --model results/dqn_ckpt/<other>.npz ...

Adds an interface only; the simulator, training and dashboard are unchanged (docs/JSON_INTERFACE.md).
"""
import argparse
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from rlcache.serving.json_api import (DEFAULT_CHECKPOINT, FEATURE_HELP, JsonDecider,  # noqa: E402
                                      example_request)


def serve(decider: JsonDecider, port: int, host: str = "127.0.0.1") -> None:
    class H(BaseHTTPRequestHandler):
        def do_POST(self):                                          # noqa: N802
            if self.path.rstrip("/") != "/decide":
                self.send_error(404)
                return
            body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode("utf-8", "replace")
            out = decider.decide_json(body).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def log_message(self, *a):                                  # quiet
            pass

    print(f"POST http://{host}:{port}/decide  (Ctrl+C to stop)")
    HTTPServer((host, port), H).serve_forever()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=str(DEFAULT_CHECKPOINT))
    ap.add_argument("--input", help="JSON file with one request or a list of requests (default: stdin)")
    ap.add_argument("--output", help="write the response here instead of stdout")
    ap.add_argument("--example", action="store_true")
    ap.add_argument("--describe", action="store_true")
    ap.add_argument("--serve", type=int, metavar="PORT")
    a = ap.parse_args()
    if a.example:
        print(json.dumps(example_request(), indent=2))
        return
    if a.describe:
        for k, v in FEATURE_HELP.items():
            print(f"{k:18s} {v}")
        return
    d = JsonDecider(a.model)
    if a.serve:
        serve(d, a.serve)
        return
    text = Path(a.input).read_text(encoding="utf-8") if a.input else sys.stdin.read()
    out = json.dumps(json.loads(d.decide_json(text)), indent=2)
    if a.output:
        Path(a.output).write_text(out + "\n", encoding="utf-8")
    else:
        print(out)


if __name__ == "__main__":
    main()
