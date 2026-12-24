# M11-G - the three remaining capacities (0.1%, 0.5%, 10%): PARTIAL, stopped by the owner (2026-10-19)

**SYNTHETIC workload, `harsh` staleness, evaluation seeds, test slice. C3 (CartPole) was not met for the dueling+Double architecture - same caveat as every agent number.**
Plan: Addendum M11-G (written before any run). The owner stopped the run after the baselines were finished and 19 of the 60 planned agent trainings (4 of 10 seeds at 0.1% and 0.5%, 3 of 10 at 10%),
because the remaining ~2 hours of computing were not worth it for the panel demo. Nothing was tuned; nothing was changed after seeing results.

## What exists
* **Baselines, complete:** 79 non-learned policies x seeds 0-9 x {val, test} at 0.1%, 0.5% and 10% = 4,260 new rows, appended once to `results/results.csv` (now 9,920 rows; earlier rows untouched; duplicates skipped).
  Together with the earlier F1 rows and the 1/5/25% runs, the baselines now cover all six capacities.
* **Agents, partial:** `dqn:main` and `dqn:bandit`, 44 rows in `results/capacity_sweep.csv` (not appended to `results.csv`, to avoid averaging unequal seed sets by mistake).

## Partial agent results (paired on the seeds that exist; 95% bootstrap CI; test slice)
| capacity | arm (seeds) | dU vs random:45 | dU vs place_size:p25 | dU vs evict:s3fifo/redis/3600 | beyond the baseline frontier |
|---|---|---|---|---|---|
| 0.1% | dqn:main (4) | +0.038 [-0.009, +0.085] 3/4 | +0.049 [+0.001, +0.095] 3/4 | +0.002 [-0.031, +0.036] 2/4 | 0/4 |
| 0.1% | dqn:bandit (4) | +0.011 [-0.003, +0.025] 3/4 | +0.022 [+0.003, +0.041] 4/4 | -0.025 [-0.057, +0.001] 1/4 | 0/4 |
| 0.5% | dqn:main (4) | +0.010 [+0.002, +0.026] 4/4 | +0.000 [-0.014, +0.017] 1/4 | -0.104 [-0.113, -0.095] 0/4 | 0/4 |
| 0.5% | dqn:bandit (4) | +0.032 [+0.008, +0.062] 4/4 | +0.022 [-0.003, +0.054] 2/4 | -0.082 [-0.106, -0.040] 0/4 | 0/4 |
| 10% | dqn:main (3) | +0.000 [-0.040, +0.064] 1/3 | -0.126 [-0.209, -0.073] 0/3 | -0.053 [-0.086, -0.026] 0/3 | 0/3 |
| 10% | dqn:bandit (3) | +0.054 [+0.027, +0.068] 3/3 | -0.073 [-0.102, -0.048] 0/3 | +0.000 [-0.022, +0.020] 2/3 | 0/3 |

## Reading (cautious: 3-4 seeds, not the planned 10)
* Same ordering as at 1/5/25%: the agents are at or slightly above random choice, tie the S3-FIFO rule only at the smallest cache (0.1%) and at 10% for the gamma-0 arm, and lose to it at 0.5%.
* **No arm is beyond the baseline frontier** at any of the three capacities (0/4, 0/4, 0/3 seeds) - INV-8 stays unsupported.
* Because the seed sets are incomplete, none of these rows is a pre-registered verdict; the planned statements C1-C3 are NOT evaluated.

## Documented limit
The agent was fully evaluated (10 seeds) at 1%, 5% and 25%, and partially (3-4 seeds) at 0.1%, 0.5% and 10%; the baselines were evaluated at all six. To complete R-E3 run
`python scripts/run_capacity_sweep.py --procs 3` (resumable; about 2 more hours), then a six-capacity report.
