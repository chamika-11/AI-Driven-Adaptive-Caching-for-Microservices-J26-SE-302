# R2 - two REAL clusters, a longer window, and the cross-trace test (2026-10-18)

**REAL traffic (Twitter Twemcache, March 2020); staleness and latency are MODELLED (`harsh` regime). Test slice, 5 seeds (simulator draws and training only), 1% capacity unless stated.
Traces: c52 = cluster 52 parts 000-002, 1% key sample (4.35 M requests, 5.69 h); c22 = cluster 22 part 000, 2% key sample (1.66 M requests, 10.0 h, 25% writes, very sparse).
C3 (CartPole) was not met for the dueling+Double architecture.** Plan: Addendum R2 (written before any run). Data: SNIA IOTTA, CC-BY. Code: `scripts/prepare_real_trace.py`, `scripts/run_real2.py`,
`scripts/real2_report.py`; rows in `results/real_r2.csv` (3,530 rows, `data_source = twitter_real`). Run: 4 processes, low priority, 7,554 s.

## Within-trace results (L2 = 1% of the sampled footprint; mean over 5 seeds)

| trace | policy | U | OHR % | stale % |
|---|---|---:|---:|---:|
| c52 | evict:s3fifo/redis/3600s (best by U) | 1.2536 | 84.99 | 11.05 |
| c52 | evict:fifo/both/3600s | 1.2530 | 81.94 | 8.55 |
| c52 | dqn:bandit | 1.2085 | 84.81 | 19.19 |
| c52 | random:45 | 1.1810 | 83.34 | 18.28 |
| c52 | **dqn:main (specified)** | **1.1738** | 80.03 | 13.17 |
| c52 | place_size:p25 | 1.1445 | 82.90 | 18.10 |
| c52 | dqn:main@s3fifo | 1.1041 | 76.56 | 15.97 |
| c22 | evict:lru/both/3600s (best by U) | 0.9548 | 58.52 | 2.12 |
| c22 | place_size:p25 | 0.9472 | 59.14 | 2.98 |
| c22 | dqn:bandit | 0.9378 | 57.50 | 1.91 |
| c22 | **dqn:main (specified)** | **0.9085** | 55.22 | 1.81 |
| c22 | random:45 | 0.8964 | 54.33 | 1.78 |
Bounds (c52 / c22, OHR): Belady plain 88.3 / 68.6 %, Belady TTL-constrained 85.2 / 66.0 %.

## Pre-registered statements (paired by seed, 95% CI)

| trace / arm | T1 dU vs random | T2 vs evict:s3fifo/redis/3600 | T2 vs place_size:p25 | T3 dOHR vs envelope |
|---|---|---|---|---|
| c52 **dqn:main** | -0.0072 [-0.0275, +0.0147] 2/5 not met | -0.0798 [-0.1048, -0.0549] 0/5 no | +0.0293 [+0.0044, +0.0555] 4/5 **beats** | -5.20 pp [-6.67, -3.67], 0/5 not met |
| c52 dqn:bandit | +0.0275 [-0.0018, +0.0598] 4/5 not met | -0.0451 [-0.0679, -0.0262] 0/5 no | +0.0640 [+0.0254, +0.0988] 4/5 beats | -1.32 pp [-2.13, -0.51], 0/5 not met |
| c52 dqn:main@s3fifo | -0.0768 [-0.1033, -0.0455] 0/5 not met | -0.1495 0/5 no | -0.0403 [-0.0785, -0.0051] no | -9.10 pp, 0/5 not met |
| c22 **dqn:main** | +0.0120 [-0.0074, +0.0313] 4/5 not met | -0.0320 [-0.0526, -0.0127] 1/5 no | -0.0387 [-0.0585, -0.0191] 0/5 no | -3.56 pp [-5.02, -2.08], 0/5 not met |
| c22 dqn:bandit | **+0.0413 [+0.0337, +0.0489] 5/5 MET** | -0.0027 [-0.0108, +0.0054] 2/5 no (tie) | -0.0094 [-0.0171, -0.0017] 1/5 no | -1.33 pp [-1.85, -0.81], 0/5 not met |
| c22 dqn:main@s3fifo | +0.0073 [-0.0442, +0.0400] not met | -0.0368 no | -0.0435 no | -3.78 pp, 0/5 not met |

## Cross-trace (trained on A, evaluated on B's test slice; B's predictor fitted on B's first 30%)

| A -> B | arm | U trained on B | U trained on A | X1 vs random | X2 vs evict:s3fifo | X3 gap (own - transferred) |
|---|---|---:|---:|---|---|---|
| c52 -> c22 | dqn:main | 0.9085 | 0.8767 | -0.0197 [-0.0786, +0.0385] not met | -0.0638 no | +0.0318 [-0.0261, +0.1025] |
| c52 -> c22 | dqn:bandit | 0.9378 | 0.9333 | **+0.0368 [+0.0219, +0.0508] 5/5 MET** | -0.0072 [-0.0221, +0.0073] no (tie) | +0.0045 [-0.0114, +0.0183] |
| c52 -> c22 | dqn:main@s3fifo | 0.9037 | 0.7630 | -0.1334 not met | -0.1774 no | +0.1407 [+0.0679, +0.2134] |
| c22 -> c52 | dqn:main | 1.1738 | 1.1598 | -0.0212 [-0.0505, +0.0026] not met | -0.0938 no | +0.0140 [-0.0111, +0.0393] |
| c22 -> c52 | dqn:bandit | 1.2085 | 1.1804 | -0.0006 not met | -0.0732 no | +0.0281 [-0.0191, +0.0790] |
| c22 -> c52 | dqn:main@s3fifo | 1.1041 | 1.2194 | **+0.0384 [+0.0294, +0.0458] 5/5 MET** | -0.0342 [-0.0513, -0.0172] no | -0.1152 [-0.1387, -0.0809] (transferred model is BETTER) |

## Reading

* **The specified agent (`dqn:main`) again does not beat the strong simple rules on either real trace** (S3-FIFO/FIFO/LRU "both tiers, 1 h TTL" rules lead), and it never beats random choice with a CI
  excluding 0 on c52. It does beat the size-threshold placement rule on c52 (+0.029, 4/5 seeds) but not on c22.
* **The gamma = 0 variant (`dqn:bandit`) is the best learned arm**: on c22 it beats random (5/5 seeds, +0.041) and ties the S3-FIFO rule (-0.003, CI includes 0); on c52 it is +0.028 vs random (CI includes 0).
  This is the fourth independent data set (synthetic dev, synthetic evaluation, real R1, real R2) where bootstrapping did not help.
* **INV-8 (Pareto dominance) is NOT supported on any real trace by any arm** (0/5 seeds beyond the baseline envelope everywhere; best case -1.3 pp).
* **Transfer:** the bandit arm transfers between clusters with almost no loss (gap +0.005 and +0.028, CIs include 0); the specified agent's gaps are small and uncertain. The S3-FIFO-base agent is erratic:
  its transfer c22 -> c52 is better than its own training on c52 (negative gap), so a single seed-level training instability is as plausible as a real effect. No cross-trace result beats the S3-FIFO rule.
* Longer window (c52 5.69 h vs the 2.2 h of R1): same ordering of policies as R1; the agent's deficit against random shrank (-0.036 -> -0.007) but remains uncertain.
* Limits: two clusters of one system; modelled staleness/latency; 5 seeds; c22 very sparse and counts `incr` as a write; c52 window just under 6 h; sampled keys (1% / 2%).
