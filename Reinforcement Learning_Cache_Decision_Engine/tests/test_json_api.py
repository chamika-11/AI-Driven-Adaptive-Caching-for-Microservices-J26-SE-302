"""JSON interface: same action as the simulator's greedy path, strict validation, error responses are JSON."""
import json

import numpy as np
import pytest

from rlcache.actions import decode_action
from rlcache.features_spec import FEATURE_NAMES
from rlcache.serving.json_api import DEFAULT_CHECKPOINT, JsonDecider, RequestError, example_request

pytestmark = pytest.mark.skipif(not DEFAULT_CHECKPOINT.exists(), reason="demo checkpoint not present")


@pytest.fixture(scope="module")
def dec():
    return JsonDecider(DEFAULT_CHECKPOINT)


def test_response_shape_and_consistency(dec):
    r = dec.decide(example_request())
    assert r["ok"] and r["request_id"] == "r-000123"
    x = decode_action(r["action_id"])
    d = r["decision"]
    assert (d["placement"], d["ttl_seconds"], d["eviction_priority"]) == (x.placement_name, x.ttl_s, x.priority_name)
    assert d["ttl_seconds"] in (5, 30, 120, 600, 3600) and d["placement"] in ("local", "redis", "both")
    assert 0 < r["diagnostics"]["confidence"] <= 1 and len(r["diagnostics"]["runner_up"]) == 3
    json.dumps(r)                                                  # serialisable


def test_matches_direct_numpy_path(dec):
    req = example_request()
    raw = np.array([req["features"][n] for n in FEATURE_NAMES], dtype=np.float64)
    a = int(np.argmax(dec.net.q_values(dec.norm.transform(raw, update=False))))
    assert dec.decide(req)["action_id"] == a


def test_deterministic(dec):
    assert dec.decide(example_request()) == dec.decide(example_request())


def test_validation_errors(dec):
    bad = example_request()
    del bad["features"]["size"]
    with pytest.raises(RequestError):
        dec.decide(bad)
    bad = example_request()
    bad["features"]["extra"] = 1
    with pytest.raises(RequestError):
        dec.decide(bad)
    bad = example_request()
    bad["features"]["edc"] = float("nan")
    with pytest.raises(RequestError):
        dec.decide(bad)
    bad = example_request()
    bad["features"]["edc"] = "high"
    with pytest.raises(RequestError):
        dec.decide(bad)


def test_string_interface_never_raises(dec):
    assert json.loads(dec.decide_json("not json"))["ok"] is False
    assert json.loads(dec.decide_json("[1]"))[0]["ok"] is False
    assert json.loads(dec.decide_json("{}"))["ok"] is False
    out = json.loads(dec.decide_json(json.dumps([example_request(), example_request()])))
    assert len(out) == 2 and all(o["ok"] for o in out)


def test_explain_block_is_optional_and_consistent(dec):
    plain = dec.decide(example_request())
    assert "process" not in plain                                   # default response unchanged
    req = example_request()
    req["explain"] = True
    r = dec.decide(req)
    p = r.pop("process")
    assert r == plain                                               # explain adds only the process block
    assert len(p["step2_scale"]) == 19 and [s["feature"] for s in p["step2_scale"]] == list(FEATURE_NAMES)
    assert all(-1.0 <= s["scaled"] <= 1.0 for s in p["step2_scale"])
    assert p["step3_score"]["top5"][0]["action_id"] == r["action_id"] and len(p["step3_score"]["top5"]) == 5
    assert f"best action {r['action_id']}" in p["step4_decode"]


def test_live_routes_playground_decide_latest(dec):
    import urllib.request

    from rlcache.live.metrics import MetricStore, serve
    from rlcache.live.web import make_routes
    srv = serve(MetricStore(), port=0, host="127.0.0.1", routes=make_routes(dec, lambda: None, {"data_source": "test"}))
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        page = urllib.request.urlopen(base + "/playground", timeout=5).read().decode()
        assert "INPUT" in page and "PROCESS" in page and "OUTPUT" in page
        latest = json.loads(urllib.request.urlopen(base + "/api/latest", timeout=5).read())
        assert latest["live"] is False and set(latest["request"]["features"]) == set(FEATURE_NAMES)   # falls back to the example
        body = json.dumps({**example_request(), "explain": True}).encode()
        out = json.loads(urllib.request.urlopen(urllib.request.Request(base + "/decide", data=body), timeout=5).read())
        assert out["ok"] and "process" in out
        bad = json.loads(urllib.request.urlopen(urllib.request.Request(base + "/decide", data=b"{oops"), timeout=5).read())
        assert bad["ok"] is False
        assert urllib.request.urlopen(base + "/metrics", timeout=5).status == 200                       # /metrics still served
    finally:
        srv.shutdown()


# ---- Addendum M12: reduced input set and finished-decisions-only learning ----
def test_reduced_input_set_masks_saves_and_relaxes_the_json_contract():
    import numpy as np
    from rlcache.features import Normalizer
    from rlcache.features_spec import DROPPED_M12, FEATURE_INDEX, INPUTS_15
    from rlcache.serving.json_api import JsonDecider, RequestError, example_request

    assert len(INPUTS_15) == 15 and not set(INPUTS_15) & set(DROPPED_M12)
    full = JsonDecider()
    raw = np.array([example_request()["features"][n] for n in full.required])
    norm = Normalizer()
    norm.load_state_dict(full.norm.state_dict())                 # old checkpoint state: no "inputs" key needed
    assert norm.inputs is None and np.allclose(norm.transform(raw), full.norm.transform(raw))
    norm.set_inputs(INPUTS_15)
    x = norm.transform(raw)
    assert all(x[FEATURE_INDEX[n]] == 0.0 for n in DROPPED_M12) and x[FEATURE_INDEX["size"]] > 0
    again = Normalizer()
    again.load_state_dict(norm.state_dict())                     # the input set travels with the checkpoint
    assert again.inputs == INPUTS_15

    d = JsonDecider.from_parts(full.net, norm)
    req = example_request()
    with_all = d.decide(req)["action_id"]
    for n in DROPPED_M12:
        del req["features"][n]
    assert d.decide(req)["action_id"] == with_all                # dropped inputs are optional and ignored
    del req["features"]["size"]
    try:
        d.decide(req)
        raise AssertionError("a live input must stay required")
    except RequestError:
        pass
    try:
        Normalizer().set_inputs(("size",))
        raise AssertionError("utilisation must stay live")
    except ValueError:
        pass


def test_finished_only_drops_late_decisions_whatever_the_action():
    import numpy as np
    from rlcache.config import Config
    from rlcache.runner import make_run
    from rlcache.trace.synthetic import generate_synthetic
    from rlcache.config import WorkloadConfig

    tr = generate_synthetic(WorkloadConfig(n_requests=20_000, n_keys=300, write_interval_median_s=30_000.0, seed=3))
    cut = float(tr.ts[len(tr) // 2])
    rng = np.random.default_rng(0)
    run = make_run(tr, Config(), lambda o, c: int(rng.integers(0, 45)), keep=True, learn_until=cut)
    run.go()
    assert run.asm.n_dropped_late > 0 and run.asm.kept
    assert max(t.t_decision for t in run.asm.kept) <= cut
