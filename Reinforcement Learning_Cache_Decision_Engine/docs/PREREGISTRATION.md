# Pre-registration (made 2026-10-15, before any learned-agent run)

Status: **no DQN, tabular-Q or bandit agent has been trained or evaluated at the time of
writing.** The only measurements that exist are fixed-rule simulator diagnostics on synthetic
data (`docs/M4_SIM_DIAGNOSTIC.md`, `docs/PLACEMENT_SIGNAL.md`).

## 1. Primary staleness regime (decided by the owner, 2026-10-15)

| arm | role | mode | `p_inv_l1` | `d_inv_l1` (s) | `p_bypass` |
|---|---|---|---:|---:|---:|
| **harsh** | **PRIMARY** | `lossy` | 0.2 | 10 | 0.3 |
| lossy | declared sensitivity arm | `lossy` | 0.5 | 2 | 0.05 |
| ttl_only | declared sensitivity arm | `ttl_only` | — | — | — |

* `harsh` is the built-in default of `Config()` (`config.STALENESS_PRESETS["harsh"]`).
* All three arms are reported for every headline comparison, whichever way they come out.
* The parameter values are placeholders chosen to represent "invalidation often fails or is
  late"; they are **not calibrated to any real system**. The real LMS/Redis invalidation
  reliability is an open question for the supervisor (Q-8).
* A `perfect`-invalidation arm exists as a unit-test endpoint (stale ≡ 0), not as a result arm.

## 2. Disclosure about how this regime was chosen

The choice was made *after* the fixed-rule signal scan in `docs/PLACEMENT_SIGNAL.md`, which
showed the TTL dimension carries far more usable signal when invalidation is unreliable
(`harsh`: +0.027 utility/read per-class; `lossy` default: +0.001…+0.004). It is therefore
pre-registered with respect to **learned-agent results**, not blind to the simulator's
behaviour. The reason for preferring it is that the research question (INV-8: Pareto
dominance in the (hit ratio, stale-read rate) plane from TTL + placement) is only non-trivial
when staleness has teeth; the `lossy` default and `ttl_only` arms bound the conclusion from
both sides.

## 3. What is committed to be reported regardless of outcome

* Results in all three arms, with `data_source` (synthetic / twitter_real) on every row.
* Placement-dimension findings including the expected "small / dominated" result (C-37).
* Any arm in which the learned agent fails to beat the best fixed TTL ladder point.
* Real-trace results only when full multi-hour shards exist (`docs/DATA_ACCESS.md`).

## 4. Still open (must be fixed before the first learned-agent run)

* **Q-7**: the "realistic" capacity that is the primary endpoint (proposal: L2 = 1% of unique
  footprint, L1 = 10% of L2). The signal studies show TTL has little room at ≤5% capacity, so
  this choice matters and is the owner's to make.
* **Reward scaling** (D-10 clip check) — decided by the pre-declared alignment criterion in
  `docs/REWARD_SCALING.md`, using development seeds 100–102 only.
* Evaluation seeds are 0–9; development seeds are 100+ and are never reported as results.

---

# Addendum M6 — primary capacity, evaluation protocol, baseline set (written 2026-10-15,
# BEFORE `scripts/run_baselines.py` exists or has been run)

Status at writing: no baseline has been evaluated on any evaluation seed or on any split.
Development scans (`docs/M4_SIM_DIAGNOSTIC.md`, `docs/PLACEMENT_SIGNAL.md`,
`docs/REWARD_SCALING.md`) used capacities 5% and 25% on seeds 0–2 or 100–102; the 1% capacity
named below has NEVER been simulated.

## M6-1. Primary capacity (closes Q-7)

**L2 = 1% of the trace's unique-object footprint (bytes); L1 = 10% of L2; staleness `harsh`.**

* Why this value: it is the value proposed in `IMPLEMENTATION_DECISIONS.md` Q-7 on 2026-10-14,
  before any simulator or experiment existed. (The MD only requires that one capacity be
  nominated in advance and lists 1% as one of six sweep points; it does not single out a
  value. "Realistic for a sidecar + shared cache" is the author's judgement, not a sourced
  figure.) It was **not** chosen from results, and it is the only candidate among {1, 5, 25}%
  for which I have seen no results.
* Honest cost, stated now: my own earlier scans found that at small capacities capacity evictions
  dominate TTL for the hit ratio (5%: every TTL ≥ 120 s gives the same OHR), so the primary
  endpoint is where a TTL-conditioned policy has the *least* room to raise hit ratio. Shorter
  TTLs may still lower staleness almost for free there, which is exactly the (hit ratio,
  stale-read) trade-off INV-8 is about, but a null result at the primary capacity is a real
  possibility and will be reported as such.
* **Secondary capacities, always reported alongside:** L2 = 5% and L2 = 25% (L1 = 10% of L2).
  The six-capacity sweep {0.1, 0.5, 1, 5, 10, 25}% is M11.
* Nothing about the primary capacity may be changed after baseline or agent results exist.
  If the 1% results are degenerate (e.g. L1 holds ≈ 4 objects), that is documented, not fixed
  by re-nominating a capacity.

## M6-2. Evaluation protocol

* Workload: `WorkloadConfig()` defaults (D-22), **evaluation seeds 0–9** (each seed is a distinct
  trace; the simulator seed equals the workload seed). Development seeds ≥ 100 stay off the
  results table.
* Split (D-8): predictor/statistics fit on request indices [0, 30%); validation [70%, 80%);
  **test [80%, 100%]**. Each evaluation run starts with a cold cache at the slice start, and the
  first 10% of the slice is excluded from the metrics (R-E2, fixed-fraction variant). The
  "filled k times" warm-up variant is a sensitivity check, not part of the primary table.
* Capacity is computed from the footprint of the WHOLE trace (a design parameter, not a learned
  quantity); it is the same for every policy (equal total capacity: L1 + L2).
* Cumulative reward is never reported next to heuristics. The scalar `U` (hit + latency −
  staleness, weights 1.0 / 0.5 / 3.0) is used only to select within a baseline family on the
  validation slice.

## M6-3. Baseline set (frozen list; every point is evaluated, none is dropped)

| family | points | notes |
|---|---:|---|
| `fixed` | 45 | every (placement, TTL bucket, priority) flat action; covers the "fixed-TTL ladder × placements" and the priority arms |
| `random` | 1 | uniform over the 45 actions (R-B1) |
| `stat_ttl` | 6 | per-key inter-write gap {mean, median, p10} from the fit slice, snapped to the nearest bucket in log space; placement {redis, both}; keys with no gap history get 3600 s |
| `pred_ttl` | 2 | the predictor's `predicted_ttl` snapped to a bucket (R-B6); placement {redis, both} |
| `aimd` | 4 | per-key TTL: +α s on a fresh-served insertion, ×β on any stale read; (α, β) ∈ {60, 300} × {0.5, 0.25}, start 120 s, placement redis |
| bounds (`policy_class = "bound"`) | 4 | zero-stale oracle TTL (placement redis, both: largest bucket ≤ time to next write); TTL-constrained Belady and plain Belady (unit-size object bound at equal capacity in objects) |

Total 58 learnable-free points + bounds. The tuning budget is therefore equal and explicit:
every family's whole grid is evaluated on test and enters the frontier; per-family scalar
comparisons use the grid point with the highest validation `U` (`best_by_val`).

## M6-4. Frontier and the primary statistic for any later learned agent

* Plane: x = stale-read rate (stale / reads), y = object hit ratio (hits / reads), per seed.
* **Baseline frontier** = the upper-left Pareto set of all non-bound baseline points, and its
  **upper concave envelope** ("randomised fixed policies": mixing two fixed policies per decision
  attains the segment between them, so a learned policy has to beat this, not just the
  staircase). Bounds are plotted but never enter the frontier.
* **Primary statistic**: `ΔOHR(s) = OHR_agent − OHR_frontier(stale_agent)` on the concave
  envelope (envelope extended horizontally to the right of its last vertex). For an agent whose
  stale rate is below every baseline's, the comparison is against the lowest-stale vertex and is
  reported as "beyond frontier" with its own flag. Paired by seed; summarised by the mean over
  the 10 seeds with a bootstrap 95% CI of the paired difference (rliable IQM etc. arrive in M11).
* "Pareto-dominates" is reported with both definitions (step set and envelope) and never
  collapsed into one number.

## M6-5. Not allowed after results exist

Editing the grids, dropping a point, changing the capacity, the staleness regime, the warm-up
fraction, the seeds, or the definition of the primary statistic. A baseline added later is
labelled `post-hoc` in `results.csv` (`notes`) and in every table that includes it.

---

# Addendum M6-B — nine post-hoc placement baselines (written 2026-10-15, BEFORE any
# evaluation seed 0–9 has been run; results.csv does not exist yet)

**Why this addendum exists.** After the first development run (seed 100 only, L2 = 1%) I found
that `random:45` beat every one of the 45 fixed actions (OHR 0.344 vs ≤ 0.331 on the test
slice). A diagnostic (`scratch/random_diag.py`, dev seed 100) attributed the gain to
**placement mixing**: random over placements alone gives 0.344, random over TTL alone 0.325,
random over priority alone 0.335, fixed `redis` 0.3285. Mixing `local` and `redis` entries uses
L1 and L2 as disjoint capacity, which no fixed action can (`redis` strands L1; `both`
duplicates). At 1% capacity the hit ratio is steep in capacity, so +10% effective capacity is
worth ≈ +1.6 pp OHR.

A baseline set without deliberate capacity-partitioning rules would therefore make a learned
policy look better than it is. The MD's placement lattice (R-B4: size threshold, frequency
threshold, hash-style partition) is the standard answer. Adding them makes the frontier
**harder** to beat, so this is the conservative direction; it is still a change made after
seeing a development result, so it is disclosed here and labelled.

