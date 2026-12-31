# M11 "essentials" suite (Addendum M11-E): results as they arrive

SYNTHETIC workload, `harsh` staleness, evaluation seeds 0-9 unless stated. C3 (CartPole) was not met for the
dueling+Double architecture; every DQN number carries that caveat. Pre-registration: `docs/PREREGISTRATION.md`
(Addendum M11-E, M11-E-a, M11-E-b).

## E1. Strong eviction baselines (done 2026-10-17)

New code: `src/rlcache/sim/eviction.py` (exact LRU, FIFO, SIEVE, S3-FIFO), wired into the simulator tiers
(default `sampled_lru` untouched); `tests/test_eviction.py` (14 tests: hand-traced SIEVE/S3-FIFO scenarios,
engine integration, invariants, default equivalence). Rows: 960 appended once to `results/results.csv`
(`scripts/run_eviction_baselines.py`, `scripts/append_results.py`): `evict:{lru,fifo,sieve,s3fifo}/{redis,both}/3600s`
at 1/5/25% (val+test) and the F1 baseline subset at 0.1/0.5/10% (test).

Test slice, mean over 10 seeds, redis placement, TTL 3600 s (U = selection utility):

| L2 | policy | OHR % | stale % | U |
|---|---|---:|---:|---:|
| 1% | evict:lru | 33.4 | 0.66 | 0.6323 |
| 1% | evict:sieve | 42.7 | 2.10 | 0.7473 |
| 1% | **evict:s3fifo** | **44.1** | 3.43 | **0.7530** |
| 1% | place_size:p25 (sampled LRU) | 36.3 | 0.77 | 0.6676 |
| 1% | dqn:main (sampled LRU) | 36.3 | 0.76 | 0.6655 |
| 5% | evict:s3fifo | 63.9 | 5.94 | 0.9852 |
| 5% | place_size:p25 | 63.3 | 2.77 | 0.9963 |
| 25% | evict:s3fifo | 83.0 | 8.25 | 1.2104 |
| 25% | place_size:p25 | 80.6 | 4.33 | 1.1995 |

* **At the primary 1% capacity a plain S3-FIFO or SIEVE cache with a fixed 1-hour TTL beats the specified DQN by
  about +0.09 U and +8 OHR points** (the DQN and all earlier baselines used sampled-LRU eviction). This is the
  "beat a thirty-line FIFO variant" burden of proof from the MD, and the DQN does not meet it on this workload.
  The extra hits cost staleness (3.4% vs 0.8% stale reads), so the comparison in the (OHR, stale) plane matters:
* dOHR versus the baseline envelope, old set vs with strong eviction (`scripts/envelope_update.py`): dqn:main at 1%
  moves from +0.54 pp [-0.52, +1.78] to -1.05 pp [-2.50, +0.36]; no agent is beyond the frontier in any seed at any
  capacity, with or without the new baselines. INV-8 remains unsupported.
* Not done: the DQN running on top of SIEVE/S3-FIFO (joint arm C), ARC / W-TinyLFU / LeCaR / libCacheSim.

## E2. w_stale sweep at the primary capacity (done 2026-10-17)

40 new trainings (w_stale 1.5, 2, 5, 10; 3 = the existing `dqn:main`), specified architecture, evaluation seeds 0-9, 1% capacity,
3,383 s on 5 processes; 80 rows appended once to `results/results.csv` (now 5,660). Amendment M11-E-a replaced the sweep value 1 by 1.5
(C-56). Report: `python scripts/wsweep_report.py`. Test slice, mean over 10 seeds:

| w_stale | OHR % | stale % | U | dOHR vs envelope (all baselines incl. strong eviction) [95% CI] | seeds beyond |
|---:|---:|---:|---:|---|---:|
| 1.5 | 33.92 | 0.531 | 0.6378 | -1.71 pp [-2.95, -0.77] | 0/10 |
| 2 | 33.86 | 0.667 | 0.6362 | -2.42 pp [-6.08, -0.33] | 0/10 |
| 3 (existing) | 36.25 | 0.756 | 0.6655 | -1.05 pp [-2.50, +0.36] | 0/10 |
| 5 | 35.60 | 0.822 | 0.6559 | -1.18 pp [-2.89, +0.57] | 0/10 |
| 10 | 35.63 | 0.960 | 0.6583 | -0.87 pp [-2.68, +1.03] | 0/10 |

