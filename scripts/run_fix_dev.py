"""Addendum M12: corrected training signal + reduced input set - development run, seeds 130-139, 1% capacity, VALIDATION slice only.

    python scripts/run_fix_dev.py --procs 3                    # synthetic; resumable; writes results/dqn_fix_dev.csv
    python scripts/run_fix_dev.py --procs 3 --trace c52        # real Twitter cluster 52, seeds 130-134; results/dqn_fix_dev_c52.csv
    python scripts/run_fix_dev.py --report [--trace c52]       # verdict table from the rows written so far

Every arm: reward gate OFF, learn from finished decisions only, S3-FIFO base eviction.  Arms = inputs {19, 15} x gamma {0.95, 0}.
Never appends to results.csv.  Checkpoints go to results/dqn_ckpt_fix/.
"""
import argparse
import csv
import dataclasses
import multiprocessing as mp
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

CAP = 0.01
TRACES = {"c52": "data/processed/cluster52_000-002_k1.npz"}
# (variant, live inputs, name suffix)
ARMS = (("dqn", 19, "@s3fifo+fix19"), ("dqn_bandit", 19, "@s3fifo+fix19"),
        ("dqn", 15, "@s3fifo+fix15"), ("dqn_bandit", 15, "@s3fifo+fix15"))
REF = "evict:s3fifo/redis/3600s"                       # the verdict reference


def _name(variant, suffix):
    return ("dqn:main" if variant == "dqn" else f"dqn:{variant[4:]}") + suffix


def _ctx(seed, trace, evict=None, fixed_reward=False):
    from rlcache.evaluation import EvalContext
    from rlcache.trace.prepared import load_prepared
    ctx = EvalContext.build(seed, CAP, "harsh", trace=load_prepared(ROOT / TRACES[trace]) if trace else None, base_eviction=evict)
    if fixed_reward:
        ctx.cfg = dataclasses.replace(ctx.cfg, reward=dataclasses.replace(ctx.cfg.reward, gate_enabled=False))
    return ctx


def _job(args):
    kind, seed, trace, variant, n_in, suffix, backend, skip, decisions = args
    if kind == "train":
        import run_dqn as R
        from rlcache.features_spec import INPUTS_15
        ctx = _ctx(seed, trace, "s3fifo", fixed_reward=True)
        name = _name(variant, suffix)
        if ("" if not trace else f"{ctx.trace_name}|") + f"dqn|{name}|harsh|cap{CAP}|val|s{seed}" in skip:
            return kind, seed, name, []
        kw = dict(inputs=INPUTS_15 if n_in == 15 else None, finished_only=True)
        return kind, seed, name, R.dqn_rows(ctx, variant, backend, None if decisions else ROOT / "results/dqn_ckpt_fix" / (trace or "syn"),
                                            decisions, suffix=suffix, splits=("val",), train_kw=kw)
    from rlcache.baselines.policies import registry, s3fifo_reference_registry
    from rlcache.evaluation import evaluate
    ctx = _ctx(seed, trace)
    specs = [s for s in registry(include_bounds=False) if s.name in ("random:45", "fixed:redis/3600s/normal")] + s3fifo_reference_registry()
    pre = "" if not trace else f"{ctx.trace_name}|"
    return kind, seed, "refs", [evaluate(ctx, sp, "val") for sp in specs if f"{pre}{sp.family}|{sp.name}|harsh|cap{CAP}|val|s{seed}" not in skip]


