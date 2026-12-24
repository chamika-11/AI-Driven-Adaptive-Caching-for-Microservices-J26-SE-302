# Plan to finish the RL Cache Decision Engine

**Date:** 2026-11-16
**Goal:** a finished component: a retrained model with fewer inputs, a decision service the other components can call, and results that can go into the thesis.
**Builds on:** `PROJECT_STATUS_AND_PLAN.md` (sections 6 and 9).

> **Scope update (2026-11-16, owner decision):** the other three components are not finished, so **integration is postponed**.
> This component is finished first, on its own. The simulator stands in for the other components: the stand-in predictor
> supplies the three prediction inputs, the simulated two-tier cache supplies fullness and applies the decisions, and the
> modelled backend supplies fetch times. Steps 6 to 8 below and "done" items 2 and 4 move to the later integration phase.
>
> **Status:** steps 0 (git), 1 (code changes) and 2 (pre-registration, Addendum M12) are done. 293 tests pass.
> **Experiment 1, synthetic part: run on 2026-11-16, verdict NOT SUPPORTED.** All four arms tie the "S3-FIFO, Redis, 1 hour" rule
> (difference -0.011 to +0.004 utility, not significant) and stay below the size rule under S3-FIFO. The agents now keep the cache
> 90-95% full. The 15-input arms missed their mark, so **19 inputs are kept**. Details: `docs/PREREGISTRATION.md`, Addendum M12 outcome.
> **Real-trace part (Twitter cluster 52, 5 seeds): run on 2026-11-16, agrees.** All four arms are below the same rule
> (-0.04 to -0.07 utility, clearly) and about equal to random actions; the agents serve 20-26% stale reads against 11% for the rule.
> **Experiment 1 is closed: the reward fix does not make the agent beat a strong simple rule.**

---

## 1. What "finished" means

| # | Done when |
|---|---|
| 1 | The model is retrained with the corrected reward and the reduced input set, on a plan written before the runs. |
| 2 | A decision service answers "how should this item be cached?" from only the cache key, its size and its fetch time. |
| 3 | Every input has a named source and a fallback, so the engine runs even if a teammate's component is late. |
| 4 | The LMS gateway calls the service, and a recorded LMS trace has been used for a final retrain. |
| 5 | The proposal's baselines (Q-learning, LRU, LFU) are all in the comparison. |
| 6 | The code is under git and the group repository has the current copy. |

**One thing a retrain cannot promise:** that the agent beats the best simple rule (S3-FIFO with a 1-hour TTL). The retrain removes a known fault in training. If the agent still loses, the component is still finished, with a negative result and an explained cause. The supervisor should confirm this is acceptable (decision 4 in section 8).

---

## 2. Inputs: what the model needs

The retrained model uses **15 inputs** instead of 19. The caller sends only **3 values**. The engine works out the rest itself.

| Input | Keep? | Who supplies it | How | Fallback if missing |
|---|---|---|---|---|
| `log_recency_1`, `log_recency_2` | Keep | Engine | From the request events it receives | "Never seen" value |
| `edc` (recent popularity of the key) | Keep | Engine | From request events | 0 |
| `request_rate`, `rate_cov_10s`, `rate_cov_300s` | Keep | Engine | From request events | 0 |
| `top10_share` | Keep | Engine | From request events | 0 |
| `hit_ratio` | Keep | Engine | From hit/miss events | 0 |
| `invalidation_rate` | Keep | Engine | From write events | 0 |
| `size` | Keep | Gateway (caller) | Bytes of the response being cached | Required |
| `backend_latency` | Keep | Gateway (caller) | Measured fetch time for this key | Running average |
| `utilisation` | Keep | Cache-management component, or Redis directly | `used_memory / maxmemory` from Redis `INFO` | Redis `INFO` |
| `predicted_ttl` | Keep | Prediction component | Per-key value | Engine's own estimate from past writes, else 3600 s |
| `volatility` | Keep | Prediction component | Per-key value | Engine's own estimate, else 0 |
| `hot_key_flag` | Keep | Prediction component | Per-key value | Engine's own estimate, else 0 |
| `count_10`, `count_100`, `count_1000` | **Remove** | n/a | Changed at most 4% of decisions in every saved model | n/a |
| `backend_load` | **Remove** | n/a | Changed at most 2% of decisions | n/a |

- **The proposal's six inputs are all kept:** hit rate, miss rate (it is 1 minus hit rate), request rate, volatility, predicted TTL and hot key.
- **Only 4 values come from other components:** `utilisation` and the three prediction values. All four have a fallback the engine can compute alone.
- **The removal of 4 inputs is a plan, not a proven result.** It is tested in experiment 1 (section 5). If the 15-input model is worse, the 19-input model is kept and the service computes the extra four itself. The caller still sends 3 values either way.

### Can the other components supply their inputs?

