# RL Cache Decision Engine: status, open issues and plan

**Component:** Reinforcement Learning Cache Decision Engine (J26-SE-302, Thennakoon T.M.N.C., IT23286764)
**Report date:** 2026-11-16
**Based on:** the proposal (`IT23286764_PP.pdf`), the code and saved results in this folder, the decision log (`E:\Research\docs\IMPLEMENTATION_DECISIONS.md`), the panel comments, the LMS repository and the group repository.

---

## 1. Short answers

| Question | Answer |
|---|---|
| Is the component built? | Yes. Simulator, 19-input state, 45-action DQN, Q-table baseline, reward, baselines, evaluation, JSON interface and live dashboard all exist. 291 tests pass (re-run today). |
| Does it meet the proposal's goal? | Partly. The engine works, but the trained agent does **not** beat strong simple rules (S3-FIFO with a 1-hour TTL). |
| Must the project be rebuilt from scratch? | **No.** The cause of the weak result is in how the agent is *rewarded during training*, not in the engine. Section 6 shows the evidence. |
| Must the model be retrained? | **Yes**, twice: once after fixing the reward (to see if the result improves), and once on LMS traffic before integration. One training run takes 6 to 14 minutes on this PC. |
| What blocks integration? | Three missing adapters (section 9), the teammates' components (their folders in the group repo are still empty), and LMS traffic data. None of them needs a rewrite. |
| Was RL the right choice? | The problem suits learning from rewards. The evidence says a *simple* form of RL (no future planning) fits better than full DQN. Section 8 compares the alternatives. |

**The most important new finding (section 6):** the reward contains a "utilisation gate" that multiplies the reward by zero when the cache is full. In a real cache, full is the normal state. The agent learned to keep the cache nearly empty (27% full, 5-second TTLs on the real trace) because that is the only way to keep its reward switched on. This is a one-seed exploratory check, not a finished result, but it gives a concrete, cheap fix to test.

---

## 2. What the proposal promised

| # | Objective in the proposal | Expected output |
|---|---|---|
| 1 | Define the RL state from hit rate, miss rate, request rate, volatility, predicted TTL, hot key | A state used by the DQN at each decision |
| 2 | Tabular Q-learning baseline | A Q-table on the same problem |
| 3 | DQN with experience replay and a target network | A trained DQN that selects cache actions |
| 4 | Weighted reward (latency, hit ratio, memory, database load, cache risk) | One reward number per decision |
| 5 | Online policy adaptation to changing traffic | A policy that keeps learning |
| 6 | Evaluation against Q-learning, LRU and LFU | A comparison of DQN and baselines |

Other commitments: the engine sits between the prediction component (LSTM/ARIMA, another member) and the multi-level cache (sidecar + Redis, another member); experiments use the campus LMS with JMeter and k6 workloads; no future information may enter the state.

**Panel comment on this component (proposal presentation):** "Make sure you have the access to all required data to feed the decision making model." A related comment to another member applies here too: "Check on the feasibility of retraining the model every time."

---

## 3. Current progress against the proposal

| Item | Status | Evidence | What is missing |
|---|---|---|---|
| Obj 1: state | **Done, extended** | 19 inputs containing all six proposal inputs (`src/rlcache/features.py`) | Prediction inputs come from a stand-in, not the real LSTM/ARIMA |
| Obj 2: Q-learning | **Done** | `agents/tabular_q.py`, 1,024 states, evaluated on 10 seeds | Nothing |
| Obj 3: DQN | **Done** | Double + dueling DQN in PyTorch, equal to an independent numpy copy to 1e-7 | CartPole check failed for the full design (1/5 and 2/5 runs; plain DQN 4/5) |
| Obj 4: reward | **Done, but flawed** | `reward.py`: hits, speed, stale reads, database load, memory, stampede | The utilisation gate works against the goal (section 6); the memory term has no effect (decision log C-39) |
| Obj 5: online adaptation | **Built, no benefit shown** | Frozen and online agents tested on 4 traffic shifts | Agent did not adapt better than simple rules (C-58) |
| Obj 6: evaluation | **Done, broader than promised** | 71 rules + LRU, FIFO, SIEVE, S3-FIFO + bounds; 10 seeds; paired statistics; 2 real Twitter clusters | A rule named **LFU** is not implemented; agents at 0.1/0.5/10% cache sizes have only 3-4 seeds |
| Joint action (FR12-FR15) | **Done** | 45 actions = 5 TTLs x 3 priorities x 3 placements | "Priority" is ignored by S3-FIFO eviction, so on the strongest base it does nothing |
| Decision to the cache layer (FR16) | **Partly** | JSON request in, JSON decision out (`scripts/decide_json.py`) | Not connected to a real Redis or sidecar; the caller must supply all 19 inputs |
| LMS data, JMeter/k6 | **Not done** | Synthetic generator and Twitter traces were used | No LMS trace has been recorded |
| Demo | **Done** | Grafana dashboard: input JSON, process, output JSON, model against 4 rules | Simulator only |

