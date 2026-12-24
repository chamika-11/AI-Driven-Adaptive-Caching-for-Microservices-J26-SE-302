"""Addendum B1: the proposal's LFU baseline, run like the E1 eviction baselines (seeds 0-9, 1/5/25%, val + test).

    python scripts/run_lfu_baseline.py --procs 3      # resumable; writes results/lfu_baseline.csv
"""
import argparse
import csv
import multiprocessing as mp
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))


def _job(args):
    seed, cap, skip = args
    from rlcache.baselines.policies import lfu_registry
    from rlcache.evaluation import EvalContext, evaluate
    ctx = EvalContext.build(seed, cap, "harsh")
    return seed, cap, [evaluate(ctx, sp, split) for sp in lfu_registry() for split in ("val", "test")
                       if f"{sp.family}|{sp.name}|harsh|cap{cap}|{split}|s{seed}" not in skip]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--procs", type=int, default=3)
    ap.add_argument("--out", default="results/lfu_baseline.csv")
    a = ap.parse_args()
    out = Path(a.out)
    skip = set()
    if out.exists():
        with open(out, newline="", encoding="utf-8") as fh:
            skip = {r["run_id"] for r in csv.DictReader(fh)}
    from rlcache.results_schema import append_rows
    t0, n = time.time(), 0
    with mp.get_context("spawn").Pool(a.procs) as pool:
        for seed, cap, rows in pool.imap_unordered(_job, [(s, c, skip) for s in range(10) for c in (0.01, 0.05, 0.25)]):
            n += append_rows(out, rows)
            print(f"seed {seed} cap {cap}: +{len(rows)} rows ({time.time()-t0:.0f}s)", flush=True)
    print(f"wrote {n} new rows to {out} in {time.time()-t0:.0f}s")


if __name__ == "__main__":
    main()