| Component | What this engine needs from it | Checked? |
|---|---|---|
| AI Prediction and Adaptive TTL Engine | `predicted_ttl` (seconds), `volatility` (0 to 1), `hot_key_flag` (0 or 1), per cache key | **Not verifiable.** Its folder in the group repository is empty. The proposal says it produces these. |
| Distributed adaptive cache management | Cache fullness; applies the decision (TTL, placement, priority); provides the local tier | **Not verifiable.** Folder is empty. Fullness can be read from Redis without it. |
| Event-driven orchestration and experimental framework | Write events per cache key; the k6/JMeter workload | **Not verifiable.** Folder is empty. The LMS services already publish Kafka events. |

Because none of the three can be checked, the engine is built so it does not depend on them. Their values replace the fallbacks when they arrive.

---

## 3. Output (unchanged)

One decision per cache miss: TTL (5, 30, 120, 600 or 3600 s), placement (local, Redis or both) and eviction priority (low, normal, high). JSON in, JSON out, as today.

---

## 4. What changes in the code

| # | Part | Change | Size |
|---|---|---|---|
| 1 | Reward (`config.py`) | Turn the utilisation gate off for the new arms. The flag already exists. | 1 line |
| 2 | Training loop (`transitions.py`, `env.py`) | Learn only from decisions made at least 1 hour before the end of a training pass, so every TTL choice has time to finish. Today unfinished 1-hour decisions are dropped and shorter ones are kept, which makes long TTLs look worse than they are. | Small |
| 3 | Input set (`features_spec.py`, `dqn_train.py`, checkpoint) | A named input set (15 names). The network is built with that many inputs and the set is saved inside the model file. The feature tracker itself does not change. | Small to medium |
| 4 | JSON interface (`serving/json_api.py`) | Required fields come from the model's input set instead of a fixed 19. | Small |
| 5 | Decision service (new) | Receives request, hit/miss and write events; answers `/decide` from key, size and fetch time. Reuses the feature tracker and the model. | 2 to 3 days |
| 6 | Trace recorder (new) | Writes LMS events in the existing trace format so the current pipeline can train on them. | 1 day |
| 7 | LMS gateway hook (`ResponseCachingService.js`) | On a miss, ask the service for the TTL and placement instead of the fixed `ttlSecs`. Fall back to the fixed TTL if the service is slow or down. | 2 to 3 days, with the cache-management member |
| 8 | LFU baseline | Add the rule the proposal names. | Half a day |
| 9 | Housekeeping | Put this folder under git, fix the `docs/` path, sync the group repository. | Half a day |

**Stays as it is:** the simulator, the 45-action design, the DQN and Q-table code, the evaluation and statistics, the dashboard, and all old results (kept as the record of the original design).

**Known limit left in:** under S3-FIFO eviction the "priority" part of the action has no effect. Making it meaningful is step 5 below and is optional.

---

## 5. Data needed for training

| Data | Have it? | Used for |
|---|---|---|
| Synthetic generator | Yes | Experiment 1, development seeds 130 to 139 (unused so far) |
| Twitter cluster 52 (5.7 h) and cluster 22 (10 h) | Yes | Experiment 1 on real traffic; final evaluation |
| LMS trace | **No** | Final retrain before integration |

### Dataset check before training (2026-11-16)
**No new data set is needed for the retrain.** Measured on the prepared data:

| Data | Length | Requests | Keys | Writes | Training part usable after dropping the last hour |
|---|---|---|---|---|---|
| Synthetic (one seed) | 8.0 h | 600,000 | 4,000 | 21.5% | 1.57 h, 68% of its requests |
| Twitter cluster 52 | 5.7 h | 4,345,066 | 270,873 | 9.5% | 1.22 h, 52% |
| Twitter cluster 22 | 10.0 h | 1,662,198 | 542,602 | 25.2% | 2.73 h, 69% |

- Each training pass still has more than an hour of usable decisions. Training repeats the pass until it reaches 300,000 decisions, so the amount is enough.
- **Weak point:** on cluster 52 the validation part is 0.5 h and the test part is 0.97 h, both shorter than the longest TTL (1 hour). Both real traces have also been used already. Real-trace results in experiment 1 are therefore supporting evidence only.
- **Optional, only if experiment 1 passes:** one real cluster that has never been used, as a clean confirmation. `data/raw/twitter_samples_2020Mar/cluster012` is on disk and looks unused; its length has not been checked.
- The LMS trace below belongs to the integration phase.

### What the LMS trace must contain (integration phase)
One line per event: time, cache key, read or write, response size in bytes, fetch time in ms, hit or miss.

Rough targets (estimates, not tested): at least 6 hours of traffic, at least 1,000 different keys, at least 1 million requests, with writes mixed in. The longest TTL is 1 hour, so a short trace cannot show whether long TTLs pay off.

### Three problems found in the LMS today
1. **Only three kinds of key are cached** (student, faculty and admin dashboards, one key per user), all with a fixed 30-second TTL. The number of keys equals the number of simulated users, so the load test needs many users.
2. **Nothing ever invalidates the cache.** `ResponseCachingService.invalidate()` exists but is never called. Without write events the engine cannot see stale reads, and stale reads are the main thing a TTL decision controls.
3. **No load-test scripts** (k6 or JMeter) exist in the LMS repository.