### Assets that already exist (worth keeping)
- About 6,000 lines of source in `src/rlcache/` and 291 automated tests.
- 9,920 result rows (`results/results.csv`) plus real-trace results, 137 trained model files.
- A decision log with 61 recorded contradictions and a pre-registration log (pass marks written before each experiment).
- Prepared real traces: Twitter cluster 52 (5.7 h) and cluster 22 (10 h).

---

## 4. Results so far

Utility U = hits + 0.5 x speed score - 3 x stale cost, per read. Higher is better. Staleness and latency are modelled, not measured.

| Data set (cache = 1% of items) | Specified DQN | No-future DQN (gamma 0) | Random | Best simple rule |
|---|---|---|---|---|
| Synthetic, 10 seeds | 0.666 | 0.654 | 0.643 | 0.755 (S3-FIFO, both tiers, 1 h) |
| Real Twitter cluster 52, 5 seeds | 1.174 | 1.209 | 1.181 | 1.254 (S3-FIFO, Redis, 1 h) |
| Real Twitter cluster 22, 5 seeds | 0.909 | 0.938 | 0.896 | 0.955 (LRU, both tiers, 1 h) |

- In no test did an agent get more hits **and** fewer stale reads than the best baselines together (0 of 10 synthetic seeds, 0 of 5 real).
- Four repair attempts were pre-registered and all failed their pass marks: a different link between decisions, a larger stale penalty, traffic-shift adaptation, and the agent on top of S3-FIFO (7 of 10 seeds, 8 were required).
- The no-future agent is at least as good as the full DQN on both real clusters and at larger synthetic cache sizes. Planning ahead did not help.

---

## 5. Open issues

### A. Issues with the research result
| # | Issue | Severity | Effort to address |
|---|---|---|---|
| A1 | Agent does not beat strong simple rules | High | Unknown until section 6's fix is tested |
| A2 | **Utilisation gate removes the reward when the cache is full** (new, section 6) | High | Small: a config flag already exists; needs a pre-registered retrain |
| A3 | **Long-TTL decisions still alive at the end of a training pass are dropped** (new, section 6) | Medium | Small code change in the training loop |
| A4 | "Eviction priority" has no effect under S3-FIFO eviction | Medium | Small: map priority to S3-FIFO's queues |
| A5 | The inputs say little about *when a key will next change* (C-46); there is no "time since last write" input | Medium | Add 1-2 inputs; needs supervisor approval because the state was fixed at 19 |
| A6 | CartPole check failed for the dueling + Double design | Medium | Disclosed; an investigation is optional |
| A7 | Online adaptation showed no benefit | Medium | Re-test after A2 is fixed |

### B. Gaps against the proposal
| # | Gap | Effort |
|---|---|---|
| B1 | LFU baseline named in the proposal is missing | About half a day |
| B2 | No LMS / JMeter / k6 data; Twitter and synthetic data were used | 2-3 days with the LMS running |
| B3 | Prediction inputs are a stand-in | Depends on the prediction member |
| B4 | Proposal says TensorFlow; the build uses PyTorch | Explain in the report, no code change |
| B5 | Prediction-input ablation and joint-action validation (proposal section 3.5, items 4 and 5) were not run for the trained agent | 1-2 days of compute |

### C. Integration gaps
| # | Gap | Effort |
|---|---|---|
| C1 | No service that computes the 19 inputs from live events (the JSON interface expects the caller to send them) | 2-3 days |
| C2 | No hook in the LMS cache path; the LMS uses a fixed TTL and Redis only | 2-3 days, with the cache-management member |
| C3 | No agreed message format with the other three components; their folders in the group repo contain only placeholders | A meeting plus half a day |
| C4 | No recorder that turns LMS traffic into a training trace | 1 day |