def report(out: Path, seeds):
    """Pre-registered criteria F1 (per arm, Holm over the 4 arms), F2 (cache fullness) and F3 (15 inputs vs 19)."""
    import numpy as np
    from rlcache.analysis.signal import paired_bootstrap_ci
    with open(out, newline="", encoding="utf-8") as fh:
        rows = [r for r in csv.DictReader(fh) if r["split"] == "val" and "SMOKE" not in r["notes"]]
    col = lambda pol, k: {int(r["seed"]): float(r[k]) for r in rows if r["policy"] == pol}    # noqa: E731
    def paired(a, b, k="utility"):
        x, y = col(a, k), col(b, k)
        return np.array([x[s] - y[s] for s in seeds if s in x and s in y])
    import re
    full_of = lambda pol: np.mean([float(m.group(1)) for r in rows if r["policy"] == pol   # noqa: E731
                                   for m in [re.search(r"util_mean=([\d.]+)", r["notes"])] if m] or [np.nan])
    print(f"\n## Addendum M12, {out.name}: paired dU on the validation slice, reference {REF}")
    print(f"{'arm':<30}{'n':>3}{'mean dU':>10}{'95% CI':>22}{'pos':>6}{'p(sign-flip)':>14}{'fullness':>10}")
    res = []
    for v, n_in, sfx in ARMS:
        name = _name(v, sfx)
        d = paired(name, REF)
        if not len(d):
            continue
        lo, hi = paired_bootstrap_ci(d)
        rng = np.random.default_rng(0)                        # one-sided paired sign-flip test of mean dU > 0
        flips = rng.choice((-1.0, 1.0), size=(20_000, len(d)))
        p = float(((flips * d).mean(axis=1) >= d.mean()).mean())
        full = float(full_of(name))
        res.append((name, d, lo, hi, p, full))
        print(f"{name:<30}{len(d):>3}{d.mean():10.4f}{'[%.4f, %.4f]' % (lo, hi):>22}{int((d > 0).sum()):>4}/{len(d)}{p:14.4f}{full:10.3f}")
    need = lambda n: int(np.ceil(0.8 * n))                    # noqa: E731
    for rank, (name, d, lo, hi, p, full) in enumerate(sorted(res, key=lambda r: r[4])):
        holm = p <= 0.05 / (len(res) - rank)
        f1 = bool(d.mean() > 0 and lo > 0 and (d > 0).sum() >= need(len(d)) and holm)
        f2 = bool(full >= 0.85)
        print(f"  {name}: F1 {'PASS' if f1 else 'fail'} (Holm {'ok' if holm else 'no'}), F2 {f2}")
    for v in ("dqn", "dqn_bandit"):
        d = paired(_name(v, "@s3fifo+fix15"), _name(v, "@s3fifo+fix19"))
        if len(d):
            lo, hi = paired_bootstrap_ci(d)
            print(f"  F3 {v}: U(15 inputs) - U(19 inputs) = {d.mean():+.4f} [{lo:.4f}, {hi:.4f}] -> {'15 inputs accepted' if lo > -0.01 else 'keep 19'}")
    print("\ncontext, seed means (U / OHR / stale%):")
    for pol in sorted({r["policy"] for r in rows}):
        g = lambda k: np.mean(list(col(pol, k).values()))     # noqa: E731
        print(f"  {pol:<34}{g('utility'):8.4f}{g('ohr'):8.4f}{100 * g('stale_read_rate'):8.3f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--procs", type=int, default=3)
    ap.add_argument("--backend", default="torch")
    ap.add_argument("--trace", choices=tuple(TRACES), default=None, help="real trace; default = synthetic")
    ap.add_argument("--out", default=None)
    ap.add_argument("--seeds", type=int, nargs="+", default=None)
    ap.add_argument("--decisions", type=int, default=None, help="SMOKE TEST ONLY")
    ap.add_argument("--report", action="store_true")
    a = ap.parse_args()
    seeds = a.seeds or list(range(130, 135 if a.trace else 140))
    if not all(130 <= s <= 139 for s in seeds) and not a.decisions:
        sys.exit("Addendum M12 uses dev seeds 130-139 only")
    out = Path(a.out or f"results/dqn_fix_dev{'_' + a.trace if a.trace else ''}.csv")
    if a.report:
        return report(out, seeds)
    skip = set()
    if out.exists():
        with open(out, newline="", encoding="utf-8") as fh:
            skip = {r["run_id"] for r in csv.DictReader(fh)}
    jobs = [("train", s, a.trace, v, n, sfx, a.backend, skip, a.decisions) for s in seeds for (v, n, sfx) in ARMS]
    jobs += [("refs", s, a.trace, None, None, None, a.backend, skip, None) for s in seeds]
    from rlcache.results_schema import append_rows
    t0, n = time.time(), 0
    with mp.get_context("spawn").Pool(min(a.procs, len(jobs))) as pool:
        for kind, seed, name, rows in pool.imap_unordered(_job, jobs):
            n += append_rows(out, rows)
            print(f"{kind} seed {seed} {name}: +{len(rows)} rows ({time.time()-t0:.0f}s)", flush=True)
    print(f"wrote {n} new rows to {out} in {time.time()-t0:.0f}s")
    report(out, seeds)


if __name__ == "__main__":
    main()
