# Threats to validity (R-E13) — the twelve standard criticisms

Status of each criticism, what was done about it, and what remains. All results are on a SYNTHETIC workload; no
real-trace experiment has been run. Gate C3 (CartPole) was not met for the specified dueling + Double-DQN
architecture, so a hand-written-DQN correctness claim rests on C1 (equal to a numpy reference to 1e-7) and C2 (probes).

| # | Criticism | What was done | What remains / honest status |
|---|---|---|---|
| 1 | **Weak baselines** | 71 pre-registered baselines (fixed ladder x placement, statistics TTL, AIMD, random), 9 post-hoc placement rules (flagged), 4 bounds; E1 adds exact LRU, FIFO, SIEVE and S3-FIFO eviction (Addendum M11-E) | ARC, W-TinyLFU, LeCaR, 2Q, libCacheSim are NOT implemented. **The strong-eviction baselines beat the specified DQN at the primary capacity (U 0.753 vs 0.666, C-57); the DQN was not given a strong base eviction (arm C not run).** LRU/FIFO are reported as floors |
| 2 | **Method tuned, baselines not** | Baselines have fixed parameters set before evaluation (no tuning); the DQN had a frozen config, a development gate on separate seeds, and a disclosed CartPole tuning round (H1-H5) | No equal documented tuning budget per baseline; no offline-tuned baseline beyond the placement rules |
| 3 | **Single trace** | Synthetic generator plus TWO real Twitter clusters (cluster 52 parts 000-002, 5.7 h; cluster 22 part 000, 10 h), reported per trace (REAL_TRACE_R1/R2) | Two clusters of one system, key-sampled at 1% / 2%, staleness and latency modelled; not three real traces; nothing supports a claim about other production workloads |
| 4 | **Gains disappear at realistic cache sizes** | 1% of the footprint was nominated as the primary capacity in advance (M6-1); 1/5/25% evaluated; baselines-only curves at 0.1/0.5/1/5/10/25% (F1) | The DQN was fully evaluated at 1/5/25% and only partially (3-4 seeds) at 0.1/0.5/10% (`docs/M11G_CAPACITY_SWEEP.md`). At the primary capacity the DQN ties a size rule and loses to strong eviction |
| 5 | **No overhead accounting** | T5: measured decision cost (numpy inference, tracker state in bytes) | Metadata is not charged against capacity (R-E8 / T6 not run); overhead measured in a Python simulator, not a deployment |
| 6 | **Simulation only** | Event-driven simulator with configurable staleness regimes and measured stale reads | No Redis deployment, no sim-vs-deployment agreement (T9); the Redis demo is deferred. Network variance, Redis internals, serialisation cost are not modelled |
| 7 | **Trace replay misses feedback effects** | Stated: open-system replay, instant on-demand fill after a modelled fetch window | Client retries, timeouts and backend queueing are not modelled; no closed-loop experiment |
| 8 | **Metric is gameable** | Three-way fresh / stale / miss accounting; (OHR, stale-read rate) plane; equal total capacity; the scalar U is used only for selection and is not the headline | The dominance claim (INV-8) is NOT supported by any agent; U is partly an artefact of weights chosen by the author |
| 9 | **Point estimates from few runs** | 10 evaluation seeds (5 for the shift suite), paired-by-seed bootstrap CIs, Wilcoxon + Holm, IQM with stratified bootstrap, performance profiles, probability of improvement (R-E5/R-E6, Addendum S1) | The statistical family of Addendum S1 was chosen after the means were known (post-hoc, descriptive); 5-seed CIs are wide |
| 10 | **Overfitting to the trace** | Chronological fit/train/val/test split, no look-ahead (tested); evaluation seeds spent once; dev seeds separate; repairs need new addenda; cross-trace test between two real clusters (REAL_TRACE_R2: the bandit transfers with little loss) | No training-data-size sweep, no predictor-degradation sweep beyond M7; only two clusters |
| 11 | **Only works in a regime nobody deploys** | L1 = 10% of L2 fixed (Q-7); placement partition shown to be the lever (C-41) | No sidecar:Redis ratio sweep |
| 12 | **Adaptation claim asserted, not measured** | E3: four injected shifts, frozen and online variants, dip depth, recovery time, cumulative regret vs adaptive baselines (see `docs/M11_ESSENTIALS.md`) | 5 seeds; ARC/W-TinyLFU/LeCaR absent so the MD's exact comparison is not run; regret uses a best-in-hindsight baseline reference |

## Other threats specific to this study

* **Pre-registration discipline is part of the evidence.** Post-hoc additions (placement rules, Addendum S1, the
  dqn_vanilla arm) are labelled. A repair attempt (M9-e, same-key successor) failed its pre-registered criteria and is
  reported as a negative result.
* **Bootstrapping did not help in three independent seed sets** (dev 100-104, evaluation 0-9, repair 110-119): the gamma = 0
  arms were at least as good as gamma = 0.95. The cause is not established (information-limited features C-46, noisy
  targets C-48, budget, untuned hyper-parameters).
* **The weak point of the DQN claim is the C3 failure** (1/5 and 2/5 seeds), with the vanilla variant passing 4/5; the
  difference is not statistically distinguishable (Fisher p = 0.52), so no causal statement is made.
* **Cross-machine runs.** The M9-e repair run was split across two sessions on one PC; code hashes in `notes` differ
  because a report script was added in between (no `src/` change).
* **Hindsight reference in the shift study** (best baseline per window) is a moving, upward-biased reference; it is the same
  for every policy, so comparisons between policies are not biased by it, but absolute regret values are not meaningful.
