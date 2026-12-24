# JSON interface: JSON in, JSON out (added after the milestones; additive only)

A thin wrapper so the saved model can be asked for a decision with a JSON request and answers with a JSON response. It is **new code only**
(`src/rlcache/serving/`, `scripts/decide_json.py`, `tests/test_json_api.py`); the simulator, trainers, baselines, results and live dashboard do not use it and were not changed.
It is the standalone-component version of requirement R-X7 (versioned inbound/outbound contracts, deferred to integration): no schema versioning and no predictor/outcome messages yet.

## Request
```json
{ "request_id": "r-000123", "key": "q:q:1:8WTwl7huJeQ",
  "features": { "log_recency_1": 20.0, "log_recency_2": 95.0, "count_10": 1, "count_100": 4, "count_1000": 12, "edc": 0.8,
                "size": 537, "backend_latency": 8.0, "predicted_ttl": 600, "volatility": 0.12, "utilisation": 0.91,
                "hit_ratio": 0.78, "request_rate": 174.0, "rate_cov_10s": 0.30, "rate_cov_300s": 0.45, "top10_share": 0.22,
                "invalidation_rate": 0.01, "backend_load": 0.2, "hot_key_flag": 0 } }
```
`request_id` and `key` are optional and are echoed back. All 19 `features` are required, as finite numbers, in **raw physical units** (run `python scripts/decide_json.py --describe`).
Missing, unknown, non-numeric or NaN/inf features give an error response. A JSON list of requests gives a list of responses.

## Response
```json
{ "ok": true, "request_id": "r-000123", "key": "q:q:1:8WTwl7huJeQ", "action_id": 29,
  "decision": { "placement": "redis", "ttl_seconds": 3600, "eviction_priority": "high" },
  "diagnostics": { "q_score": 0.743899, "confidence": 0.142693, "runner_up": [ ...3 next-best actions... ] },
  "model": { "checkpoint": "real_cluster52.000-002_k1_dqn_cap0.01_s0.npz", "n_actions": 45 } }
```
`placement` is `local | redis | both`; `ttl_seconds` is 5, 30, 120, 600 or 3600; `eviction_priority` is `low | normal | high`; `action_id` = placement x 15 + TTL index x 3 + priority index.
An invalid request returns `{"ok": false, "request_id": ..., "error": "..."}` (never a crash). Real examples: `docs/json_interface/example_request.json` / `example_response.json`.

## Use
```
python scripts/decide_json.py --input docs/json_interface/example_request.json     # file (or stdin) -> stdout, add --output file.json
python scripts/decide_json.py --serve 8088                                       # POST http://127.0.0.1:8088/decide  (JSON body)
python scripts/decide_json.py --model results/dqn_ckpt/<other>.npz ...            # another saved model
```
Python: `from rlcache.serving.json_api import JsonDecider; JsonDecider(path).decide(request_dict)` (or `.decide_json(text)`).
Default model: the real-trace demo checkpoint (cluster 52 parts 000-002, 1% capacity).

## In the Grafana presentation dashboard
The live replay serves a page, `http://localhost:<replay port>/playground`, embedded in the dashboard "RL cache decision engine - presentation":
**1 INPUT** (the JSON request: follows the newest real request of the replay, or paste / edit / upload / drag a `.json` file) -> **2 PROCESS** (check, scale 19 values to 0-1,
score 45 actions, pick and decode; produced by adding `"explain": true` to a request) -> **3 OUTPUT** (the response JSON, without the process block). The same server answers `POST /decide`.
Test: the JSON request shown for the replay's last decision gives exactly that decision (`tests/test_live.py`).

## Honest limits
* The 19 values must be computed by the caller with the same definitions as `FeatureTracker` (windows, units). This wrapper does **not** track history; it only converts the vector, applies the checkpoint's frozen normaliser, runs the network and decodes the action.
  Wrong units or definitions give a valid-looking but meaningless decision.
* The model is the agent that, in the evaluation, did **not** beat the strong simple rules (S3-FIFO with 1 h TTL); this interface does not change that result.
* `priority` only affects the default sampled-LRU eviction; S3-FIFO/SIEVE ignore it.
* Local, single-process, no authentication: for a demo/integration test, not for exposure to a network.
* Tested (`tests/test_json_api.py`, 7 tests): same action as the direct numpy path, determinism, validation, JSON errors, batch, the `explain` block, and the live page routes.