### D. Housekeeping
| # | Issue | Why it matters |
|---|---|---|
| D1 | The `docs/` folder is now at `E:\Research\docs`, outside this project. Several scripts (for example `make_thesis_material.py`) read or write `docs/` paths. | Scripts that regenerate documents will not find them |
| D2 | Three copies of the code exist: this folder (newest, **not under git**), `E:\Research\reinforcement_learning_cache_decision_engine` (git, 20 Oct) and the group repo copy. The two git copies lack the JSON interface and the presentation dashboard. | The newest work has no backup or history |

---

## 6. New diagnosis: why the agent loses (2026-11-16)

**Status of this section:** exploratory. One seed, saved models, done after seeing the results. It is a lead to test, not a result to report. The two scripts wrote nothing into the project.

### 6.1 The reward switches itself off when the cache is full
The reward is multiplied by a gate: `gate = 1 - (utilisation - 0.9) / 0.1` once the cache is more than 90% full, so the gate is 0 at a full cache. The decision log noticed this earlier (C-40) and judged it harmless, because it did not change how actions *ranked* on logged data. That check did not look at what the agent does when its own choices control how full the cache is.

Measured on the test slice, seed 0. "Reward" is the mean training reward per decision.

**Real Twitter cluster 52, cache = 1%**

| Policy | U per read | Median TTL | Cache fullness | Decisions with gate = 0 | Reward, gate on | Reward, gate off |
|---|---|---|---|---|---|---|
| Trained agent (gamma 0.95) | 1.138 | **5 s** | **0.27** | 0% | 1.737 | 1.737 |
| Fixed: Redis, 1 hour | **1.196** | 3600 s | 0.91 | 0% | 2.608 | 2.862 |
| Fixed: both tiers, 1 hour | 1.190 | 3600 s | 1.00 | **84.8%** | **-0.018** | 3.387 |
| Random actions | 1.155 | 120 s | 1.00 | 34.0% | **0.085** | 3.639 |

**Synthetic, cache = 25%**

| Policy | U per read | Cache fullness | Decisions with gate below 1 | Total reward, gate on | Total reward, gate off |
|---|---|---|---|---|---|
| Trained agent (gamma 0.95) | 1.031 | 0.78 | 56.5% | 46,606 | 54,966 |
| Trained agent (gamma 0) | 1.048 | 0.99 | 100% | **6,189** | 58,534 |
| Fixed: Redis, 1 hour | **1.139** | 0.91 | 97.4% | 62,460 | 67,001 |
| Fixed: both tiers, 1 hour | 1.073 | 1.00 | 100% | 2,427 | 62,227 |

What this shows:
- **Under random actions on the real trace the gate removes about 98% of the reward** (0.085 against 3.639). That is the signal the agent sees while it explores.
- **The agent keeps the cache 27% full with 5-second TTLs.** That keeps its gate open, and it scores lower on U than a constant "Redis, 1 hour" action that is in its own action set.
- **The gated reward ranks policies differently from U.** On synthetic 25%, the gamma-0.95 agent earns 7.5 times the gated reward of the gamma-0 agent (46,606 against 6,189) while being worse on U (1.031 against 1.048). The agent is doing what its reward asks.
- **The gate punishes the local tier.** The local cache is 10% of Redis, so a full Redis with an empty local cache is 0.91 full and the gate stays near 1. Using the local tier pushes fullness to 1.0 and the reward to 0. This conflicts with the project's multi-level caching goal.
- **It may explain earlier puzzles** (not yet tested): why future planning hurt (the agent steers towards low-fullness states), why the Q-table agent collapsed at 25%, and why a larger stale penalty did not lower stale reads.

### 6.2 The best outcomes of long TTLs are never shown to the learner
Each training pass replays the training slice (about 2.2 to 2.5 simulated hours) from an empty cache. Decisions still alive when the pass ends are dropped. Those are the successful long-TTL decisions.

Measured under random actions on the training slice, seed 0, for the 1-hour TTL:

| Data | Share of 1-hour decisions dropped | Share of that bucket's hits in the dropped ones | Mean reward the learner sees | True mean reward |
|---|---|---|---|---|
| Real cluster 52, 1% | 5.2% | 14.1% | 18.20 | 20.33 |
| Synthetic, 1% | 0.1% | 14.5% | 0.104 | 0.277 |
| Synthetic, 25% | 9.5% | 14.0% | 16.31 | 17.59 |

About 14% of the hits earned by 1-hour decisions never reach the learner. On synthetic 1% this is enough to make the 10-minute TTL look better than the 1-hour TTL (0.117 against 0.104) when the truth is the reverse (0.117 against 0.277). This effect is smaller than the gate.

### 6.3 Are all 19 inputs needed? (knock-out check, 2026-11-16)
Method: on the test slice, replace one input by its average and count how many decisions of the saved model change. Then run the simulator with only the top-k inputs live. Seed 0, three saved models. This is a knock-out on trained models, not a retrain without the input.

| Input | Real cluster 52 | Synthetic, gamma 0.95 | Synthetic, gamma 0 |
|---|---|---|---|
| `log_recency_1` / `log_recency_2` | 21% / 27% | 28% / 30% | 22% / 26% |
| `backend_latency` | 22% | 25% | 18% |
| `predicted_ttl` | 15% | 24% | 21% |
| `size` | 18% | 16% | 11% |
| `utilisation` | 9% | 16% | 20% |
| `hot_key_flag` | 5% | 54% | 48% |
| `request_rate` | 1% | 45% | 32% |
| `volatility` | 3% | 24% | 24% |
| `count_10` / `count_100` / `count_1000` | 4% / 2% / 1% | 0.2% / 1% / 1% | 0.1% / 2% / 3% |
| `backend_load` | 1% | 1% | 2% |

- **Never important:** the three request counts and `backend_load` change at most 4% of decisions in any model. They hardly vary between decisions on realistic traffic.
- **Always important:** the two recency inputs, `backend_latency`, `predicted_ttl`, `size` and `utilisation`.
- **Depends on the data:** `hot_key_flag`, `request_rate`, `volatility`, `edc` and `invalidation_rate` matter on synthetic traffic and little on the real trace.
- **Freezing inputs on the existing model costs something on real data:** with only the top 8 live, 91.5% of decisions stay the same but U falls by 0.04 and stale reads rise from 14% to 23%. On the synthetic gamma-0 model the top 8 lose almost nothing (U -0.002).
- **Conclusion:** not all 19 are needed, and 4 look removable. The reliable answer needs a retrain with fewer inputs (the state ladder already defined in `features_spec.py`), best run together with the reward fix.

### 6.4 What this means
- The engine, the simulator and the evaluation are sound. The **training signal** is where the fault is.
- The fix for the gate is small: `RewardWeights.gate_enabled` already exists. It needs a pre-registered experiment on fresh development seeds.
- This does **not** prove the agent will beat S3-FIFO once fixed. A fixed agent should at least reach the constant long-TTL rules. To go beyond them it must reduce stale reads, which needs better information about when keys change (issue A5).
- The gate comes from the internal build specification (invariant INV-4), not from the proposal. Removing it is a recorded deviation that the supervisor should approve.

---

## 7. Do you need to rebuild from scratch?

**No.** Reasons:

1. **The fault is located and small.** It is in the reward (one flag) and in the training loop's handling of unfinished decisions. Neither needs a new architecture.
2. **A rebuild would not fix it.** A new project with the same reward design would learn the same behaviour.
3. **The existing parts are verified.** The simulator has invariant and no-look-ahead tests, the network is checked against an independent copy, and the baselines and statistics are already run. Rebuilding would discard that and take weeks.
4. **Integration needs adapters, not a rewrite.** The feature tracker, the network and the action decoder can be reused unchanged inside a small service (section 9).

| Part | Keep | Change | Add |
|---|---|---|---|
| Simulator, eviction rules, traces | Yes | Map priority onto S3-FIFO queues (A4) | LFU evictor (B1) |
| 19-input feature tracker | Yes | Possibly add write-recency inputs (A5) | Nothing |
| DQN, Q-table, replay, target network | Yes | Nothing | Nothing |
| Reward | Mostly | Gate off; keep unfinished decisions (A2, A3) | Nothing |
| Evaluation, statistics, pre-registration | Yes | Nothing | New addendum for the fix |
| JSON interface, dashboard | Yes | Nothing | Stateful decision service (C1) |
| Trained models | As a record | **Retrain** after the fix and again on LMS traffic | Nothing |

