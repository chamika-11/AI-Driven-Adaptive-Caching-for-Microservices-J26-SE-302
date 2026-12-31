"""Addendum H1: how much could a perfect TTL policy gain on top of S3-FIFO?  Dev seeds 130-139, 1/5/25%, validation slice.

    python scripts/run_headroom.py --procs 3      # resumable; writes results/headroom_dev.csv, then prints the table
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
CAPS = (0.01, 0.05, 0.25)
SEEDS = range(130, 140)
REF, ORA = "evict:s3fifo/redis/3600s", "zerostale_oracle_ttl:redis@s3fifo"


def _job(args):
    seed, cap, skip = args
    from rlcache.baselines.policies import registry, s3fifo_reference_registry
    from rlcache.evaluation import EvalContext, evaluate
    ctx = EvalContext.build(seed, cap, "harsh")
    reg = [s for s in registry() if s.family in ("oracle_ttl", "belady") or s.name == "fixed:redis/3600s/normal"]
    specs = reg + s3fifo_reference_registry() + [dataclasses.replace(s, name=s.name + "@s3fifo", eviction="s3fifo")
                                                 for s in reg if s.family == "oracle_ttl"]
    return seed, cap, [evaluate(ctx, sp, "val") for sp in specs if f"{sp.family}|{sp.name}|harsh|cap{cap}|val|s{seed}" not in skip]


def report(out):
    import numpy as np
    from rlcache.analysis.signal import paired_bootstrap_ci
    with open(out, newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    for cap in CAPS:
        g = [r for r in rows if float(r["capacity_frac"]) == cap]
        col = lambda p, k="utility": {int(r["seed"]): float(r[k] or "nan") for r in g if r["policy"] == p}    # noqa: E731
        a, b = col(ORA), col(REF)
        d = np.array([a[s] - b[s] for s in SEEDS if s in a and s in b])
        lo, hi = paired_bootstrap_ci(d)
        print(f"\ncap {cap}: perfect TTL on S3-FIFO minus fixed 1 h on S3-FIFO: dU {d.mean():+.4f} [{lo:+.4f}, {hi:+.4f}], > 0 in {(d > 0).sum()}/{len(d)}")
        for p in sorted({r["policy"] for r in g}):
            m = lambda k: np.mean(list(col(p, k).values()))      # noqa: E731
            print(f"  {p:<36} U {m('utility'):.4f}  OHR {m('ohr'):.4f}  stale% {100 * m('stale_read_rate'):.2f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--procs", type=int, default=3)
    ap.add_argument("--out", default="results/headroom_dev.csv")
    a = ap.parse_args()
    out = Path(a.out)
    skip = set()
    if out.exists():
        with open(out, newline="", encoding="utf-8") as fh:
            skip = {r["run_id"] for r in csv.DictReader(fh)}
    from rlcache.results_schema import append_rows
    t0 = time.time()
    with mp.get_context("spawn").Pool(a.procs) as pool:
        for seed, cap, rows in pool.imap_unordered(_job, [(s, c, skip) for s in SEEDS for c in CAPS]):
            append_rows(out, rows)
            print(f"seed {seed} cap {cap}: +{len(rows)} rows ({time.time()-t0:.0f}s)", flush=True)
    report(out)


if __name__ == "__main__":
    main()
