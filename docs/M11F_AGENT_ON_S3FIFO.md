# M11-F - the agent on top of S3-FIFO base eviction (development run, 2026-10-18)

**SYNTHETIC workload, `harsh` staleness, validation slice, DEV seeds 120-129 (never used before), 1% capacity. Not an evaluation-seed result.** C3 (CartPole) was not met for the dueling+Double architecture.
Plan: Addendum M11-F (written before any code). 30 trainings (`dqn:main@s3fifo`, `dqn:bandit@s3fifo`, `dqn:main` on sampled LRU) + 82 non-learned references per seed; 851 rows in `results/dqn_s3_dev.csv`
(15 trainings were run first, then the owner stopped the run for heat; the rest ran later on this PC at low priority: same code, resumed). Report: `python scripts/s3_dev_report.py` -> `results/dqn_s3_dev_report.json`.

## Means (validation slice, 10 seeds)

| policy | U | OHR % | stale % |
|---|---:|---:|---:|
| place_size:p25 under S3-FIFO (reference) | 0.7570 | 45.35 | 3.14 |
| **dqn:main@s3fifo (specified agent on S3-FIFO)** | **0.7467** | 43.75 | 2.55 |
| dqn:bandit@s3fifo | 0.7432 | 43.43 | 2.47 |
| evict:s3fifo/redis/3600s (the pre-declared reference) | 0.7214 | 43.40 | 5.08 |
| evict:s3fifo/both/3600s | 0.7207 | 43.33 | 5.13 |
| place_size:p25 (sampled LRU) | 0.6601 | 36.13 | 1.22 |
| dqn:main (sampled LRU) | 0.6467 | 34.70 | 0.67 |

## Pre-registered criteria

* **D1:** dU(dqn:main@s3fifo - evict:s3fifo/redis/3600s) = **+0.0253 [+0.0047, +0.0496]**, better in **7 of 10** seeds -> **not met**: the mean and the CI clear zero, but the rule required >= 8 of 10 seeds. A narrow miss on the seed-count part.
* **D2 (frontier):** dOHR vs the envelope of all 82 non-learned references = -0.44 pp [-1.11, +0.21], beyond the frontier in 0/10 seeds -> **not met**.
* **D3 (strict, not gating):** against the best S3-FIFO reference chosen on these seeds (the size rule under S3-FIFO): dU = -0.0103 [-0.0246, +0.0085], 2/10 seeds -> the agent does not beat it (a tie within noise).
* **Verdict (pre-registered): NOT SUPPORTED.** No evaluation-seed run of this arm is made.

## Reading

* Swapping the base eviction to S3-FIFO lifts the agent by **+0.100 U (10/10 seeds)**: almost the whole gain over the sampled-LRU agent comes from the eviction rule, not from learning.
* On top of S3-FIFO the agent is **above the plain S3-FIFO fixed rule** (+0.025, 7/10 seeds) - the first time a specified-agent arm clears the mean-and-CI part of a criterion against a strong baseline - but a one-line size-placement rule under the same eviction is as good (0.7570 vs 0.7467, difference within noise), and nothing is beyond the frontier.
* The same arm on the REAL traces (Addendum R1/R2) was worse (c52 U 1.104 vs the S3-FIFO rule 1.254; c22 0.904 vs 0.941-0.955), so this dev-seed result is synthetic-only and fragile.
* Action mix of the agent on S3-FIFO: local 26%, redis 49%, both 25%; median chosen TTL 600 s.