**What "retrain" costs:** one model is 300,000 decisions and took 380 to 820 seconds here. A 10-seed experiment with two variants is about 3 to 4 hours of CPU time, less with 3 processes in parallel.

---

## 8. Why reinforcement learning, and what the alternatives would give

### Why RL fits this problem
- **No correct answers to learn from.** Nobody labels "the right TTL" for a cache entry. Only the outcome is observed: hits, stale reads, database load.
- **The outcome arrives late.** A decision is judged when the cached copy leaves, seconds to an hour later.
- **Three choices interact.** TTL, priority and placement share the same space and affect each other.
- **Several goals pull against each other.** More hits against fewer stale reads against less memory.
- **Traffic changes.** A learner can be retrained or keep learning.

### What the evidence says about the *kind* of RL
The no-future version (gamma 0, a "contextual bandit") is as good as or better than full DQN on four data sets. A decision's reward already contains everything that happens to that cached copy, and the next decision concerns an unrelated key. Part of this is explained by section 6. The honest position: learning from rewards is justified; full bootstrapped DQN has not earned its extra complexity here.

### Alternatives
| Approach | How it would work here | Strength | Weakness | Verdict |
|---|---|---|---|---|
| Fixed rules (S3-FIFO + fixed TTL) | No learning | Strong, free, currently the best | Cannot adapt TTL per key; needs manual tuning per workload | Keep as the baseline and the safe fallback |
| Supervised prediction + rule | Train a model to predict "time until next write" or "will it be reused", then set TTL from it. The labels can be made from past traces (`trace/oracle.py` already computes them) | Simple, stable, data-efficient, easy to explain | Optimises a proxy, not the real goal; joint trade-offs must be hand-written | Strong alternative; worth adding as a baseline |
| Contextual bandit | Learn the best action per situation from immediate reward | Matches the evidence; simpler and more stable than DQN | No long-term planning | Already built (gamma 0); report next to DQN |
| Tabular Q-learning | Table of scores | Transparent | Coarse states; collapsed at 25% | Already the proposal's baseline |
| DQN (current) | Network scores 45 actions, bootstrapped | Handles continuous inputs and joint actions | Noisy, sensitive to reward design | Proposal's primary model; keep, with the reward fixed |
| Policy-gradient methods (PPO, SAC) | Learn the policy directly | Good for continuous actions | More variance; no clear gain for 45 discrete actions | Not recommended |
| Rule selector (learned switch between strong rules) | A small learner picks which strong rule to use for the current traffic | Cannot be much worse than the best rule; different rules won on different data sets | Less ambitious than per-key decisions | Good safety net |

If a different model had been chosen from the start, the simulator, baselines and evaluation would be the same. Only the learner (about 900 of the 5,800 source lines, roughly 15%) would differ. Switching approach does not require a rebuild either.

---

## 9. Integration: what is needed

### Where it plugs in
The LMS gateway caches through one function, `ResponseCachingService.cache(key, ttlSecs, fetchFn)` (`api-gateway/src/services/ResponseCachingService.js`). Today the caller passes a fixed TTL and only Redis is used. That function is the integration point: the fixed `ttlSecs` is replaced by the engine's decision.

### Pieces to add
| Piece | What it does | Owner |
|---|---|---|
| Decision service | Keeps the feature tracker up to date from events and answers `/decide` given only the key and size. Reuses `FeatureTracker`, the saved model and `decode_action` unchanged. | You |
| Gateway hook | On a miss, asks the service for a decision while the database fetch runs, then stores the item with that TTL and placement. Sends request, hit/miss and write events. | You + cache-management member |
| Local tier | A small in-process cache for the "local" and "both" placements | Cache-management member |
| Prediction feed | Volatility, predicted TTL and hot-key flag per key. Defaults already exist if it is missing. | Prediction member |
| Trace recorder | Writes LMS events in the trace format so the existing pipeline can train on them | You |
| Fallback | If the service is down or slow, use the current fixed TTL | You |

