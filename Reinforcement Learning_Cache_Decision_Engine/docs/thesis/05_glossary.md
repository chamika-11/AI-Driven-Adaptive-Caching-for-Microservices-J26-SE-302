# Glossary (plain words)

| term | meaning |
|---|---|
| **Cache** | A small, fast store of copies of data, so the slow database is asked less often |
| **Hit / miss** | Hit: the item was in the cache. Miss: it was not, so the database is asked |
| **Hit ratio (OHR)** | Share of reads that were hits (higher is better) |
| **Stale read** | A hit that returns an out-of-date copy because the real data changed after it was cached (lower is better) |
| **TTL** | "Time to live": how long an item is kept before it expires (here 5 s, 30 s, 2 min, 10 min or 1 hour) |
| **Eviction** | Throwing something out when the cache is full. Rules: LRU (least recently used), FIFO (oldest first), SIEVE and S3-FIFO (modern, simple, very strong) |
| **Placement** | Where an item is stored: local small cache (L1), shared Redis cache (L2), or both |
| **Priority** | How protected an item is from eviction (low / normal / high) |
| **Action** | One of the 45 combinations of TTL x priority x placement |
| **Reinforcement learning (RL)** | Learning by trial and error from rewards instead of from labelled examples |
| **DQN** | Deep Q-Network: a neural network that scores each action; the agent picks the best score. "Double" and "Dueling" are two standard improvements |
| **Reward** | The score the agent gets for a decision: hits, speed and so on, minus stale reads, database load and memory use |
| **Delayed reward** | The result of a decision is only known later, when the cached copy leaves the cache |
| **Gamma (discount)** | How much the agent cares about the future. Gamma = 0 means "only the immediate reward" (the "bandit" variant) |
| **Baseline** | A simple, non-learning rule used for comparison |
| **Bound (Belady)** | The best result any cache could get if it knew the future; an upper limit, not a usable policy |
| **Synthetic data** | Made-up traffic from a generator I wrote, with known properties |
| **Real trace** | Recorded requests from Twitter's production cache clusters (public, 2020) |
| **Key sampling** | Keeping every request of 1-2% of the keys so the trace is small enough to simulate; cache sizes are scaled to match |
| **Seed** | A starting number for the random choices; many seeds show whether a result is luck |
| **Train / validation / test** | Time-ordered slices of a trace: learn on the first, choose settings on the second, report on the last |
| **Pre-registration** | Writing the experiment and its pass mark down before running it |
| **Pareto dominance (INV-8)** | Better on both axes at once: more hits and fewer stale reads. The thesis's original headline claim; not achieved |
| **Utility U** | The project's single score per read: hits + 0.5 x speed score - 3 x stale cost. Used for selection, not as the headline |
| **Bootstrap CI** | A confidence interval made by resampling the seeds; if it excludes zero, the difference is credible |
| **Cross-trace test** | Train on one cluster, test on a different one |
| **Shift experiment** | Suddenly changing the traffic (new hot items, flash crowd, daily rhythm, 10x faster data changes) and watching recovery |
| **Prometheus / Grafana** | The tools behind the live dashboard: one collects numbers every second, the other draws them |
