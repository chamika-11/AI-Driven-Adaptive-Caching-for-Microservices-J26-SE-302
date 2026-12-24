# R1 - first REAL-trace experiment: Twitter cluster 52, part 000 (2026-10-17)

**REAL traffic (Twitter Twemcache cluster 52, part 000: 139.5 M requests, 2.23 h, 1% key sample = 1.46 M requests, 126,585 keys); staleness and
latency are MODELLED (`harsh` regime, fixed latency model). Test slice, 5 seeds (seeds vary simulator draws and training only). One cluster, one
2.2-hour window. C3 (CartPole) was not met for the dueling+Double architecture.** Plan: Addendum R1 (written before any run). Data: SNIA IOTTA
via the owner's download, CC-BY per the repository README, SHA-256 a44833f3...e313b05. Code: `scripts/prepare_real_trace.py`, `scripts/run_real.py`,
`scripts/real_report.py`; rows in `results/real_cluster52.csv` (1,750 rows; `data_source = twitter_real`, run ids carry the trace name).
Run: 4 processes, low priority, 2,542 s.

## Results (L2 = 1% of footprint, test slice, mean over 5 seeds)

| policy | U | OHR % | stale % |
|---|---:|---:|---:|
| evict:s3fifo/both/3600s | 1.2410 | 81.94 | 13.08 |
| evict:sieve/both/3600s | 1.2243 | 80.58 | 12.93 |
| evict:s3fifo/redis/3600s | 1.2129 | 79.59 | 6.51 |
| fixed both / 3600 s (sampled-LRU) | 1.1988 | 78.07 | 10.63 |
| dqn:bandit (gamma 0) | 1.1765 | 77.18 | 9.71 |
| random:45 | 1.1752 | 77.57 | 9.12 |
| place_size:p25 | 1.1416 | 76.77 | 10.61 |
| **dqn:main (specified)** | **1.1394** | 74.82 | 10.25 |
| dqn:main@s3fifo | 1.1318 | 74.33 | 9.47 |
| bounds: Belady plain OHR 84.37%; Belady TTL-constrained OHR 80.83% (0 stale); zero-stale oracle TTL OHR 76.33% (2.5% stale) | | | |

## Pre-registered statements (paired by seed, 95% CI)

| arm | T1 dU vs random | T2 dU vs evict:s3fifo/redis/3600 | T2 dU vs place_size:p25 | T3 dOHR vs envelope, seeds beyond frontier |
|---|---|---|---|---|
| **dqn:main** | -0.0358 [-0.0598, -0.0118] 1/5 **not met** | -0.0735 [-0.0976, -0.0490] 0/5 does not beat | -0.0022 [-0.0262, +0.0239] 2/5 does not beat | -6.10 pp [-7.78, -4.42], 0/5 **not met** |
| dqn:bandit | +0.0013 [-0.0223, +0.0288] 2/5 not met | -0.0364 [-0.0583, -0.0132] 1/5 does not beat | +0.0350 [+0.0154, +0.0576] 5/5 beats | -3.54 pp [-4.80, -2.04], 0/5 not met |
| dqn:main@s3fifo | -0.0434 [-0.0531, -0.0336] 0/5 not met | -0.0811 [-0.0934, -0.0685] 0/5 does not beat | -0.0097 [-0.0195, +0.0000] 2/5 does not beat | -6.36 pp [-7.42, -5.34], 0/5 not met |

## Reading

* **On real traffic the specified agent is WORSE than random choice** (U 1.1394 vs 1.1752, CI excludes 0) and nowhere near the strong rules; the bandit variant only ties random.
  INV-8 (Pareto dominance) is **not supported** on this trace by any arm. This reproduces, on real data, the synthetic finding.
* The strongest policies are plain "both tiers, 1-hour TTL" rules with S3-FIFO or SIEVE eviction, as in the synthetic study.
* The agent sitting on S3-FIFO eviction (dqn:main@s3fifo) is slightly worse than the agent on sampled LRU: the learned part, not the eviction rule, is the weak link here.
* The same ordering holds at 5% and 25% (baselines only): both-tier TTL 3600 s rules with FIFO/LRU/SIEVE/S3-FIFO lead; random and the placement rule trail.
* Real-data caveats: the 2.2-hour window is shorter than the day-long client TTLs and the 3600 s bucket, so long-TTL actions are rarely exercised inside the ~27-minute test slice; hit ratios are very high
  (75-82% at 1% capacity) because the real key popularity is very skewed; staleness is modelled from the real write events, not measured; only one cluster.
