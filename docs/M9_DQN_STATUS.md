# M9 — Double Dueling DQN: status and the decision that is yours (2026-10-16)

## What exists

| piece | file | verified how |
|---|---|---|
| PyTorch learner (dueling net, Double-DQN target, Huber, AdamW + amsgrad, grad-clip, soft target) | `src/rlcache/agents/dqn_torch.py` | gate C1 against the numpy reference; tests `tests/test_dqn_torch.py` |
| Pure-numpy reference learner (same formulas, manual backprop) | `src/rlcache/agents/qnet_numpy.py` | finite-difference gradient check, hand-computed Double-DQN target, AdamW reference formulas |
| Replay buffer, ε schedule, training driver, greedy policy, checkpoints | `replay.py`, `dqn_train.py` | `tests/test_dqn_numpy.py` (determinism, budget, no look-ahead, no terminal flags, round-trip) |
| Probe environments + generic gym loop | `probes.py` | gate C2 |
| Experiment runner (dev gate, evaluation seeds) | `scripts/run_dqn.py` | smoke-tested end to end (numpy backend, 4k decisions; rows tagged `SMOKE-TEST`) |
| Colab fallback | `colab_bundle/` (zip + notebook), `docs/COLAB_GUIDE.md` | full test suite run from a clean unzip |

## Gates (pre-registered in `docs/PREREGISTRATION.md`, Addendum M9)

| gate | result |
|---|---|
| **C1** torch = numpy reference | **PASS.** Forward Q diff 6e-8, loss rel 1e-7, grad rel 3e-7, weights after 5 AdamW steps 1.5e-8 (limits 1e-5, 1e-4, 1e-3, 1e-4), for dueling+double, dueling+vanilla, plain+double |
| **C2** five probe puzzles | **PASS.** Torch and numpy, seeds 0–2: every error < 0.001 (limit 0.05). Negative control (250 steps) fails at 0.09–0.66, so the check can fail |
| **C3** CartPole ≥ 300 in ≥ 3/5 seeds | **FAIL: 1 of 5.** Final greedy returns 500.0 / 256.5 / 24.3 / 83.3 / 91.1 |

The M9-b tuning round (four pre-declared presets, separate tuning seeds 10–14, 100k steps):

| preset | what differs from H1 | mean final return | seeds ≥ 300 |
|---|---|---:|---:|
| **H1** | (the failed preset) | **227.1** | 2/5 |
| H3 | lr 2.5e-4, τ 0.005, update every step, batch 64 | 175.1 | 1/5 |
| H2 | lr 2.5e-4, τ 0.005, update every 4 steps | 141.8 | 0/5 |
| H4 | H2 + 5k warm-up + slower ε decay | 94.8 | 0/5 |

The best preset is H1, which had already failed the gate seeds; torch is deterministic, so
re-running it reproduces 1/5. By the rule written in advance, **C3 is recorded as failed.**

## How to read the C3 failure (inference, not proof)

* Learning curves repeatedly hit the maximum score of 500 and then collapse (e.g. seed 2: 380, 500, 230,
  149, 500, 16). The learner can solve CartPole; it does not stay solved. Scoring the single last
  snapshot of an oscillating policy turns that into a coin flip.
* The numpy reference learner behaves the same way (500 and 93 on seeds 0–1) and C1 shows torch =
  numpy to 1e-7. So this does not look like an arithmetic bug.
* But C3 is the *only* check that exercises the whole learning loop on a real control problem, and
  it was not met. Whether the same instability will hit the cache problem is exactly what the
  development gate would measure.

## Decision needed from you

Per my own pre-registered rule no cache DQN result may be produced until you choose.

| option | what it means | cost | my view |
|---|---|---|---|
| **A. Proceed, failure disclosed** | Accept C1 + C2 as the correctness evidence, run the development gate (5 dev seeds × 3 capacities × 2 variants = 30 trainings, ~30–60 min here), and state in every write-up that C3 was not met | lowest | **Recommended**, with the caveat in the thesis. C1 is a strong independent check of the arithmetic; C3 mostly measures hyper-parameter stability |
| B. One more CartPole attempt | New addendum with a published-recipe preset (hard target updates, update bursts, bigger net) and the same 3-of-5 rule; then A | ~1–2 h incl. code | Worth it if you want a clean "the learner is validated" sentence for the viva |
| C. Add an SB3 comparison (context only) | `pip install stable-baselines3`, run its DQN on the same budget to see whether instability is inherent | ~20 min | Cheap context for B or A; does not change the gate |
| D. Stop here | Report tabular Q as the learned result | none | Only if time is short |