### Design points
- **No added latency on the request path.** A decision takes about 0.2 ms including feature tracking. It is only needed on a miss, and it can be computed during the database fetch, which takes milliseconds.
- **Retraining:** offline and periodic (for example nightly) on recorded traffic. This answers the panel's "retraining every time" concern: continuous online retraining is not required, and it showed no benefit in the tests.
- **Retraining on LMS data is required.** LMS traffic differs from Twitter traffic, and the saved scaling statistics belong to the training data.
- **Shadow mode first.** Log what the agent would decide while the fixed rule still acts. Switch over only if the logged comparison is good.
- **Data access (the panel comment):** all inputs come from request logs, write events, cache counters and the prediction component. A short data contract with the other three members closes this.

---

## 10. Options and recommendation

| Option | What you do | Rough effort | Outcome |
|---|---|---|---|
| A. Freeze and integrate | No new research. Add LFU, the adapters, record LMS traffic, retrain the same design, report the negative result. | 1.5 to 2 weeks | Complete component, honest negative result |
| **B. Fix the training signal, then integrate (recommended)** | Test the reward fix first. Keep whatever the test shows. Then do option A's integration with the better model. | 3 to 4 weeks | Best chance of a positive result; still complete if the fix fails |
| C. Rebuild from scratch | New project | 6+ weeks | Not recommended: loses verified work and does not address the cause |

Estimates are rough and depend on your available hours and the teammates' progress.

### Recommended order (option B)
1. **Housekeeping (half a day).** Move `docs/` back or fix the paths, put this folder under git, sync the group repo copy. Add the LFU baseline.
2. **Experiment 1: reward fix (2-3 days).** Write the plan and pass mark first. Fresh development seeds (130-139). Arms: gate off, with and without keeping unfinished decisions, gamma 0.95 and gamma 0, on S3-FIFO eviction. Suggested pass mark: paired U against the S3-FIFO 1-hour rule above zero with the 95% interval excluding zero and at least 8 of 10 seeds, plus mean cache fullness of at least 0.85.
3. **Decision point.**
   - *Pass:* run once on the evaluation seeds, report it next to the original negative result as a redesign motivated by the diagnosis.
   - *Fail:* stop tuning. Keep the negative result and add the diagnosis as an explained cause.
4. **Experiment 2 (only if step 2 passes, 2-3 days):** make priority meaningful under S3-FIFO, and add write-recency inputs if the supervisor approves.
5. **Integration (1.5 to 2 weeks):** decision service, gateway hook, trace recorder, LMS trace with k6 or JMeter, retrain, shadow mode, then live demo.
6. **Write-up (1 week):** results, diagnosis, limits, integration evidence.

### Rules to keep the result trustworthy
- Write the pass mark before each run. Evaluation seeds are used once.
- A redesigned agent is a new arm. The original negative result stays in the report.
- Do not tune until it wins. One planned fix per identified cause.

---

## 11. Decisions needed

| # | Decision | Who |
|---|---|---|
| 1 | Option A or B? | You |
| 2 | May the utilisation gate be removed (deviation from the internal specification)? | Supervisor |
| 3 | May the state grow beyond 19 inputs (write-recency)? | Supervisor |
| 4 | Message formats and timing with the prediction, cache-management and orchestration members | Group |
| 5 | Which copy of the code is the single source (this folder is the newest) | You |
| 6 | Is a negative result with an explained cause acceptable as the thesis outcome if the fix fails? | Supervisor |

---

## 12. What was checked for this report

| Checked | How |
|---|---|
| Test suite | Re-run today: all 291 tests pass |
| Saved results | Re-read `results/results.csv` (9,920 rows) and `results/real_r2.csv` |
| Proposal | Read in full (45 pages) |
| Reward and training code | Read `reward.py`, `transitions.py`, `agents/dqn_train.py`, `config.py` |
| Gate and dropped-decision effects | Two read-only scripts, seed 0, saved models (section 6) |
| LMS integration point | Read `ResponseCachingService.js`, the Redis config and `docker-compose.yml` |
| Group repo | The three other component folders contain only placeholder files |
| Panel comments | `Panel Comments for the Students.xlsm` |

**Not checked:** whether the reward fix improves the agent (that is experiment 1); the teammates' actual code (not in the repo); the LMS running under load; any seed other than 0 for section 6.
