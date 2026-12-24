# Plain-language summary of the whole project (for the thesis and for explaining it to anyone)

## 1. The question

A cache is a small, fast store that keeps copies of popular data so the slow main database is asked less often. Someone has to decide, every time the
cache does not have an item (a "miss"), three things:

1. **How long to keep it** (TTL, "time to live": 5 s, 30 s, 2 min, 10 min or 1 hour).
2. **How well protected it is when the cache is full** (low, normal or high priority).
3. **Where to store it** (a small local cache, a shared Redis cache, or both).

That makes 5 x 3 x 3 = **45 possible actions**. The research question: *can a reinforcement-learning (RL) agent, which learns from trial and error, make these
decisions better than simple fixed rules?* "Better" means **more hits and fewer stale reads at the same time** (a stale read is serving an out-of-date copy after
the real data changed), at the same cache size.

## 2. What was built

* A **simulator** that replays a stream of requests through a two-level cache, with real timing of expiries, evictions, delayed fetches and a configurable model
  of when copies go stale. It can run made-up ("synthetic") traffic and **real Twitter cache traces**.
* The **agent**: a neural network (a Double Dueling DQN, written by hand in PyTorch and checked against an independent numpy copy) that looks at 19 numbers
  describing each miss and picks one of the 45 actions. It learns from a reward that mixes hits, speed, stale reads, database load, memory use and stampedes,
  and it copes with **delayed rewards** (the result of a decision shows up only later, when the cached copy finally leaves the cache).
* **Rivals to beat**: 71 pre-planned simple rules (fixed keep-times, statistics-based keep-times, adaptive keep-times, where-to-store rules, random choice), strong
  eviction rules (S3-FIFO, SIEVE, LRU, FIFO), a simple "tabular" learner, and theoretical upper bounds (Belady).
* **Fair testing machinery**: time-ordered train / validation / test splits with no peeking at the future, many random starts ("seeds"), paired statistics,
  and a **pre-registration discipline**: the pass mark for every experiment was written down *before* running it, and every later addition is labelled.
* A **live Grafana dashboard** that replays the model and four rules side by side in the simulator and shows what the model sees, thinks and chooses.
* About **282 automated tests** that all pass.

## 3. How the results came out (all numbers are in `02_key_tables.md`)

**Is the agent's code correct?** Yes, as far as arithmetic goes: the PyTorch version matches the independent numpy version to about 1e-7, and it solves five tiny
textbook puzzles exactly. One check failed, though: on the CartPole benchmark the full agent design reached the target in only 1 and then 2 of 5 runs (3 needed);
the plain version (no "dueling" or "Double" tricks) passed in 4 of 5. This is disclosed next to every agent result.

**Synthetic (made-up) traffic, 10 test seeds, the primary 1% cache size**
* The agent beats random choice a little (utility 0.666 vs 0.643, better in 8 of 10 seeds) and ties a one-line "put small items in the local cache" rule (0.668).
* A plain **S3-FIFO cache with a fixed 1-hour TTL scores 0.753**, clearly higher (about 8 points more hits, at the price of more stale reads: 3.4% vs 0.8%).
* At 5% and 25% cache sizes the agent is no better than random or worse than simple rules.
* In **no single test, at any cache size, did any agent give both a better hit ratio and fewer stale reads than the best combination of baselines** (0 of 10 seeds).

**Extra experiments, all pre-registered, all negative**
* *Repair attempt*: changing how the agent links one decision to the next did not help (and hurt at 1%).
* *Stale-penalty sweep*: raising the penalty for stale reads did **not** reduce them (0.53% to 0.96% as the penalty went from 1.5 to 10).
* *Workload-shift tests* (popular items change, flash crowd, daily rhythm, data suddenly changes 10x faster): the agent did not adapt better than simple rules, and it
  did not shorten its keep-times when data started changing faster.
* A "no future planning" version of the agent (it only cares about the immediate reward) was better than the full version at the 5% and 25% cache sizes on synthetic traffic and on both real clusters (and slightly worse only at 1% on synthetic traffic), so planning ahead did not earn its keep.

**Real Twitter traffic** (cluster 52: 5.7 hours; cluster 22: 10 hours; samples of 1-2% of the keys; staleness and speed are still modelled)
* The specified agent again does **not beat the strong simple rules**; on cluster 52 it does not even beat random choice with confidence.
* The "no future planning" version beats random on cluster 22 (better in 5 of 5 seeds) and **ties the S3-FIFO rule** there, which is the best a learned agent has done.
* **Cross-trace test**: an agent trained on one real cluster and tested on the other loses very little (for the no-future-planning version), so what it learned is not
  just memorised noise, but it still does not beat the S3-FIFO rule.
* Again 0 of 5 seeds beat the best baselines on both hit ratio and stale reads.

## 4. What this means

* **The honest conclusion**: on this simulator, with synthetic and with real Twitter traffic, a carefully built and validated RL cache controller did **not**
  outperform strong simple rules such as "keep items in both tiers for an hour and evict with S3-FIFO". The rules were already close to the theoretical limit
  on hit ratio; the only room left is in the stale-read trade-off, and the agent could not find it.
* **Why it matters**: this is a reproducible, well-tested negative result, with the tests specified in advance so it cannot be accused of cherry-picking. It supports the
  view (from the cache literature) that simple eviction rules are very hard to beat.
* **Possible reasons** (not proven): the agent's 19 inputs carry little information about *when a key will next change*; the reward for one decision depends on
  many later events, so learning is noisy; the problem is only weakly "sequential" (the future-ignoring version works as well).

## 5. What you can and cannot claim

| You can claim | You cannot claim |
|---|---|
| A complete RL cache decision engine with delayed rewards, tested and reproducible | That it beats strong baselines |
| A fair, pre-registered evaluation on synthetic and two real Twitter clusters | That the result holds for other systems or other trace years |
| A cross-trace test and a workload-shift test | That staleness or latency numbers are measured (they are modelled) |
| A live dashboard showing how the model decides | That it is ready for a production Redis (the live Redis demo is not built) |

## 6. Limits to state openly

Synthetic data from one generator family; two real clusters from one company, sampled by key (1% and 2%); modelled staleness and latency; 5 or 10 seeds; no ARC /
W-TinyLFU / LeCaR baselines; the CartPole check failed for the full agent design; the real-data windows are 2.2-10 hours (the plan wanted 6 or more for each).

## 7. What could still be done (optional)

More real clusters and longer windows; richer inputs for the agent (that breaks the
"exactly 19 inputs" rule, so needs supervisor approval); the live Redis demo.