Whatever you choose, the cache result will be read with these caveats already on file:
M8/C-48 (bootstrapping noise at 25%), C-46 (the features carry little TTL information beyond the
fit-once predictor) and C-42 (the headroom is on the stale axis).


---

# Update — option B executed (Amendment M9-c, 2026-10-16)

Pre-registered before any code: the published RL-Baselines3-Zoo CartPole-v1 DQN recipe (values read
from `hyperparams/dqn.yml`): lr 2.3e-3, batch 64, buffer 100k, learning_starts 1k, γ 0.99, 128
gradient steps after every 256 env steps, hard target copy every 10 env steps, ε 1 → 0.04 over 16%,
network 256×256. Run ONCE on the gate seeds 0–4 for 100,000 steps with the torch learner.

| arm | architecture | seeds 0 / 1 / 2 / 3 / 4 (final greedy return) | mean | seeds ≥ 300 | gate |
|---|---|---|---:|---:|---|
| **H5** | dueling + Double (the cache agent) | 82.1 / 500.0 / 83.9 / 73.9 / 481.9 | 244.4 | **2/5** | **FAIL** |
| H5v | vanilla (non-gating diagnostic) | 500.0 / 500.0 / 500.0 / 96.1 / 364.9 | 392.2 | 4/5 | (would pass) |

* **The rule written in advance says: C3 failed (second time); nothing cache-related runs.**
* The training loop and the learner *can* solve CartPole in the published configuration (H5v:
  four of five seeds, in 100k steps while the recipe was tuned for 50k). That is a real positive:
  the hand-written DQN is not simply broken.
* The full cache-agent architecture did not meet the gate. With five seeds each the difference
  (2/5 vs 4/5) is not statistically distinguishable (Fisher exact p = 0.52), so this does NOT
  show that dueling or Double-DQN hurts. It also means C3 does not certify the dueling+Double path.
  What does certify it: C1 (equal to an independent numpy implementation to 1e-7, including
  dueling+Double), the finite-difference gradient check, and the probes (which use the dueling head).
* Every CartPole attempt so far (H1–H5) shows the same pattern: the score reaches 500 repeatedly
  and then collapses, so a final-snapshot score is high-variance. This is a property of the check
  as pre-registered as much as of the learner.

## Options now (the decision is yours)

| option | what it is | cost |
|---|---|---|
| **A. Proceed to the dev gate with C3 disclosed** | Run the pre-registered development gate (dev seeds 100–104) for `dqn` and `dqn_bandit` as frozen; every write-up states "C3 failed for the cache architecture (2/5 and 1/5), passed for vanilla (4/5)" | ~30–60 min |
| **A+. As A, plus a third variant `dqn_vanilla`** | New addendum BEFORE the gate adds a vanilla (no dueling, no Double) arm, which is the architecture that passed C3. Reported as an ablation next to the specified Double Dueling DQN. | +10 trainings, ~15 min; one more addendum |
| B2. Another CartPole attempt | e.g. isolate dueling vs Double with two more diagnostic arms | ~10 min; would not change the gate unless you also relax the rule |
| D. Stop here | Report tabular Q as the learned result | none |

My recommendation is **A+**: it keeps the specified architecture as the headline, adds the arm
whose training loop is behaviourally validated, and states the C3 result honestly.


---

# Update - development gate executed (Amendment M9-d, 2026-10-16)

Run once, exactly as pre-registered: dev seeds 100-104, validation slice (70-80% of the trace),
three capacities, 300,000 decisions per training, torch learner, `harsh` staleness, 180 rows in
`results/dqn_dev.csv` (code hash c33abec5effc3392). **These are SYNTHETIC-workload development
numbers, not evaluation-seed results and not real-trace results.** C3 (CartPole) was NOT met for
the specified architecture (1/5 and 2/5); this caveat goes with every number below.