* **S1 (more weight on staleness -> fewer stale reads): NOT SUPPORTED, and the trend is the OPPOSITE way.** Spearman rho between w_stale and
  mean stale rate = +1.00 (stale rises from 0.53% to 0.96% as the penalty rises); stale(w=10) - stale(w=1.5) = +0.43 pp [-0.09, +1.25].
  The CI includes 0, so the size of the effect is not established, but the direction is the reverse of the design intent. The cause was not
  investigated (candidates, untested: the learner-facing reward is scaled by 1/100 and clipped, stale cost is a small share of the return
  at 1% capacity, and the features carry little TTL information - C-46).
* **S2 (frontier attempt / INV-8): NOT SUPPORTED.** No weight puts the agent beyond the baseline envelope in any seed (0/10 everywhere).
* Practical reading: the stale-weight knob does not give a controllable trade-off curve in this agent at 1% capacity, which weakens the
  thesis claim that the reward weights steer the hit-ratio / staleness operating point.


## E3. Workload-shift experiments (done 2026-10-17)

20 jobs (4 shifts x seeds 0-4), 1% capacity, shift at request index ~0.88 N (Amendments M11-E-b), 3,793 s on 5 processes. Per job: `dqn:main` and
`dqn:bandit` trained on the pre-shift world, evaluated FROZEN and ONLINE, plus 9 non-learned policies. Outputs: `results/shift/*.json`,
`python scripts/shift_report.py` -> `results/shift_report.json`, `results/artifacts/T7_adaptation.txt`, `F7_adaptation.png`.

**Pre-registered criteria**
* **A1 (adaptation claim): NOT SUPPORTED.** `dqn:main` online had HIGHER cumulative regret than `place_size:p25` on perm / flash / diurnal
  (+0.26, +0.24, +0.19; CIs above 0; write10 +0.05, CI includes 0) and much higher than SIEVE (+0.96 to +1.08) and S3-FIFO (+1.15 to +1.26) on all four
  shifts. It beat only `aimd:a60/b0.5` (a weak baseline). Pre-shift hit ratio was also 0.5-1.6 points below `place_size:p25`. 0 of 4 shifts passed.
* **A2 (the TTL action does work under the write-rate x10 shift): NOT SUPPORTED, opposite direction.** Median chosen TTL after minus before
  = +144 s [-46, +382] frozen, +144 s [+0, +336] online: the agent did not shorten TTLs when keys became ten times more volatile.

**Reading**
* The shifts barely move hit ratio for any policy (dips of 1-4 points, up to 6.7 for the frozen agent on the permutation; the flash crowd actually raises it temporarily), so recovery times are short
  and mostly noise. The strong-eviction baselines (S3-FIFO, SIEVE) stay 7-10 points above every learned agent before, during and after every shift.
* Online learning (epsilon 0.1) helped the specified agent relative to frozen on the permutation shift (dip 6.65 -> 4.06 pp) and in cumulative regret on three of four shifts (worse on diurnal),
  but not enough to change any pre-registered verdict.
* Caveats: 5 seeds per shift; best-in-hindsight reference regret is dominated by S3-FIFO by construction (its own regret is ~0); ARC, W-TinyLFU and
  LeCaR were not implemented, so the MD's exact comparison was not run; synthetic workload with `write_interval_median_s = 28,800` (not comparable
  with the main tables); C3 caveat applies.

## E4. Artefacts

`python scripts/make_artifacts.py` regenerates T1, T3, T4, T5, F1, F3-F6 (and calls `make_f2_t2.py` and `shift_report.py` for T2, F2, T7, F7) into
`results/artifacts/`; `INDEX.md` lists what was NOT produced and why (T6, T8, T9, F8-F11). Threats to validity: `docs/THREATS_TO_VALIDITY.md`.

## Summary of the essentials suite

| Question | Pre-registered criterion | Result |
|---|---|---|
| Does a strong eviction rule change the comparison? (E1) | none (reference points) | **Yes**: S3-FIFO / SIEVE at 1% beat the specified DQN by about +0.09 U (C-57) |
| Does the stale weight steer the trade-off? (E2, S1) | rho <= -0.8 and CI below 0 | **No**, trend reversed (rho = +1.00) |
| Is any agent beyond the baseline frontier? (E2, S2) | >= 8/10 seeds, CI lower > 0 | **No** (0/10 everywhere) |
| Does the agent adapt better than baselines? (E3, A1) | >= 2 of 4 shifts | **No** (0/4) |
| Does the agent cut TTLs when keys get more volatile? (E3, A2) | CI of the change below 0 | **No** |