| family | points | rule (TTL 600 s, normal priority) |
|---|---:|---|
| `place_hash` | 3 | a fixed fraction f ∈ {0.10, 0.25, 0.50} of keys (by a stable hash of the key id) go to `local`, the rest to `redis` |
| `place_size` | 3 | objects no larger than the {25th, 50th, 75th} percentile object size of the fit slice go to `local`, larger to `redis` |
| `place_freq` | 3 | `local` if the key was requested ≥ k ∈ {2, 3, 5} times in the last 1000 requests, else `redis` |

* All nine are flagged `post-hoc` in the `notes` column of `results.csv` and in every table.
* They join the baseline frontier like any other heuristic point (M6-4); `best_by_val` still
  picks one point per family on the validation slice.
* Frozen list size becomes 67 heuristic points + 4 bounds. No other point may be added.
* The dev-seed diagnostic itself is not a result and is not in `results.csv`.

**Consequence for the primary endpoint, stated now.** At L2 = 1% the TTL dimension is nearly
inert for both axes (every TTL ≥ 30 s gives the same OHR to three decimals; stale-read rate is
~0.04–0.06% for all of them), so the primary endpoint is mostly a test of *placement* and of
capacity use, not of TTL. The 5% and 25% arms (always reported) are where TTL has room. The
headline INV-8 claim may therefore be answered differently at different capacities, and the
write-up will say so.

---

# Addendum M7 — the no-DQN signal test (written 2026-10-15, BEFORE any M7 code exists or runs)

## Purpose

The MD's "cheat-agent test": if a policy that is handed an accurate predictor does not do
visibly better than the same policy handed an uninformative one, the features carry no signal
and no RL algorithm will help — so DQN work must stop and the features be fixed first. This test
is deliberately agent-free so a negative result cannot be blamed on a learner.

## Test policy and manipulation

