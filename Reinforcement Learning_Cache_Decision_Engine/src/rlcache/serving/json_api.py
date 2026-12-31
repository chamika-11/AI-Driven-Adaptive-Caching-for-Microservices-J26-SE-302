"""JSON decision interface: 19 raw runtime metrics in, (placement, TTL, eviction priority) out.

    d = JsonDecider(checkpoint_path)
    response = d.decide({"request_id": "r1", "key": "k", "features": {...19 raw values...}})
    text_out = d.decide_json(text_in)            # same, but strings (errors come back as JSON too)

The model is the saved numpy dueling Q-network; the saved normaliser is applied exactly as in the simulator
(frozen statistics), so a request with the same raw values gets the same action the simulator would choose.
The simulator, the trainers and the live dashboard do not import this module.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from ..actions import ACTION_TABLE
from ..agents.dqn_train import load_checkpoint
from ..agents.qnet_numpy import NumpyDuelingQ
from ..config import FeatureConfig, N_ACTIONS, PLACEMENTS, PRIORITY_LEVELS, TTL_BUCKETS_S
from ..features import Normalizer
from ..features_spec import FEATURE_NAMES

DEFAULT_CHECKPOINT = (Path(__file__).resolve().parents[3] / "results" / "dqn_ckpt"
                      / "real_cluster52.000-002_k1_dqn_cap0.01_s0.npz")

# Plain-language description of each input (unit / range) - also used by the CLI's --describe.
FEATURE_HELP = {
    "log_recency_1": "seconds since this key was last requested; -1 if never seen",
    "log_recency_2": "seconds between the last two requests of this key; -1 if fewer than two",
    "count_10": "requests for this key among the last 10 requests (0-10)",
    "count_100": "requests for this key among the last 100 requests (0-100)",
    "count_1000": "requests for this key among the last 1000 requests (0-1000)",
    "edc": "exponentially decayed access count of this key (60 s half-life), >= 0",
    "size": "object size in bytes, >= 0",
    "backend_latency": "backend fetch time for this key in milliseconds, >= 0",
    "predicted_ttl": "predicted useful lifetime of the key in seconds, >= 0",
    "volatility": "0-1, how often the key is written / changes",
    "utilisation": "0-1, share of cache capacity in use",
    "hit_ratio": "0-1, hit ratio over the last 1000 reads",
    "request_rate": "requests per second over the last 10 s, >= 0",
    "rate_cov_10s": "0-1, burstiness of traffic over 10 s",
    "rate_cov_300s": "0-1, burstiness of traffic over 300 s",
    "top10_share": "0-1, share of recent requests going to the 10 most popular keys",
    "invalidation_rate": "recent write / invalidation rate, >= 0",
    "backend_load": "0-1, share of allowed concurrent backend fetches in use",
    "hot_key_flag": "0 or 1, whether the key is in the hot set",
}
assert tuple(FEATURE_HELP) == FEATURE_NAMES


class RequestError(ValueError):
    """The JSON request is malformed (missing / unknown / non-numeric / non-finite feature)."""


class JsonDecider:
    def __init__(self, checkpoint: str | Path = DEFAULT_CHECKPOINT):
        self.checkpoint = Path(checkpoint)
        w, norm_state, meta = load_checkpoint(self.checkpoint)
        self.net = NumpyDuelingQ.from_weights(w, dueling=bool(meta.get("dueling", True)))
        self.norm = Normalizer(FeatureConfig())
        self.norm.load_state_dict(norm_state)
        self.norm.freeze()
        self.meta = meta

    @classmethod
    def from_parts(cls, net, norm, name: str = "in-memory model") -> "JsonDecider":
        """Wrap an already-loaded network and (frozen) normaliser, e.g. the live replay's agent."""
        self = cls.__new__(cls)
        self.checkpoint, self.net, self.norm, self.meta = Path(name), net, norm, {}
        return self

    # ---- validation -------------------------------------------------------------------------------
    @property
    def required(self) -> tuple[str, ...]:
        """Inputs this model uses.  A model trained on fewer inputs (Addendum M12) needs only those; the others may be sent or left out."""
        return self.norm.inputs or FEATURE_NAMES

    def _raw_vector(self, features) -> np.ndarray:
        if not isinstance(features, dict):
            raise RequestError(f'"features" must be an object with the {len(self.required)} named values')
        missing = [n for n in self.required if n not in features]
        unknown = [k for k in features if k not in FEATURE_NAMES]
        if missing or unknown:
            raise RequestError(f"features: missing {missing}, unknown {unknown}")
        raw = np.zeros(len(FEATURE_NAMES), dtype=np.float64)
        for i, n in enumerate(FEATURE_NAMES):
            if n not in features:
                continue
            v = features[n]
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                raise RequestError(f'feature "{n}" must be a finite number, got {v!r}')
            raw[i] = float(v)
        return raw

    # ---- one decision -----------------------------------------------------------------------------
    def decide(self, request: dict) -> dict:
        if not isinstance(request, dict):
            raise RequestError("request must be a JSON object")
        raw = self._raw_vector(request.get("features"))
        obs = self.norm.transform(raw, update=False)
        q = self.net.q_values(obs)
        a = int(np.argmax(q))
        x = ACTION_TABLE[a]
        zc = np.exp((q - q.max()) / max(float(q.std()), 1e-6))
        conf = float(zc.max() / zc.sum())
        order = np.argsort(-q)[1:4]
        out = {
            "ok": True,
            "request_id": request.get("request_id"),
            "key": request.get("key"),
            "action_id": a,
            "decision": {"placement": PLACEMENTS[x.placement], "ttl_seconds": int(TTL_BUCKETS_S[x.ttl_idx]),
                         "eviction_priority": PRIORITY_LEVELS[x.priority]},
            "diagnostics": {
                "q_score": round(float(q[a]), 6), "confidence": round(conf, 6),
                "runner_up": [{"action_id": int(b), "placement": PLACEMENTS[ACTION_TABLE[b].placement],
                               "ttl_seconds": int(TTL_BUCKETS_S[ACTION_TABLE[b].ttl_idx]),
                               "eviction_priority": PRIORITY_LEVELS[ACTION_TABLE[b].priority],
                               "q_score": round(float(q[b]), 6)} for b in order]},
            "model": {"checkpoint": self.checkpoint.name, "n_actions": N_ACTIONS},
        }
        if request.get("explain") is True:                         # optional: show the steps (used by the dashboard page)
            top = np.argsort(-q)[:5]
            out["process"] = {
                "step1_check": f"{len(self.required)} of {len(self.required)} required fields present, all finite numbers",
                "step2_scale": [{"feature": n, "raw": float(raw[i]), "scaled": round(float(obs[i]), 4), "meaning": FEATURE_HELP[n]}
                                for i, n in enumerate(FEATURE_NAMES)],
                "step3_score": {"n_actions_scored": N_ACTIONS, "lowest": round(float(q.min()), 4), "highest": round(float(q.max()), 4),
                                "top5": [{"action_id": int(b), "placement": PLACEMENTS[ACTION_TABLE[b].placement],
                                          "ttl_seconds": int(TTL_BUCKETS_S[ACTION_TABLE[b].ttl_idx]),
                                          "eviction_priority": PRIORITY_LEVELS[ACTION_TABLE[b].priority],
                                          "q_score": round(float(q[b]), 4)} for b in top]},
                "step4_decode": f"best action {a} = placement {a // 15} x 15 + TTL index {(a // 3) % 5} x 3 + priority index {a % 3}"
                                f"  ->  {PLACEMENTS[x.placement]} / {TTL_BUCKETS_S[x.ttl_idx]} s / {PRIORITY_LEVELS[x.priority]}"}
        return out

    # ---- string interface (never raises on bad input) ---------------------------------------------
    def decide_json(self, text: str) -> str:
        try:
            req = json.loads(text)
        except json.JSONDecodeError as e:
            return json.dumps({"ok": False, "error": f"invalid JSON: {e}"})
        if isinstance(req, list):                                  # batch: one response per request
            outs = []
            for r in req:
                try:
                    outs.append(self.decide(r))
                except RequestError as e:
                    outs.append({"ok": False, "request_id": r.get("request_id") if isinstance(r, dict) else None, "error": str(e)})
            return json.dumps(outs)
        try:
            return json.dumps(self.decide(req))
        except RequestError as e:
            return json.dumps({"ok": False, "request_id": req.get("request_id") if isinstance(req, dict) else None, "error": str(e)})


def example_request() -> dict:
    """A well-formed request with plausible values (for documentation / smoke tests)."""
    f = {"log_recency_1": 20.0, "log_recency_2": 95.0, "count_10": 1, "count_100": 4, "count_1000": 12, "edc": 0.8,
         "size": 537, "backend_latency": 8.0, "predicted_ttl": 600, "volatility": 0.12, "utilisation": 0.91,
         "hit_ratio": 0.78, "request_rate": 174.0, "rate_cov_10s": 0.30, "rate_cov_300s": 0.45, "top10_share": 0.22,
         "invalidation_rate": 0.01, "backend_load": 0.2, "hot_key_flag": 0}
    return {"request_id": "r-000123", "key": "q:q:1:8WTwl7huJeQ", "features": f}
