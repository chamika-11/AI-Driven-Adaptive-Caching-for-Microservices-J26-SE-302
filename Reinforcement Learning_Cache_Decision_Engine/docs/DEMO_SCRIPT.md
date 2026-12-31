# Panel demo script — the RL cache decision engine, shown as a standalone simulator (about 10 minutes)

**What you are showing:** the research component *on its own*, in the simulator: a reinforcement-learning agent that, at every cache miss, decides **how long to keep the item,
how protected it is, and where to store it** — compared live with simple rules. Nothing is connected to other systems. All staleness/latency is *modelled*; the traffic is
either made-up (synthetic) or a **real Twitter trace sample**.

## 0. Before you walk in (5 minutes, do it once)

| # | Do | Check |
|---|---|---|
| 1 | Plug in the laptop, turn off sleep, close heavy programs | — |
| 2 | Start **Docker Desktop** and wait for "Engine running" | whale icon steady |
| 3 | Run: `powershell -ExecutionPolicy Bypass -File live\start_demo.ps1` (real trace) | prints `READY: http://localhost:<port>/...` (3000 unless busy) and opens the browser |
| 4 | In the browser press **F11** (full screen) and zoom with Ctrl+scroll until the decision log and the graphs both fit | the numbers move every 2 s |
| 5 | Keep `docs/demo/` (backup screenshots) and `docs/thesis/figures/` open in another window | — |
| 6 | Optional recording as a safety net: **Win + Alt + R** (Xbox Game Bar) while you rehearse once | saved in `Videos\Captures` |

If anything breaks: `live\stop_demo.ps1` then `live\start_demo.ps1` again (30–40 s). If it still fails, switch to the backup screenshots and figures — you can give the whole talk from them.

## 1. Talk track with timing

**0:00–1:00 — The problem (no screen needed).**
"A cache keeps copies of popular data so the slow database is asked less often. Each time the cache misses, someone must choose three things: how long to keep the item (TTL), how
protected it is when the cache is full, and where to store it — a local cache, Redis, or both. That is 45 possible actions. Fixed rules ignore how traffic behaves. My research asks:
*can a reinforcement-learning agent make these choices better, giving more hits and fewer stale reads at the same cache size?*"

**1:00–2:30 — The component (show the dashboard top, "How to read this").**
"This is my component, running in a simulator that replays a stream of requests with real timing of expiries, evictions and delayed fetches. The agent is a neural network (Double Dueling DQN,
written in PyTorch and checked against an independent numpy copy). It looks at 19 numbers per miss — how recent and frequent the key is, its size, how often it changes, cache fullness —
and picks one of the 45 actions. Its reward mixes hits, speed, stale reads, database load and memory, and it handles delayed rewards: a decision's result only shows when the copy finally leaves the cache."

**2:30–5:30 — Live demonstration (the presentation dashboard: JSON in, process, JSON out).**
1. *Panel 1, INPUT*: "This is a JSON request: the 19 runtime numbers of one cache miss - how recent and frequent the key is, its size, how often it changes, how full the cache is. It is the newest real request from the replay of the Twitter sample."
2. *Panel 2, PROCESS*: "The model first checks the 19 fields (A), scales each value to 0-1 (B), scores all 45 possible actions with the neural network (C) and takes the best (D): action 16 = where, how long, which priority."
3. *Panel 3, OUTPUT*: "The answer is a JSON decision: place in Redis, keep 5 seconds, normal priority, with the score and the next-best choices."
4. *Do it live*: untick "follow live replay", change `size` to 5000000 and `utilisation` to 0.99, press **Run**: the decision changes. Click **Upload .json** and load `docs/json_interface/example_request.json`. Paste a broken line and press Run: the output is a JSON error, nothing crashes.
5. *Four live numbers and the decision log*: "These come from the same model deciding on every miss during the replay."
6. *Comparison charts and utility bars*: "Four simple rules replay the SAME requests. Higher hits and utility, lower stale reads are better." Key sentence: "In this replay the strong S3-FIFO rule is ahead of the model - I will show the full evidence next."
Backup detail dashboard: link "Technical details" at the top (cache fullness, action mixes, the 19 inputs, scores, confidence).

**5:30–8:00 — Results (switch to the figures; `docs/thesis/figures/`).**
* `fig1_ranking_all_datasets.png`: "On synthetic traffic and on two real Twitter clusters, simple rules (green) are ahead of the agents (orange)."
* `fig2_hit_vs_stale_real.png`: "To 'win', an agent must be above and left of the green line: more hits and fewer stale reads together. None is."
* `fig3_cross_trace.png`: "Trained on one real cluster and tested on the other, the future-ignoring version loses almost nothing — it learned something general, but not enough to beat the S3-FIFO rule."
* Numbers to quote: synthetic 1% cache — agent U 0.666 vs S3-FIFO rule 0.753; real cluster 22 — gamma-0 agent ties the S3-FIFO rule (0.938 vs 0.941) and beats random in 5/5 seeds.
* Method strength: "Every experiment's pass mark was written down *before* running (pre-registration), time-ordered splits, many seeds, paired statistics, 282 automated tests."

**8:00–9:30 — Honest limits and meaning.**
"The honest conclusion: a carefully validated RL cache controller did not outperform strong simple rules on this simulator, with synthetic or real traffic. The simple rules are already near the
theoretical hit-ratio limit; the remaining room is in stale reads, and the agent's inputs say little about when a key changes. Limits: two real clusters from one company, sampled keys, modelled
staleness/latency, CartPole check failed for the full agent design, the live Redis integration is planned for the integration phase."

**9:30–10:00 — Close.** "Contribution: a complete, reproducible, tested simulator-based component, a fair pre-registered evaluation, and a documented negative result with a clear path to improve it
(better predictors of when a key changes, an agent on top of strong eviction, more clusters)."

## 2. Likely questions (short answers; full set in `docs/thesis/04_viva_questions_and_answers.md`)

| Question | One-line answer |
|---|---|
| Why does the rule beat your agent? | Hit ratio is already near its limit; the agent's inputs carry little information about when a key will next change; S3-FIFO eviction is much stronger than the default. |
| Is the real-data staleness measured? | No — modelled from the real write events; no public trace records it. |
| Why not a real Redis? | Out of scope for this standalone component; the same decision interface is the integration point. |
| How do I know the code is correct? | Matches an independent numpy copy to 1e-7, passes probe puzzles, 282 tests. CartPole check failed for the full design — disclosed. |
| Did you tune on the test set? | No. Test seeds used once; development seeds separate; the pre-registration log shows every change. |

## 3. If something goes wrong

| Symptom | Fix |
|---|---|
| Browser shows "No data" | The replay is not running: run `live\start_demo.ps1` again (wait 40 s) |
| Docker message | Start Docker Desktop first, wait until the engine is running |
| Port already in use | `live\stop_demo.ps1`, then start again |
| Nothing works | Use the backup screenshots in `docs/demo/` and the figures; say "recorded earlier from the same system" |

## 4. Files used
Dashboard: `live/` and `docs/LIVE_DASHBOARD.md`; backup screenshots: `docs/demo/`; figures/tables: `docs/thesis/`; evidence: `docs/IMPLEMENTATION_DECISIONS.md`, `docs/PREREGISTRATION.md`,
`docs/REAL_TRACE_R1.md`, `docs/REAL_TRACE_R2.md`, `docs/M9_DQN_EVAL.md`, `docs/M11_ESSENTIALS.md`.