* Policy: `pred_ttl:redis` (TTL = the bucket nearest the key's `predicted_ttl`, placement redis,
  normal priority). It is the simplest statistic-driven TTL rule and the one whose input is
  exactly the predictor feature (#9) the agent will see.
* Manipulation: `PredictorTables.fit(trace, fit_end)` (causal, fit slice only) degraded with
  `with_accuracy(a, rng, mode="mixture")`, a ∈ {0, 0.25, 0.5, 0.75, 1.0}. `mixture` preserves the
  marginal distribution exactly (C-33), so a change in outcome cannot be a change of input scale.
  The literal `interpolate` mode is reported as a secondary column only.
* a = 1.0 is the *fitted* (causal) predictor, not an oracle; a = 0 is a random permutation of its
  values across keys.

## Data and seeds

* **Development seeds 100–109** (ten distinct traces, `WorkloadConfig()` defaults). The
  evaluation seeds 0–9 are NOT touched by M7.
* Arm `harsh`; test slice [80%, 100%], cold start, first 10% excluded; simulator seed = trace seed
  (common random numbers across accuracies, so differences are paired).
* Capacities: **1% (primary, gating)**, 5% and 25% (reported; used only by the decision rule below).

## Gating criteria (all four must hold at the primary capacity)

Per seed `s`: `d_s = stale_rate(a=0) − stale_rate(a=1)`, `r_s = d_s / stale_rate(a=0)`.

| id | criterion |
|---|---|
| G1 | mean(d) > 0 and the 95% paired-bootstrap percentile CI (10,000 resamples, fixed RNG seed 0) has a lower bound > 0 |
| G2 | d_s > 0 in at least 8 of the 10 seeds |
| G3 | mean relative reduction mean(r_s) ≥ 0.20 (seeds with stale_rate(a=0) = 0 are excluded from this mean and counted) |
| G4 | mean[OHR(a=1) − OHR(a=0)] ≥ −0.01 (the accurate predictor must not buy lower staleness by giving up hit ratio) |

Non-gating, always reported: Spearman correlation between accuracy and seed-mean stale rate over
the 5 levels (dose response); the same four statistics at 5% and 25%; the `interpolate` column.

## Decision rule (fixed now)

* **PASS** — G1–G4 hold at 1%: proceed to M8 with the feature set as is.
* **PARTIAL** — G1–G4 fail at 1% but hold at BOTH 5% and 25%: proceed, but the write-up must say
  the primary endpoint carries no usable TTL-prediction signal (consistent with C-41: TTL is
  nearly inert at 1% capacity) and the 5%/25% arms become the evidence for the TTL claim.
* **FAIL** — G1–G4 fail at 1% and at least one of 5%/25% also fails: **stop agent work**;
  investigate predictor, generator and features before M8. No agent result may be produced.

## Secondary diagnostic (non-gating): do the 19 observation features predict the ideal TTL?

On dev seeds 100–102: collect `(obs, y)` at every decision of a `random:45` run on the training
slice [30%, 70%) and on the test slice, with `y = log1p(min(time to the key's next write, 3600 s))`
(the zero-stale TTL target; uses the future, for LABELS only). Fit a 2-hidden-layer MLP (64, 64)
on the training slice and report held-out R² on the test slice for: full observation with
a = 1.0; the same with a = 0.0; and with the three predictor features (#9, #10, #19) zeroed.
"Supportive" if R²(a = 1) − R²(a = 0) ≥ 0.05. This tests the *observations*, which the heuristic
above does not.

## Not allowed after results exist

Changing the policy, the accuracy grid, the seeds, the thresholds or the decision rule; adding
seeds to rescue a failing criterion. A repaired feature/predictor requires a NEW addendum and a
fresh set of development seeds (110–119), with the failed run kept in the record.

---

# Addendum M8 — tabular Q-learning (written 2026-10-15, BEFORE any agent code exists)

Context: M7 outcome was PARTIAL (`docs/M7_SIGNAL_TEST.md`); PyTorch is blocked on this machine
(C-47), so M9 cannot run, but tabular Q needs only numpy.

## Agent (R-L12, frozen)

* State: the five features `utilisation, hit_ratio, count_1000, volatility, predicted_ttl` (indices
  from `TABULAR_FEATURE_IDX`) of the normalised 19-vector, each into 4 bins → 4⁵ = 1024 states; 45 actions.
* Update: `Q[s,a] += α (r + γ max_a' Q[s',a'] − Q[s,a])`, α = 0.1, γ = 0.95 per decision (D-11),
  `r` = learner-facing reward `clip(raw/100, ±10)` (D-32); transitions assembled by D-9 (s' = next
  decision's observation); no `done`.
* Exploration: ε-greedy, ε 1.0 → 0.1 linearly over the first 30% of training decisions, then held at 0.1.
* Training budget: 300,000 decisions per (seed, capacity) by replaying the training slice
  [30%, 70%) from a cold cache as many times as needed (each replay restarts the simulator; the
  Q-table, normaliser and ε schedule persist; no terminal flag).
* **Calibration pass (before learning, training slice only):** a `random:45` run over the first
  40,000 requests of the training slice fits the normaliser (then FROZEN) and the bin edges.
* **Discretisations (both pre-registered):**
  * `qbin` — PRIMARY: equal-frequency bins; edges are the 25/50/75th percentiles of each feature
    over the calibration pass. This is this project's own construction: the MD's literal
    equal-width bins on [0, 1] are expected to degenerate (count_1000 = count/1000 and volatility
    are almost always in the lowest bin).
  * `ewidth` — the MD-literal equal-width bins; reported as the ablation that shows the
    degeneration (state-coverage figure).
* **Greedy evaluation:** ε = 0, Q frozen, cold start, 10% warm-up excluded, predictor = the fitted
  causal tables. A state never visited in training (all-zero visit count) falls back to the
  visit-weighted global-best action — stated so an untrained row cannot silently choose action 0.
* **Contextual-bandit arm (R-L13):** `qbin` with γ = 0, otherwise identical (`tabq:bandit`).

## Gate (dev seeds 100–109, validation slice, paired by seed)

`ΔU = U(tabq:qbin, greedy) − U(random:45)` with the same simulator seed.
Pass at a capacity iff mean ΔU > 0 AND the 95% paired-bootstrap CI (10,000 resamples, RNG seed 0)
has lower bound > 0 AND ΔU > 0 in ≥ 8 of 10 seeds.

* **PASS**: holds at the primary 1%. **PARTIAL**: fails at 1% but holds at 5% AND 25%.
* **FAIL**: otherwise → no evaluation-seed run; investigate on development seeds first.
* This is the §9 "beats random" bar, a LOW bar by design. Comparison against the best fixed
  action and against the baseline frontier is reported but is not part of the gate; the MD
  expects tabular Q to lose to the function-approximation agent and to be roughly a fixed-TTL
  heuristic.

## Evaluation-seed run (only if PASS or PARTIAL; once)

Seeds 0–9 × capacities {1%, 5%, 25%} × variants {`tabq:qbin`, `tabq:ewidth`, `tabq:bandit`} ×
splits {val, test}, arm `harsh`; per-(seed, capacity) training on that seed's training slice;
rows appended to `results/results.csv` with `policy_class = learned`, `family = tabular_q`.
Reported with the pre-registered per-seed paired ΔOHR statistic against the envelope of the
non-bound heuristics (M6-4) and with the placement-rule baselines of Addendum M6-B alongside.
No hyper-parameter (α, γ, ε, bins, budget) may be changed after the development gate is read.

## Amendment M8-a (written before any M8 run; no agent result existed)

* **Greedy eligibility.** At greedy-evaluation time only actions that received at least one
  Q-update in that state are eligible; if no action in the state has been tried, the fallback is
  the visit-weighted global-best action (as already stated for unvisited states). Reason: the
  scaled per-decision rewards are mostly slightly negative (a miss with no later hits gives
  ≈ −0.01), so the initial Q = 0 of an untried action would otherwise beat every tried action and
  the "greedy" policy would be an arbitrary untried action. During TRAINING the argmax runs over
  all 45 actions (the optimism then encourages trying them).
* Everything else in Addendum M8 is unchanged. The criterion, seeds, capacities and decision rule
  are as written above.


---

# Addendum M9 — Double Dueling DQN, run on Google Colab (written 2026-10-15, BEFORE any DQN
# code exists and before anything has been run)

## Where things run

* PyTorch cannot be imported on the development machine (C-47). The PyTorch code is therefore
  WRITTEN locally and EXECUTED on Colab (free CPU runtime). Nothing the PyTorch code produces
  counts as evidence until it has run there.
* To limit what can be wrong only on Colab, a pure-numpy reference learner with the same
  network, loss and optimiser formulas is written alongside; the PyTorch learner must match it
  numerically (gate C1) and the training driver is exercised locally with the numpy learner.
* Each Colab run prints the SHA-256 of the code bundle it ran, so results are tied to code.

## Method (frozen; these are the `DQNConfig` defaults, R-L1..R-L5)

MLP 19 → 128 → 128 → dueling heads (V: 1, A: 45), ReLU, `Q = V + A − mean(A)`; Double-DQN
target (online net picks the argmax, target net evaluates); Huber loss; AdamW (lr 2.5e-4,
amsgrad, weight decay 0.01 = the library default); gradient-norm clip 10; batch 128; replay
200,000 (numpy ring buffer, own seeded RNG); γ = 0.95 per decision (D-11); learning_starts
10,000 decisions; one gradient step every 4 decisions; soft target update τ = 0.005 after every
gradient step; ε 1.0 → 0.1 linearly over the first 30% of 300,000 decisions, then 0.1; 1-step
returns, no prioritised replay (D-12). State, action, reward, transition assembly, calibration
pass and frozen normaliser are exactly those of M8 (D-9, D-32, Addendum M8). Greedy
evaluation uses a numpy forward pass from the exported weights (R-L15), ε = 0, frozen
normaliser, cold start, 10% warm-up excluded.

Variants: `dqn` (γ = 0.95) and `dqn_bandit` (γ = 0, otherwise identical; R-L13).

## Correctness gates — must pass before ANY cache result is produced or reported

| id | gate |
|---|---|
| C1 | PyTorch learner vs numpy reference on identical weights and batch: forward Q max abs diff < 1e-5; Huber loss relative diff < 1e-4; every gradient relative diff (max-norm) < 1e-3; after 5 AdamW steps from identical weights, max abs weight diff < 1e-4 |
| C2 | Probe environments 1–5 (below): every learned Q within 0.05 of its hand-computed value, for seeds 0, 1, 2 with the PyTorch learner |
| C3 | CartPole-v1, hand-written DQN, 5 seeds × 100,000 steps: mean greedy return over the last 10 evaluation episodes ≥ 300 in at least 3 of 5 seeds. (Non-gating: a Stable-Baselines3 DQN curve if installed.) This checks the learner, not the cache problem; CartPole hyper-parameters are its own and are not reused. |

If C1 or C2 fails the PyTorch code has a defect: fixing it is allowed (and logged), the gates
re-run, and no cache experiment is run in between. Hyper-parameters stay as frozen above.

Probe environments (own definitions; the MD's probe 3 reuses the same observation on both
steps, which aliases the two states, so the second observation here is distinct):
1. one observation (0), one action, reward +1, then terminal → Q = 1.
2. observation ±1 (random), one action, reward = observation → Q(±1) = ±1.
3. observation 0 then 1, one action, reward 0 then +1 (terminal) → Q(0) = γ, Q(1) = 1.
4. observation 0, two actions, reward −1 / +1 → Q = (−1, +1).
5. observation ±1, two actions, reward +1 if action = (observation > 0) else −1 → Q(+1) = (−1, +1), Q(−1) = (+1, −1).

## Development gate (only after C1–C3 pass): seeds 100–104, validation slice, paired by seed

`ΔU = U(dqn, greedy) − U(random:45)`, same simulator seed, per capacity c ∈ {1%, 5%, 25%}.
Pass at c iff mean ΔU > 0 AND the 95% paired-bootstrap CI (10,000 resamples, RNG seed 0) has
lower bound > 0 AND ΔU > 0 in at least 4 of the 5 seeds.
**Power note:** with 5 seeds this is a weaker test than M8's 10; it is what the Colab budget
allows for the gate. The evaluation-seed run uses 10.

* **PASS**: holds at 1%. **PARTIAL**: fails at 1% but holds at 5% and 25%. **FAIL**: otherwise
  → no evaluation-seed run.
* Reported alongside, NOT gating: ΔU against `tabq:qbin`, `tabq:bandit`, `place_size:p25` and
  `fixed:redis/3600s`; collapse flag (ΔU vs random < −0.05) at each capacity; the bootstrapped
  vs bandit comparison.

## Evaluation-seed run (only on PASS/PARTIAL, once)

Seeds 0–9 × capacities {1%, 5%, 25%} × {`dqn`, `dqn_bandit`} × {val, test}, arm `harsh`;
rows appended to `results/results.csv` (`policy_class = learned`, `family = dqn`), reported with
the M6-4 paired statistic, the stale delta and a two-axis dominance check (C-49).

## What this experiment can and cannot show (stated before running)

* M8 and C-48 predict that a bootstrapped learner may be noisy because `s'` is the next
  decision of an arbitrary key; `dqn_bandit` is included for exactly that reason. A DQN that
  does no better than the tabular agent or the size rule is a plausible, reportable outcome.
* The 19 features contain little TTL information beyond the three predictor features (C-46),
  so TTL skill is capped by the fit-once predictor regardless of the learner.
* Nothing here tests real traces.

## Not allowed after the development gate is read

Changing any hyper-parameter, the budget, the variants, seeds or capacities. A repaired method
needs a new addendum and fresh development seeds (110–119).

## Amendment M9-a — venue (written 2026-10-15 after the code was written, before ANY DQN gate or
## experiment has been run)

* While verifying the Colab bundle (a clean unzip of the project run through the test suite) it
  turned out that PyTorch imports and runs from the relocated environment
  `E:\Research\New folder\.venv` (torch 2.14.1+cpu); the Application Control block of C-47 was
  specific to the previous path. Nothing was moved or modified by the assistant.
* Consequence: gates C1–C3, the development gate and the evaluation-seed run may be executed on
  the development machine (12 cores) instead of Colab. The Colab bundle
  (`colab_bundle/`) remains a supported fallback and is byte-for-byte the same code.
* Nothing else in Addendum M9 changes: method, gates, thresholds, seeds, capacities, decision
  rule. The development gate keeps its 5-seed design (it is a pre-registered design choice, not a
  consequence of the venue).
* Each result row records the SHA-256 of the code that produced it (`notes`, `code=`).

## Amendment M9-b — gate C3 first attempt FAILED; CartPole tuning procedure (written 2026-10-16,
## before any CartPole re-run or any cache-experiment run)

**Record of the failed attempt (kept):** preset H1 (lr 5e-4, τ 0.01 per gradient step,
gradient step every 2 env steps, batch 128, γ 0.99, buffer 50k, learning_starts 1,000, ε 1 → 0.05
over 30%), seeds 0–4, 100,000 steps, torch learner: final mean greedy returns
500.0, 256.5, 24.3, 83.3, 91.1 → **1 of 5 seeds ≥ 300; C3 not met.** The numpy reference learner
under the same preset gave 500.0 and 93.3 on seeds 0–1. Learning curves show repeated returns of
500 followed by collapses, i.e. instability of the preset, not an inability to learn. C1
(numerical equivalence to 1e-7) and C2 (probes) passed, so the learner's arithmetic is not in question.

**What may change.** CartPole hyper-parameters only (the pre-registration states they are its
own). Nothing about the cache experiment (`DQNConfig`, budget, variants, seeds, capacities).

**Procedure (fixed now):**
1. Candidate presets, exhaustively these four: H1 (above, failed), H2 = H1 with lr 2.5e-4,
   τ 0.005, gradient step every 4 env steps; H3 = H2 with gradient step every env step and batch
   64; H4 = H2 with learning_starts 5,000 and ε decayed over 50%.
2. Tuning seeds 10–14 (NOT the gate seeds 0–4), 100,000 steps each; the score is the mean final
   greedy return over the 5 tuning seeds; ties go to the lower id.
3. The best preset is then run ONCE on the gate seeds 0–4 and judged by the unchanged C3 rule
   (≥ 300 in ≥ 3 of 5). If it still fails, C3 is recorded as failed and the cache experiments
   proceed only with an explicit statement of that failure and the owner's decision.

C1 and C2 are not re-run (their results do not depend on CartPole settings).

## Amendment M9-c — ONE published-recipe CartPole attempt (written 2026-10-16, BEFORE its code
## exists and before it has been run; owner chose "option B" after C3 failed)

**Status going in:** C1 PASS, C2 PASS, C3 FAILED (Amendment M9-b: 1/5 on gate seeds with H1; the
four pre-declared presets scored 227 / 142 / 175 / 95 mean final return on tuning seeds). No
cache DQN result exists.

**Recipe.** RL-Baselines3-Zoo `hyperparams/dqn.yml`, entry `CartPole-v1` (labelled "Almost
Tuned"; values read from the source on 2026-10-16): n_timesteps 5e4, learning_rate 2.3e-3,
batch_size 64, buffer_size 100000, learning_starts 1000, gamma 0.99, target_update_interval 10,
train_freq 256, gradient_steps 128, exploration_fraction 0.16, exploration_final_eps 0.04,
net_arch [256, 256].

**Preset H5 (frozen now)** = that recipe implemented in this learner:
* hidden 256 (two layers), lr 2.3e-3, batch 64, buffer 100,000, learning_starts 1,000, γ 0.99;
* data collection / update cadence: after every 256 environment steps do 128 gradient steps
  (train_freq / gradient_steps); the target network is HARD-copied every 10 environment steps
  (target_update_interval, τ = 1); ε linear 1.0 → 0.04 over the first 16% of the run;
* gradient-norm clip 10, AdamW weight decay 0 (= Adam) with amsgrad (the same optimiser settings
  as the cache agent; the recipe uses plain Adam without amsgrad);
* architecture flags of the CACHE agent: dueling heads and Double-DQN target ON (the recipe's
  network is a plain MLP with a vanilla target). This is a deliberate deviation: the point of
  the check is the learner that will be used, not a re-implementation of the library.

**Budget:** 100,000 environment steps (the recipe's 50,000 is shortened-tuned; the pre-registered
C3 budget is 100,000, which gives the recipe more, not less, time).

**Non-gating diagnostic arm H5v** (dueling OFF, Double OFF, otherwise H5), same seeds: reported
so that a failure can be attributed to the recipe port vs the dueling/double modifications.

**Procedure and rule (unchanged C3, unchanged seeds):**
1. Run H5 ONCE on gate seeds 0–4 with the torch learner; mean greedy return over the final 10
   evaluation episodes per seed.
2. **Pass iff ≥ 300 in at least 3 of 5 seeds.** No further CartPole presets are allowed after
   this one under this addendum.
3. If PASS → proceed to the Addendum M9 development gate (seeds 100–104, validation slice) with
   the frozen `DQNConfig`; the evaluation-seed run is NOT started without the owner's go-ahead.
   If FAIL → C3 stays failed, the owner decides again; nothing cache-related is run.

C1/C2 are not re-run for this change except for the code touched by it (a hard target-sync
method and the burst/hard-update options of the gym loop); both are covered by new tests.

## Amendment M9-d — add a vanilla-DQN ablation arm; run the development gate (written 2026-10-16,
## BEFORE the runner changed and before any cache DQN has been trained)

**Context (on file):** C3 failed twice for the specified architecture (dueling + Double-DQN):
H1 1/5, published RL-Zoo recipe H5 2/5 (mean 244); the same recipe with a vanilla DQN (H5v,
non-gating) scored 4/5 (mean 392). Fisher exact p = 0.52, so no causal claim about dueling or
Double-DQN is made. The owner chose option A+.

**Change.** A third variant is added to the Addendum M9 development gate:

| variant | γ | dueling | Double-DQN | role |
|---|---:|:-:|:-:|---|
| `dqn` | 0.95 | yes | yes | **the specified agent; the pre-registered verdict is computed from this arm only** |
| `dqn_bandit` | 0 | yes | yes | R-L13 arm (unchanged) |
| `dqn_vanilla` | 0.95 | **no** | **no** | NEW ablation; same network width, optimiser, γ, budget, seeds; it is the architecture that passed CartPole in the H5v diagnostic |

Everything else is exactly as frozen in Addendum M9 (method, hyper-parameters, calibration pass,
frozen normaliser, budget 300,000 decisions, seeds 100–104, capacities 1% / 5% / 25%, criterion
"ΔU vs random:45 on the validation slice, paired, 95% bootstrap CI lower bound > 0, ≥ 4 of 5
seeds", verdict rule PASS / PARTIAL / FAIL).

**Reporting rules (fixed now):**
* The verdict is computed from `dqn` alone. The same criterion is also printed for
  `dqn_bandit` and `dqn_vanilla` and labelled "ablation — does not change the verdict".
* Every write-up that quotes a DQN result states that gate C3 was not met for the specified
  architecture (1/5 and 2/5) and was met by the vanilla configuration only in a non-gating run.
* If `dqn_vanilla` clears the criterion where `dqn` does not, that is reported as exactly that —
  it is NOT promoted to the headline agent after the fact.
* The evaluation-seed run (seeds 0–9) is NOT started by this addendum; it needs the owner's
  separate go-ahead and, if given, will include the three variants above.

## Amendment M9-e — one repair of the bootstrapping target ("same-key successor"); fresh dev seeds 110–119
## (written 2026-10-16, BEFORE any code for it exists and before any run on seeds 110–119)

**What motivates it (disclosed, including what I have already seen).** The evaluation-seed run
(`docs/M9_DQN_EVAL.md`, test slice) showed `dqn_bandit` (γ = 0) ≥ the specified `dqn` (γ = 0.95) at 5%
and 25% (U 0.9587 vs 0.9194; 1.1665 vs 1.1237), as tabular Q did (C-48); training logs show tiny, nearly
state-independent Q values (mean 0.04–0.16 on a reward scale of ±10). So this hypothesis was formed
after looking at evaluation-seed outputs; the test below uses seeds that were never used for anything.
I also measured one data property on dev seed 100 (decision→closure time under a random policy:
median 2.3 / 11.8 / 30.8 s at 1% / 5% / 25%), which showed that a time-based (SMDP) discount γ^(dt/τ)
with any sensible τ would be ≈ γ and change nothing; that alternative is therefore NOT pursued.

**Hypothesis.** D-9 defines s′ as the observation at the next decision of ANY key. That state is
unrelated to the object whose insertion produced the reward (C-48), so max Q(s′) is a noisy,
action-independent offset in the target and bootstrapping adds variance without information. If the
successor is instead the same object's next decision (its next miss after the insertion closed), the
bootstrapped term is about the same object's future caching situation and the information should help.

**The single change.** `TransitionAssembler(successor="same_key")`: a closed insertion waits for the next
decision whose key equals its key; s′ is the observation at that decision. Everything else is unchanged:
reward (D-10), clipping (D-32), `done` always False, truncated insertions dropped, γ = 0.95, frozen
`DQNConfig`, network (dueling + Double), 300,000 decisions, calibration pass, seeds' RNG streams. Closures
whose key never decides again before the run ends are dropped and counted (`n_dropped_tail`); the fraction
dropped is reported. New arm name `dqn_perkey` (dueling + Double, γ = 0.95, `successor="same_key"`).

**Experiment.** Dev seeds **110–119** (reserved for repaired methods), validation slice, `harsh`, capacities
1% / 5% / 25%, arms `dqn_perkey` and, as paired references re-run on the same seeds, `dqn` (γ = 0.95,
specified, original successor) and `dqn_bandit` (γ = 0). Reference rules (`random:45`, `place_size:p25`,
`fixed redis/3600s`) are re-evaluated on the same seeds. Run once; no hyper-parameter, seed or arm is
changed after seeing results. Statistic: paired-by-seed ΔU (selection utility), 95% percentile bootstrap
(10,000 resamples, RNG seed 0), as in M9.

**Pre-registered criteria**
* **R1 (repair works):** at 5% AND at 25%, ΔU = U(dqn_perkey) − U(dqn) has mean > 0, CI lower bound > 0 and
  > 0 in ≥ 7 of 10 seeds.
* **R2 (no regression):** at 1%, the CI lower bound of the same ΔU is > −0.01.
* **R3 (sanity, not gating):** the same ΔU vs `dqn_bandit`, and vs `random:45`, `place_size:p25`,
  `fixed redis/3600s`, are reported at every capacity. Whether `dqn_perkey` also beats `dqn_bandit` is
  reported but is not required for the verdict, because the question here is whether the bootstrapped
  target can be made to help, not whether it beats γ = 0.
* **Verdict:** REPAIRED = R1 and R2; PARTIAL = R1 at exactly one of 5% / 25% and R2; NOT REPAIRED otherwise.
  A NOT-REPAIRED outcome is reported as a negative result and the bootstrapping question stays open (C-54).

**What it can and cannot show.** 10 seeds on a synthetic workload. A REPAIRED verdict says the successor
definition matters for U on the validation slice; it does not establish Pareto dominance (INV-8), which
needs the frontier statistic on a separate evaluation run. The evaluation seeds 0–9 are NOT touched by this
addendum; running `dqn_perkey` on them (appending to `results.csv`) would need the owner's separate go-ahead
and, if given, would be the only run that can produce a citable number for it. C3 (CartPole) is unchanged and
its caveat applies to every number here. Tests added before the run: `successor="same_key"` assembly
(correct s′, ordering, drop-at-end counting, default behaviour unchanged) and a variant-mapping test.

### Disclosure for Amendment M9-e: execution (2026-10-16)

The run was started on the owner's PC (torch, 10 processes, code in `src/` unchanged since 10:34) and
**stopped by the owner after 20 of 30 units because of heat**; no criterion, arm, seed or number was changed.
The 20 finished units (seeds 110-115 all capacities, seed 116 at 1% and 5%; 240 rows) were kept as-is and
the remaining 10 units (seed 116 at 25%; seeds 117-119 at all capacities) are to be run on Google Colab
by resuming from that file (`scripts/run_dqn.py` skips finished run ids). Consequences stated now:
(a) the two halves ran on different machines/PyTorch builds (Windows vs Linux), so runs are not
bit-identical to what a single-machine run would give, which is noise of the same kind as seed noise;
(b) the `code=` hash written into `notes` differs between the halves because the report script
`scripts/dqn_repair_report.py` was added to `scripts/` while the run was in progress (no file in `src/`
changed); (c) no result from the 20 finished units has been analysed — the report script was not run.


## Addendum S1 — statistics report for the evaluation seeds (POST-HOC, written 2026-10-17)

Requirements R-E5 (IQM, stratified bootstrap, probability of improvement, performance profile) and R-E6
(paired Wilcoxon + Holm, Cohen's d_z) are implemented in `src/rlcache/analysis/stats.py` (hand-value tests in
`tests/test_stats.py`) and applied by `scripts/stats_report.py` to the evaluation-seed rows already in
`results.csv`. **This family was chosen after the seed means were known**, so it is descriptive, not confirmatory:
* Tests: {dqn:main, dqn:bandit, dqn:vanilla, tabq:qbin, tabq:bandit} x {1%, 5%, 25%} = 15 paired tests of
  dU = U(agent) - U(place_size:p25), test slice, seeds 0-9; exact two-sided Wilcoxon, Holm over all 15, d_z reported.
* Aggregate: per seed and capacity, score = dU versus random:45; IQM with 95% stratified percentile bootstrap
  (2,000 resamples, runs resampled within each capacity); probability of improvement; performance profile.
No evaluation-seed row is created or modified by this addendum.


### Outcome of Amendment M9-e (2026-10-17)

Run to completion on seeds 110-119 (20 units in the first session, the other 10 resumed on the same PC; the Colab
route was not used). **Verdict: NOT REPAIRED** (R1 not met at 5% or 25%; R2 not met at 1%). Details and numbers:
`docs/M9_DQN_REPAIR.md`. Nothing was changed after seeing the result; `dqn_perkey` is not run on evaluation seeds.

## Addendum M11-E — "essentials" extension suite (written 2026-10-17, BEFORE any code for it and before any run)

Scope chosen by the owner: primary capacity (L2 = 1%, L1 = 10% of L2) for the extra DQN sweeps; strong
eviction baselines; workload-shift experiments; write-up artefacts. Everything else in the plan (state ladder,
joint-action arms A–D, six-capacity DQN sweep, second/third trace, offline RL, Redis demo, real traces) is OUT of
this addendum and stays NOT STARTED / DEFERRED. All numbers are SYNTHETIC-workload results; C3 (CartPole) was not
met for the dueling+Double architecture and its caveat accompanies every DQN number. No existing row of
`results.csv` is modified; new rows are appended once.

### E1. Strong eviction baselines (R-B2 partial, R-B8)
`CacheConfig.base_eviction` gains exact `lru`, `fifo`, `sieve`, `s3fifo` next to the default `sampled_lru`
(default behaviour byte-identical). SIEVE (Zhang et al., NSDI'24: FIFO queue, hand, visited bit, lazy promotion
and quick demotion) and S3-FIFO (Yang et al., SOSP'23: small FIFO = 10% of the tier's bytes, main FIFO = rest, ghost
FIFO of evicted-from-small keys bounded to the tier's byte capacity of the main queue, frequency capped at 3,
promotion S->M if freq > 1, M reinserts with freq-1 if freq > 0, an insertion whose key is in the ghost goes straight
to M) are written from those descriptions. These policies ignore the eviction-priority action dimension (stated).
ARC, W-TinyLFU, LeCaR and libCacheSim are NOT implemented (deviation from R-B2, recorded).
Baseline points: `evict:{lru,fifo,sieve,s3fifo}/{redis,both}/3600s` = fixed action (placement, TTL 3600 s, normal
priority) under that eviction; evaluated on evaluation seeds 0-9, capacities 1%/5%/25%, val+test. Tests before the
run: hand-traced SIEVE and S3-FIFO scenarios, invariant check over a random trace, default-path equivalence.
No pass/fail criterion; these are reference points. They join the baseline set (`policy_class = heuristic`) and
therefore may move the frontier/envelope that learned agents are compared with; the previously reported
dOHR-versus-envelope numbers are NOT recomputed silently - the report states both versions.

### E2. w_stale sweep (R-R6), capacity 1% only
`w_stale in {1, 2, 5, 10}` (3 = the existing specified `dqn:main` rows, reused as is), specified architecture,
all other settings frozen (Addendum M9), evaluation seeds 0-9, val+test, policy names `dqn:main@w{w}`; 40 new
trainings, run once. Reward weights change only the learner's reward; the selection utility U keeps w=3.
* **S1 (monotone trade-off):** Spearman rho between w_stale and seed-mean stale-read rate (test, 5 weights)
  <= -0.8 AND the paired (seed) difference stale(w=10) - stale(w=1) has a 95% bootstrap CI entirely below 0.
* **S2 (frontier attempt):** the sweep supports INV-8 only if for SOME w the agent lies beyond the baseline envelope
  (E1 baselines included) in >= 8 of 10 seeds with mean dOHR CI lower bound > 0. Otherwise INV-8 stays unsupported.
* Reported either way: the five (OHR, stale) points with seed bands against the baseline frontier.

### E3. Workload-shift experiments (R-E10), capacity 1%, seeds 0-4 (limited budget, stated)
Shift traces: `WorkloadConfig` defaults except `diurnal_amp = 0` (flat arrival rate) so that the shifts are the only
non-stationarity; 600,000 requests; chronological split as always; the shift is injected at 88% of the trace duration
(inside the test slice, so training and validation see only the pre-shift world). Four shifts: (1) popularity
permutation, retention 0 (hot set fully redrawn); (2) flash crowd: 10 keys receive 30% of reads from the shift for 4%
of the duration, then release; (3) diurnal: from the shift, read intensity 1 + 0.9 sin(2 pi t / 900 s) (new
`DiurnalShift` injector; rate only, skew unchanged); (4) write-rate x10 for every key. One trace per (shift, seed).
Policies per trace: `dqn:main` and `dqn:bandit`, each trained on that trace's train slice (300,000 decisions,
frozen config) and evaluated (a) FROZEN greedy and (b) ONLINE: same weights, continue learning on the test slice
with epsilon = 0.1, a fresh replay buffer, learning starts after 2,000 new decisions, otherwise identical updates;
non-learned: `place_size:p25`, `fixed:redis/3600s/normal`, `random:45`, `stat_ttl:median/redis`, `aimd:a60/b0.5`,
`aimd:a300/b0.25`, `evict:sieve/redis/3600s`, `evict:s3fifo/redis/3600s`, `evict:lru/redis/3600s`. Every run starts
cold at the test-slice start; the first 10% of the slice is excluded as warm-up.
Time resolution: windows of W = 5,000 requests (by request index). Definitions, fixed now:
* t* = first request with ts >= 0.88 T. h_w = hits/reads in window w; s_w likewise for stale reads.
* h_pre = mean h_w over the 6 windows ending at t*; h_new = mean over the last 4 windows of the slice.
* dip depth = h_pre - min over post-shift windows (percentage points); area under the dip = sum over post-shift
  windows of max(0, h_new - h_w) x W (requests); recovery time = requests from t* to the first window from which h_w
  >= 0.95 h_new for 3 consecutive windows (censored if never).
* cumulative regret = sum over post-shift windows of max(0, h_ref,w - h_w), where h_ref,w is the maximum, within the
  same seed and window, over the non-learned policies above ("best baseline in hindsight"; the same reference for
  every policy, so comparisons between policies are not biased by it). Stale spike (write-rate shift) = max post-shift
  s_w - mean pre-shift s_w. TTL response = median chosen TTL before vs after t*.
* **A1 (adaptation claim, written now):** the primary learned arm is `dqn:main` ONLINE. The claim "adapts better" is
  supported iff, on at least 2 of the 4 shifts, its cumulative regret is lower than that of each of {`place_size:p25`,
  `aimd:a60/b0.5`, `evict:sieve/redis/3600s`, `evict:s3fifo/redis/3600s`} with the paired-by-seed 95% bootstrap CI
  of the difference entirely below 0, AND its pre-shift hit ratio h_pre is not lower than that of `place_size:p25` by
  more than 0.01. Frozen `dqn:main`, `dqn:bandit` and the frozen-vs-online gap are reported, not gated. With 5 seeds
  the CIs are wide; a failure to exclude 0 counts as NOT supported.
* **A2 (TTL action does work):** under the write-rate shift, `dqn:main` lowers its median chosen TTL after t* (paired
  by seed, CI of after - before entirely below 0). Reported either way.

### E4. Write-up artefacts (R-E12, R-E8 not attempted)
T1 (baseline inventory), T2 (exists), T3 (head-to-head statistics, from Addendum S1), T4 (headroom), T5 (overhead:
measured decision cost, metadata bytes), T7 (adaptation, from E3), F1 (miss-ratio curves for the BASELINES ONLY at
capacities {0.1, 0.5, 1, 5, 10, 25}%, test split, seeds 0-9, plus the Belady bounds; DQN is not run beyond 1/5/25%),
F2 (exists), F3 interval estimates, F4 performance profiles, F5 probability of improvement, F6 box plots,
F7 adaptation time series, plus a threats-to-validity document (R-E13). NOT produced, with reasons stated in the
artefact index: T6 (metadata-charged re-run), T8 (ablation ladder), T9, F8 (latency from a deployment), F9, F10, F11.

### What this addendum cannot show
Synthetic workload only; one generator family; 5 seeds for the shifts; the best-baseline reference is a hindsight
maximum; ARC/W-TinyLFU/LeCaR are absent so the MD's "beats ARC, W-TinyLFU and LeCaR" wording is NOT tested - A1 tests
the substitute set above. Nothing here tests real traces or Pareto dominance on a real workload.

### Amendment M11-E-a (2026-10-17, before any E2 run): the sweep value w_stale = 1 is not allowed
`RewardWeights` enforces `w_stale > w_hit` (MD correction six; w_hit = 1), so the MD's sweep value 1 raises an error
(the first launch of `scripts/run_wsweep.py` stopped on its first job; no row was written). Contradiction C-56. The
sweep is therefore **{1.5, 2, 3, 5, 10}** (1 -> 1.5, the closest admissible value; 3 reused from `dqn:main`). Criterion S1
now reads: Spearman rho over those five weights <= -0.8 AND stale(w=10) - stale(w=1.5) CI entirely below 0. Nothing
else changes. `WEIGHTS` in the script becomes (1.5, 2, 5, 10).

### Amendment M11-E-b (2026-10-17, before any E3 run): write volume of the shift traces
With the default `write_interval_median_s = 7200` the write-rate x10 shift leaves only about 18% of the 600,000
requests as reads (the generator refuses traces with fewer than 20% reads). All four shift suites therefore use
`write_interval_median_s = 28,800` (everything else as in E3: diurnal_amp 0, 600,000 requests, 4,000 keys, shift
at 88% of the duration). This makes keys less volatile than in the main experiments, so the shift results are not
numerically comparable with the main tables; they compare policies with each other within one shift suite only.

(Amendment M11-E-b, second point.) The windows and the 6-window pre-shift level are defined by REQUEST INDEX, and the
test slice is the last 20% of requests, so the shift must sit near request index 0.88 N. Because the x10 write shift
adds requests after it, its time fraction is set to 0.914 (calibrated by arithmetic on the write volume, not on any
result), which puts it at request index about 0.88 N like the other three (time fraction 0.88). `shift_index` reads the
actual time fraction from the trace's recorded shift.

## Amendment M11-F — the agent on top of S3-FIFO base eviction ("arm C"); fresh dev seeds 120-129
## (written 2026-10-17, BEFORE any code for it and before any run on seeds 120-129)

**Why.** Addendum M11-E (E1) showed that a fixed redis / 3600 s cache with S3-FIFO eviction beats the specified DQN at the primary
capacity (test U 0.7530 vs 0.6655, OHR +8 points, C-57), while every earlier baseline and every learned agent used the simulator's
sampled-LRU eviction. The fair question is whether the agent adds anything when the base eviction is already strong. This addendum
tests exactly that. It was motivated by looking at evaluation-seed results (disclosed); the test below uses seeds never used for anything.

**The single change.** The agent is trained AND evaluated in a simulator whose tiers use `base_eviction = "s3fifo"` (both tiers, the
S3-FIFO of Addendum M11-E). The eviction-priority part of the action is ignored by S3-FIFO (so effectively 15 distinct actions of the
45; the action space itself is unchanged). Everything else is as frozen in Addendum M9: network (dueling + Double), gamma 0.95, 300,000
decisions, hyper-parameters, calibration pass, frozen normaliser, reward weights (w_stale = 3).

**Experiment.** Dev seeds **120-129** (never used), capacity 1% (L2 = 1% of footprint, L1 = 10% of L2), `harsh`, **validation slice
only** (the test slice of these seeds is not evaluated, so it cannot influence decisions). Arms, 30 trainings:
* `dqn:main@s3fifo` (specified agent on S3-FIFO) - **the verdict arm**;
* `dqn:bandit@s3fifo` (gamma 0) - ablation, does not change the verdict;
* `dqn:main` on the default sampled-LRU simulator, same seeds - paired reference isolating the effect of the eviction swap.
Non-learned references, same seeds and slice: the full frozen baseline registry (M6-3, 71 points minus the bounds computed elsewhere; bounds
are not needed here), the 8 `evict:*` baselines of E1, and new S3-FIFO-based references: fixed (redis | both) x TTL {30, 120, 600, 3600} s
as `evict:s3fifo/{placement}/{ttl}s`, and `place_size:p25@s3fifo` (the size rule with S3-FIFO eviction).
Statistic: paired-by-seed differences, 95% percentile bootstrap (10,000 resamples, RNG seed 0).

**Pre-registered criteria** (all on the validation slice):
* **D1 (utility):** dU = U(dqn:main@s3fifo) - U(evict:s3fifo/redis/3600s): mean > 0, CI lower bound > 0, > 0 in >= 8 of 10 seeds.
* **D2 (frontier):** for >= 8 of 10 seeds the agent's (OHR, stale-read rate) point lies BEYOND the concave envelope of all non-learned,
  non-bound references above (the registry, E1 and the S3-FIFO references), and the mean dOHR to the envelope has CI lower bound > 0.
* **D3 (no loss to the best simple S3-FIFO ladder point):** dU versus the best S3-FIFO fixed reference *chosen by mean validation U on
  these same seeds* - reported as the strict check (selection on the evaluation data is generous to the reference).
* **Verdict:** SUPPORTED-U = D1; SUPPORTED-FRONTIER = D1 and D2; NOT SUPPORTED otherwise. D3 and the ablations are reported, not gating.
Also reported: dU of `dqn:main@s3fifo` minus `dqn:main` (eviction effect on the agent), action-share diagnostics (local / redis / both, median TTL).

**What it can and cannot show.** Synthetic workload, one capacity, 10 dev seeds. A SUPPORTED verdict is a development result only: it does
not by itself show anything on the test slice, on other capacities or on real traces, and running the arm on the evaluation seeds
(0-9) needs the owner's separate go-ahead. A NOT-SUPPORTED outcome is reported as a negative result and no tuning follows without a new
addendum. C3 (CartPole) was not met for the dueling+Double architecture; its caveat applies.

## Addendum R1 — first REAL-trace experiment: Twitter cluster 52, part 000 (written 2026-10-17, BEFORE any simulator run on it)

**Data (what exists and what I looked at).** `cluster52.000.zst` (SNIA IOTTA key-value traces, "Memcached Traces, Cluster 52", Part 000), 1,227,213,157 bytes,
139,524,892 requests, 8,030 s (2.23 h), about 17.4k requests/s, SHA-256 a44833f3...e313b05. Obtained by the owner through the SNIA download
(CC-BY per the repository README). Before writing this plan I only profiled it: rows are well-formed (0 bad rows), first 3,000,000 rows
contain 89% gets, 7.8% writes (add/cas/set/delete), common write TTLs 86,400 s, 1,209,600 s, 43,200 s, 1,800 s. No simulator, baseline or agent has
been run on it. This is the ONLY real trace obtained (clusters 12 and 22 were not downloaded), so no cross-trace test is possible in this addendum.

**Preparation (`scripts/prepare_real_trace.py`).** Spatial key sampling: keep every request of keys with crc32(key) mod 100 < 1 (1%), spread same-second timestamps
(order preserving), record the sampled fraction. Result: 1,462,368 requests, 126,585 unique keys, footprint 58.0 MB, 7.3% writes. Capacities are fractions of THIS
sampled trace's unique-object footprint (so they scale with the sampling, R-D5). The 12.6 MB file `data/processed/cluster52_000_k1.npz` is the only input to the runs.

**Protocol (same as every synthetic experiment):** chronological split by request index: fit [0, 30%), train [30%, 70%), validation [70%, 80%), test [80%, 100%];
cold cache at the start of each slice; first 10% of the slice is warm-up; equal total capacity; staleness regime `harsh` (the model of Addendum D-31; real traces do not
record staleness, so it is MODELLED from the real write events); latency model unchanged. Primary capacity L2 = 1% of footprint, L1 = 10% of L2; secondary 5% and 25%.
Seeds 0-4 (the real trace is one fixed object: seeds vary the simulator's random draws and the training only).

**Policies.** All frozen baselines (the 71-point registry M6-3 incl. bounds, the 8 `evict:*` points of M11-E, the S3-FIFO references of M11-F) at the 3 capacities: validation + test at 1%,
test only at 5% and 25%. Learned agents ONLY at the primary 1%, specified frozen configuration (Addendum M9), 300,000 decisions: `dqn:main`, `dqn:bandit`, and
`dqn:main@s3fifo` (the agent on S3-FIFO base eviction; included now so that the agent is compared with the strong baselines on equal footing). Tabular Q is not run.
Rows are written to `results/real_cluster52.csv` with `data_source = twitter_real` and a run id that contains the trace name; nothing is appended to the synthetic `results.csv`.

**Pre-registered statements (test slice, 1% capacity, paired by seed, 95% bootstrap CI, 10,000 resamples):**
* **T1:** dU(dqn:main - random:45) > 0 with CI lower bound > 0 and > 0 in >= 4 of 5 seeds.
* **T2:** dU(dqn:main - evict:s3fifo/redis/3600s) and dU(dqn:main - place_size:p25): reported with CIs; "the agent beats the strong simple rule" iff the CI lower bound > 0 in >= 4 of 5 seeds.
* **T3 (frontier):** the agent lies beyond the concave envelope of all non-learned, non-bound baselines in >= 4 of 5 seeds with mean dOHR CI lower bound > 0. Otherwise INV-8 is NOT supported on this trace.
* The same three statements are reported for `dqn:bandit` and `dqn:main@s3fifo`; the headline arm is `dqn:main` (the specified agent). No statement is gating for anything else; results are reported whatever they are.

**Limits stated before running.** One cluster, one 2.2-hour window (shorter than the 6 simulated hours of D-15, so the 3600 s TTL bucket and the day-long client TTLs
rarely expire inside the test slice of about 27 minutes), 1% key sampling, 5 seeds, staleness and latency modelled, the stand-in predictor, C3 (CartPole) not met for the
dueling+Double architecture. No claim about other clusters or about production behaviour. If cluster 52 parts 001/002 (or other clusters) are obtained later, that is a separate addendum.

## Addendum R2 — two real clusters, a longer window and the cross-trace test (written 2026-10-18, BEFORE any simulator run on these samples)

**Data (profiled only; nothing has been simulated).** Downloaded by the owner from SNIA IOTTA (CC-BY per the repository README), all files decompress completely:
`cluster52.000/.001/.002.zst` (SHA-256 a44833f3..., 734c124b..., f9b2b406...; 412.5 M requests; consecutive: part 001 starts at t = 8029 s where 000 ends, 002 starts at 14527 s where 001 ends) and
`cluster22.000.zst` (SHA-256 edc4daa1...; 84.1 M requests, 0-36,030 s). Prepared with `scripts/prepare_real_trace.py` (spatial key sampling crc32(key) mod 100 < pct, same rule as Addendum R1):
* **c52** = cluster 52 parts 000-002, 1% of keys: 4,345,066 requests, 270,873 keys, 20,494 s (5.69 h, slightly under the 6 h of D-15), 6.9% writes (add/cas/set/delete), footprint 140.7 MB.
  Its first 8,030 s are the same requests as the R1 sample (same sampling rule), so R1 is a sub-window of c52.
* **c22** = cluster 22 part 000, 2% of keys: 1,662,198 requests, 542,602 keys, 36,030 s (10.0 h), 25.2% writes (set, incr, delete; `incr` counts as a write), footprint 409.0 MB;
  very sparse (about 3 requests per key). The 2% rate is chosen only to keep the request count in the same range as c52.

**Protocol (unchanged):** chronological splits by request index (fit 30% / train 30-70% / val 70-80% / test 80-100%), cold start per slice, 10% warm-up, `harsh` staleness (modelled from the real write events),
fixed latency model, equal total capacity, L2 = 1% / 5% / 25% of the SAMPLED trace's footprint (primary 1%), L1 = 10% of L2, seeds 0-4 (simulator draws and training only; each trace is one fixed object).
Baselines: the frozen registry + E1 `evict:*` + M11-F S3-FIFO references, on both traces (val+test at 1%, test only at 5% and 25%). Agents, at 1% only, specified frozen configuration (Addendum M9), 300,000 decisions:
`dqn:main`, `dqn:bandit`, `dqn:main@s3fifo`, each trained on c52 AND on c22. Rows go to `results/real_r2.csv` (`data_source = twitter_real`, run ids carry the trace name).

**Within-trace statements, on each trace separately (test slice, 1%, paired by seed, 95% bootstrap CI, 10,000 resamples):** exactly T1-T3 of Addendum R1
(T1 dU vs `random:45`; T2 dU vs `evict:s3fifo/redis/3600s` and vs `place_size:p25`, "beats" iff CI lower bound > 0 and > 0 in >= 4/5 seeds; T3 beyond the concave envelope of all non-learned, non-bound baselines in >= 4/5 seeds with mean dOHR CI lower bound > 0).

**Cross-trace statements (new).** An agent trained on trace A is evaluated on trace B's test slice with A's frozen input normaliser; B's predictor tables are fitted on B's own first 30%; the capacity is 1% of B's footprint.
* **X1:** dU(agent from A - `random:45`) on B: CI lower bound > 0 and > 0 in >= 4/5 seeds.
* **X2:** dU(agent from A - `evict:s3fifo/redis/3600s`) on B: reported; "beats" under the same rule as T2.
* **X3 (transfer gap):** dU(agent trained on B, tested on B - agent trained on A, tested on B), paired by seed: reported with CI. A positive gap means the agent loses when moved to a different workload.
All statements are reported for all three arms; the headline arm is the specified `dqn:main`. Nothing is gating; results are reported whatever they are.

**Limits stated before running.** Two clusters of one system (Twitter Twemcache, March 2020); c52 window is 5.69 h and c22 is sparse; staleness and latency are modelled; 5 seeds; stand-in predictor; sampling at 1% / 2% of keys
(capacities scaled with the sampled footprint); C3 (CartPole) not met for the dueling+Double architecture. A negative result is a valid result.

## Addendum M11-G — the agent at the three remaining capacities (0.1%, 0.5%, 10%): R-E3 (written 2026-10-19, BEFORE any run)

**Why.** R-E3 asks for six capacities {0.1, 0.5, 1, 5, 10, 25}% of the footprint; the agents were evaluated at 1/5/25% only. This addendum adds the other three, synthetic workload, so the capacity curve is
complete for the baselines AND the agents (no result of 1/5/25% is re-run or changed).

**Design.** Evaluation seeds 0-9, `harsh`, L2 = 0.1% / 0.5% / 10% of the unique-object footprint (L1 = 10% of L2), chronological splits and warm-up exactly as in Addendum M6. Policies: the frozen baseline registry
(M6-3, 71 points incl. bounds) and the 8 `evict:*` points of M11-E on validation and test; agents `dqn:main` (specified) and `dqn:bandit`, specified frozen configuration (Addendum M9), 300,000 decisions, validation and test.
Run once; rows are written to `results/capacity_sweep.csv` and appended to `results/results.csv` only after a duplicate check (the F1 test-slice rows already present at these capacities are skipped, not overwritten).

**Statements (descriptive, none gating; paired by seed, 95% bootstrap CI, test slice):** for each new capacity and each agent: (C1) dU vs `random:45`; (C2) dU vs `place_size:p25` and vs `evict:s3fifo/redis/3600s`;
(C3) beyond the concave envelope of all non-learned, non-bound baselines in >= 8 of 10 seeds with mean dOHR CI lower bound > 0 (otherwise INV-8 stays unsupported at that capacity). Reported together with the existing 1/5/25% rows as a six-capacity table.

**Limits.** Synthetic only; 0.1% and 0.5% caches hold few objects (about 40 and 200 on average), so results there are noisy; C3 (CartPole) caveat applies; no tuning. A negative result is a valid result.


### Outcome of Amendment M11-G (2026-10-19): STOPPED by the owner, PARTIAL
Baselines completed at 0.1%, 0.5% and 10% (4,260 rows appended to results.csv). Agents: 19 of 60 trainings finished (dqn:main and dqn:bandit, seeds 0-3 at 0.1% and 0.5%, seeds 0-2 at 10%); the run was stopped on the owner's decision,
nothing was changed. Statements C1-C3 were NOT evaluated because the seed sets are incomplete; descriptive partial numbers are in `docs/M11G_CAPACITY_SWEEP.md`. Documented limit: agent complete at 1/5/25% only.


## Addendum M12 — corrected training signal and reduced input set; fresh dev seeds 130-139
## (written 2026-11-16, AFTER the code for it and one tagged smoke test, BEFORE any training run that counts)

**Why.** An exploratory check on saved evaluation-seed models (seed 0, test slice; `PROJECT_STATUS_AND_PLAN.md` section 6) found two
faults in the training signal and a set of inputs the models hardly use. (1) The utilisation gate multiplies the reward by 0 at a full
cache; under random actions on real cluster 52 it removes about 98% of the reward, and the trained agent keeps the cache 27% full.
(2) Decisions still alive at the end of a training pass are dropped; these are mostly the successful 1-hour decisions (about 14% of
that bucket's hits). (3) Replacing `count_10`, `count_100`, `count_1000` or `backend_load` by its average changed at most 4% of
decisions in three saved models. This addendum was motivated by looking at evaluation-seed models (disclosed). The test below uses
seeds never used for anything.

**The changes (all arms).**
* Reward gate OFF (`RewardWeights.gate_enabled = False`). Deviation from INV-4 / R-R3; needs the supervisor's approval for the thesis.
* Finished decisions only: a decision is learned from only if it was taken at least 3600 s (the longest TTL) before the end of the
  training pass, whatever its action (`train_dqn(finished_only=True)`, `TransitionAssembler.learn_until`).
* Base eviction S3-FIFO in training and evaluation (as Amendment M11-F). The priority part of the action still has no effect there.
* Everything else as frozen in Addendum M9: network (dueling + Double, 19 -> 128 -> 128), 300,000 decisions, hyper-parameters,
  calibration pass, frozen normaliser, reward weights (w_stale = 3).

**Arms** (2 x 2):

| Arm | Live inputs | gamma |
|---|---|---|
| `dqn:main@s3fifo+fix19` | 19 | 0.95 |
| `dqn:bandit@s3fifo+fix19` | 19 | 0 |
| `dqn:main@s3fifo+fix15` | 15 (`INPUTS_15`) | 0.95 |
| `dqn:bandit@s3fifo+fix15` | 15 | 0 |

The 15-input arms fix the four dropped inputs at 0 in a 19-wide network, which is the same function class as a 15-input network.

**Experiment.** `scripts/run_fix_dev.py`. Capacity 1%, `harsh`, **validation slice only**.
* Synthetic: dev seeds **130-139**, 40 trainings. Output `results/dqn_fix_dev.csv`.
* Real Twitter cluster 52 (`cluster52_000-002_k1`): seeds **130-134**, 20 trainings. Output `results/dqn_fix_dev_c52.csv`.
  This trace was already used in Addendum R2 and in the diagnosis, and its validation slice is only 0.5 h. It is **supporting
  evidence only and does not gate the verdict**.
References, same seeds and slice: `random:45`, `fixed:redis/3600s/normal`, and the S3-FIFO references of M11-F.
Statistic: paired-by-seed differences, 95% percentile bootstrap (10,000 resamples, RNG seed 0).

**Pre-registered criteria** (synthetic, validation slice):
* **F1 (utility), per arm:** dU = U(arm) - U(`evict:s3fifo/redis/3600s`): mean > 0, CI lower bound > 0, > 0 in >= 8 of 10 seeds,
  and one-sided paired sign-flip p (20,000 flips, RNG seed 0) significant after Holm correction over the 4 arms at 0.05.
* **F2 (the cache is used):** mean utilisation at the arm's decisions on the validation slice >= 0.85.
* **F3 (15 inputs are enough), per gamma:** U(15-input arm) - U(19-input arm): CI lower bound > -0.01.
* **Verdict:** SUPPORTED for an arm = F1 and F2. NOT SUPPORTED otherwise. If several arms are supported, the one carried forward is
  the 15-input arm when F3 holds for its gamma, else the 19-input arm; between gammas, the higher mean validation U.
* Reported, not gating: dU versus the best S3-FIFO reference chosen by mean validation U on these seeds (in M11-F this was
  `place_size:p25@s3fifo`); dU versus `random:45`; median TTL and placement shares; position against the concave envelope (INV-8).

**Disclosure.** Before this text was written, a smoke test ran on seed 130 with 3,000 decisions (rows tagged SMOKE-TEST, written
outside the project, excluded from every report). It also computed the 11 non-learned reference rows for seed 130 (validation), which
were seen. No trained-agent result on seeds 130-139 has been seen. The reference `evict:s3fifo/redis/3600s` was fixed in
`FINISH_PLAN.md` before that.

**What it can and cannot show.** Simulator only, one capacity, staleness and latency modelled. A SUPPORTED verdict is a development
result: it says nothing about the test slice, and a run on the evaluation seeds (0-9) needs the owner's separate go-ahead and would be
reported as a redesigned arm next to the original negative result. NOT SUPPORTED is reported as a negative result with the diagnosis as
its partial explanation; no further tuning without a new addendum. The C3 (CartPole) caveat applies.

### Outcome of Addendum M12, synthetic part (2026-11-16): verdict NOT SUPPORTED for every arm
Run once, 40 trainings + references, 4,701 s, `results/dqn_fix_dev.csv` (150 rows), log `results/logs/fix_dev_syn.log`. Validation slice, seeds 130-139.

| Arm | U | dU vs `evict:s3fifo/redis/3600s` | 95% CI | seeds > 0 | F1 | utilisation (F2) |
|---|---|---|---|---|---|---|
| `dqn:main@s3fifo+fix19` | 0.7459 | +0.0024 | [-0.0044, +0.0092] | 5/10 | fail | 0.937 (met) |
| `dqn:bandit@s3fifo+fix19` | 0.7478 | +0.0043 | [-0.0095, +0.0153] | 6/10 | fail | 0.951 (met) |
| `dqn:main@s3fifo+fix15` | 0.7327 | -0.0108 | [-0.0357, +0.0048] | 5/10 | fail | 0.902 (met) |
| `dqn:bandit@s3fifo+fix15` | 0.7471 | +0.0036 | [-0.0014, +0.0097] | 4/10 | fail | 0.951 (met) |

* **F1 not met by any arm** (no CI excludes 0; at most 6/10 seeds; no Holm-significant p). The agents tie the reference (0.7435).
* **F2 met by every arm:** the agents now keep the cache 90-95% full, with a median TTL of 600 s.
* **F3 not met for either gamma:** 15 minus 19 inputs = -0.0132 [-0.0397, +0.0042] (gamma 0.95) and -0.0007 [-0.0114, +0.0119] (gamma 0); both lower bounds are below -0.01. **19 inputs are kept.**
* Not gating: every arm is below the best S3-FIFO reference `place_size:p25@s3fifo` (0.7580): -0.010 to -0.025, better in 1 to 3 of 10 seeds. Every arm is above `random:45` (+0.096 to +0.112, 10/10), but random runs on sampled-LRU eviction, so most of that gap is the eviction rule.
* Comparison with M11-F (different seeds, so indicative only): the unfixed `dqn:main@s3fifo` was +0.025 over the same reference (7/10). The fix changed the agent's behaviour (full cache) but did not raise its utility.
* The real-trace part (cluster 52, seeds 130-134) has not been run. No evaluation-seed run follows. No further tuning without a new addendum.

### Outcome of Addendum M12, real-trace part (2026-11-16): supporting evidence, agrees with NOT SUPPORTED
Run once (a first start was stopped by the owner before any training finished; nothing had been written). 20 trainings + references, 3,079 s,
`results/dqn_fix_dev_c52.csv` (75 rows), log `results/logs/fix_dev_c52.log`. Twitter cluster 52, validation slice (0.5 h), seeds 130-134.

| Arm | U | dU vs `evict:s3fifo/redis/3600s` (1.2551) | 95% CI | seeds > 0 | utilisation | stale reads |
|---|---|---|---|---|---|---|
| `dqn:main@s3fifo+fix19` | 1.1981 | -0.0570 | [-0.0781, -0.0359] | 0/5 | 0.677 | 20.3% |
| `dqn:bandit@s3fifo+fix19` | 1.2089 | -0.0462 | [-0.0751, -0.0224] | 0/5 | 0.939 | 26.1% |
| `dqn:main@s3fifo+fix15` | 1.1808 | -0.0744 | [-0.1004, -0.0539] | 0/5 | 0.513 | 22.1% |
| `dqn:bandit@s3fifo+fix15` | 1.2126 | -0.0425 | [-0.0730, -0.0120] | 1/5 | 0.935 | 23.2% |

* Every arm is **below** the reference, with the CI excluding 0. The reference has 11.4% stale reads; the agents have 20-26%.
* Against `random:45` (1.2014, sampled-LRU eviction): -0.021 to +0.011, better in 1 to 3 of 5 seeds. The agents are not clearly better than random actions on this trace.
* The gamma 0.95 arms do not keep the cache full here (0.51 and 0.68); the gamma 0 arms do (0.94).
* 15 minus 19 inputs: -0.0173 [-0.0428, +0.0115] (gamma 0.95), +0.0036 [-0.0257, +0.0330] (gamma 0). Too wide to accept 15 inputs.
* On this trace the agents are above `place_size:p25@s3fifo` (1.1534) in 5/5 seeds; that rule is weak here.
* Limits: 5 seeds, one trace already used in R2 and in the diagnosis, a 0.5 h validation slice. **Conclusion of M12: the reward fix does not make the agent beat a strong simple rule, on synthetic or real traffic.**


## Addendum B1 — the proposal's LFU baseline on the evaluation seeds (written 2026-11-17, BEFORE any LFU simulator run; owner's go-ahead given)
The proposal names LFU as a comparison rule (objective 6); it was missing. `evict:lfu/redis/3600s` and `evict:lfu/both/3600s` (`lfu_registry()`: fixed placement,
3600 s TTL, LFU eviction = lowest hit count since insertion, ties to the least recently used) are run exactly like the E1 eviction baselines of Addendum M11-E:
seeds 0-9, capacities 1/5/25%, `harsh`, validation and test slices, `scripts/run_lfu_baseline.py` -> `results/lfu_baseline.csv` (not appended to `results.csv`).
**Descriptive only, nothing gating.** Reported: mean test U / OHR / stale-read rate per capacity next to the existing rows for LRU, S3-FIFO and the agents.
No rule or agent is changed in response to the result. Limits: synthetic workload; this LFU has no ageing of counts.

### Outcome of Addendum B1 (2026-11-17)
Run once, 120 rows, 48 s, `results/lfu_baseline.csv`. Test slice, seeds 0-9, mean U (stale-read rate):

| Capacity | LFU, redis | LFU, both | LRU, redis | S3-FIFO, redis | `dqn:main` | `dqn:bandit` | `tabq:qbin` |
|---|---|---|---|---|---|---|---|
| 1% | 0.7479 (4.6%) | 0.7408 (4.5%) | 0.6323 (0.7%) | 0.7530 (3.4%) | 0.6655 | 0.6536 | 0.6692 |
| 5% | 0.9274 (6.3%) | 0.8951 (9.1%) | 0.9469 (4.2%) | 0.9852 (5.9%) | 0.9194 | 0.9587 | 0.9523 |
| 25% | 1.1724 (8.1%) | 1.1115 (15.8%) | 1.2140 (7.9%) | 1.2104 (8.3%) | 1.1237 | 1.1665 | 0.9082 |

LFU (redis) is above the original agents at 1% (+0.08 U over `dqn:main`) and 25%, and about level with `dqn:main` and below `dqn:bandit` at 5%. It is below S3-FIFO at every capacity. Means only; no paired test was planned.


## Addendum H1 — "room to win": perfect-TTL policy on top of S3-FIFO (written 2026-11-17, BEFORE any run of it)
**Question.** How much utility could ANY TTL policy gain over the fixed 1-hour rule when the eviction rule is already S3-FIFO? If the gain is near zero, no learned TTL agent can win there.
**Run.** `scripts/run_headroom.py` -> `results/headroom_dev.csv`. Dev seeds 130-139, capacities 1/5/25%, `harsh`, validation slice only. Policies: `zerostale_oracle_ttl:{redis,both}@s3fifo`
(the existing `ZeroStaleOracleTTL`, which knows each key's next write, under S3-FIFO eviction), the same two under the default eviction, the S3-FIFO references of M11-F, `fixed:redis/3600s/normal`, and the two Belady bounds (hit ratio only).
**Descriptive only, nothing gating.** Reported per capacity: paired dU = U(oracle TTL @ s3fifo, redis) - U(`evict:s3fifo/redis/3600s`) with a 95% bootstrap CI, plus OHR and stale-read rate.
**Disclosed.** The existing evaluation-seed rows for the default eviction were read first (oracle TTL minus fixed 1 h: -0.001 at 1%, +0.014 at 5%, +0.023 at 25%).
**Limits.** `ZeroStaleOracleTTL` is one perfect-knowledge policy (it removes stale reads), not the true optimum over all 45 actions, so it is a lower estimate of the ceiling for TTL choices; it says nothing about placement. Synthetic only.

### Outcome of Addendum H1 (2026-11-17)
Run once, `results/headroom_dev.csv`. Validation slice, seeds 130-139, mean U.

| Capacity | Fixed 1 h on S3-FIFO | Perfect TTL on S3-FIFO | dU, 95% CI | seeds > 0 | Best simple S3-FIFO reference | Belady hit ratio vs S3-FIFO 1 h |
|---|---|---|---|---|---|---|
| 1% | 0.7435 | 0.7469 | +0.0034 [-0.0033, +0.0117] | 5/10 | 0.7580 (`place_size:p25@s3fifo`) | 0.563 vs 0.430 |
| 5% | 0.9840 | 0.9978 | +0.0137 [+0.0038, +0.0249] | 8/10 | 0.9964 (`place_size:p25@s3fifo`) | 0.779 vs 0.635 |
| 25% | 1.2182 | 1.2288 | +0.0105 [-0.0019, +0.0248] | 7/10 | 1.2182 (fixed 1 h) | 0.886 vs 0.831 |

* A policy that knows every key's next write gains at most +0.014 U (about 1.4%) over the fixed 1-hour rule, and nothing measurable at 1%.
* At 1% the M12 agents (0.7459 to 0.7478, same seeds and slice) are already at the perfect-TTL level (0.7469). The size rule is above both, so the remaining gain at 1% is in which objects are kept, not in the TTL.
* The Belady bounds show the large gap is in eviction / admission (13 hit-ratio points at 1%), which the agent's action does not control under S3-FIFO.
* Limit: `ZeroStaleOracleTTL` is not the true optimum over the 45 actions; it is one perfect-knowledge TTL policy on 5 buckets. Synthetic only.