## The pre-registered criterion (ΔU versus random:45, paired by seed, 95% bootstrap CI lower bound > 0, >= 4 of 5 seeds)

| capacity | `dqn` (specified, **decides the verdict**) | `dqn_bandit` (γ = 0, ablation) | `dqn_vanilla` (ablation) |
|---|---|---|---|
| 1% (primary) | +0.0085 [0.0064, 0.0109], 5/5 **met** | +0.0081 [-0.0052, 0.0220], 3/5 not met | +0.0277 [-0.0019, 0.0726], 3/5 not met |
| 5% | +0.0146 [0.0008, 0.0284], 3/5 **not met** | +0.0259 [0.0106, 0.0413], 5/5 met | -0.0021 [-0.0749, 0.0462], 4/5 not met |
| 25% | +0.0364 [0.0096, 0.0713], 5/5 **met** | +0.0732 [0.0397, 0.1057], 5/5 met | +0.0506, 4/5 met |

**Pre-registered verdict: PASS (holds at the primary 1%)** -> an evaluation-seed run is *permitted*;
it has NOT been started and needs the owner's separate go-ahead.

## What the PASS does and does not mean

Passing means "beats uniformly random actions". That is the low bar the gate was designed to be.
Paired comparison with the strong simple rules (same seeds, same slice; ΔU, 95% CI, seeds won):

| capacity | agent | vs `place_size:p25` (size-threshold rule) | vs `fixed redis/3600s` | vs `tabq:qbin` | vs `tabq:bandit` |
|---|---|---|---|---|---|
| 1% | dqn | -0.0120 [-0.0197, -0.0038] 1/5 | +0.0254 [+0.0239, +0.0274] 5/5 | -0.0056 [-0.0096, -0.0031] 0/5 | -0.0117 [-0.0158, -0.0080] 0/5 |
| 1% | dqn_vanilla | +0.0072 [-0.0196, +0.0449] 2/5 | +0.0446 [+0.0155, +0.0875] 5/5 | +0.0136 [-0.0139, +0.0586] 2/5 | +0.0075 [-0.0220, +0.0522] 1/5 |
| 5% | dqn | -0.0342 [-0.0522, -0.0138] 1/5 | +0.0082 [-0.0008, +0.0159] 4/5 | -0.0080 [-0.0216, +0.0061] 1/5 | -0.0033 [-0.0160, +0.0093] 2/5 |
| 25% | dqn | -0.0365 [-0.0618, -0.0110] 1/5 | -0.0632 [-0.0811, -0.0405] 0/5 | +0.1590 [-0.0456, +0.3753] 2/5 | +0.0036 [-0.0619, +0.1035] 1/5 |

(full 3 x 3 x 4 table: `scratch/dqn_dev_paired.py`; the paired seeds are the same five for every row.)

Honest reading:

* The specified DQN is **better than random at 1% and 25%**, and does **not collapse at 25%** the way
  tabular Q with γ = 0.95 does (C-48).
* It is **worse than the simple size-threshold placement rule** at every capacity (CI excludes 0 at all
  three) and worse than both tabular agents at 1%. At 25% it is worse than the plain "always Redis,
  3600 s" rule.
* The two ablations are inconsistent across capacities (vanilla: best mean at 1% but 3/5 seeds; bandit:
  best at 5% and 25%). With 5 seeds none of these ablation differences is distinguishable from noise;
  there is no evidence that dueling, Double-DQN or bootstrapping help or hurt.
* INV-8 (Pareto dominance at equal capacity) is **still not supported** by any agent; this gate did
  not test it (U is a selection scalar, not the frontier statistic).
* A larger budget of seeds (0-9, three capacities, val + test) is what the evaluation run would give;
  five dev seeds is a weak test (power note in Addendum M9).

## What is decided and what is not

* Recorded: gate verdict PASS for `dqn`; no tuning was done after seeing these numbers.
* **Not started:** the evaluation-seed run (seeds 0-9). It is the only run that may produce
  citable DQN numbers, it appends to `results.csv` exactly once, and it needs your go-ahead.