To fix 2, a map is needed from Kafka events to cache keys, for example "grade published for student X" marks `student:dashboard:X` as changed. This belongs with the orchestration member.

**If the LMS trace is not ready in time:** the final model is the one trained on the Twitter trace, and the thesis says so plainly. Real and synthetic results are always reported separately.

---

## 6. Steps

| Step | What | Effort (rough) | Needs |
|---|---|---|---|
| 0 | Housekeeping: git and `docs/` (**done by the owner**); LFU baseline (**done**, `results/lfu_baseline.csv`) | Half a day | Nothing |
| 1 | Code changes 1 to 4 from section 4, with tests | **Done** | Nothing |
| 2 | Experiment plan and pass marks in `docs/PREREGISTRATION.md`, Addendum M12 | **Done** | Supervisor's yes to removing the gate and reducing the inputs is still needed for the thesis |
| 3 | **Experiment 1** (below) on development seeds | About 10 hours of CPU, 3 to 4 hours with 3 runs in parallel; can be split into batches | Step 2 |
| 4 | Decision point (below) | n/a | Step 3 |
| 5 | Optional: make priority work under S3-FIFO; add a "time since last write" input | 2 to 3 days | Only if step 3 passes; supervisor's yes |
| 6 | *Postponed (integration):* decision service and trace recorder | 3 to 4 days | Other components |
| 7 | *Postponed (integration):* LMS gateway hook, write-event map, load test, record the trace | 1 week | Teammates; LMS running |
| 8 | *Postponed (integration):* final retrain on the LMS trace, shadow mode, live demo | 2 to 3 days | Step 7 |
| 9 | Write-up | 1 week | All above |

How to run step 3 (resumable; safe to stop and continue):

    python scripts/run_fix_dev.py --procs 3                 # synthetic, 40 trainings
    python scripts/run_fix_dev.py --procs 3 --trace c52     # real cluster 52, 20 trainings
    python scripts/run_fix_dev.py --report                  # verdict table

### Experiment 1: reward fix and input reduction

All arms: gate off, finished decisions only, S3-FIFO eviction, cache = 1%.

| Arm | Inputs | Looks ahead? |
|---|---|---|
| A | 19 | Yes (gamma 0.95) |
| B | 19 | No (gamma 0) |
| C | 15 | Yes (gamma 0.95) |
| D | 15 | No (gamma 0) |

Data: synthetic on seeds 130 to 139, and Twitter cluster 52 on 5 fresh seeds. About 60 training runs.

**Pass marks (to be written into the log before running):**
- **Reward fix works:** an arm's paired utility difference against "S3-FIFO, 1 hour" is above zero, the 95% interval excludes zero, at least 8 of 10 seeds agree, and mean cache fullness is at least 0.85. The four arms are corrected for multiple testing (Holm).
- **15 inputs are enough:** the 15-input arm is no more than 0.01 utility below the matching 19-input arm (lower end of the 95% interval).

### Decision point after experiment 1

| Result | What happens |
|---|---|
| An arm passes | Run that arm once on the evaluation seeds (needs your separate go-ahead). Report it next to the original result as a redesign. |
| No arm passes, but agents now match the constant long-TTL rules | Report as an improvement that still does not beat the best rule. Go on to integration with the best arm. |
| No change | Stop tuning. Keep the negative result with the diagnosis as the explained cause. Go on to integration. |
| 15 inputs fail their mark | Keep 19 inputs inside the model. The caller still sends only 3 values. |

---

## 7. Rules that keep the result trustworthy

- The pass marks are written before the runs.
- Old result rows are never overwritten. The retrained agent is a new arm.
- Evaluation seeds are run only with your explicit go-ahead.
- One planned fix per identified cause. No tuning until it wins.

---

## 8. Decisions needed

| # | Decision | Who |
|---|---|---|
| 1 | May the utilisation gate be removed? (It comes from the internal specification, not the proposal.) | Supervisor |
| 2 | May the inputs drop from 19 to 15? (The proposal's six inputs are all kept.) | Supervisor |
| 3 | Field names and units for the 4 shared values, and the write-event map | Group |
| 4 | Is a negative result with an explained cause acceptable if the retrain does not beat the best rule? | Supervisor |
| 5 | Who writes the load test, and when can the LMS run for 6 hours? | Group |

---

## 9. What was and was not checked for this plan

**Checked:** the feature code and where each input's value comes from; where the input count is fixed in the code; where unfinished decisions are dropped; the LMS cache function and its three callers; that `invalidate()` has no callers; the group repository (three empty component folders); the proposal's data-source table.

**Not checked:** anything about the teammates' real code or output formats; whether the LMS runs under load; whether the retrain improves the agent; whether 15 inputs are enough (seed 0 knock-out only). The effort figures and trace-size targets are estimates.
