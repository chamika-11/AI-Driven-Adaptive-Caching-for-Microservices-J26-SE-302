# Build the DQN cache controller correctly

**The single most important finding is that your critical-path dependency is not the neural network — it is one file.** The only public trace that simultaneously carries a per-request operation type (`get`/`set`/`delete`) and a client-set TTL column is the plain-text Twitter Twemcache trace at `github.com/twitter/cache-trace`, and the convenient `oracleGeneral` binary copies on the cacheMon S3 bucket **strip both of those columns down to four fields** ([twitter/cache-trace README](https://github.com/twitter/cache-trace); [cacheMon/cache_dataset README](https://github.com/cacheMon/cache_dataset)). Without the `op` and `TTL` columns, your volatility feature is constant, your TTL action head is unjustifiable, and two of your three action dimensions become decoration. So before you write a single line of RL code, you must prove you can download and parse one plain-text Twitter cluster shard. Beyond that, the research changes five more of your assumptions: a hand-written Python cache simulator measured **897,000 steps/second** versus **389,000** for libCacheSim's Python plugin API, so the "fast C library" is the slower option here; Stable-Baselines3's DQN contains **no Double DQN, no Dueling, no prioritised replay** ([SB3 DQN docs](https://stable-baselines3.readthedocs.io/en/master/modules/dqn.html)), so you must write custom PyTorch code regardless; vectorised environments measured **1.8× slower** than a single env, so parallelism and GPUs are wasted effort; Redis has **no native per-key eviction priority** at all ([Redis key eviction](https://redis.io/docs/latest/develop/reference/eviction/)), so that action dimension must be emulated and declared; and beating LRU proves nothing in 2026, because SIEVE beats ARC — itself far stronger than LRU — by a mean of only **1.5%** across 1,559 traces ([SIEVE, NSDI 2024](https://junchengyang.com/publication/nsdi24-SIEVE.pdf)). Your defensible novelty is therefore not a scalar hit-rate win over LRU. It is **Pareto dominance in (hit ratio, stale-read rate) space from the joint TTL-plus-placement decision**, which no classical eviction policy makes at all. This report gives you the plain-language theory, the seven corrections, an exact design specification you can paste into your thesis, a ten-phase build roadmap with runnable code, and the evaluation protocol that makes the result survive a viva.

---

## What you are actually building, in plain language

You are building a small decision-making program that sits beside a cache and answers one question over and over: *when this piece of data is about to be stored, how long should it live, how protected should it be from being thrown out, and where should it live?* Nothing more. It does not store data, it does not serve requests, and it does not replace Redis. It is an advisor whose advice is applied by the cache layer.

The advisor learns by trial and error against a replay of a real workload. You take a recorded log of millions of real cache requests from Twitter's production memcached fleet, and you write a small Python program — a **simulator** — that pretends to be a two-level cache and walks through that log request by request. For every request the simulator checks whether the key is already stored and not yet expired. If it is, that is a hit, and the request is cheap. If it is not, that is a miss, the request must go to the database, and the simulator asks your advisor what to do with the freshly fetched value: which of five TTL lengths, which of three protection levels, and which of three places (the in-process sidecar cache, the shared Redis, or both). The advisor picks one of the **45 possible combinations**, the simulator applies it, and later — when that cached entry is hit, expires, is evicted, or is invalidated by a write — the simulator scores how good that decision turned out to be. That score is the **reward**. The advisor is a small neural network that gradually adjusts its weights so that it assigns higher internal scores to the combinations that earned more reward in similar situations.

The reason this needs reinforcement learning rather than ordinary supervised learning is that nobody can tell you the right answer in advance. There is no labelled dataset of correct TTLs. The only feedback available is delayed and indirect: you find out that a 600-second TTL was too long when somebody reads a stale value four minutes later, and you find out that a 5-second TTL was too short when the same key is fetched from the database eleven times in a minute. Reinforcement learning is exactly the family of methods designed for learning from delayed, evaluative feedback instead of labelled examples.

The reason the reward cannot simply be "hit rate" is that hit rate is trivially cheatable. An advisor paid only for hits will set every TTL to its maximum, because stale data still counts as a hit. So the reward must also charge for staleness, for database load, and for memory held. Getting that trade-off right, and then *measuring* it honestly as a frontier rather than a single number, is the actual intellectual content of your component.

Finally, you build a small Docker Compose stack — a FastAPI service, Postgres, Redis, your advisor, Prometheus and Grafana — so that the policy learned in simulation can be shown running against a real Redis with real latencies. That demo is not where the research result comes from; it is where the credibility comes from.

---

## A beginner's primer: the eleven ideas you need, each in cache terms

Read this section once, slowly. Every term is defined before it is used technically anywhere else in this report.

**Agent, environment, and the loop.** The *agent* is your decision-maker (the neural network plus the code that picks actions). The *environment* is everything else — the cache, the trace, the database. They take turns: the environment shows the agent a situation, the agent picks an action, the environment applies it and reports back a number and a new situation. One pass round that loop is a *step*. In your project, one step is one cache miss that needs a placement decision.

**State (or observation).** The state is the numeric summary of "what the situation looks like right now", handed to the agent as a fixed-length vector of floats. It is *not* the whole cache; it is the features you choose to expose. For you it will be 19 numbers: ten describing the key being decided (how long since it was last read, how often it has been read recently, how big it is, how often it gets overwritten, what TTL the predictor suggests) and nine describing the cache as a whole (how full it is, the recent hit ratio, the request rate and its variability, the invalidation rate, the backend load). The crucial discipline is that **everything in the state must be computable at decision time from the past only** — if you accidentally include something derived from the future, your results are a mirage. More on that in correction six.

**Action.** The action is the agent's output: a single choice from a fixed menu. Your menu has 45 entries because it is every combination of 5 TTL buckets × 3 eviction priorities × 3 placement tiers. Flattening three decisions into one menu is called a *flat joint action space*, and correction five explains why it is the right choice rather than three independent decision-makers.

**Reward.** The reward is a single number the environment hands back saying how good that action turned out to be. It is not an error signal and it is not a label; it is a score. Crucially, the agent will optimise *exactly what you pay it for*, including the parts you did not intend. The published cautionary case is Cold-RL, whose reward was **+1 when a retained object was hit again before TTL expiry, with no penalty for evicting something later reused** — an all-positive, hit-only reward that biases the policy toward keeping everything ([Cold-RL, arXiv:2508.12485](https://arxiv.org/html/2508.12485v1)).

**Policy.** The policy is the rule mapping states to actions. Early in training it is nearly random; at the end it is "look at these 19 numbers, compute 45 scores, pick the highest". In caching terms, LRU is also a policy — just a hand-written one with no learning.

**Q-value and the Bellman equation.** The *Q-value* `Q(s, a)` is the agent's estimate of the total future reward it will collect if it takes action `a` in state `s` and then keeps behaving well afterwards. "Total future reward" is what makes this more than a one-shot prediction: caching a big object with a long TTL might earn hits now and cause evictions of other keys later, and the Q-value is supposed to account for both. The *Bellman equation* is the self-consistency condition that makes Q-values learnable:

```
Q(s, a)  =  r  +  γ · max over a' of Q(s', a')
```

In words: the value of doing `a` now equals the reward you actually got, plus the discounted value of the best thing available from wherever you ended up. You never need to know the true Q-values; you just keep nudging your estimates so the left side matches the right side. The gap between the two sides is the *TD error* (temporal-difference error), and squashing it is the entire training objective.

**Discount factor γ.** Gamma, between 0 and 1, says how much you care about later reward versus immediate reward. The *effective horizon* is roughly `1/(1−γ)` steps: γ=0.9 looks about 10 decisions ahead, γ=0.95 about 20, γ=0.99 about 100. Published caching RL work uses **γ = 0.9** ([Zhong et al.](https://arxiv.org/pdf/1712.08132); [AWFDRL](https://acris.aalto.fi/ws/portalfiles/portal/53663390/Wang_Attention_weighed_federated_deep_reinforcement.pdf)), while general DQN practice is **γ = 0.99** ([SB3 DQN source](https://stable-baselines3.readthedocs.io/en/v2.7.1/_modules/stable_baselines3/dqn/dqn.html)). Use **γ = 0.95** and ablate both, for the reason given in the credit-assignment subsection below — and note the single most likely conceptual error in your viva: a long TTL's payoff is *inside one decision's outcome*, not spread across many decision steps, so a bigger γ is not the fix for TTL delay.

**Q-learning, tabular.** The simplest implementation keeps a literal spreadsheet with one row per state and one column per action, and updates cells using the Bellman equation. This works only when states are few and discrete. With 19 continuous features it is hopeless — the table would be astronomically large and almost every cell would never be visited. That failure is called the *curse of dimensionality*, and demonstrating it is precisely why your Q-learning baseline is worth building.

**DQN = Deep Q-Network.** Replace the spreadsheet with a small neural network that takes the 19-number state in and emits 45 Q-values out. It generalises: a key it has never seen but whose features resemble ones it has gets sensible scores. Three mechanisms make this stable, and all three are easy to explain and easy to get wrong.

*Experience replay* stores each `(state, action, reward, next_state)` tuple in a big ring buffer and trains on random batches drawn from it, rather than on the most recent experience. Consecutive cache requests are highly correlated — the same hot keys over and over — and training on correlated data makes the network chase its own tail. Random sampling breaks the correlation and lets each experience be reused many times. Your buffer holds 200,000 transitions, which at 19 features costs roughly **101 MB measured for a million transitions** as a numpy ring buffer, versus about **0.47 GB** for the naive deque-of-namedtuples design the PyTorch tutorial uses.

*Target network* is a frozen copy of the Q-network used only to compute the right-hand side of the Bellman equation. Without it you are chasing a target you move every time you take a step — the network can reduce its loss by shifting the target rather than improving its estimate, and Q-values drift or explode.

*Epsilon-greedy exploration* means: with probability ε pick a random action, otherwise pick the highest-Q action. Without it the agent never discovers that a 30-second TTL beats the 120-second one it happened to try first. ε starts at 1.0 (pure exploration) and decays — but never to zero, because the workload keeps changing. RLCache measured this trade-off directly: a **25% exploration floor adapted faster to workload shifts while a 10% floor converged more steadily** ([RLCache, arXiv:1909.13839](https://arxiv.org/pdf/1909.13839)). Hold ε at 0.1.

**Double DQN and Dueling.** *Double DQN* fixes a systematic bias: `max over a'` of 45 noisy estimates is biased upward, because the max picks whichever estimate happens to be most over-optimistic. The fix is one line — let the online network choose which action is best, but let the target network say how good it is. Your environment is unusually prone to this bias (dense rewards every step, 45 actions, and many distinct keys mapping to similar feature vectors), so treat Double DQN as the default, not an extension. *Dueling* splits the network's final layer into one number for "how good is this state at all" and 45 numbers for "how much better is each action than average", then recombines them. It helps because in most states most of the 45 actions are nearly equivalent — eviction priority barely matters when the cache is 20% full — so learning the state's value once is far more efficient than learning it 45 times. Cold-RL uses Dueling for exactly this reason ([Cold-RL](https://arxiv.org/html/2508.12485v1)).

**On-policy versus off-policy, and offline RL.** *On-policy* methods can only learn from data generated by the policy they are currently improving; *off-policy* methods can learn from anybody's data. Q-learning and DQN are off-policy, which is what makes experience replay legal in the first place: the tuples in your buffer were generated by older, worse versions of your policy, and that is fine. *Offline RL* (also called batch RL) pushes this further — you learn purely from a fixed, previously logged dataset and never interact with the live system during training. This matters enormously for you, and correction seven plus the online-adaptation section explain why offline RL, not live online learning, should be your headline.

**Semi-MDP and delayed credit.** An ordinary MDP assumes every step takes the same amount of time. Yours does not: a decision with a 5-second TTL resolves in seconds, one with a 3600-second TTL resolves an hour later. A process with variable-duration transitions is a *semi-Markov decision process*, and saying so in your thesis is a cheap, real sign of rigour. The practical mechanism is RLCache's **expiry queue**: when the agent decides, you store a *pending* transition holding the state snapshot and the action, plus counters for hits, bytes-seconds held, backend fetches and stale reads. Hits update the counters without closing it. The transition is closed — reward computed, tuple pushed to the replay buffer — only at the first terminal event (eviction, invalidation, expiry) or a hard cap. RLCache detects expiry with a **min-heap polled every second** and computes the reward at that moment ([RLCache](https://arxiv.org/pdf/1909.13839)).

---

## Seven things to fix in your proposal before you start

These are the places where the research contradicts the proposal as written. Each one is cheap to fix now and expensive to discover in March.

### One: the dataset you probably planned to download is the wrong one

The cacheMon S3 bucket is the convenient, indexed, no-registration source, and its Twitter folder contains exactly **54 objects named `clusterN.oracleGeneral.sample10.zst`** — verified live on 2026-10-08 ([live S3 listing](https://s3.amazonaws.com/cache-datasets/index.html)). The `oracleGeneral` format is a binary struct of **four fields only**: `timestamp`, `obj_id`, `obj_size`, `next_access_vtime` ([cacheMon README](https://github.com/cacheMon/cache_dataset)). There is no operation column and no TTL column. The verified listing of `cache_dataset_txt/` contains folders for wiki, msr, systor, tencentPhoto, alibabaBlock, tencentBlock, metaKV, metaCDN, metaStorage and google — **and no `2020_twitter/` folder at all**, only a single 216 GiB `2020_twr_cdn.zst` which is a CDN trace, not the Twemcache key-value trace.

So the plain-text Twitter trace with `timestamp, key, key_size, value_size, client_id, operation, TTL` must come from the original repository's mirrors: **CMU PDL FTP** at `ftp.pdl.cmu.edu` under `/pub/datasets/twemcacheWorkload/open_source`, or **SNIA IOTTA** trace type 17, whose cluster-12 copy is pre-split into 87 parts of **~925–962 MB and ~31 million records each** ([SNIA IOTTA key-value/29954](https://iotta.snia.org/traces/key-value/29954)). The README's Storj mirror is dead by the README's own admission; the Baidu Pan mirror's 2026 status is unverified. The research sandbox could not reach the FTP server (proxy policy denial, not a server fault) and `git clone` of the repo timed out at two minutes, so **the exact filenames are unverified and you must list the directory yourself.**

Do this on day one, before anything else. If neither mirror works from your connection, your entire action space has to be re-scoped, and you need to know that in week one rather than week eight. The `oracleGeneral` files still have a job — `next_access_vtime` is exactly the ground truth needed for a Belady optimal bound — but that is a *bound*, computed with future information, never an input feature.

### Two: vectorised environments, numba, Cython and a GPU are all wasted effort

Measured on a single core: the raw two-tier cache step body with lazy TTL and reward runs at **897,053 steps/second**; a pure-Python `OrderedDict` LRU runs at **3,048,237 requests/second**; the same environment wrapped by `gym.make()` runs at **56,843 steps/second**; and a numpy MLP forward pass of shape 12→128→128→24 takes **13.6–15.4 µs**, i.e. about **73,274 forwards/second**. The neural network is the bottleneck, by roughly 12× over the cache logic. Optimising the cache simulator is optimising the free part.

More surprisingly, `SyncVectorEnv` with 8 copies of the environment measured **32,026 steps/second against 56,843 for one env — a 1.8× slowdown**. `SyncVectorEnv` steps all eight environments inside one Python process, so it adds coordination overhead and buys no parallelism. Off-policy DQN also gains little from parallel data collection, which is why SB3's own guidance steers multiprocessing work for discrete actions toward PPO or A2C rather than DQN ([SB3 RL Tips](https://stable-baselines3.readthedocs.io/en/master/guide/rl_tips.html)). And a 20,500-parameter network (about 82 KB in float32) is far too small to amortise GPU kernel launches; `device = torch.device("cpu")` is both faster and removes a whole class of nondeterminism. Set `torch.set_num_threads(1)` as well — thread contention on a 128-unit MLP costs more than it saves.

The parallelism that *does* pay is running seeds as separate OS processes: `for s in 0 1 2 3 4; do python train.py --seed $s & done`. No shared state, linear speedup.

### Three: libCacheSim's plugin API is slower than your own Python and its documented hooks do not match the shipped version

`libcachesim` 0.3.5 (released 2026-08-27, Python ≥3.10) exposes a `PluginCache` class with six hooks that lets you write eviction logic in Python with no C++ compilation ([libcachesim on PyPI](https://pypi.org/project/libcachesim/)). It sounds perfect for dropping a DQN into a C-speed simulator. Measured on the same 200k-request Zipf trace: native C `LRU.get()` called per request from Python ran at **997,483 req/s**, `PluginCache` with Python hooks at **389,119 req/s**, and the hand-written two-tier Python environment at **897,053 steps/s**. The plugin path is **2.3× slower than hand-written Python**, while adding an opaque C layer you must defend in a viva and constraining your action to whatever fits through a `Request` object.

Worse, the documented hook signatures did not match the shipped 0.3.5 behaviour. The eviction hook must both **mutate your own Python structure and return the victim's object id**, or libCacheSim raises `RuntimeError: pypluginCache: object N to be evicted not found in cache`. That was discovered by hitting the error, not by reading the docs. The library's claimed "over 20M requests/sec" is a C-library figure with no stated hardware and is irrelevant to a Python RL loop ([libCacheSim README](https://github.com/1a1a11a/libCacheSim)).

Install libCacheSim anyway. Its real value is its **25-plus reference algorithms including ARC, 2Q, LFU, LFU-DA, LRU-K, LIRS, CLOCK-PRO, LeCaR, Cacheus, LHD, W-TinyLFU, Hyperbolic, GDSF, S3-FIFO, S4-FIFO, SIEVE, and the oracle policies Belady and BeladySize** ([libCacheSim README](https://github.com/1a1a11a/libCacheSim)). That is your entire strong-baseline suite for free, and a DQN-versus-SIEVE-versus-Belady comparison is worth far more than any speed gain.

### Four: Stable-Baselines3 cannot give you the DQN you need

SB3's own documentation states that its DQN implements "Vanilla Deep Q-Learning" and explicitly **"does not include Double DQN, Dueling DQN, or Prioritized Experience Replay"** ([SB3 DQN docs](https://stable-baselines3.readthedocs.io/en/master/modules/dqn.html)). `sb3-contrib` 2.9.0 ships exactly seven algorithms — ARS, CrossQ, Maskable PPO, Recurrent PPO, QR-DQN, TQC, TRPO — and none of them is Double or Dueling DQN or PER ([sb3-contrib docs](https://sb3-contrib.readthedocs.io/en/master/)).

This resolves the usual tension between "use a library so it works" and "write it yourself so you can defend it". Since Double DQN is the single highest-value correction for your environment, and since you cannot get it from SB3 or sb3-contrib, you will be writing custom code either way — and writing the whole loop (about 150 lines) is cheaper than surgically patching SB3's internals. Install SB3 2.9.0 regardless, as a correctness oracle: its dependency pins are `gymnasium>=0.29.1,<2.0` and `torch>=2.8,<3.0`, so it is compatible with Gymnasium 1.4.0 and torch 2.14.1. Then follow the reconciliation of Andy Jones's "start from a reference implementation" advice ([Debugging RL](https://andyljones.com/posts/rl-debugging.html)): run SB3's DQN on `CartPole-v1` and on your cache environment first, record the curves, then require your hand-written agent to match SB3 on CartPole before you trust it on the cache. That single check catches almost every classic bug and is a strong answer to "how do you know your implementation is correct?"

### Five: your state is too thin, hit rate and miss rate are redundant, and the factored action design is a documented failure

Three separate problems with the proposal's inputs and outputs.

First, **hit rate and miss rate sum to one** over the same window. Including both adds exactly zero information and one wasted input dimension. Include hit ratio only.

Second, the proposed feature set has no per-key recency or frequency — the very signals every successful cache policy uses — and no **cache utilisation**. Utilisation is the one global feature RLCache found necessary, and specifically for the TTL agent: its TTL-agent state was object features "plus one global feature: cache utility = cached entries / capacity" ([RLCache](https://arxiv.org/pdf/1909.13839)). Since TTL is one of your three action heads, omitting the feature that prior work found essential for exactly that head is the most concrete fixable weakness in the proposal.

Third, "cache-key information" as a raw key identifier is a trap. RLCache mapped keys to integers through a dictionary "similar to NLP vocabularies" — which cannot generalise to a key it has never seen, and makes state size scale with key cardinality. Encode hotness, not identity.

Now the action side, where the literature gives you a gift. RLCache built both a joint multi-task agent and a factored multi-agent design with a meta-controller. The multi-agent design **failed**: "Agents took contradictory actions, such as TTL extending an object that eviction then removed, and none converged within the sample budget" ([RLCache](https://arxiv.org/pdf/1909.13839)). Meanwhile its **multi-task (joint) agent beat all baselines on hit rate across workloads** and produced TTL estimates near optimal and better than the dedicated single-task TTL agent. This is the strongest literature-grounded argument available for your flat 45-action design, and you should lead with it: a single joint action space is structurally immune to the contradictory-action failure mode.

But the same paper refutes another part of the framing. RLCache's formulation was **continuing, with no terminal state**, and the authors explicitly tried an episodic variant with a terminal state every 10,000 operations and found it **"adapted poorly to workload changes"** ([RLCache](https://arxiv.org/pdf/1909.13839)). So do not frame your training as episodes. Use a continuing formulation with fixed 10,000-request windows for *reporting only*, and never pass `done=True` from a window boundary into the Bellman target.

On action-space size, the combinatorial worry does not bind. BDQ's authors found flat Dueling Double DQN infeasible at about **6×10⁴ actions**; branching output grows as `n × N` while flat grows as `∏ n_d` ([BDQ, arXiv:1711.08946](https://arxiv.org/abs/1711.08946)). At 45 actions you are three orders of magnitude inside the comfortable range. Mention BDQ as your stated scaling path if you ever widen a dimension — that pre-empts the obvious examiner question "why not branching?" — but do not implement it.

### Six: your reward will be hacked in at least three ways, and the computation of your features leaks the future

**Reward hack one: maximise TTL.** If the reward rewards hits and penalises latency with no staleness term that scales with *actual* staleness, the optimal policy is always the longest TTL bucket, because stale data still counts as a hit. A flat −1 per stale read does not fix this, because one extra hit at +1 buys it back. The fix is a cost proportional to observed staleness age:

```
staleness_cost = min(1, age_at_read_after_invalidation / ttl_chosen)
```

This binds, for three reasons: doubling the TTL roughly doubles expected stale-serve exposure, so there is a real gradient against TTL-max; it is exactly zero when no stale read occurs, so correct long TTLs on immutable keys are not punished; and it couples to the per-key volatility feature, so the agent can learn "long TTL only for low-volatility keys" instead of a global constant. Set `w_stale = 3.0` against `w_hit = 1.0` — the constraint `w_stale > w_hit` is what makes correctness lexicographically dominant over performance.

**Reward hack two: cache everything, place everything in "both".** RLCache's defence was to **multiply the whole reward by cache utility** ([RLCache](https://arxiv.org/pdf/1909.13839)), which is stronger than an additive memory penalty because it cannot be out-earned by piling up hits. Note honestly that multiplying by utility rewards hits *more* when the cache is fuller, which reads backwards for a memory-efficiency objective; use a **utilisation gate** `u = 1 − max(0, utilisation − 0.9)/0.1` that collapses reward toward zero only as the cache approaches full, and state the deviation explicitly in your thesis as an examinable judgement call.

**Reward hack three — and this one is genuinely subtle.** If you implement XFetch probabilistic early recomputation as your cache-stampede guard, its trigger probability is `exp(-(expiry - now) / (delta · beta))`, where `delta` is the measured recomputation time of the value and `beta` controls how early refresh starts, with 1.0 the suggested default ([OneUptime cache stampede prevention](https://oneuptime.com/blog/post/2026-01-30-cache-stampede-prevention/markdown); originating paper [Vattani et al., PVLDB 8](https://www.vldb.org/pvldb/vol8/p886-vattani.pdf)). Now consider an agent that picks a 10-second TTL on a key whose `delta` is 0.5 seconds. The refresh probability becomes non-negligible with one or two seconds remaining, so a hot key is refreshed on almost every read in that window. **Backend load then scales with request rate rather than with TTL, and the misses the agent should have been charged for have been converted into invisible background database work.** The agent has learned to inflate hit rate by hiding its misses. The only defence is to measure backend load **from the database side** — Postgres query counts, connection occupancy — and put it in the reward. Define it relative to the no-cache baseline for the same window, not in absolute terms, or the term goes constant once the cache works well and contributes no gradient at all.

**Then the leakage problem.** The natural way to compute your volatility and predicted-TTL features is to scan the whole trace and compute per-key write statistics. That leaks future information into a feature the agent sees at decision time, and it is the single most likely place an examiner finds a real methodological flaw. Use the **frozen-split protocol**: fit all predictor statistics on the first 30% of the trace, freeze them, train the agent on 30–80%, and evaluate once on the final 20%. Normalisation statistics (feature means and standard deviations) come from the training portion only and are frozen at evaluation, so the baseline comparison is apples-to-apples. The oracle TTL and Belady do use future information — label them **bounds**, never baselines.

### Seven: beating LRU and LFU is not a result, and your headline claim must be narrowed

By 2026 standards, the comparison set of tabular Q-learning, LRU and LFU is a weak-baseline design and will be attacked on exactly that ground. The numbers make the point. S3-FIFO's large-cache miss-ratio reduction is **over 32% on its best 10% of traces and 14% on average**, measured across 6,594 traces, with a prototype **over 6× faster than optimised LRU at 16 threads** ([S3-FIFO, SOSP 2023](https://www.pdl.cmu.edu/PDL-FTP/Storage/FIFOqueues-SOSP23.pdf)). SIEVE — one FIFO queue, one hand pointer, one bit per object — reduces miss ratio versus ARC by **up to 63.2% with a mean of 1.5%**, achieves the lowest miss ratio on **over 45% of 1,559 traces**, and runs at about **2× optimised LRU's throughput at 16 threads** ([SIEVE, NSDI 2024](https://junchengyang.com/publication/nsdi24-SIEVE.pdf)). That 1.5% mean is the headline: the entire remaining headroom between a strong classical policy and a very good new policy is small, while the headroom above LRU is large and capturable by twenty-year-old algorithms. Hasslinger et al. state flatly that machine-learning results are often reported against weak baselines and that "simple score-based strategies are experienced to achieve fully competitive caching performance" when given the same information ([Hasslinger et al., arXiv:2308.02875](https://arxiv.org/pdf/2308.02875)).

Meanwhile the field already treats complexity as a cost: S3-FIFO's authors judge that **"LRB is roughly as efficient as S3-FIFO but much more complex"** — equal performance at higher complexity counted as a loss. Your burden of proof is not "beat LRU"; it is "beat a thirty-line FIFO variant with no per-object metadata, no training and no inference cost".

The honest response is to narrow the claim to where the novelty actually lives. **S3-FIFO and SIEVE make no TTL decision and no placement decision at all.** Nobody has published a joint TTL-plus-placement RL controller for a sidecar/Redis pair; the research found no peer-reviewed RL-for-Redis-TTL paper from 2023–2026 matching this framing. So claim this:

> The joint TTL and placement decision, which classical eviction policies do not make, yields a better hit-rate / stale-read-rate Pareto frontier than any fixed-TTL configuration at equal total capacity and equal eviction policy.

That claim is defensible, genuinely unaddressed by the strongest prior work, and testable. Be prepared — and plan — to report that **eviction priority is where the DQN loses** to SIEVE and S3-FIFO, with the gain concentrated in TTL and placement. A dissertation that reports exactly where its method wins and loses is a good dissertation; one that claims to beat everything everywhere is not.

Finally, do this arithmetic **in week one**, because it is the most likely place the whole contribution falls over:

```
Δ(mean latency) = Δ(miss ratio) × (origin latency − cache latency) − inference latency per request
```

With a 20 ms origin latency and a one-percentage-point hit-rate gain, the saving is **200 µs per request** — which a 300 µs inference cost erases entirely. LRB's honest version of this is that its **P90 latency fell from 110 ms to 72 ms while P99 stayed at 295 ms because origin latency dominated** ([LRB, NSDI 2020](https://www.cs.princeton.edu/~wlloyd/papers/lrb-nsdi20.pdf)). Your escape route is already in the design: the measured numpy forward pass is **13.6–15.4 µs**, roughly 5% of a networked Redis round trip, and the decision is needed only on a miss or a fill, never on the hot hit path. Do the calculation, publish it, and architect so that it comes out in your favour.

---

## The system design specification

This section is written so you can lift it into your thesis's design chapter. Every row is a decision, not an option.

### Decision cadence

Decisions are made **per key, event-driven, on the decision point** — a cache miss that will populate the key, or a write that will repopulate it. Not per request (the agent would be invoked on hits where there is nothing to decide, inflating step counts and diluting the replay buffer with no-op transitions) and not per time window (one global action per window cannot express per-key TTL, so it is incompatible with the action space). This matches RLCache's event-driven design, where caching decisions fire when an object is considered for caching and eviction fires only when the cache is full ([RLCache](https://arxiv.org/pdf/1909.13839)), and it matches Zhong et al., who nominally treat each request as a decision epoch but **act only on misses** ([Zhong et al., arXiv:1712.08132](https://arxiv.org/pdf/1712.08132)). It also bounds inference cost to the miss rate rather than the request rate, which is what makes the latency budget work.

For the live Redis demo in Phase 8 the cadence changes, deliberately, to **per key-group every 30 seconds** — see the deployment section, where key-grouping reduces inference volume from thousands per second to about 2.4 per second.

The formulation is **continuing, never episodic**. In code: `terminated` is always `False` for a trace replay; window ends are reported as `truncated = True`. Getting this backwards is the single most common correctness bug in trace-driven RL environments, because passing a window boundary as `terminated` zeroes the bootstrap target and teaches the agent that the cache becomes worthless at window end.

### State vector: 19 dimensions, exactly

Ten per-key features observed at the decision point, eight cache-wide features over a sliding window, and one predictor flag. Keep the blocks separate in code and in your write-up.

| # | Feature | Form and normalisation | Why it is there |
|---|---|---|---|
| 1 | Log recency: seconds since last access | `log1p(Δt₁)/log1p(Δt_max)`, clipped to [0,1] | LRB's delta₁; LRB regresses on **log(time-to-next-request)**, confirming the time axis is logarithmic ([LRB](https://www.cs.princeton.edu/~wlloyd/papers/lrb-nsdi20.pdf)) |
| 2 | Log recency gap 2 | same; use 1.0 as the never-seen sentinel | LRB sets deltas beyond an object's request count to ∞ |
| 3 | Access count, last 10 requests | ÷10 | Zhong et al.'s short-term F_s |
| 4 | Access count, last 100 | ÷100 | Zhong et al.'s F_m |
| 5 | Access count, last 1000 | ÷1000 | Zhong et al.'s F_l — the multi-timescale idiom is the most reused state pattern in the literature |
| 6 | Exponentially decayed counter, ~60 s half-life | ÷ running max | LRB's 10 EDCs, reduced to one |
| 7 | Object size | `log1p(bytes)/log1p(max)` | Cold-RL size; LRB size |
| 8 | Backend fetch latency for this key | `log1p(ms)/log1p(max)` | Cold-RL's "last origin RTT"; RLCache's retrieval time. Free if you store XFetch's `delta` with the value |
| 9 | Predicted TTL from the predictor | `log1p(ttl_pred)/log1p(ttl_max)` | Your teammate's component; log-scaled because the TTL buckets are geometric |
| 10 | Per-key write/invalidation rate ("volatility") | writes per minute ÷ max, clipped | RLCache's invalidation events, made per-key |
| 11 | Cache utilisation = used bytes / capacity | already [0,1] | **RLCache's "cache utility" — the one global feature it used, and specifically for TTL** |
| 12 | Hit ratio over the last 1000 requests | already [0,1] — **hit ratio only, never also miss ratio** | Zhong et al.'s CHR |
| 13 | Request rate | `log1p(req/s)/log1p(max)` | Arrival rate is the context feature in [Demystifying RL](https://arxiv.org/pdf/2201.05560) |
| 14 | Short-timescale rate variability (CoV over 10 s) | clipped [0,1] | Their "variability at two timescales" |
| 15 | Long-timescale rate variability (CoV over 300 s) | clipped [0,1] | same |
| 16 | Key-space skew: share of last 1000 requests hitting the top 10 keys | already [0,1] | Distinguishes CACHEUS's *churn* from *LFU-friendly* workloads ([CACHEUS, FAST 2021](https://www.usenix.org/system/files/fast21-rodriguez.pdf)) |
| 17 | Global invalidation rate | ÷ max, log-scaled | Context for the staleness term |
| 18 | Normalised backend load: in-flight fetches / max concurrency | already [0,1] | Without it the backend-load reward term is not learnable |
| 19 | Hot-key flag from the predictor | {0,1} | Named in your proposal; keeps the proposal's contract honoured |

**Do not feed key identity.** Hotness is already encoded continuously by features 3–6 and 16, and feature 19 gives the predictor's explicit flag. This keeps state size independent of key cardinality and generalises to unseen keys — precisely the failure of RLCache's dictionary encoding.

**Normalisation mechanics.** Use a running z-score clipped to [−5, 5] for the features whose scale you cannot bound in advance (request rate, latency, write rate), and fixed min-max for the bounded ones (utilisation, hit ratio, window counts). Maintain running mean and variance with Welford's algorithm over a decaying window (EMA α ≈ 1e-4) so the normaliser itself tracks workload drift. **Freeze normaliser statistics at evaluation.** Be aware and say so: no paper found specifies a normalisation scheme for RL cache state — RLCache, Zhong et al., Cold-RL and AWFDRL all omit it — so this is your own engineering contribution, defensible but not a replication.

### Action space: flat Discrete(45)

Five TTL buckets × three eviction priorities × three placement tiers, flattened. TTL buckets are **{5 s, 30 s, 120 s, 600 s, 3600 s}** — geometrically spaced, ratios roughly 6, 4, 5, 6. Three justifications you can state: cache value is approximately logarithmic in TTL, so the marginal gain from 3500→3600 s is negligible while 5→30 s is large; LRB's regression target is log(time-to-next-request), confirming the logarithmic time axis; and linear spacing would waste four of five buckets on differences the workload cannot distinguish. For the live Redis demo in Phase 8, drop the 3600 s bucket and use the first four, so the credit window stays at twenty minutes rather than two hours.

Eviction priority is **three levels — low / normal / high protection** — implemented as a multiplier on the key's eviction score. Three, not five, because CACHEUS's evidence is that more overlapping options *hurt*: "adding experts hurts because overlapping experts distort learning" ([CACHEUS](https://www.usenix.org/system/files/fast21-rodriguez.pdf)). Two adjacent levels out of five would be behaviourally indistinguishable and would inject pure label noise into the Q-function.

Placement is **three tiers — local sidecar, Redis, both** — as proposed. This is the one dimension where all three options are genuinely behaviourally distinct: latency versus capacity versus duplication cost.

```python
# Flat index: a = p*(|T|*|E|) + t*|E| + e,  |T|=5, |E|=3, |P|=3  ->  45 actions
def encode_action(p: int, t: int, e: int) -> int:
    return p * 15 + t * 3 + e

def decode_action(a: int) -> tuple[int, int, int]:
    return a // 15, (a // 3) % 5, a % 3          # (placement, ttl_idx, priority)

# Round-trip test -- run this once; stride-order bugs here are silent and fatal.
assert all(decode_action(encode_action(p, t, e)) == (p, t, e)
           for p in range(3) for t in range(5) for e in range(3))
```

Add an explicit "do not cache" option only if you want admission control in the same head. The recommendation is to **leave admission out and state it as a scoped limitation**, because adding it widens the TTL head to six buckets (54 actions) for a decision your proposal does not claim.

### Reward function

Computed at the moment the decision's outcome resolves, per resolved key-decision:

```
r = u · [  w_hit     · hit                                  # hit ∈ {0,1}
         + w_lat     · exp(-L / L0)                         # L = served latency (ms)
         - w_stale   · min(1, stale_age / ttl_chosen)
         - w_backend · (F / F_ref)                          # F_ref = no-cache baseline
         - w_mem     · (bytes_held · seconds_held) / (capacity · T_window) ]
    - w_stampede · max(0, concurrent_fetches_same_key - 1) / 2.4
```

where `u = 1 − max(0, utilisation − 0.9)/0.1` is the utilisation gate in [0,1]. Starting weights:

| Weight | Value | Reason |
|---|---|---|
| `w_hit` | **1.0** | Anchor: one hit = one unit |
| `w_lat` | **0.5** | With `L0` = p50 backend latency, `exp(−L/L0)` ≈ 0.37 on a miss and ≈ 1.0 on a local hit. Bounded, monotone, saturating — the form is AWFDRL's `ψ·e^(−delay)` ([AWFDRL](https://acris.aalto.fi/ws/portalfiles/portal/53663390/Wang_Attention_weighed_federated_deep_reinforcement.pdf)) |
| `w_stale` | **3.0** | **Must exceed `w_hit`**, ideally 2–3×, so one stale read cannot be bought back with one extra hit |
| `w_backend` | **1.0** | Closes the XFetch loophole; measured at the database boundary |
| `w_mem` | **0.3** | Byte-seconds held, normalised by capacity × window |
| `w_stampede` | **2.0** | Denominator 2.4 is the expected stampede size under XFetch at λ=1 from [Vattani et al.](https://www.vldb.org/pvldb/vol8/p886-vattani.pdf), so reward 0 means "no worse than the optimal rate-oblivious baseline". Sits **outside** the utilisation gate, because stampede harm is real regardless of how full the cache is |

Clip the total reward to [−10, 10] after weighting. Andy Jones's guidance is to hand-scale rewards into roughly [−10, +10], with value targets ideally sitting within about [−3, +3] ([Debugging RL](https://andyljones.com/posts/rl-debugging.html)).

**Three honesty requirements.** First, **no cache-RL paper publishes numeric multi-objective reward weights** — AWFDRL gives only the constraint λ₁+λ₂=1 with no values, Zhong et al. leave their `w` unspecified. Every weight above is a recommendation from this research, and your thesis must say so. Second, do not describe these terms as "reward shaping". Ng, Harada and Russell's theorem concerns an added term of the form `F(s,a,s') = γΦ(s') − Φ(s)` that provably *cannot* change the optimal policy ([shaping notes](https://cs.brown.edu/courses/cs2951f/shaping.pdf); original [Ng, Harada & Russell 1999](https://andrewng.org/publications/policy-invariance-under-reward-transformations-theory-and-application-to-reward-shaping)). Your latency, staleness, memory and backend terms are *part of the true objective*: they are meant to change the optimum. Saying "my multi-objective terms are objective, not shaping; here is the one term that *is* shaping and here is why it is policy-invariant" is the single highest-value viva answer available in this area. Third, the headline result should not be a single weight setting but a **sweep of `w_stale ∈ {1, 2, 3, 5, 10}` reported as a Pareto frontier of hit ratio against stale-read rate** — showing the trade-off is stronger evidence than asserting a point on it.

### DQN configuration

Double DQN plus Dueling plus 3-step returns, with prioritised replay added only once the plain version learns. Rainbow's ablation names **prioritisation and multi-step learning** as the two components whose removal hurts most across games ([Rainbow, arXiv:1710.02298](https://arxiv.org/pdf/1710.02298)). Skip distributional RL (its main benefit is risk sensitivity, which you get more cheaply through a large `w_stale`) and skip Noisy Nets (they replace ε-greedy, but you *want* an explicit ε floor for workload adaptation).

| Parameter | Value | Source |
|---|---|---|
| Network | MLP 19 → 128 → 128 → dueling heads (V:1, A:45), ReLU | Between CleanRL's 120/84 and Cold-RL's 128/64 |
| Optimiser | AdamW, lr 2.5e-4, `amsgrad=True` (fall back to 1e-4 if unstable) | [CleanRL dqn.py](https://raw.githubusercontent.com/vwxyzjn/cleanrl/master/cleanrl/dqn.py) / [SB3](https://stable-baselines3.readthedocs.io/en/master/modules/dqn.html) |
| Loss | Huber (`smooth_l1_loss`) | [PyTorch DQN tutorial](https://docs.pytorch.org/tutorials/intermediate/reinforcement_q_learning.html) |
| Buffer | 200,000 transitions, numpy ring buffer | Between CleanRL's 10k and SB3's 1M; large buffers starve new workloads and small ones forget old, with **no size winning universally** ([Demystifying RL](https://arxiv.org/pdf/2201.05560)) |
| Batch size | 128 | CleanRL |
| γ | **0.95** (ablate 0.9 and 0.99) | Caching papers use 0.9, general DQN 0.99; see the horizon argument below |
| n-step | 3 | Rainbow |
| `learning_starts` | 10,000 | CleanRL |
| `train_freq` | every 4 decision steps, 1 gradient step | SB3 |
| Target update | soft Polyak, τ = 0.005, every step | PyTorch tutorial. With a 200k-step budget, SB3's hard copy every 10,000 steps gives only ~20 target refreshes |
| ε | 1.0 → 0.1 linearly over the first 30% of training, then **hold at 0.1** | [RLCache's exploration-floor finding](https://arxiv.org/pdf/1909.13839); raise to 0.25 if you need fast shift adaptation |
| `max_grad_norm` | 10 | SB3 / BDQ |
| PER (phase 2) | α = 0.6, β 0.4 → 1.0 | BDQ / Rainbow |
| Total steps | ≥ 300,000 **decision steps** (= misses, not requests) | See the sample-complexity warning below |

**Why γ = 0.95 and not 0.99.** Because the delayed-experience design already folds an entire TTL lifetime into a single transition's reward, you do not need a long γ-horizon to capture TTL payoff — the within-transition accumulation does that. γ then only has to span *cross-key* effects: this key's memory pressure causing other keys' evictions, a horizon of tens of decisions. `1/(1−0.95) = 20` steps is exactly that. State this argument rather than copying 0.99; it is a defensible answer to a question you will be asked.

**The sample-complexity warning.** Forty-five actions is comfortable for DQN's *representational* capacity but is a real *sample-complexity* cost. With ε-greedy exploration, each action needs enough visits per region of state space, so expect to need on the order of 10⁵–10⁶ decision steps. If your trace is shorter, the Q-values for rare actions will be essentially random and the learned policy will look like a degenerate constant policy over the few well-visited actions. Mitigate with the ε floor and, if necessary, by warm-starting from a behaviour-cloned static-TTL-plus-LRU policy.

**Note the published inconsistency you must not paper over.** RLCache reports ε decaying to 0.2 over 250,000 steps in its hyperparameter section and 0.1 over 50,000 steps in its caching experiment, with a 0.05 floor mentioned elsewhere ([RLCache](https://arxiv.org/pdf/1909.13839)). Cite the range, not a single figure.

### Credit assignment: the delayed-experience mechanism

For each `(key, decision)` emit a **pending transition** holding the state snapshot `s`, the joint action `a`, the decision timestamp, and accumulators for hits, bytes-seconds held, backend fetches and stale reads. Close it and push `(s, a, r, s')` into the replay buffer at the **first terminal event** — eviction, invalidation, expiry — or at a hard cap of **2 × the largest TTL bucket (7200 s)** so a transition can never be held indefinitely. Detect expiry with a min-heap polled every second, exactly as RLCache does. Keep RLCache's **monitoring queue** idea too: if the chosen TTL was shorter than the key's true lifetime, you must still observe what *would* have happened for the maximum TTL, or the agent never learns that a longer TTL was available.

Define `s'` as the global state at **resolution time**, not decision time plus one request. That makes the problem a semi-MDP with variable-duration transitions, which is the honest description; if you want to be rigorous about the duration, discount by elapsed time with `γ_effective = γ^(Δt/Δt_ref)`, `Δt_ref = 1 s`.
---

## The ten-phase build roadmap

Today is **8 October 2026**. Your WBS runs Research Planning, Literature Review, RL Design, Model Development, Experimental Setup, Evaluation and Analysis, and Documentation across August to October 2026, while the proposal's own Gantt extends implementation into 2027. Those two timelines disagree, and the honest reading is that the August–October band covers design and the first working prototype, with implementation hardening, full evaluation and write-up landing in 2027. The phase mapping below assumes that reading; if your supervisor insists on the October boundary, Phases 0–5 are the deliverable and Phases 6–9 slip, which is survivable because Phase 5 already produces a trained agent and a first comparison.

Time estimates are **inferences from this research, not sourced figures**, with one calibration point: RLCache's entire experimental programme ran on an **i7-7700HQ with 16 GB RAM, about 13 hours per experiment, three runs per configuration** ([RLCache](https://arxiv.org/pdf/1909.13839)). Your laptop is not the constraint; your debugging time is.

| Phase | What you build | WBS mapping | Estimate |
|---|---|---|---|
| 0 | Environment, trace download proof, latency arithmetic | Research Planning + Literature Review | 3–4 days |
| 1 | Trace parser, feature derivation, frozen split | Experimental Setup | 4–5 days |
| 2 | Gymnasium cache simulator passing `check_env` | RL Design + Model Development | 5–6 days |
| 3 | Baselines first: LRU, LFU, SIEVE, S3-FIFO, ARC, Belady, fixed-TTL ladder | Experimental Setup | 4–5 days |
| 4 | Tabular Q-learning baseline | Model Development | 2–3 days |
| 5 | Hand-written Double Dueling DQN, probe-validated | Model Development | 7–10 days |
| 6 | Reward tuning, weight sweep, prediction-quality ablation | Model Development | 5–7 days |
| 7 | Full evaluation: MRCs, Pareto frontier, statistics, ablations, shift experiments | Evaluation and Analysis | 10–14 days |
| 8 | Docker Compose Redis demo with telemetry | Experimental Setup (deferred) | 12–18 days |
| 9 | Write-up, figures from one results CSV | Documentation | 10–14 days |

### Phase 0 — Understand the problem, prove the dependency, do the arithmetic (3–4 days)

**Build.** A Python 3.12 virtual environment, a verified trace download, and one page of arithmetic.

```bash
python3.12 -m venv .venv && source .venv/bin/activate
pip install "gymnasium==1.4.0" "torch==2.14.1" "stable-baselines3==2.9.0" \
            "sb3-contrib==2.9.0" "libcachesim==0.3.5" \
            tensorboard pandas matplotlib numpy rliable
```

Versions were read from the live PyPI JSON API on 2026-10-08: `gymnasium` **1.4.0** (2026-10-05), `stable-baselines3` **2.9.0** (2026-06-15), `torch` **2.14.1** (2026-09-30), `libcachesim` **0.3.5** (2026-08-27), all requiring Python ≥3.10. **Do not install the `gym` package** — its last release was 0.26.2 on 2022-10-04 and it is abandoned; Gymnasium's own PyPI summary describes itself as "formerly Gym". Do not `pip install cleanrl` either: that package's last release was 1.2.0 on 2023-05-22, pinned to Python `>=3.7.1,<3.11`, which excludes Python 3.11 and later entirely. Read `cleanrl/dqn.py` from GitHub as a reference text instead, and check its `gymnasium` import before copying anything. `PyMimircache` is dead (final release 2018-10-11) and `libcachesim` by the same author is its successor. On Linux, `libcachesim` wheels require **glibc 2.34+**; on macOS, 15.0+ on ARM64. Older distributions need a source build.

**Then prove the data dependency.** This is the gate for the whole project:

```bash
# 1. Can you list the CMU PDL FTP directory at all?
curl -s --list-only "ftp://ftp.pdl.cmu.edu/pub/datasets/twemcacheWorkload/open_source/" | head -40

# 2. If yes, pull ONE write-heavy shard, resumable (shards are 1e9 lines each)
wget -c ftp://ftp.pdl.cmu.edu/pub/datasets/twemcacheWorkload/open_source/cluster12.0.zst

# 3. Prove the columns are there -- this is the actual success criterion
zstd -dc cluster12.0.zst | head -5
# Expect: timestamp,key,key_size,value_size,client_id,operation,TTL
# Expect nonzero TTL on 'set' rows and TTL=0 on 'get' rows.

# 4. Take a contiguous 2-hour window; NEVER decompress the whole shard
zstd -dc cluster12.0.zst | awk -F, '$1>=7200 && $1<14400' > cluster12_2h.csv
```

If the FTP fails, fall back to **SNIA IOTTA trace type 17**, whose parts are ~925–962 MB of ~31 million records each. SNIA requires browser cookies and is governed by the SNIA Trace Data Files Download License; the data itself is CC-BY 4.0 at both sources. If both fail, your fallback is the synthetic generator in Phase 1 plus `oracleGeneral` for Belady bounds, and your thesis must state that the TTL action was evaluated on synthetic workloads only — a real limitation, but a survivable one if you know about it in October rather than February.

**Also in Phase 0, do the latency arithmetic and the torch benchmark.** Both take minutes and both change your plan:

```python
import torch, time, torch.nn as nn
torch.set_num_threads(1)
net = nn.Sequential(nn.Linear(19,128), nn.ReLU(), nn.Linear(128,128), nn.ReLU(), nn.Linear(128,45))
opt = torch.optim.AdamW(net.parameters(), lr=3e-4)
x, y = torch.randn(128,19), torch.randn(128,45)
for _ in range(50): opt.zero_grad(); nn.functional.smooth_l1_loss(net(x), y).backward(); opt.step()
t = time.perf_counter()
for _ in range(1000): opt.zero_grad(); nn.functional.smooth_l1_loss(net(x), y).backward(); opt.step()
print(f"{(time.perf_counter()-t)/1000*1e6:.0f} us per gradient step")
```

This matters because **PyTorch could not be installed in the research sandbox** — the proxy rejected `download.pytorch.org` and the PyPI wheel install exceeded a nine-minute timeout. Every torch timing in this report is therefore an estimate anchored to a measured numpy proxy of **15.36 µs per single-observation forward pass**, not a measurement. The wall-clock projections below (roughly 1,500–6,000 training steps/second, so 200k steps in minutes rather than hours) depend on your own measurement.

**Deliverable.** A `requirements.txt` with pinned versions, a 2-hour trace slice on disk with verified `op` and `TTL` columns, your measured gradient-step time, and a one-page net-latency calculation.

**Success criterion.** You can print five rows of a real Twitter trace showing a nonzero TTL on a `set` line, and you can state in one sentence how many percentage points of hit rate your inference cost requires you to win.

### Phase 1 — Parse the trace and derive the features that are not in it (4–5 days)

**Build.** A streaming parser and a feature-derivation module. The crucial conceptual point: **none of your six proposed state features exist as columns in any trace.** Hit rate and miss rate are properties of the *simulator*, not the trace — they only exist once a cache with a capacity and your agent's own past actions are in the loop. That is why the environment must be a simulator and the trace is only its input.

The Twitter schema is `timestamp, anonymized key, key size (bytes), value size (bytes), client id, operation, TTL`, with timestamps in **seconds** (1-second resolution, so sub-second burst features are unrecoverable), `TTL` nonzero only on writes, and an operation vocabulary of eleven values: `get, gets, set, add, replace, cas, append, prepend, delete, incr, decr`. Keys are anonymised but **namespaces are preserved**, with delimiters that vary by workload and are **not always `:`**, so the delimiter must be inferred per cluster. `client id` is the anonymised frontend service — the closest thing in any public key-value trace to a microservice identity, which lets it stand in for "which calling service" in your placement argument.

```python
# parse_trace.py
import numpy as np, pandas as pd
from collections import Counter

COLS   = ["ts", "key", "key_size", "val_size", "client_id", "op", "ttl"]
WRITES = {"set","add","replace","cas","append","prepend","incr","decr","delete"}

def stream_windows(path, W=60, chunksize=2_000_000):
    """Stream a Twitter plain-text shard in chunks. NEVER load 1e9 lines into RAM."""
    reader = pd.read_csv(path, names=COLS, header=None,
                         dtype={"key": "string", "op": "category"},
                         chunksize=chunksize)
    for chunk in reader:
        chunk["is_write"] = chunk["op"].isin(WRITES)
        chunk["bucket"]   = chunk["ts"] // W
        # Per-key TTL label: forward-fill the last WRITE's TTL onto subsequent gets.
        # This is what makes "predicted TTL" a learnable target -- almost no other
        # public trace gives you the engineers' own TTL choice as a free label.
        chunk["ttl_label"] = chunk["ttl"].where(chunk["is_write"])
        chunk["ttl_label"] = chunk.groupby("key")["ttl_label"].ffill()
        yield chunk
```

Then the two derived features your teammate's predictor would otherwise supply. **These formulas are this project's own operationalisation, not received practice** — no source establishes a standard definition of a cache "volatility score", and you must present them as a defined-and-justified construction, never cite them as prior work.

```python
# features.py
import numpy as np

def compute_volatility(keys, timestamps, is_write, n_keys, half_life=300.0):
    """
    Blend three complementary signals into volatility in [0,1]:
      f_k  = write rate   = m_k / W                  (how often it changes)
      cv_k = coefficient of variation of inter-write gaps (how predictably)
      r_k  = write ratio  = writes_k / accesses_k    (how write-heavy)
    NOTE: this is OUR definition. State it as such in the thesis.
    """
    W = float(timestamps[-1] - timestamps[0]) or 1.0
    writes = np.bincount(keys[is_write == 1], minlength=n_keys).astype(np.float64)
    access = np.bincount(keys,                minlength=n_keys).astype(np.float64)
    f = writes / W
    r = writes / np.maximum(access, 1.0)

    cv = np.zeros(n_keys)
    wk, wt = keys[is_write == 1], timestamps[is_write == 1]
    order  = np.argsort(wk, kind="stable"); wk, wt = wk[order], wt[order]
    for k in np.unique(wk):
        t = wt[wk == k]
        if len(t) >= 3:
            d = np.diff(t)
            cv[k] = d.std() / max(d.mean(), 1e-9)      # 0 = perfectly periodic
    cv = np.clip(cv, 0.0, 2.0) / 2.0

    f_norm = 1.0 - np.exp(-f * half_life)              # squash unbounded rate
    return np.clip(0.5*f_norm + 0.3*r + 0.2*cv, 0.0, 1.0).astype(np.float32)


def compute_predicted_ttl(keys, timestamps, is_write, n_keys,
                          quantile=0.2, floor=1.0, ceil=3600.0):
    """
    Safe TTL = a LOW quantile of the key's observed inter-write intervals.
    Rationale: serving a value for longer than the typical gap between writes
    is exactly what produces a stale read, so target the 20th percentile.
    Keys never written get `ceil`.
    """
    ttl = np.full(n_keys, ceil, dtype=np.float32)
    wk, wt = keys[is_write == 1], timestamps[is_write == 1]
    order  = np.argsort(wk, kind="stable"); wk, wt = wk[order], wt[order]
    for k in np.unique(wk):
        t = wt[wk == k]
        if len(t) >= 2:
            ttl[k] = np.clip(np.quantile(np.diff(t), quantile), floor, ceil)
    return ttl
```

**Both functions scan the whole trace, so used naively they leak the future.** Apply the frozen split:

```python
split = int(0.30 * len(keys))
vol_frozen = compute_volatility(keys[:split], ts[:split], is_write[:split], n_keys)
ttl_frozen = compute_predicted_ttl(keys[:split], ts[:split], is_write[:split], n_keys)
# train the agent on keys[split:int(0.80*n)], evaluate ONCE on keys[int(0.80*n):]
```

Now build the piece that turns your missing teammate into a research result rather than a blocker. **A synthetic predictor with an accuracy knob:**

```python
def synthetic_predictor(true_values, accuracy: float, rng, kind="ttl"):
    """
    accuracy = 1.0 -> perfect oracle (Andy Jones's "cheat agent")
    accuracy = 0.0 -> pure noise, uncorrelated with truth
    Interpolates between the true signal and a SHUFFLED copy, so the marginal
    distribution is identical at every accuracy level. Adding Gaussian noise
    instead would change the feature's scale too, confounding "worse prediction"
    with "different input distribution".
    """
    a = float(np.clip(accuracy, 0.0, 1.0))
    out = a * true_values + (1.0 - a) * rng.permutation(true_values)
    hi = 3600.0 if kind == "ttl" else 1.0
    return np.clip(out, 0.0 if kind != "ttl" else 1.0, hi).astype(np.float32)
```

This converts your project's biggest structural weakness — the prediction engine does not exist — into its most interesting finding: *"the RL cache controller retains X% of its benefit with a 50%-accurate predictor, so the LSTM component's accuracy requirement is Y."* An examiner cannot fault a missing dependency that has been explicitly parameterised and ablated. No published study measures how cache-policy RL degrades with predictor accuracy, so this is a genuine small contribution.

**On sampling, because the obvious approach is wrong.** `head -n N` truncates the time axis and destroys the diurnal pattern — acceptable only as a smoke test. **Uniform random row sampling is actively harmful**: dropping a random 10% of requests deflates every key's access count, stretching reuse distances by 10× and inflating apparent miss ratio. Never do it for cache evaluation. The correct methods are **key-space (spatial) sampling** — hash each key and keep *all* requests for keys where `hash(key) % 100 < p`, which preserves each retained key's full access sequence and exact reuse distances, **and then scale the simulated cache capacity by the same factor `p`** (this is the step people forget, and omitting it invalidates every miss ratio) — or **contiguous time-window slicing**, which preserves locality, diurnal phase and write patterns and is the better choice for your main experiment. Take one daytime-peak window and one overnight-trough window and you get rate variation for free.

```bash
# Key-space sample 1% while streaming -- never writes the full file to disk
zstd -dc cluster12.0.zst | python3 -I -c '
import sys, zlib
for line in sys.stdin:
    f = line.split(",", 2)
    if len(f) > 1 and zlib.crc32(f[1].encode()) % 100 < 1:
        sys.stdout.write(line)
' > cluster12_1pct.csv
```

**Deliverable.** `.npz` arrays of `(key_int, ts, is_write, val_size, client_id, ttl_label)` for a training slice and a held-out test slice, plus frozen `volatility` and `pred_ttl` arrays, plus the synthetic predictor.

**Success criterion.** Plot the distribution of `ttl_label` and confirm it is heavy-tailed and spans your five bucket boundaries; plot `volatility` and confirm it **varies across keys**. If volatility is near-constant, the feature is dead weight and one third of your action space is unjustifiable — switch to a write-heavier cluster (the README classifies **12, 15, 31, 37** as write-heavy).

### Phase 2 — Build the simulator as a Gymnasium environment (5–6 days)

**Build.** A two-tier cache with lazy TTL expiry, priority-aware eviction and write invalidation, wrapped in the Gymnasium API. **Hand-write it** — the decision is settled by correction three.

The code below was **executed in the research sandbox and passes `gymnasium.utils.env_checker.check_env`**. It is shown at the research version's dimensions (11 observations, `Discrete(24)`, four TTL buckets, two tiers) because that is the version that was verified running; widening it to 19 observations and `Discrete(45)` with three tiers is mechanical, and you should do that only after the smaller version runs. A random agent on this environment measured **mean return −281.2 and hit rate 0.531 over 20 episodes of 512 steps** — record your equivalent number, because any trained agent that does not clearly beat it is not learning.

```python
# cache_env.py  -- EXECUTED and passes check_env (Gymnasium 1.4.0)
from __future__ import annotations
from collections import OrderedDict
from typing import Optional
import numpy as np
import gymnasium as gym
from gymnasium import spaces

TTL_BUCKETS = np.array([5.0, 30.0, 120.0, 600.0], dtype=np.float32)   # seconds
N_PRIO, N_TIER = 3, 2
LAT_L1_US, LAT_L2_US, LAT_BACKEND_US = 1.0, 300.0, 8000.0             # microseconds


class TwoTierCacheEnv(gym.Env):
    metadata = {"render_modes": [], "render_fps": 0}

    def __init__(self, trace: dict[str, np.ndarray], l1_capacity=256, l2_capacity=4096,
                 episode_len=2048, render_mode=None):
        super().__init__()
        self.key = trace["key"]; self.ts = trace["ts"]
        self.is_write = trace["is_write"]; self.volatility = trace["volatility"]
        self.pred_ttl = trace["pred_ttl"]
        self.n_req = len(self.key)
        self.l1_cap, self.l2_cap = l1_capacity, l2_capacity
        self.episode_len = episode_len
        self.render_mode = render_mode
        # Flat joint action. SB3's DQN accepts ONLY Discrete, not MultiDiscrete.
        self.action_space = spaces.Discrete(len(TTL_BUCKETS) * N_PRIO * N_TIER)
        self.observation_space = spaces.Box(low=0.0, high=1.0, shape=(11,), dtype=np.float32)

    def _decode(self, a: int):
        a = int(a)
        tier = a % N_TIER; a //= N_TIER
        prio = a % N_PRIO; a //= N_PRIO
        return int(a), prio, tier                    # (ttl_idx, prio, tier)

    def _lookup(self, store, exp, key, now):
        """Lazy TTL expiry: an expired entry is discovered and purged only on access.
        This is MORE faithful than eager expiry -- Redis's primary expiry path is on
        access, and its active cycle samples only a trickle of keys per second."""
        if key in store:
            if exp[key] > now:
                store.move_to_end(key)
                return True
            del store[key]; del exp[key]             # expired -> counts as a MISS
        return False

    def _insert(self, store, exp, prios, key, now, ttl, prio, cap):
        store[key] = 1; exp[key] = now + ttl; prios[key] = prio
        store.move_to_end(key)
        while len(store) > cap:
            # Priority-aware sampled eviction: lowest agent-assigned priority among
            # the 8 LRU-most candidates. O(1) amortised, and it is what gives the
            # eviction-priority action dimension a real effect.
            victim, best = None, None
            for i, k in enumerate(store):
                if i >= 8: break
                if best is None or prios[k] < best:
                    best, victim = prios[k], k
            if victim is None: victim = next(iter(store))
            del store[victim]; exp.pop(victim, None); prios.pop(victim, None)

    def _obs(self):
        i = min(self.cursor, self.n_req - 1)
        k = self.key[i]
        tot = max(self.hits_l1 + self.hits_l2 + self.misses, 1)
        return np.array([
            self.volatility[i],                            # from the predictor
            min(self.pred_ttl[i] / 600.0, 1.0),            # from the predictor
            float(self.is_write[i]),
            min(self.recency.get(k, 999.0) / 600.0, 1.0),
            min(self.freq.get(k, 0) / 50.0, 1.0),
            len(self.l1) / self.l1_cap,                    # cache utilisation, L1
            len(self.l2) / self.l2_cap,                    # cache utilisation, L2
            self.hits_l1 / tot, self.hits_l2 / tot, self.misses / tot,
            self.step_i / self.episode_len,
        ], dtype=np.float32)

    def reset(self, seed: Optional[int] = None, options: Optional[dict] = None):
        super().reset(seed=seed)                           # seeds self.np_random
        self.l1, self.l1_exp, self.l1_prio = OrderedDict(), {}, {}
        self.l2, self.l2_exp, self.l2_prio = OrderedDict(), {}, {}
        self.recency, self.freq = {}, {}
        self.hits_l1 = self.hits_l2 = self.misses = 0
        self.step_i = 0
        max_start = max(self.n_req - self.episode_len - 1, 1)
        # Randomising the window with self.np_random (NOT global numpy) is what makes
        # the env properly seeded AND non-degenerate. Without it every episode replays
        # the same prefix and the agent overfits one window.
        self.cursor = int(self.np_random.integers(0, max_start))
        return self._obs(), {}

    def step(self, action):
        ttl_idx, prio, tier = self._decode(action)
        ttl = float(TTL_BUCKETS[ttl_idx])
        i = self.cursor; k = int(self.key[i]); now = float(self.ts[i])

        if self.is_write[i]:
            # A WRITE INVALIDATES BOTH TIERS. This is the mechanism that makes
            # `volatility` genuinely useful: without write-invalidation a long TTL
            # is never punished and the TTL dimension is degenerate.
            for s, e, p in ((self.l1, self.l1_exp, self.l1_prio),
                            (self.l2, self.l2_exp, self.l2_prio)):
                s.pop(k, None); e.pop(k, None); p.pop(k, None)
            latency = LAT_BACKEND_US; outcome = "write"
        elif self._lookup(self.l1, self.l1_exp, k, now):
            latency = LAT_L1_US; self.hits_l1 += 1; outcome = "l1"
        elif self._lookup(self.l2, self.l2_exp, k, now):
            latency = LAT_L2_US; self.hits_l2 += 1; outcome = "l2"
            # Promotion on L2 hit: insert into L1 with the agent's TTL and priority.
            self._insert(self.l1, self.l1_exp, self.l1_prio, k, now, ttl, prio, self.l1_cap)
        else:
            latency = LAT_BACKEND_US; self.misses += 1; outcome = "miss"
            if tier == 0:                                  # agent chose to promote
                self._insert(self.l1, self.l1_exp, self.l1_prio, k, now, ttl, prio, self.l1_cap)
            self._insert(self.l2, self.l2_exp, self.l2_prio, k, now, ttl, prio, self.l2_cap)

        # Reward in roughly [-1, 0]. The log transform matters: raw microseconds span
        # [-8000, -1], which violates the [-10, +10] guidance and produces Q-values in
        # the thousands -- while a binary hit/miss reward would destroy the L1-vs-L2 order.
        reward = -float(np.log1p(latency) / np.log1p(LAT_BACKEND_US))
        if outcome in ("l1", "l2") and self.volatility[i] > 0.7 and ttl > 120.0:
            reward -= 0.5                                  # crude staleness proxy

        self.recency[k] = now; self.freq[k] = self.freq.get(k, 0) + 1
        self.cursor += 1; self.step_i += 1
        terminated = False                                 # NO natural terminal state
        truncated = self.step_i >= self.episode_len or self.cursor >= self.n_req
        return self._obs(), reward, terminated, truncated, {
            "latency_us": latency, "outcome": outcome,
            "hit_rate": (self.hits_l1 + self.hits_l2) / max(self.step_i, 1)}


def make_synthetic_trace(n=200_000, n_keys=20_000, seed=0):
    """Fallback and ablation generator. Per-key churn rate is what makes volatility VARY
    across keys -- with a single global write rate the feature is constant and the agent
    learns nothing from it."""
    rng = np.random.default_rng(seed)
    key = (rng.zipf(1.2, n) % n_keys).astype(np.int64)
    ts = np.cumsum(rng.exponential(0.001, n)).astype(np.float64)
    churn = rng.beta(0.5, 3.0, n_keys).astype(np.float32)
    is_write = (rng.random(n) < churn[key] * 0.3).astype(np.int8)
    vol = churn[key]
    pred_ttl = np.clip(60.0 / (vol + 0.05), 1.0, 600.0).astype(np.float32)
    return {"key": key, "ts": ts, "is_write": is_write,
            "volatility": vol, "pred_ttl": pred_ttl}
```

Verify it before you train anything:

```python
import gymnasium as gym
from gymnasium.utils.env_checker import check_env
from cache_env import TwoTierCacheEnv, make_synthetic_trace

tr = make_synthetic_trace()
check_env(TwoTierCacheEnv(tr, episode_len=512))        # -> passes
gym.register(id="cachesim/TwoTier-v0", entry_point="cache_env:TwoTierCacheEnv",
             max_episode_steps=2048)
env = gym.make("cachesim/TwoTier-v0", trace=tr, episode_len=512)
```

`check_env` emits `UserWarning: Not able to test alternative render modes due to the environment not having a spec` when passed a raw instance rather than a `gymnasium.make()` result — harmless, and observed in the verified run.

**Lines a beginner will stumble on, explained.** `super().reset(seed=seed)` is what seeds `self.np_random`; skip it and your seeding silently does nothing. `terminated` is always `False` and window ends are `truncated` — this is the load-bearing distinction of the whole file. The eviction loop sampling only the eight LRU-most candidates is Redis's own approximation philosophy: Redis LRU **samples a small number of random keys and evicts the one with the longest idle time**, with `maxmemory-samples` defaulting to **5** ([Redis key eviction](https://redis.io/docs/latest/develop/reference/eviction/)). The latency constants are defensible but one of them is not sourced — see below.

**The latency model, with its honest gap.** Redis's own documentation states that command processing time is "extremely low, in the **sub microsecond** range", that "the typical latency of a 1 Gbit/s network" round trip is **about 200 µs**, and that a Unix domain socket round trip "can be as low as **30 µs**"; measured intrinsic latency via `redis-cli --intrinsic-latency 100` was **115 µs** max over 100 s on a healthy entry-level Linux server, against **9,671 µs** on a busy Linode VM ([Redis latency docs](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/)).

```python
LAT_L1_US       = 1.0      # in-process dict hit: sub-microsecond Python dict lookup
LAT_L2_US       = 300.0    # Redis over 1 GbE: ~200 us network RTT + ~115 us intrinsic
LAT_L2_LOCAL_US = 40.0     # Redis over Unix socket, same host: ~30 us RTT + processing
LAT_BACKEND_US  = 8000.0   # backend DB query -- THIS IS AN ASSUMPTION, NOT SOURCED
```

The 300 µs figure is a defensible *sum of sourced components*, not itself a published number — Redis's docs give the network and processing parts but explicitly do not give a total round trip or a typical `GET` latency. **The 8,000 µs backend figure is not sourced at all.** No authoritative published figure for "typical backend database query latency" was found. Either cite a specific benchmark for your own Postgres, or — better — run a sensitivity analysis over `LAT_BACKEND_US ∈ {1 ms, 8 ms, 50 ms}` and report that the learned policy is robust to it. Do not present 8 ms as sourced.

**On expiry implementation**: lazy expiry measured **897,053 steps/s** against **986,720 req/s** for an expiry-heap variant, so the heap is not slower. Use lazy expiry because it is simpler and more faithful; add the heap only if an observation feature needs a true live-object count.

**Deliverable.** `cache_env.py` passing `check_env`, a random-agent baseline number, and the five two-tier semantics stated for your thesis: lookup order L1→L2→backend with lazy per-tier TTL; promotion into L1 on an L2 hit; backend miss always populates L2 while L1 is the agent's choice; a write invalidates both tiers; capacities differ by roughly an order of magnitude (L1 = 256, L2 = 4096) to mirror a small per-process sidecar against a large shared Redis.

**Success criterion.** `check_env` passes, a random agent produces finite rewards with no NaNs and observations always inside the declared space, and a **cheat-agent test succeeds**: an agent given `synthetic_predictor(accuracy=1.0)` must do visibly better than one given `accuracy=0.0`. If it does not, your observation features carry no signal and **no RL algorithm will help** — fix the features before writing any DQN code. This single test is the most valuable diagnostic in the whole project, because it separates "my DQN is broken" from "my features are uninformative".

### Phase 3 — Baselines first, before any learning (4–5 days)

**Build.** The comparison set, generated from libCacheSim where possible. Doing this *before* the DQN is deliberate: it tells you how much headroom actually exists, and if there is none you need to know in week four.

```python
# baselines.py -- libCacheSim's real value: 25+ reference algorithms for free
import libcachesim as lcs

ALGOS = [("LRU", lcs.LRU), ("FIFO", lcs.FIFO), ("LFU", lcs.LFU),
         ("ARC", lcs.ARC), ("S3FIFO", lcs.S3FIFO), ("Sieve", lcs.Sieve)]

for name, C in ALGOS:
    rdr = lcs.SyntheticReader(num_objects=10_000, num_of_req=200_000,
                              obj_size=1, alpha=1.0, dist="zipf", seed=42)
    obj_mr, byte_mr = C(cache_size=1000).process_trace(rdr)
    print(f"{name:8s} obj_miss_ratio={obj_mr:.4f}  byte_miss_ratio={byte_mr:.4f}")
```

The CLI form takes `cachesim trace_path trace_type eviction_algo cache_size [OPTIONS]` with cache size **positional**, multiple sizes as one **comma-separated list with no spaces** (`1mb,16mb,256mb,8gb`, or footprint fractions `0.001,0.01,0.1,0.2`), and `--ignore-obj-size 1` to make every object equal-size so cache size becomes an object count. `process_trace` returns `(req_miss_ratio, byte_miss_ratio)`. The repo warns that **the small sample traces in `data/` "should not be used to evaluate algorithms"**. Note the exact `cachesim --help` flags for warm-up and reporting interval yourself — the wiki page fetched during this research did not contain them. libCacheSim is **GPL-3.0**, which matters if you distribute code.

**The minimum baseline set, with its tiers named explicitly in your thesis.** Tier 0, floors, from which you claim nothing: **FIFO, Random, LRU, LFU, CLOCK**. Tier 1, the real competition, which you must include: **2Q, ARC, W-TinyLFU, S3-FIFO, SIEVE**. Tier 2, learned and adaptive peers: at least **LeCaR**, ideally **CACHEUS**. Tier 3, bounds: **Belady with `--ignore-obj-size 1`**, plus the TTL and placement oracles below. Tabular Q-learning is **not** a baseline from the literature — it is an ablation of your own method and must be presented as such. SIEVE and S3-FIFO are each about thirty lines of Python needing only a visited bit or a 2-bit counter, so there is no implementation-cost argument for omitting them; omitting them reads as avoidance.

**The TTL baseline ladder, which LRU and LFU cannot provide.** LRU and LFU make no TTL decision at all, so comparing a TTL-choosing agent against them on hit rate is a confound, not a comparison. Hold the eviction policy and capacity fixed and vary only TTL:

1. **Fixed-TTL sweep** at TTL ∈ {1 s, 5 s, 30 s, 60 s, 300 s, 1800 s, ∞}, log-spaced. Each point gives a (hit ratio, stale-read rate) pair, and together **they *are* the Pareto frontier your DQN must dominate.** This is the baseline that most often beats a learned TTL.
2. **No-TTL plus explicit invalidation** — TTL = ∞, cache invalidated on write. Zero staleness by construction. This isolates how much of your benefit is just "cache things longer".
3. **Statistics-driven TTL** — per-key mean inter-write interval, estimated from the *training split only*. Variants: median, and a conservative 10th percentile.
4. **Adaptive heuristic TTL (AIMD)** — multiplicatively decrease a key's TTL on an observed stale hit, additively increase on a fresh hit. This is the cheap non-learned adaptive competitor, and it is the one that will embarrass a DQN that is not genuinely better.
5. **Oracle TTL** — the exact time from insertion until the next write to that key, from the future-annotated trace. This is the **maximum hit ratio achievable at exactly zero stale reads** for a given eviction policy and capacity: the TTL analogue of Belady. Useful self-check: any TTL policy scoring *above* oracle TTL on hit ratio is necessarily serving stale data, so that condition catches implementation bugs.
6. **Global-oracle TTL** — one fixed TTL chosen offline on the test split to maximise hit ratio subject to a staleness budget. This is ARC's offline-tuned-baseline device, and it is cheap and very hard to beat.

**No source establishes a standard, named set of TTL baselines** the way LRU/ARC/S3-FIFO are standard for eviction. This ladder is a construction from the TTL modelling literature plus RLCache's weaker precedent, and you must present it as such.

**The placement baseline lattice — also your own construction.** The research found **no** published baseline suite, metric convention or evaluation protocol for application-level sidecar-plus-Redis two-tier placement. Say so plainly: it makes your lattice necessary and it also means placement claims carry less weight than eviction claims. Hold eviction and TTL fixed and vary placement: **always-local** (isolates Redis's value); **always-Redis** (isolates the sidecar's value, and the realistic production default — your most important placement baseline); **always-both** (upper bound on hit rate, and the baseline exposing whether your benefit is just "use more total memory" — critically, always-both consumes more aggregate memory than your agent may, so **capacity must be normalised or this comparison is unfairly in your favour**); **size-threshold** (small objects local, large to Redis, sweep the threshold); **frequency-threshold** (promote to local only after k hits in Redis, k ∈ {2,3,5} — the placement analogue of S3-FIFO's quick-demotion insight, and it will be strong); **cost-aware score** (place locally by descending `frequency / size`, the GDSF-style score, reported as competitive by [Hasslinger et al.](https://arxiv.org/pdf/2308.02875)); and a **placement oracle** that places locally exactly the objects whose next access falls inside the local tier's eviction horizon.

Then a **mandatory sensitivity sweep of local-tier size as a fraction of Redis size over {1%, 5%, 10%, 25%}**. S3-FIFO's authors note that Flashield needs a DRAM cache of about **10% of flash size** to work well — a warning that tiering gains can be an artefact of tier ratio. If your placement gain exists at only one ratio, report it.

**On Belady and the variable-size trap.** Belady is the upper bound on hit ratio **only when all objects are the same size**. With variable sizes, computing the offline optimum is **strongly NP-complete** ([Berger et al., Practical Bounds on Optimal Caching](https://www.pdl.cmu.edu/PDL-FTP/associated/pomacs32-berger.pdf)), and the usual substitutes — Belady-Size, Freq/Size, infinite cache — are badly loose and **made online policies look nearly optimal when they were not**. FOO frames caching as min-cost flow, giving bounds within about **0.15%** on 10M-request CDN and web traces; PFOO scales this and sits within about **0.14% absolute miss ratio of OPT on average**. The headroom finding matters for your expectations: **online policies incur roughly 11–43% more cache misses than OPT**, and LRB closes only about **a quarter** of the gap between the best state-of-the-art policy and Belady. So: report **object hit ratio against Belady with `--ignore-obj-size 1`** as your primary bound, and explicitly state that no tight byte-level bound was computed. No released, usable PFOO implementation was found.

**If you want one methodological contribution, define a TTL-constrained Belady.** Annotate each request with both `next_access_vtime` and `next_write_vtime`, then replace each object's next-access time with `min(next_access_vtime, next_write_vtime)`, treating an object whose next write precedes its next access as having no future value. The result forbids stale hits by construction and is a strict upper bound on any zero-staleness policy's hit ratio, computable in the same two-pass scan as the ordinary oracle trace. **No paper was found that defines exactly this** — present it as your own clearly-derived construction and justify it; do not cite it as prior work. Building the oracle trace itself takes two passes (one mapping each object to its access times, one writing each request's next-access time) because **libCacheSim ships no trace converter**; sentinels are `INT64_MAX` or `-1` for "no future access" and `-2` for "oracle unavailable" ([libCacheSim oracle algorithms](https://deepwiki.com/1a1a11a/libCacheSim/3.8-oracle-and-optimal-algorithms)).

**Deliverable.** One CSV with miss ratios for every baseline at six capacities, plus the fixed-TTL ladder's (hit ratio, stale rate) pairs, plus the Belady bound.

**Success criterion.** You can state the headroom: *"between the best classical baseline and Belady at my realistic capacity there are N percentage points, and my inference cost requires me to win M of them."* If N is small, narrow your claim to the TTL/placement frontier now rather than after training.

### Phase 4 — The Q-learning baseline, done so it is examinable (2–3 days)

**Build.** Tabular Q-learning over a *deliberately reduced and discretised* state. This is where your proposal has a hidden hole: tabular Q over a 19-dimensional continuous state is undefined without a stated discretisation, and without one the baseline is unexaminable.

State the discretisation explicitly: **four bins each over five chosen features**, giving `4⁵ = 1024` states × 45 actions ≈ **46,000 Q-entries**. Choose the five features by relevance, not convenience — utilisation, hit ratio, per-key frequency bucket, volatility, predicted TTL — and say why. Then expect tabular Q to lose, primarily to the curse of dimensionality, which is itself the cleanest published-style argument for using a function approximator.

```python
# tabular_q.py
import numpy as np

N_BINS, N_FEAT, N_ACTIONS = 4, 5, 45
FEAT_IDX = [10, 11, 4, 0, 8]       # utilisation, hit ratio, freq, volatility, pred TTL

def discretise(obs: np.ndarray) -> int:
    """Map the continuous observation onto one of N_BINS**N_FEAT discrete states.
    STATE THIS IN THE THESIS -- without it 'tabular Q-learning' is undefined."""
    idx = 0
    for f in FEAT_IDX:
        b = min(int(np.clip(obs[f], 0.0, 0.9999) * N_BINS), N_BINS - 1)
        idx = idx * N_BINS + b
    return idx

Q = np.zeros((N_BINS ** N_FEAT, N_ACTIONS), dtype=np.float32)

def q_update(s: int, a: int, r: float, s2: int, alpha=0.1, gamma=0.95):
    """The Bellman update, literally. Compare with train_step() in Phase 5:
    the DQN replaces this single table cell with a neural-network regression."""
    Q[s, a] += alpha * (r + gamma * Q[s2].max() - Q[s, a])
```

**Deliverable.** A trained Q-table, a learning curve, and a state-coverage figure showing what fraction of the 1024 states were ever visited.

**Success criterion.** Tabular Q beats the random agent and plausibly matches a fixed-TTL-plus-LRU heuristic, and your coverage figure shows many states unvisited. That figure *is* the curse-of-dimensionality argument, made empirically rather than asserted.

### Phase 5 — The DQN (7–10 days)

**Build.** Hand-written Double Dueling DQN with n-step returns. **Important caveat carried from the research: the PyTorch code below was NOT execution-verified**, because torch could not be installed in the research sandbox (the proxy rejected `download.pytorch.org` and the PyPI wheel install exceeded a nine-minute timeout). It is constructed from the official PyTorch DQN tutorial's verified idioms. The Gymnasium environment in Phase 2 *was* executed. Expect to fix nothing more than import paths, but **run it rather than trust it.**

```python
# dqn_agent.py  -- NOT execution-verified; built from the official PyTorch tutorial's idioms
import random
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


class QNet(nn.Module):
    """MLP Q-network. dueling=True splits the head into V(s) and A(s,a)."""
    def __init__(self, obs_dim: int, n_actions: int, hidden: int = 128, dueling: bool = True):
        super().__init__()
        self.dueling = dueling
        self.body = nn.Sequential(
            nn.Linear(obs_dim, hidden), nn.ReLU(),
            nn.Linear(hidden, hidden), nn.ReLU(),
        )
        if dueling:
            self.value = nn.Linear(hidden, 1)
            self.adv   = nn.Linear(hidden, n_actions)
        else:
            self.head = nn.Linear(hidden, n_actions)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.body(x)
        if not self.dueling:
            return self.head(h)
        v = self.value(h)                                  # (B, 1)
        a = self.adv(h)                                    # (B, A)
        # Subtracting the mean advantage is the IDENTIFIABILITY FIX: without it,
        # V and A can both drift by an arbitrary constant and still give the same Q.
        return v + a - a.mean(dim=1, keepdim=True)


class ReplayBuffer:
    """numpy ring buffer. obs_dim=11, capacity=1e6 -> ~101 MB (MEASURED).
    The deque-of-namedtuples design in the PyTorch tutorial measures 472 bytes
    per transition -> ~0.47 GB per 1M, a 4.7x overhead, plus 2M live Python
    objects that slow garbage collection during training."""
    def __init__(self, capacity: int, obs_dim: int, seed: int = 0):
        self.capacity = capacity
        self.obs      = np.zeros((capacity, obs_dim), dtype=np.float32)
        self.next_obs = np.zeros((capacity, obs_dim), dtype=np.float32)
        self.actions  = np.zeros(capacity, dtype=np.int64)
        self.rewards  = np.zeros(capacity, dtype=np.float32)
        self.dones    = np.zeros(capacity, dtype=np.float32)   # float, used in arithmetic
        self.ptr = 0
        self.size = 0
        self.rng = np.random.default_rng(seed)                 # its OWN rng -- seed it!

    def add(self, obs, action, reward, next_obs, done):
        i = self.ptr
        self.obs[i] = obs; self.next_obs[i] = next_obs
        self.actions[i] = action; self.rewards[i] = reward
        self.dones[i] = float(done)
        self.ptr = (self.ptr + 1) % self.capacity
        self.size = min(self.size + 1, self.capacity)

    def sample(self, batch_size: int, device):
        idx = self.rng.integers(0, self.size, size=batch_size)
        t = lambda a, dt: torch.as_tensor(a[idx], dtype=dt, device=device)
        return (t(self.obs, torch.float32), t(self.actions, torch.int64),
                t(self.rewards, torch.float32), t(self.next_obs, torch.float32),
                t(self.dones, torch.float32))

    def __len__(self):
        return self.size


def linear_epsilon(step: int, start: float = 1.0, end: float = 0.10,
                   decay_steps: int = 100_000) -> float:
    """Decays to a FLOOR of 0.10 and holds. RLCache measured that a 25% floor
    adapted faster to workload shifts while a 10% floor converged more steadily."""
    frac = min(step / decay_steps, 1.0)
    return start + frac * (end - start)


@torch.no_grad()                       # no_grad on action selection: no graph is ever built
def select_action(q_net, obs: np.ndarray, eps: float, n_actions: int, device) -> int:
    if random.random() < eps:
        return random.randrange(n_actions)
    o = torch.as_tensor(obs, dtype=torch.float32, device=device).unsqueeze(0)
    return int(q_net(o).argmax(dim=1).item())


def train_step(q_net, target_net, optimizer, buffer, batch_size: int,
               gamma: float, device, double: bool = True, max_grad_norm: float = 10.0):
    if len(buffer) < batch_size:
        return None
    obs, actions, rewards, next_obs, dones = buffer.sample(batch_size, device)

    # Q(s,a) for the actions ACTUALLY TAKEN -> shape (B,).
    # gather() needs actions as (B,1); forgetting unsqueeze/squeeze broadcasts
    # silently to (B,B) and the loss becomes a mean over an outer product.
    q_sa = q_net(obs).gather(1, actions.unsqueeze(1)).squeeze(1)

    with torch.no_grad():                              # the WHOLE target must be graph-free
        if double:
            # DOUBLE DQN: the online net picks the argmax, the target net evaluates it.
            # This is the two-line fix for max-over-45-noisy-estimates optimism bias.
            next_actions = q_net(next_obs).argmax(dim=1, keepdim=True)
            next_q = target_net(next_obs).gather(1, next_actions).squeeze(1)
        else:
            next_q = target_net(next_obs).max(dim=1).values
        # (1 - dones) zeroes the bootstrap on TRUE TERMINAL transitions only.
        target = rewards + gamma * (1.0 - dones) * next_q

    assert q_sa.shape == target.shape                  # cheap, catches the gather bug
    loss = F.smooth_l1_loss(q_sa, target)              # Huber: bounds outlier gradients
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    nn.utils.clip_grad_norm_(q_net.parameters(), max_grad_norm)
    optimizer.step()
    return {"loss": float(loss.item()), "q_mean": float(q_sa.mean().item()),
            "q_max": float(q_sa.max().item()), "target_mean": float(target.mean().item())}


@torch.no_grad()
def soft_update(q_net, target_net, tau: float = 0.005):
    """Polyak averaging, every step. Gentler than a hard copy every 10,000 steps,
    which over a 200k-step budget gives only ~20 target refreshes."""
    for p, tp in zip(q_net.parameters(), target_net.parameters()):
        tp.data.mul_(1.0 - tau).add_(tau * p.data)
```

The training loop, where one line carries most of the correctness:

```python
# train.py
import gymnasium as gym, torch, numpy as np, random
from torch.utils.tensorboard import SummaryWriter
from dqn_agent import QNet, ReplayBuffer, linear_epsilon, select_action, train_step, soft_update

SEED, TOTAL_STEPS = 0, 300_000
random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED)
torch.set_num_threads(1)
device = torch.device("cpu")                    # a GPU does NOT help: see correction two

env = gym.make("cachesim/TwoTier-v0", trace=tr, episode_len=512)
env.action_space.seed(SEED)                     # DISTINCT generator from reset(seed=...)
obs_dim, n_actions = env.observation_space.shape[0], env.action_space.n

q_net = QNet(obs_dim, n_actions, dueling=True).to(device)
target_net = QNet(obs_dim, n_actions, dueling=True).to(device)
target_net.load_state_dict(q_net.state_dict())
opt = torch.optim.AdamW(q_net.parameters(), lr=2.5e-4, amsgrad=True)
buf = ReplayBuffer(200_000, obs_dim, seed=SEED)
writer = SummaryWriter(f"runs/dqn_seed{SEED}")

obs, _ = env.reset(seed=SEED)
ep_ret, action_counts = 0.0, np.zeros(n_actions)
for step in range(TOTAL_STEPS):
    eps = linear_epsilon(step, decay_steps=TOTAL_STEPS // 3)
    a = select_action(q_net, obs, eps, n_actions, device)
    action_counts[a] += 1
    next_obs, r, terminated, truncated, info = env.step(a)
    ep_ret += r
    # CRITICAL: bootstrap THROUGH truncation; cut the bootstrap only on true termination.
    # In a trace replay `terminated` is always False, so this stores 0.0 always -- which
    # is correct. Storing `truncated` here instead is the #1 trap in trace-driven RL.
    buf.add(obs, a, r, next_obs, float(terminated))
    obs = next_obs
    if terminated or truncated:
        writer.add_scalar("charts/episode_return", ep_ret, step)
        writer.add_scalar("charts/hit_rate", info["hit_rate"], step)
        obs, _ = env.reset()                    # build the transition BEFORE reset()
        ep_ret = 0.0
    if step > 10_000 and step % 4 == 0:
        m = train_step(q_net, target_net, opt, buf, 128, 0.95, device, double=True)
        soft_update(q_net, target_net, tau=0.005)
        if m and step % 1_000 == 0:
            for k, v in m.items(): writer.add_scalar(f"losses/{k}", v, step)
            writer.add_scalar("charts/epsilon", eps, step)
            # ACTION ENTROPY is your degenerate-policy detector. A collapsed histogram
            # means the agent has settled on one action regardless of state.
            p = action_counts / max(action_counts.sum(), 1)
            ent = -(p[p > 0] * np.log(p[p > 0])).sum() / np.log(n_actions)
            writer.add_scalar("charts/action_entropy_norm", ent, step)
            action_counts[:] = 0
```

**Validate the algorithm before blaming the problem.** Andy Jones's **probe environments** are the highest-leverage technique available: five tiny environments, each training in seconds, each isolating one component, each with a hand-computable expected value so a mismatch beyond about 0.05 is a bug rather than noise ([Debugging RL](https://andyljones.com/posts/rl-debugging.html)).

```python
# probes.py -- run these BEFORE debugging on the cache env
import numpy as np, gymnasium as gym
from gymnasium import spaces

class Probe(gym.Env):
    """
      1: obs=0,   1 action,  1 step,  r=+1                -> V = 1          (value loss)
      2: obs=+-1, 1 action,  1 step,  r=obs               -> V(obs)=obs     (backprop)
      3: obs=0,   1 action,  2 steps, r=(0,1)             -> V(s0)=gamma    (discounting)
      4: obs=0,   2 actions, 1 step,  r=(-1,+1)           -> Q=(-1,+1)      (policy)
      5: obs=+-1, 2 actions, 1 step,  r=+1 if a==(obs>0)  -> both together  (batching)
    """
    def __init__(self, variant: int = 1):
        super().__init__()
        self.variant = variant
        self.observation_space = spaces.Box(-1.0, 1.0, (1,), np.float32)
        self.action_space = spaces.Discrete(2 if variant in (4, 5) else 1)

    def reset(self, seed=None, options=None):
        super().reset(seed=seed)
        self.t = 0
        self.o = float(self.np_random.choice([-1.0, 1.0])) if self.variant in (2, 5) else 0.0
        return np.array([self.o], np.float32), {}

    def step(self, a):
        self.t += 1
        if   self.variant == 1: r, done = 1.0, True
        elif self.variant == 2: r, done = self.o, True
        elif self.variant == 3: r, done = (0.0, False) if self.t == 1 else (1.0, True)
        elif self.variant == 4: r, done = (-1.0 if a == 0 else 1.0), True
        else:                   r, done = (1.0 if a == int(self.o > 0) else -1.0), True
        return np.array([self.o], np.float32), r, done, False, {}
```

Then run the ranked checklist. Phase 0: `check_env` passes; random rollout has finite rewards and no NaNs; record the random baseline; run the cheat-agent test. Phase 1: probes 1–5 each hit their hand-computed values; your DQN reaches ~500 return on `CartPole-v1`; SB3's DQN on the same environment gives a comparable curve. Phase 2: check the five classic bugs. Only then tune hyperparameters.

| Bug | The exact symptom you will observe |
|---|---|
| Missing `torch.no_grad()` / `.detach()` on the target | Loss collapses toward zero while returns stay flat — the net is minimising against a target it can also move. Q-values drift |
| `done` mask uses `truncated` instead of `terminated` | Agent systematically undervalues keeping anything cached near window end; hit rate plateaus below plain LRU. **The number-one trap in trace replay, where `terminated` is always False** |
| Off-by-one next-state (storing `obs` after the post-boundary `reset()`) | Periodic TD-loss spikes exactly at episode boundaries; targets reference a state from a different trace window |
| `gather` without `unsqueeze(1)`, or missing `squeeze(1)` | Silent broadcast to `(B, B)`; loss is a meaningless mean over an outer product. The `assert` above catches it |
| Target net never updated, or updated every step with τ=1 | Never → Q-values frozen, no learning. Always → divergence and oscillation |
| MSE instead of Huber | Occasional huge TD errors produce gradient spikes |

And the diagnostics to read, from the same source. **Relative policy entropy** starts near 1 and falls; staying near 1 means no learning, dropping to near 0 means collapse, wild oscillation usually means the learning rate is too high. **Residual variance** (targets minus predictions over target variance) should fall from near 1; stuck at 1 means the value net is not learning. **Value targets should sit within about [−3, +3]**; if they blow up, check discounting, consider a smaller γ, increase bootstrap steps, or anneal γ upward. Throughput should be stable — gradual decay suggests accumulating costly state, and in this environment the specific culprit is that `self.recency` and `self.freq` grow unboundedly across an episode, so cap or clear them.

A healthy run looks like: episode return rising from the random baseline (−281 in the verified measurement) to a plateau; normalised action entropy starting near 1 and falling to a stable intermediate value, **not** to zero; TD loss rising at first as Q-values grow from zero initialisation, then declining and stabilising; mean Q settling near the achievable discounted return (for per-step rewards in [−1, 0] over 512 steps at γ=0.95, roughly −10 to −60, **not hundreds**); and hit rate climbing above both the random baseline (0.531 measured) and the LRU automaton.

Note that Andy Jones's guide is written primarily for policy-gradient and actor-critic methods and explicitly does not cover Q-learning; its value-function, entropy, residual-variance and probe advice transfers directly, but the DQN-specific mappings above (notably "exploding Q → enable Double DQN") are inference from the general principles plus SB3's note that DQN's standard extensions are Double DQN and prioritised replay. One substitution is needed: the "uniform episode lengths" check does not transfer to fixed-window trace replay where every episode is exactly `episode_len`. Use **variance in per-episode hit rate across random trace windows** instead; if it is near zero, your windows are too homogeneous and the agent is learning one static policy rather than adapting.

**Seeding, done properly.** Three separate generators plus the buffer's own:

```python
import os, random, numpy as np, torch

def set_all_seeds(seed: int):
    os.environ["PYTHONHASHSEED"] = str(seed)   # affects dict/set iteration order
    random.seed(seed)                          # epsilon-greedy coin flips
    np.random.seed(seed)                       # legacy global numpy
    torch.manual_seed(seed)                    # network init + torch sampling
    torch.use_deterministic_algorithms(True, warn_only=True)

set_all_seeds(0)
obs, _ = env.reset(seed=0)        # seeds env.np_random -- SEPARATE from the above
env.action_space.seed(0)          # seeds action_space.sample() -- MOST COMMONLY MISSED
buf = ReplayBuffer(200_000, obs_dim, seed=0)   # has its own default_rng
```

What remains nondeterministic even so: `env.action_space.seed()` is a distinct generator from `env.reset(seed=...)`, and forgetting it is the commonest reproducibility leak in Gymnasium code; every helper object with its own RNG must be seeded explicitly; multi-threaded CPU BLAS varies floating-point reduction order, which `torch.set_num_threads(1)` largely fixes and which is also faster here; `PYTHONHASHSEED` affects dict and set iteration order, which matters because the eviction loop scans `OrderedDict` order (insertion-ordered, so it is safe, but a plain `set` of keys anywhere would not be); GPU atomics, avoided by staying on CPU; and subprocess scheduling in async vector envs, which is one more reason not to vectorise.

**Deliverable.** `dqn_agent.py`, `train.py`, TensorBoard logs for five seeds, and a `results.csv` with one row per `(config, seed)`. Use **TensorBoard plus a plain CSV**: `torch.utils.tensorboard.SummaryWriter` ships with torch, needs no account and no network, and SB3 supports it natively via `tensorboard_log=`; the CSV is what goes into your dissertation, because scraping numbers out of event files at write-up time is miserable. Skip Weights & Biases and MLflow.

**Success criterion.** Probes 1–5 pass, your DQN matches SB3 on CartPole, and on the cache environment it beats the random agent, the LRU automaton and tabular Q on **median over five seeds** — not on your best run.

### Phase 6 — Reward tuning and the ablations that make it a result (5–7 days)

**Build.** The weight sweep, the prediction-quality ablation, and a contextual-bandit arm.

Run the `w_stale` sweep over {1, 2, 3, 5, 10} with at least three seeds each and plot the resulting (hit ratio, stale-read rate) frontier. This is stronger than reporting one weight setting, because it shows the trade-off rather than asserting a point on it. If you want more rigour: normalise each raw reward term by its empirical standard deviation over a warm-up window so all terms are O(1) before weighting; or follow CACHEUS's gradient-based stochastic hill climbing with random restart after ten stalled windows. The sweep is what fits an undergraduate timeline.

Run the prediction-quality ablation over `accuracy ∈ {0.0, 0.25, 0.5, 0.75, 1.0}`, three seeds each. Report final hit rate, mean latency and stale-read rate against accuracy. The `accuracy=1.0` end doubles as your cheat-agent diagnostic, so it costs nothing extra.

Then run the experiment that most improves your dissertation, and it is a twenty-line change. **Set γ = 0 and you have a contextual bandit** over the same 19-dimensional state, the same 45 actions and the same reward, with no bootstrapping. A bandit assumes the reward of action `a` in context `x` is drawn i.i.d. from a fixed distribution `P(r | x, a)`; your claim that DQN is needed rests entirely on this being false — that the reward of "TTL=long, placement=both" depends on how full the cache already is *because of this agent's own past actions*. That is a genuine state transition, and it is the mechanism behind RLCache's documented multi-agent interference and its finding that at **1% of backend size the eviction policy interfered and the TTL agent learned poor values** ([RLCache](https://arxiv.org/pdf/1909.13839)).

Steelman the other side honestly, because it is strong. If the cache is large relative to the working set, the coupling is negligible and the problem **genuinely degenerates to a bandit** — Cold-RL measured essentially no gain at its 400 MB configuration (0.916 → 0.918) while its high-pressure 25 MB configuration went 0.089 → 0.354 ([Cold-RL](https://arxiv.org/html/2508.12485v1)). The best-performing published adaptive cache algorithms are bandits and policy mixers, not RL: LeCaR holds **two weights and no feature vector at all** yet reports up to **18× higher hit rate than ARC** at caches of 0.1% of workload size and up to **30.5% higher at 1%** ([LeCaR, HotStorage 2018](https://www-users.cselabs.umn.edu/Spring-2020/csci5980/papers/AI&ML/leCaR.pdf)). Bandits carry **√T regret guarantees** that DQN does not — EXP4-DFDC gives `R ≤ 2√(2KT ln N)` ([MAB-DFDC, arXiv:2009.11330](https://arxiv.org/pdf/2009.11330)). And the strongest ML-caching systems are not RL at all: LRB uses pure gradient-boosted regression on log time-to-next-request ([LRB](https://www.cs.princeton.edu/~wlloyd/papers/lrb-nsdi20.pdf)) and DeepCache uses an LSTM feeding a conventional policy ([DeepCache](https://classpages.cselabs.umn.edu/Spring-2019/csci8980/papers/deepcache.pdf)).

So frame it as an experiment, not a hedge. If DQN ≈ bandit, the honest finding is that the problem **is not meaningfully sequential at your cache sizes** — a publishable-quality negative result, not a failure. If DQN > bandit, you have *demonstrated* the sequential structure rather than asserted it. Predict in advance, then test, that the gap grows as cache size shrinks; Cold-RL's size-stratified results support that prediction directly. **"γ = 0 is my bandit ablation"** is the cleanest possible answer to the examiner's question, because it turns the weakness into experimental design. Note that **no published head-to-head bandit-versus-DQN comparison for cache management exists** — the MAB-DFDC paper makes no empirical comparison at all — so this is a genuine gap you can fill.

**Deliverable.** The weight-sweep frontier figure, the predictor-degradation curve, and the bandit arm's numbers.

**Success criterion.** You can state which reward weight setting you chose and why, and you can say whether your problem is sequential, with evidence.

### Phase 7 — Evaluation, ablations and the shift experiments (10–14 days)

This phase has its own full section below, because it is where the marks are. The build here is the harness that produces thirteen artefacts from one results CSV.

**Success criterion.** Figures F1 (miss-ratio curves) and F2 (hit-rate/staleness Pareto frontier) exist, are generated by a script, and support a claim you are willing to defend.

### Phase 8 — The real Redis demo (12–18 days, deferrable)

Covered in its own section below. **This phase is deferrable and should be deferred if Phase 7 is incomplete.** The research result lives in Phases 5–7; Phase 8 buys credibility against the "simulation only" criticism, which is worth a lot but not more than a complete evaluation. The 12–18 day estimate is an inference, not a sourced figure; no comparable student-build estimate was found.

### Phase 9 — Write-up (10–14 days)

**Build.** The dissertation, with every number generated by a script from one results CSV and never typed by hand. This is not pedantry: even NSDI papers get caught, and SIEVE gives two different figures for ARC's reduction over LRU (**6.7% in its introduction, 6.3% in §4.2**) and two for single-thread throughput gain (**17% versus 16%**) ([SIEVE](https://junchengyang.com/publication/nsdi24-SIEVE.pdf)). Record seeds and the commit hash in the CSV.

Write a **threats-to-validity section that names each standard criticism, states what you did about it, and concedes the ones that remain.** Conceding a limitation costs a sentence; being caught hiding one costs the viva.

**Success criterion.** Every table and figure regenerates from `results.csv` with one command, and your threats-to-validity section names at least the twelve criticisms listed in the evaluation section below.
---

## Data: exactly what to download, and how much you actually need

**The firm recommendation is three sources and about 5 GB of download.** Twitter **cluster12** (write-heavy) as the primary training trace; Twitter **cluster52** (mixed small and large TTLs) as the evaluation and generalisation trace, falling back to **cluster22** at roughly 1.4 GiB if bandwidth is tight; and a numpy or `libcachesim.SyntheticReader` Zipf generator for controlled ablations. All three are free, CC-BY 4.0, and need no registration. Nothing in this plan needs cloud compute.

The reasoning behind each. **cluster12 is write-heavy** — the trace README classifies clusters **12, 15, 31, 37** as write-heavy — and it is the only kind of dataset that simultaneously gives operation types, a real TTL column and enough writes for volatility to vary. Without a write-heavy trace, the volatility feature is dead weight and a third of your action space is unjustifiable. **cluster52 has mixed small and large TTLs** (the README lists **52, 22, 25, 11** in that class), which is what makes a *bucketed* TTL action space meaningful; a small-TTL-only cluster such as 18, 19, 6 or 7 would let a degenerate always-pick-the-smallest-bucket policy win. cluster52 is also on the README's interesting-miss-ratio list (**52, 17, 18, 24, 44, 45, 29**), so it doubles as a hard case. And the **synthetic generator is the only way to show your agent *adapts* rather than memorises**, because real traces cannot be varied while synthetic ones can.

Verified 10%-sample sizes on S3, for bandwidth planning: `cluster31` ~1.0 GiB, `cluster22` ~1.4 GiB, `cluster37` ~1.8 GiB, `cluster12` ~2.2 GiB, `cluster15` ~4.4 GiB, `cluster52` ~8.1 GiB, with the smallest objects in the whole collection being `cluster26` at ~72 MiB and `cluster10` at ~77 MiB ([live S3 listing](https://s3.amazonaws.com/cache-datasets/index.html)). Remember these are `oracleGeneral` — useful for Belady bounds, not for training.

**How much data you actually need is far less than the terabyte figures suggest.** The closest published analogue, RLCache, trained on **100,000 queries per workload and 400,000 per run, over a 10,000-record keyspace, on an i7-7700HQ with 16 GB RAM, at about 13 hours per experiment, with three runs per configuration averaged** ([RLCache](https://arxiv.org/pdf/1909.13839)). So: roughly **1M requests** to get a learning curve that moves, **10M** for a credible thesis result, **50M** if you evaluate across several clusters and Zipf settings. At the Twitter trace's density, 20M requests is a few GB of text — one `head -n` of one shard. The 2.8 TB compressed / 14 TB uncompressed full-collection figure is irrelevant to your actual training need. Hasslinger et al. put ML cache training at roughly **4×10⁵ to 4×10⁷ requests**, "which affects how results should be read" ([Hasslinger et al.](https://arxiv.org/pdf/2308.02875)) — your 10M target sits comfortably inside that band.

**What to use as secondary workloads, and what to skip.** The cacheMon collection's **MetaKV 2024** schema is the second-best fit, carrying `op (GET | GET_LEASE | SET | DELETE)`, a `ttl` column *and* a `cache_hits` column; MetaKV 2022 has `op` but **no ttl**. **Wikimedia CDN** (2,863 million requests / 200 TB for 2019) and **Tencent Photo** (5,650 million / 141 TB) are read-only with no operation or TTL field, so they **cannot support a volatility feature at all** — but they earn one specific, high-value paragraph: Wikimedia 2016's `X_Cache` field and Tencent Photo's `cache_hit` column are **ground-truth hit/miss labels from a real production cache**, the only datasets in the catalogue that let you validate your simulator's hit-rate computation against reality rather than only against itself. Spend one afternoon on that check. Note that Wikimedia's `relative_unix` timestamps are seconds *relative to trace start*, so diurnal phase is recoverable only modulo 86,400 and cannot be aligned to wall-clock time of day. Deliberately skip: all block traces (MSR Cambridge, CloudPhysics, Alibaba Block, Tencent CBS — no keys, no TTL, wrong abstraction level), Meta CDN 2025 (8,800 TB), Google synthetic I/O 2024 (12,420 TB), and the Uber Error Study (**300–500 GB decompressed per compressed file**).

**On the Alibaba microservices traces, which your project title invites.** They are real and substantial — nearly 20,000 microservices across over 10,000 bare-metal nodes, sampled at 0.5% to yield 20M-plus traces, with call records carrying `timestamp, trace ID, RPC ID, response time`, and the data distinguishing stateless services from stateful ones such as databases and caches ([Tiwari, "Distributed Traces of Microservices Architecture"](https://www.abhishek-tiwari.com/distributed-traces-of-microservices-architecture-publicly-available-datasets/)). But they contain **no cache keys, no object sizes and no get/set operations**, so they are not usable as a cache workload. Their genuine role is narrow and worth taking: extract the distribution of per-service RPC response times to set a *realistic* backend-miss latency instead of guessing 8 ms; use call-graph fan-out to argue that a key read by many callers belongs in a local sidecar while a key read by one caller belongs in Redis only; and use observed call-rate time series as a request-rate driver for your synthetic generator. Two cautions. The primary repo could not be fetched during this research (`ROBOTS_DISALLOWED`), so **the exact schemas, file names, total size and licence are unverified from the primary source** — the figures above come from a secondary aggregator and you must open the per-release README yourself. And the source is **genuinely ambiguous about duration**, giving 12 hours for collection but citing 7 days for the original study, so do not state a duration confidently. Shuffled copies by Huye et al. exist on Harvard Dataverse (v2021 at `doi.org/10.7910/DVN/RXIC9Z`, v2022 at `doi.org/10.7910/DVN/T53HGF`) with all rows for a trace ID kept in one file.

**The honest sentence for your thesis:** no public trace contains cache keys *and* cache hit/miss events *and* microservice identity. **There is no public "microservice caching" trace.** State that plainly as the motivation for your hybrid trace-plus-synthetic methodology.

**The synthetic generator, which you need regardless.** Sweep Zipf α ∈ {0.6, 0.8, 0.99, 1.2} and report sensitivity rather than asserting one value: the only citable α values found are **YCSB's default `zipfian_constant = 0.99`** ([YCSB workloada](https://gitlab.cs.washington.edu/adnana2/ycsb/-/blob/c2aadd3615dbf2f282f8d8030e330a08f0429905/workloads/workloada)) and **libCacheSim's documented example `alpha=1.0`**. The frequently quoted "0.6–1.0 for web" figure is **not sourced** and should not be stated as fact.

```python
import numpy as np
rng = np.random.default_rng(0)

def zipf_keys(n_req, n_keys, alpha):
    # numpy's zipf is UNBOUNDED, so build a truncated distribution and renormalise
    ranks = np.arange(1, n_keys + 1)
    p = ranks ** (-alpha); p /= p.sum()
    return rng.choice(n_keys, size=n_req, p=p)

def diurnal_rate(t_sec, base=1000, amp=0.6, period=86400):
    return base * (1 + amp * np.sin(2 * np.pi * t_sec / period))

def flash_crowd(keys, t_sec, onset, duration, hot_key, boost=0.3):
    m = (t_sec >= onset) & (t_sec < onset + duration)
    pick = m & (rng.random(len(keys)) < boost)
    keys[pick] = hot_key
    return keys

def popularity_shift(n_req, n_keys, alpha, shift_at):
    a = zipf_keys(shift_at, n_keys, alpha)
    b = (zipf_keys(n_req - shift_at, n_keys, alpha) + n_keys // 3) % n_keys
    return np.concatenate([a, b])
```

Two additions matter. **Pure IID Zipf has no temporal locality**, which is the classic criticism — so with probability about 0.3, replace the drawn key with a uniform draw from the last ~1000 keys. And **assign each key its own mutation rate** `λ_k` (lognormal works) so volatility genuinely varies across keys; with one global write rate the volatility feature is constant and the agent learns nothing from it.

`libcachesim.SyntheticReader(num_objects, num_of_req, obj_size, alpha, dist="zipf", seed)` is the library alternative, though its `seed` parameter is **not documented on the PyPI page** so reproducibility may need a global seed or a source read. Load generators — k6, JMeter, Locust — drive live HTTP services rather than offline replay, and are premature until Phase 8; their Zipf and ramp capabilities were **not verified during this research** and should not be asserted.

---

## The evaluation plan that survives a viva

### Protocol, in the order you must apply it

**Split chronologically, never shuffle.** Train on the first 60%, validate on the next 20%, test on the final 20%. All hyperparameter selection, reward shaping, early stopping and architecture choice happen on validation only; the test split is touched **once**. Justify the chronological split explicitly: shuffling a request trace destroys the temporal correlation structure that *is* the signal, and any shuffled split leaks future popularity into training. LRB's precedent is to use **the first 20% of each trace as a validation section for hyperparameter tuning**, with a separate warm-up period during which no metrics are recorded ([LRB](https://www.cs.princeton.edu/~wlloyd/papers/lrb-nsdi20.pdf)). Combined with the frozen-predictor split, your clean protocol is: trace[0:30%] fits predictor statistics, trace[30:80%] trains the agent, trace[80:100%] evaluates it once.

**State the leakage checklist in your write-up.** Per-key inter-write statistics used by the heuristic TTL baseline *and* by the agent's features are estimated on train only and frozen. Normalisation statistics come from train only. The volatility and predicted-TTL predictor is fitted on train only. The oracle TTL and Belady use future information and are **labelled as bounds, never as baselines**.

**Exclude a warm-up.** This is not a nicety. Hasslinger et al. discard **10% of requests** in long runs, and 10% at both the start and end of the trace, and they quantify the transient: **LRU converges in about 1,501 requests at M=1,000 and N=10⁶, while LFU is still about 1% below its maximum after 50,000 requests** ([Hasslinger et al.](https://arxiv.org/pdf/2308.02875)). A short warm-up therefore systematically favours recency policies over frequency policies. Specify warm-up two ways and report both as a sensitivity check: a fixed 10% of the test split, and "until the cache has been filled k times" with k=1 for eviction-only comparisons. ARC by contrast reports **cold-start simulation on read requests only** — a legitimate, explicitly declared alternative, as long as it is applied identically to every policy ([ARC, FAST 2003](https://www.usenix.org/legacy/events/fast03/tech/full_papers/megiddo/megiddo.pdf)).

**Sweep capacity — six sizes, not one.** Use **0.1%, 0.5%, 1%, 5%, 10%, 25% of the trace footprint in unique objects**, plotting miss ratio on a linear y-axis against log cache size. This is the field's standard unit of evidence, and single-capacity results are weak because rankings demonstrably invert: LeCaR beats ARC by up to **18× at 0.1%** cache size but is within **0.33%, and in one case −4%, at 1%** ([LeCaR](https://www-users.cselabs.umn.edu/Spring-2020/csci5980/papers/AI&ML/leCaR.pdf)); SIEVE is beaten by TwoQ and LHD at very small sizes and **is not scan-resistant on block workloads**, where it can underperform LRU ([SIEVE](https://junchengyang.com/publication/nsdi24-SIEVE.pdf)); and RLCache's dynamic TTL "improved hit rate only at larger cache sizes" while learning poor values at 1% — a result a single-capacity experiment would have concealed entirely ([RLCache](https://arxiv.org/pdf/1909.13839)). SIEVE evaluated eight sizes and presented 0.1% and 10%; S3-FIFO used the same two fractions and **skipped traces at the small size when the cache would hold fewer than 1,000 objects**. Do not assume monotone or convex behaviour when interpolating — S3-FIFO's authors note adaptive algorithms often wrongly "assume convex miss ratio curves". **Nominate in advance which capacity is "realistic" for a sidecar-plus-Redis deployment and make that your primary endpoint.**

**Use at least three structurally different traces** — a key-value trace, a CDN/web trace, and one more — plus synthetic Zipf, reporting per-trace results and never only an aggregate. One trace is not a result. State the scale gap honestly rather than letting it be discovered: SIEVE used **1,559 traces and about 247 billion requests**, S3-FIFO **6,594 traces from 14 datasets spanning 2007–2023 and about 856 billion requests**. An undergraduate project will use a handful, and saying so is better than being caught.

**Evaluate greedy.** Test-time policy is **ε = 0**; exploration at test time is not a property of the deployed policy and including it conflates learning cost with policy quality. Report the training-time exploration schedule separately, and additionally report the **online, learning-enabled variant as its own row** if you make the adaptation claim — because an agent that must explore to adapt pays a real cost that greedy evaluation hides, and RLCache's 25%-versus-10% exploration-floor result is a reportable trade-off rather than a nuisance. SB3's own guidance: evaluate with a **separate test environment**, average over roughly **5 to 20 test episodes**, use `deterministic=True`, and rely on evaluation runs rather than training curves because "training curves underestimate true performance" ([SB3 RL Tips](https://stable-baselines3.readthedocs.io/en/master/guide/rl_tips.html)).

**Run ten seeds and report intervals, not points.** SB3 says to do several runs per configuration but gives no number. Agarwal et al. observe that deep RL papers "typically use 3–10 runs per task", recommend interval estimates that work in that regime, and note that median confidence intervals only became tight at roughly **50–100 runs** in their Atari 100k study — so they treat the common "20–30 runs is enough" rule as optimistic ([Agarwal et al., arXiv:2108.13264](https://arxiv.org/pdf/2108.13264v4)). Ten seeds is the defensible minimum; it is explicitly *not* enough for tight medians, which is precisely why interval estimates are required. Note the structural asymmetry you must state: deterministic baselines (LRU, LFU, FIFO, ARC, 2Q, SIEVE, S3-FIFO, W-TinyLFU as usually configured) have **zero run-to-run variance on a fixed trace**, so their variability comes from trace choice, not seeds. The correct structure is therefore per-seed error bars for the DQN and per-trace error bars for everything else. The protocol SB3 *does* specify combines cleanly: five-plus training seeds, each evaluated over 5–20 deterministic test episodes on a separate environment, so **10 seeds × 20 eval episodes = 200 evaluation episodes per configuration.**

**Give the baselines an equal, documented tuning budget** on the validation split — W-TinyLFU's window size, S3-FIFO's S fraction and move-to-main threshold, 2Q's queue fractions, SLRU's segment count, the fixed-TTL sweep, the placement thresholds — and state the budget in requests or trials. ARC's paper offers the gold-standard device here: it compared itself against **offline-tuned LRU-2, 2Q and LRFU with parameters chosen per trace *and* per cache size**, deliberately handicapping itself. Include at least one offline-tuned baseline your DQN is not allowed, and say so. That converts the strongest available criticism into a strength. S3-FIFO's authors explicitly **warn against tuning on evaluation traces**.

### Metrics, defined as counted events before you run anything

The single biggest validity threat is that hit rate, memory utilisation and eviction count are **all trivially gameable by the TTL and placement actions**, so each must be paired with the quantity it trades against and reported jointly.

**Object hit ratio** OHR = reads served from cache / all reads. **Byte hit ratio** BHR = bytes served from cache / bytes of all read responses. Report both; they can move in opposite directions when size-aware actions exist, and a reviewer will ask which one the gain lives in. The generalisation is **value hit ratio**: unit values give OHR, size values give BHR ([Hasslinger et al.](https://arxiv.org/pdf/2308.02875)). Papers choose deliberately — LRB's primary metric is **byte** miss ratio because CDNs pay WAN bandwidth, with object miss ratio appearing in only one prototype experiment (**2.6% for LRB versus 5.7% for ATS**).

**The three-way fresh / stale / miss classification is mandatory for you**, because a two-way hit/miss split is insufficient once TTL is an action. A read is a **fresh hit** if served from cache and the underlying value has not been written since the cached copy was created; a **stale hit** if served from cache but the value *has* been written since; a **miss** otherwise. Then OHR = (fresh + stale) / reads and **stale-read rate = stale / reads**. Also report **staleness conditional on hit** = stale / (fresh + stale), and the **staleness age distribution** (mean and p95 of time since the served value was superseded) — because one 10-second-stale read is not equivalent to one 2-hour-stale read. **No single source gives a canonical formal definition of stale-read rate for key-value caches**; the TTL modelling literature treats all within-TTL hits as valid and does not separate fresh from stale. This three-way classification is your own operational definition and must be declared as such.

**Backend/origin load** is counted at the backend boundary, not inferred: it is **not** simply `(1 − OHR) × reads` once write-through, refresh-ahead or both-tier placement exist. Report it as an absolute count and as **requests per 1,000 client reads** so runs of different length are comparable.

**Latency**: mean, p50, p95, p99 and p99.9 of end-to-end service time, reported **separately for the hit path and the miss path** plus the overall mixture. Reporting only the mean hides exactly the thing RL inference adds — a fixed per-decision cost that shows up in the tail of the *hit* path, where there is no origin latency to hide behind. LRB's P99 was flat only *because* origin latency dominated.

**Memory**, capacity-normalised as bytes resident / bytes configured, per tier, with **total configured capacity held equal across policies**. And follow LRB: **subtract each policy's metadata overhead from its usable capacity.** A DQN keeping per-key feature vectors (recency, frequency, size, EWMA write rate, last-write timestamp — easily 40–60 bytes) is consuming capacity LRU does not, and if that is not charged the comparison is invalid. LRB reported metadata **under 3% of cache size in every configuration**, with per-object overhead from about **25 bytes** for single-request objects to about **214 bytes** for objects with 32 or more requests, and explicitly flagged the one baseline (Adaptive-TinyLFU) whose overhead was unreported so the comparison could be read correctly.

**Eviction accounting**: eviction rate per 1,000 requests, and churn/thrash rate as the fraction of evicted objects requested again within the next W requests (report at W = 1× and 10× cache size in objects). Raw eviction count is **not comparable across policies with different TTLs**, so count **capacity evictions and TTL expirations as separate counters**.

**TTL decision behaviour**: the distribution of chosen TTLs (histogram and median), plus TTL error against the oracle TTL — mean signed error (is the agent systematically over- or under-caching?), mean absolute error, and the **over-TTL fraction**, the share of decisions where chosen TTL exceeded the time to the next write, which is exactly the fraction of insertions that *can* produce stale reads.

**Placement behaviour**: fraction of insertions to local / Redis / both, local-tier hit share, and placement regret against the placement oracle.

**Cumulative reward** is a training diagnostic, not a result. Report **undiscounted episodic return** if you report it at all, because discounting is a learning device and a γ-discounted return is incomparable across any change to γ, episode length or reward scale. Crucially: **reward cannot be compared to LRU at all**, because LRU has no reward function. Any table placing "cumulative reward" in a column next to LRU and LFU is a methodological error a reviewer will spot immediately. Reward belongs in training curves and ablations only.

**Six metrics that are not comparable across policies here, and the fix for each.** Hit rate when TTL differs — fix with the (OHR, stale-read rate) Pareto plot and claim only dominance in that plane. Hit rate when total capacity differs — hold Σ capacity constant and charge metadata. Eviction count across different TTLs — separate capacity evictions from expirations. Memory utilisation as a "higher is better" metric — it is not; 100% utilisation of an oversized cache is worse than 60% of a right-sized one, so report it only as a diagnostic alongside the MRC. Cumulative reward across policies — not comparable at all. And **decision-quality metrics as evidence of system benefit** — RLCache is the cautionary case: its eviction **F1 "greatly exceeded LRU and FIFO, approaching 1.0" yet the F1 gains did not raise hit rate at all**, because evicting many items at once gave high precision and lowered hit rate ([RLCache](https://arxiv.org/pdf/1909.13839)). Always pair a decision-quality metric with the outcome metric; never report the former alone. LRB's "good decision ratio" of **74–86%** is the positive version of the same idea, reported alongside its miss ratios.

### Statistics

Run **IQM with 95% stratified bootstrap confidence intervals and performance profiles via `rliable`** as the primary analysis, plus paired Wilcoxon signed-rank with Holm correction and a bootstrap CI on the difference for head-to-head claims.

Agarwal et al.'s core finding is that "most results compare point estimates of aggregate scores and ignore the uncertainty from using a finite number of training runs", and that in an Atari 100k case study the conclusions from point estimates "differed substantially" from a fuller analysis, with further discrepancies on re-analysing ALE, Procgen and DeepMind Control Suite ([Agarwal et al.](https://arxiv.org/abs/2108.13264)). **IQM** discards the bottom and top 25% of runs and averages the middle 50%, using about `⌊NM/2⌋` runs across N runs on M tasks; it is robust to outliers unlike the mean and **more statistically efficient than the median**, giving much smaller CIs and detecting improvements with fewer runs. **Stratified bootstrap CIs** resample runs with replacement independently within each task; use **percentile intervals** (2.5th and 97.5th), which performed well from about N=10 runs, while **BCa intervals were less effective in the few-run regime**. Use **50,000 resamples for aggregate metrics and 2,000 for pointwise bands and probability of improvement**. **Performance profiles** F̂(τ) = (1/M)Σ(1/N)Σ1[x > τ] are an unbiased estimator in which a single outlier run can shift the curve by at most 1/(MN). **Probability of improvement** is computed from the Mann-Whitney U statistic with ties counted as one half, and the reading is that significance requires the CI to exclude 0.5 while **an upper CI above 0.75 indicates a meaningful result**. And the explicit anti-recommendation: **"Avoid significance tests such as p < 0.05. When intervals overlap, compute intervals for the difference between algorithms instead."** Also: do not rely on fixed random seeds for reproducibility, and publish scores for all individual runs.

```python
# analysis.py
import numpy as np
from rliable import library as rly, metrics, plot_utils

# rliable expects each algorithm -> a (num_runs x num_tasks) matrix.
# Here: task = (trace, cache size) pair; run = seed.  3 traces x 6 capacities = 18 tasks.
# Normalise per task so traces are comparable. Belady-normalised is the caching analogue
# of human-normalised score and makes the optimality gap directly interpretable:
#     score = (mr_LRU - mr_policy) / (mr_LRU - mr_Belady)
scores = {"DoubleDuelingDQN": dqn_mat,     # (10, 18)
          "Bandit(gamma=0)":  bandit_mat,
          "TabularQ":         tabq_mat,
          "SIEVE":            np.tile(sieve_vec, (10, 1)),   # deterministic: variance 0
          "S3FIFO":           np.tile(s3_vec,    (10, 1))}

aggregate_func = lambda x: np.array([
    metrics.aggregate_median(x), metrics.aggregate_iqm(x),
    metrics.aggregate_mean(x),   metrics.aggregate_optimality_gap(x)])
estimates, cis = rly.get_interval_estimates(scores, aggregate_func, reps=50_000)
plot_utils.plot_interval_estimates(
    estimates, cis, metric_names=["Median", "IQM", "Mean", "Optimality Gap"],
    algorithms=list(scores), xlabel="Belady-normalised score")
```

`pip install -U rliable`. The API is `rly.get_interval_estimates(score_dict, aggregate_func, reps=...)`, `rly.create_performance_profile(score_dict, thresholds)`, `metrics.aggregate_median / aggregate_iqm / aggregate_mean / aggregate_optimality_gap / probability_of_improvement`, and `plot_utils.plot_interval_estimates / plot_probability_of_improvement / plot_sample_efficiency_curve / plot_performance_profiles` ([rliable on PyPI](https://pypi.org/project/rliable/)).

For the head-to-head claims, pair observations by task since every policy sees the same traces, and use **Wilcoxon signed-rank** as the default rather than a paired t-test: with about 18 paired tasks, normality of the differences is untestable in practice and miss-ratio differences are skewed and bounded. Report the paired t-test only as secondary confirmation when a normal-quantile plot of the differences looks acceptable. Report **Cohen's d_z** alongside, **and the plain absolute difference in miss ratio** — a 0.3-percentage-point improvement with d = 1.2 is still 0.3 percentage points, and saying so pre-empts the "statistically significant but practically irrelevant" objection. Then compute the **bootstrap CI on the difference**, which is what Agarwal et al. actively prefer over a p-value: resample tasks and seeds within task, 10,000-plus times, and report the 2.5/97.5 percentile interval. If it contains zero, the claim fails, and your write-up should say so.

**Handle multiple comparisons deliberately.** You will run roughly one test per baseline per metric per capacity — dozens of tests, several of which will be "significant" by chance at α = 0.05. Nominate a **single primary endpoint in advance** (object miss ratio at the realistic capacity, DQN versus the best non-oracle baseline), treat everything else as secondary and exploratory, apply **Holm-Bonferroni** across the family of primary head-to-head tests (uniformly more powerful than plain Bonferroni at the same family-wise error rate), and prefer the interval-estimate figure over a table of asterisks. Note two honest caveats: the paired-t-versus-Wilcoxon choice and Holm-Bonferroni rest on standard practice rather than a source retrieved in this research, so cite a nonparametric statistics text and Holm (1979); and **Agarwal et al. do not address the caching-specific asymmetry of deterministic baselines with zero within-task variance**, so the mapping of task and run above is an inference you should defend explicitly rather than present as established practice.

Finally, **also report the caching field's own convention** so systems reviewers can read your work: box plots of miss-ratio reduction across traces with P10/P25/median/mean/P75/P90, exactly as SIEVE and S3-FIFO do. SIEVE uses P25–P75 boxes, P10–P90 whiskers and a triangle for the mean. The standard normalised form is **miss-ratio reduction from a reference policy**, `(mr_ref − mr_algo)/mr_ref`, with the denominator switched to `mr_algo` when the algorithm is worse so the metric stays in [−1, 1]; both SIEVE and S3-FIFO use FIFO as the reference. Reporting both the RL-community statistics and the systems-community distribution plots costs one extra figure and makes your work legible to both examiners. And copy SIEVE's effect-size honesty: its authors note mean reductions **look small because of the number of traces** and argue explicitly that 1.5% is significant at that scale, rather than hiding behind significance.

### The ablations that make the novelty claim testable

**Prediction-input ladder.** Six strict-subset state representations, all trained with identical budget, architecture (modulo input width), hyperparameters and seeds. S0: capacity and occupancy only — the floor. S1: plus recency and frequency, which is what LRU and LFU see; **beating S1 is the minimum bar for "the extra features matter"**. S2: plus object size, what GDSF sees. S3: plus observed write-rate / volatility history. S4: plus predicted next-write time / predicted TTL — the learned prediction input. S5: the full state. **Declare the success criterion in advance**: S4/S5 must beat S3 with a difference-CI excluding zero on the primary endpoint, *and* the improvement must be in the direction the mechanism predicts — better TTL calibration, meaning lower over-TTL fraction and lower TTL MAE against the oracle, not merely a higher hit rate. If hit rate rises without TTL calibration improving, the prediction input is not doing what you claim, and you should report that.

Add the **predictor-degradation sweep** alongside, following the learning-augmented caching study, which varied **training-data size from 0.01% to 100%** and measured a "prediction usage" quantity — how much an algorithm follows its predictor — because that helps explain performance ([Robust Learning-Augmented Caching, arXiv:2106.14693](https://arxiv.org/pdf/2106.14693)). That study's cautionary result is the reason this ablation matters: in the same framework, PARROT-CACHE "significantly outperforms all algorithms" and sometimes approaches OPT, while **PARROT-REUSE "performs worse and sometimes lags LRU"** — two predictors, opposite outcomes. The same study found predictors trained on only 1% of the data "often fall back to MARKER-level performance" because "the predictors overfit to severely limited training data".

**Joint-action ablation — this is the critical one, because joint action is your stated novelty.** Four arms, same budget and seeds. **A: Joint**, one network over the 45-action space — your proposal. **B: Independent**, three separate agents, one per dimension, each with its own reward and no coordination; this is RLCache's multi-agent arm, which **failed to converge with agents issuing contradictory actions**, and if it fails here too that *is* a result supporting A, provided the budget was genuinely equal. **C: Fixed-dimension**, three sub-arms each fixing one dimension to its best heuristic while learning the other two (fix TTL to the best fixed value; fix eviction to SIEVE or S3-FIFO; fix placement to the best threshold heuristic). **C is the most informative arm, because it attributes the gain to specific dimensions — and if "fix TTL, learn eviction+placement" matches the full joint agent, the TTL action contributes nothing and the joint-action novelty claim is substantially weakened. That is the result most likely to actually occur, and you should be prepared to report it.** **D: Sequential/hierarchical**, deciding placement first, then TTL conditioned on placement, then priority; this tests whether the benefit comes from *joint* optimisation or merely from *conditioning*.

Success criterion: A beats the best of B, C and D with a difference-CI excluding zero, **and you show why** — a measurable interaction, such as the agent choosing shorter TTLs for objects it places locally, which no independent agent could learn. The cheapest convincing evidence is a table of the **empirical joint distribution over (placement, TTL bucket) in arm A versus the product of the marginals from arm B**: if they differ, the dimensions are genuinely coupled rather than merely co-located. Also report action-space size and learning curves per arm, because a joint space is the product of its dimensions and slower learning is the expected cost; if A wins only after far more samples than B, say so.

Note that **no source prescribes an ablation protocol for multi-dimensional cache control**; the ladder and the four arms are a construction informed by RLCache's single precedent, and RLCache is a 2019 arXiv preprint in thesis form rather than a peer-reviewed venue paper, so cite it as the closest prior attempt and as a source of cautionary negative results, not as methodological authority.

### The adaptation experiment, which makes your online-adaptation claim falsifiable

As written, "online policy adaptation" is unfalsifiable. It becomes a real experiment with an injected, timestamped shift and three measured quantities, compared against **adaptive non-learned baselines (ARC, W-TinyLFU, LeCaR, AIMD-TTL), not against LRU.**

Design four shift types, each injected at a known request index t*, each run with parameters frozen as of t* and no retuning. **Popularity permutation** permutes the Zipf rank assignment so the hot set changes while the distribution shape is identical, isolating adaptation from distribution-shape learning; use LeCaR's retention knob, holding **90% of the working set** across the shift for a mild version and 0% for a hard one. **Flash crowd** gives a small key set a large traffic share for a bounded window then decays, measuring both ramp-up and *release* — does the agent keep hoarding dead-hot keys? **Diurnal shift** varies rate and skew with a fixed period over several cycles, testing whether the agent learns the periodicity or merely tracks it, which you test by comparing the first cycle's recovery with the third's. And **write-rate shift**, specific to your project and the most load-bearing, because TTL is an action: increase per-key write rate tenfold at t*. A fixed-TTL baseline's staleness jumps and stays jumped; a competent TTL policy should cut TTLs. **If your DQN does not visibly cut TTLs here, the TTL action is not doing work.**

LeCaR's reusable phase-change protocol: a cache of **50 entries, a universe of 2,000 pages, a working set of 30 pages, with 90% of the working set retained across phases**, and synthetic traces alternating LRU-favouring and LFU-favouring sequences with **0.5% noise** at cache size 500.

Measure, per policy, on a time-resolved basis with a fixed sliding window (hit ratio over the last 10,000 requests): **pre-shift steady state** h_pre; **dip depth** = h_pre − min over the post-shift window, as absolute percentage points and as a fraction of h_pre; **recovery time** in requests and seconds from t* until the windowed hit ratio returns within a pre-declared tolerance (95%) of the *new* steady state, measured far after the shift; **cumulative regret** = Σ over the post-shift window of (reference hit ratio − policy hit ratio), where the reference is a policy retrained on the post-shift distribution or the TTL/placement oracle — this is the single number that makes "adapts better" quantitative; **area under the dip**, the integral of the shortfall below the new steady state, which is less sensitive to the tolerance threshold than recovery time alone; and the **stale-read spike** for the write-rate shift. **No source defines "time-to-recover" or "dip depth" formally for caching**, and no standardised named benchmark for cache workload-shift evaluation exists — nothing analogous to ALE for RL — so these definitions are yours and must be stated precisely with the tolerance fixed before running.

Report one figure per shift type (hit ratio versus request index, the shift marked by a vertical line, one line per policy, bands over seeds) plus one table of (dip depth, recovery time, cumulative regret). Run **both** frozen-weights greedy and online-learning-enabled, and report both — the gap between them *is* the value of online adaptation, and reporting only the online number invites the objection that the baselines were not allowed to adapt either.

What would actually support the claim: the DQN shows **smaller cumulative regret than ARC, W-TinyLFU and LeCaR on at least two of the four shift types, with CIs excluding zero, and no worse steady-state performance before the shift.** A faster recovery bought by permanently worse steady-state behaviour is not an adaptation win.

This is also the single experiment most likely to make your project credible, because both RLCache and the Demystifying paper identify workload shift as *the* discriminating condition for RL in systems ([RLCache](https://arxiv.org/pdf/1909.13839); [Demystifying RL](https://arxiv.org/pdf/2201.05560)).

### Overhead, reported the way LRB reported it

LRB sets the standard because it reported overhead in a way that could have embarrassed it and did not: **GBM training about 300 ms on typical CDN server hardware; prediction over 64 eviction candidates about 30 µs; no GPU or TPU required; throughput 11.66 → 11.72 Gbps; peak CPU 9% → 16% against 12% for B-LRU; peak memory 39 GB → 36 GB; metadata under 3% of cache size in every configuration; P90 latency 110 → 72 ms and P99 unchanged at 295 ms** ([LRB](https://www.cs.princeton.edu/~wlloyd/papers/lrb-nsdi20.pdf)). Meanwhile RLCache **explicitly did not address the latency overhead of RL at all** ([RLCache](https://arxiv.org/pdf/1909.13839)). Be LRB, not RLCache.

Your overhead table needs one row per policy — **including every baseline, because baselines have overhead too and showing theirs is what makes the comparison credible** — with: per-decision inference latency at p50/p95/p99 in microseconds, measured both in a microbenchmark and in-path, stating batch size, whether inference is on the request path, the framework and the CPU model; **decisions per request**, which is critical and often hidden (LRB's 30 µs covers 64 candidates; RLCache's eviction agent "scans the whole cache at each eviction step", which is not deployable, and flagging that difference is a cheap credibility win); model parameter count and bytes in fp32 and quantised, plus working memory, **plus replay buffer size if learning online**, which is often the largest term and easy to forget; **per-object metadata bytes for every policy** (LRU about two pointers; SIEVE one bit plus a list node; S3-FIFO two bits plus queue position plus a 4-byte ghost-queue fingerprint; W-TinyLFU the count-min sketch; your DQN 40–60 bytes of per-key feature state); training cost in wall-clock hours, requests consumed and hardware, **plus the break-even point** — the number of requests before the policy matches the best heuristic, which is the honest way to express "how long until this pays for itself"; and throughput at 1, 2, 4 and 8 threads with turbo disabled and threads pinned, following SIEVE's measurement hygiene (it also subtracted no-op cache overhead when counting instructions with `perf stat`). If your DQN uses a single shared model behind a lock, inference will serialise — report it.

**Then re-run the headline comparison with each policy's capacity reduced by its metadata, and report whether the win survives. If it does not, that is the finding.**

And report the net-latency arithmetic explicitly, as in correction seven. The good news from the measurements: a 20,500-parameter policy is about **82 KB in float32**, fits in L2 cache, and the measured numpy forward pass is **13.6–15.4 µs** — roughly **5% of a networked Redis GET and about 35% of a Unix-socket Redis GET** — and the decision is only needed on a miss or fill, never on the hot L1-hit path, so the amortised cost over the full request mix is far lower. The answer to "can it run inline?" is an unambiguous yes. **Note that the research could not obtain primary-source latency figures for small-MLP inference under PyTorch versus ONNX Runtime**, so TorchScript and ONNX figures are not measured; measure all three on your own hardware (the benchmark is about fifteen lines) and report your own numbers rather than borrowing anyone's. The simplest, fastest serving path for a three-layer MLP is to extract the weights and do the forward pass in numpy, eliminating the torch import and dispatch entirely:

```python
import numpy as np
w = [p.detach().numpy().copy() for p in q_net.parameters()]       # W1,b1,W2,b2,W3,b3
W1, b1, W2, b2, W3, b3 = w[0].T, w[1], w[2].T, w[3], w[4].T, w[5]

def q_values(obs: np.ndarray) -> np.ndarray:        # measured 13.6-15.4 us
    h = np.maximum(obs @ W1 + b1, 0.0)
    h = np.maximum(h  @ W2 + b2, 0.0)
    return h @ W3 + b3
```

Whichever path you choose, **ship the observation-normalisation constants inside the checkpoint**. A train/serve normalisation mismatch is the commonest silent policy-degradation bug in deployment: it produces no error, just quietly bad decisions.

```python
torch.save({"model": q_net.state_dict(), "obs_dim": obs_dim, "n_actions": n_actions,
            "obs_mean": obs_mean, "obs_std": obs_std}, "policy.pt")
```

### The twelve criticisms, and your pre-emption for each

Every one of these has been made in print. Write a threats-to-validity section that names each, states what you did, and concedes what remains.

| Criticism | Your pre-emption |
|---|---|
| **Weak baselines** — the most lethal and most applicable | Implement Tier 1 (2Q, ARC, W-TinyLFU, S3-FIFO, SIEVE) plus LeCaR from libCacheSim; present LRU/LFU as **floors**, using that word |
| **You tuned your method but not the baselines** | Document an equal stated tuning budget per baseline on validation, and include at least one *offline-tuned* baseline your DQN is not allowed |
| **Single trace** | Three structurally different public traces plus synthetic; per-trace results, never only an aggregate; state the scale gap versus 1,559 and 6,594 traces as an explicit limitation |
| **Gains disappear at realistic cache sizes** | Full MRCs over six capacities; nominate "realistic" in advance and make it the primary endpoint |
| **No overhead accounting** | The full overhead table, metadata charged against capacity, and the net-latency arithmetic |
| **Simulation only** | Run the *same* trace segment at a matching capacity in both simulator and Redis deployment and report the agreement — SIEVE **cross-checked simulator against prototype on 60 randomly selected traces** and reached the same conclusions. State what the simulator cannot model: network variance, Redis internals, eviction under memory pressure, serialisation cost, connection pooling |
| **Trace replay misses feedback effects** — the trace was generated under a *different* cache, so the request sequence is not what it would be under your policy | State the open-versus-closed-system assumption explicitly; note that client retries, timeouts and backend queueing are unmodelled; use the live load generator as the partial answer; if feasible, run one closed-loop experiment where client think-time depends on measured latency. SIEVE's own simulation is "a closed system with instant on-demand fill"; the TTL model assumes read-only data and excludes write-conflict misses ([Jung et al.](https://people.csail.mit.edu/awberger/papers/modeling_ttl_based_internet_caches_infocom2002.pdf)) |
| **Your metric is gameable** | Three-way fresh/stale/miss accounting and the (hit ratio, stale-read rate) Pareto plot as the primary result; equal total capacity; metadata charged |
| **Point estimates from a handful of runs** | IQM plus stratified bootstrap CIs plus performance profiles via `rliable`; difference-CIs rather than p-values; Holm correction on the primary family; all per-run scores published |
| **Overfitting to the trace** | Chronological splits with the test split touched once; training-data-size sweep; predictor-degradation sweep; cross-trace generalisation (train on A, test on B) reported **even though it will look worse** |
| **It only works in a regime nobody deploys** | Sweep the sidecar:Redis ratio over {1%, 5%, 10%, 25%} and report whether the placement gain is ratio-dependent |
| **Your adaptation claim is asserted, not measured** | The four injected shifts with dip depth, recovery time and cumulative regret against adaptive baselines, with both frozen and online variants |

Two framing points to carry into your introduction. First, state the 2026 burden of proof yourself before an examiner does: not "beat LRU" but "beat a thirty-line FIFO variant with no per-object metadata, no training, no inference cost and 2–6× the throughput" — then either meet it or narrow the claim. Second, there is no single dedicated reproducibility-critique paper for ML-in-caching comparable to the well-known critiques in recommender systems; the criticisms above are distributed across the evaluation and related-work sections of S3-FIFO, SIEVE, PFOO, LRB and Hasslinger et al., plus the one dedicated experimental study (Robust Learning-Augmented Caching). If you need a single citable critique, use that study plus S3-FIFO §2 and §6, and say that the absence of a dedicated critique paper is itself a feature of the field.

### The thirteen artefacts

If all thirteen exist and are generated from one results CSV, your evaluation is defensible at undergraduate level and well above it.

**Tables.** T1 baseline inventory (policy, tier, implementation source, parameters, tuning budget, per-object metadata bytes). T2 primary results at the realistic capacity (OHR, BHR, stale-read rate, origin requests per 1k reads, mean/p95/p99 latency, capacity evictions per 1k, TTL expirations per 1k, with IQM and 95% CI for stochastic policies). T3 head-to-head statistics (difference, 95% bootstrap CI on the difference, Wilcoxon p, Holm-adjusted p, Cohen's d_z, probability of improvement with CI). T4 headroom (best baseline, DQN, each bound, and fraction of headroom captured). T5 overhead. T6 the metadata-charged re-run of T2. T7 adaptation (per shift per policy). T8 ablations (S0–S5 and arms A–D, each with primary endpoint, CI, TTL MAE and over-TTL fraction). T9 simulation-versus-deployment agreement.

**Figures.** F1 **miss-ratio curves**, one panel per trace, one line per policy, Belady as a floor line — the single most important figure. F2 **hit-rate/staleness Pareto frontier**, with the fixed-TTL ladder as a swept curve, your DQN as a point or curve, and oracle TTL as the zero-staleness bound — **this is where your actual claim lives.** F3 rliable interval estimates. F4 performance profiles. F5 probability of improvement. F6 box plots of miss-ratio reduction across traces in the SIEVE/S3-FIFO house style. F7 adaptation time series, one panel per shift. F8 latency CDF and tail from the deployment, hit path and miss path separately. F9 tier-ratio sensitivity. F10 predictor-degradation curve. F11 training curves — **appendix only, clearly labelled a training diagnostic and not a comparison.**

---

## The real-system demo: where the agent sits, and what Redis cannot do

### The stack: six containers, each earning its place

```yaml
# docker-compose.yml
name: rl-cache-demo

services:
  db:                                   # the thing the cache is protecting
    image: postgres:17.5
    environment: { POSTGRES_PASSWORD: lms, POSTGRES_DB: lms }
    volumes:
      - ./sql/schema.sql:/docker-entrypoint-initdb.d/00-schema.sql:ro
      - ./sql/seed.sql:/docker-entrypoint-initdb.d/01-seed.sql:ro
    command: >
      postgres -c max_connections=100
               -c log_min_duration_statement=0
               -c shared_preload_libraries=pg_stat_statements
    healthcheck: { test: ["CMD-SHELL","pg_isready -U postgres -d lms"], interval: 5s }

  redis:                                # shared L2
    image: redis:8.6-alpine
    command: ["redis-server", "/usr/local/etc/redis/redis.conf"]
    volumes: ["./redis/redis.conf:/usr/local/etc/redis/redis.conf:ro"]
    ports: ["6379:6379"]

  lms-api:                              # owns the L1 sidecar, calls the agent
    build: ./services/lms_api
    environment:
      REDIS_URL: redis://redis:6379/0
      DB_DSN: postgresql://postgres:lms@db:5432/lms
      AGENT_URL: http://rl-agent:9000
      PREDICTOR_URL: http://predictor-mock:9100
    depends_on: [db, redis]
    ports: ["8000:8000"]

  rl-agent:                             # YOUR component
    build: ./services/rl_agent
    environment: { MODEL_PATH: /models/dqn.onnx, MODE: shadow, EPSILON: "0.02" }
    volumes: ["./models:/models"]
    ports: ["9000:9000"]

  predictor-mock:                       # STAND-IN for the teammate's LSTM/ARIMA
    build: ./services/predictor_mock
    ports: ["9100:9100"]

  prometheus:
    image: prom/prometheus:v3.4.1
    volumes: ["./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro"]
    ports: ["9090:9090"]
  redis-exporter:
    image: oliver006/redis_exporter:v1.72.1
    environment: { REDIS_ADDR: redis://redis:6379 }
  grafana:
    image: grafana/grafana:11.6.1
    environment: { GF_AUTH_ANONYMOUS_ENABLED: "true", GF_AUTH_ANONYMOUS_ORG_ROLE: Admin }
    ports: ["3000:3000"]

  k6:
    image: grafana/k6:0.57.0
    profiles: ["load"]                  # does not run by default
    volumes: ["./load:/scripts:ro"]
    command: ["run", "/scripts/lms_zipf.js"]
```

Redis Open Source **8.6.0** was released 2026-02-10, with 8.4.0 GA on 2025-11-18 and 8.0 GA on 2025-05-02; from 8.0 the licence is a choice of AGPLv3, RSALv2 or SSPLv1, "Redis Community Edition" was renamed "Redis Open Source", and the former Redis Stack modules were folded into core ([Redis version guide](https://unanswered.io/guide/redis-latest-version-release-dates-and-updates)). Treat 8.6.x as the pinnable floor, not necessarily the newest tag. **The other image tags above were not verified as current for October 2026 and are illustrative** — resolve them at build time.

Why each piece matters. **Postgres, not SQLite**: an in-process SQLite makes a cache miss nearly free, which destroys your reward signal; a networked Postgres with `log_min_duration_statement=0` gives a real, measurable miss cost and a real backend-load telemetry channel through `pg_stat_statements` and connection count. **A separate `rl-agent` container** makes the interface explicit and lets you demo "cache with agent" versus "cache with static TTL heuristic" by flipping one environment variable — that A/B switch is your whole evaluation. **`predictor-mock` emitting a known synthetic process** (sinusoidal diurnal rate plus exam-week spikes, with volatility correlated to a controlled row-update process) is strictly better than a real predictor would be right now, because ground truth is available and you can *verify* that the agent reacts correctly to predictor input — a validation that becomes impossible once a real LSTM with unknown error structure is substituted. Keep the mock as a permanent test fixture. **k6 with a Zipf key distribution**, because cache research under uniform load is meaningless. **`redis-exporter`** so you do not hand-roll `INFO stats` scraping for Grafana — though the agent still reads `INFO` directly for its state vector, avoiding a Prometheus round trip.

A schema that produces realistic skew and realistic query cost:

```sql
CREATE TABLE courses   (course_id SERIAL PRIMARY KEY, code TEXT UNIQUE, title TEXT, dept TEXT);
CREATE TABLE students  (student_id SERIAL PRIMARY KEY, index_no TEXT UNIQUE, name TEXT, year INT);
CREATE TABLE enrolments(student_id INT REFERENCES students, course_id INT REFERENCES courses,
                        PRIMARY KEY (student_id, course_id));
CREATE TABLE results   (student_id INT, course_id INT, assessment TEXT,
                        marks NUMERIC(5,2), updated_at TIMESTAMPTZ DEFAULT now(),
                        PRIMARY KEY (student_id, course_id, assessment));
CREATE INDEX ON results (course_id, updated_at);
-- deliberately expensive read the cache exists to protect:
CREATE VIEW course_leaderboard AS
  SELECT course_id, student_id, AVG(marks) avg_marks FROM results GROUP BY course_id, student_id;
```

**Skip Kubernetes.** Nothing in your evaluation needs a scheduler, autoscaling or a service mesh. In Kubernetes terms a sidecar cache is a second container in the same Pod sharing the network namespace, reachable at `127.0.0.1`, co-scheduled and co-lifecycled, with native sidecars (an init container with `restartPolicy: Always`) available from 1.28 — **but this description is standard semantics as understood, not verified against primary Kubernetes documentation in this research, so cite the Kubernetes Pod docs yourself.** The properties that matter for *measurement* are that the local tier is per-instance and unshared, costs no network hop, and dies with the instance. Compose gives all three, and an in-process L1 is *stronger* co-location than a sidecar container — it is the degenerate, lowest-latency case of the pattern. Say exactly that, include a short illustrative Pod spec as future work, and spend the saved week on the offline-RL validation where the marks actually are. The cheap way to surface the one genuinely interesting distributed problem is **two `lms-api` replicas behind nginx**, which exposes per-instance L1 caches diverging and invalidation having to fan out — about an hour of work versus days for Kubernetes.

**On budget.** The whole stack runs on a laptop with 8–16 GB of RAM, consistent with RLCache's 16 GB machine. Keep your LKR 60,000 as contingency for a single short-lived cloud VM (4 vCPU / 8 GB for a week) if you need a clean machine for final measurement runs free of laptop thermal throttling — **throttling is a genuine confound for latency-based rewards.** Prefer a provider with free egress, since the traces are already local.

### What Redis can and cannot do — including the eviction-priority problem

Redis gives you exactly two of the three things your proposal needs natively.

**Per-key TTL is first-class.** `EXPIRE key seconds` sets a timeout, and keys with a timeout are called *volatile*. Redis stores expiry as an **absolute Unix timestamp** (milliseconds since 2.6), so time passes while the instance is down and clock jumps affect expiry — an RDB moved between machines with large clock skew can load already-expired keys. Two expiry mechanisms exist: **passive/lazy** (the key is removed when a client accesses it after the timeout) and **active** (periodically, Redis tests a few keys at random among those with an expiration and deletes the expired ones). `EXPIRE` options are mutually exclusive — `NX`, `XX`, `GT`, `LT` — with a non-volatile key treated as having infinite TTL for `GT`/`LT`. `PERSIST` removes the timeout. Critically for your cache layer: **`DEL`, `SET`, `GETSET` and all `*STORE` commands clear the TTL, while in-place mutators (`INCR`, `LPUSH`, `HSET`) keep it**, and `RENAME` transfers it. `EXPIRE` with a non-positive value **deletes the key and fires a `del` keyspace event, not `expired`**. Accuracy is 0–1 ms from 2.6 onward and `EXPIRE` is O(1) ([Redis EXPIRE](https://redis.io/docs/latest/commands/expire/)).

**Global eviction policy is configurable.** `maxmemory-policy` takes `noeviction`, `allkeys-lru`, `allkeys-lrm`, `allkeys-lfu`, `allkeys-random`, `volatile-lru`, `volatile-lrm`, `volatile-lfu`, `volatile-random`, `volatile-ttl`. `volatile-ttl` evicts the keys with the **shortest remaining TTL**. `allkeys-lrm` and `volatile-lrm` are **new in Redis 8.6**: identical to LRU but the timestamp updates only on writes. Redis LRU is **approximated** — it samples a small number of random keys and evicts the longest-idle one, with `maxmemory-samples` defaulting to **5**, and from 3.0 a pool of good candidates is retained across samples. LFU (4.0+) uses a probabilistic **Morris counter** of a few bits per object plus a decay period, with defaults saturating at roughly one million requests and decaying every minute; `lfu-log-factor` 10 reaches 255 at about 1M hits while 100 needs about 10M. **All `volatile-*` policies behave like `noeviction` when no key has a TTL**, and under `noeviction` writes that add data return an error while reads still work. Replica and AOF output buffers are **not counted** toward `maxmemory` ([Redis key eviction](https://redis.io/docs/latest/develop/reference/eviction/)).

**But there is no native per-key eviction priority.** The eviction documentation describes eviction as driven **solely** by the globally selected policy using sampled LRU/LRM/LFU metadata or remaining TTL, with no per-key priority and no override. You must emulate it, and you must say so.

```conf
# redis/redis.conf -- deliberately small so eviction actually fires in a demo
maxmemory 128mb
maxmemory-policy allkeys-lfu
maxmemory-samples 10              # closer to true LRU/LFU, cheap at this scale
lfu-log-factor 10
lfu-decay-time 1

appendonly no                     # it is a cache, not a system of record
save ""                           # no RDB snapshots: avoids fork latency spikes
notify-keyspace-events Egx        # expired + evicted + generic -> the agent can OBSERVE outcomes
latency-monitor-threshold 100     # ms; populates LATENCY HISTORY for the write-up
```

`notify-keyspace-events Egx` is the load-bearing line for the RL loop: it turns expiry and eviction into **observable events**, which is how you get a reward signal for "did my TTL choice cause a premature miss?" and "did my placement choice get evicted?"

**Four ways to emulate priority, honestly compared.** *Option A — TTL as a priority proxy under `volatile-ttl`*: since that policy evicts shortest-remaining-TTL first, the TTL action simultaneously becomes the priority action. Cheapest, zero extra state — but TTL and priority stop being independent dimensions, which contradicts your joint-action claim. *Option B — logical tiers by key prefix across separate Redis databases or instances*: eviction pressure becomes *physically* partitioned, so priority is real rather than emulated, and because `CONFIG SET maxmemory` is runtime-settable a slow control loop can rebalance the split. *Option C — a client-side priority index with `noeviction`*: maintain `ZADD cache:prio <score> <key>` and run a reaper that pops lowest-score members with `ZPOPMIN` and `UNLINK`s them when `used_memory` crosses a watermark. This gives genuinely exact per-key priority, but under `noeviction` writes that add data **error out** once `maxmemory` is reached, so the reaper becomes a correctness dependency. **Option D — hybrid, recommended**: `allkeys-lfu` as the safety net so Redis never errors on write, *plus* a priority sorted set and a reaper that proactively unlinks low-priority keys at a watermark *below* `maxmemory`. Your priority action then has real effect in the common case, Redis's own LFU is the backstop if the reaper lags, and the honest sentence writes itself: "Redis has no per-key priority; we emulate it with an application-side priority index and keep LFU as a fallback."

```python
# priority index + watermark reaper (Option D)
import redis, asyncio
r = redis.Redis(host="redis", decode_responses=True)

PRIO_ZSET = "cache:prio"
HIGH_WATERMARK = 0.85                   # fraction of maxmemory

def cache_put(key: str, value: str, ttl_s: int, priority: int):
    pipe = r.pipeline(transaction=False)
    pipe.set(key, value, ex=ttl_s)              # SET key val EX seconds
    pipe.zadd(PRIO_ZSET, {key: priority})       # the EMULATED eviction priority
    pipe.execute()

async def reaper(interval_s: float = 1.0, batch: int = 64):
    maxmem = int(r.config_get("maxmemory")["maxmemory"])
    while True:
        used = int(r.info("memory")["used_memory"])
        if maxmem and used > HIGH_WATERMARK * maxmem:
            victims = r.zpopmin(PRIO_ZSET, batch)           # lowest priority first
            if victims:
                r.unlink(*[k for k, _ in victims])          # UNLINK: frees on a bg thread
        await asyncio.sleep(interval_s)
```

Use `UNLINK` rather than `DEL` because it reclaims memory on a background thread, which matters when the reaper runs inside the request-serving process.

**Three consequences for your RL design that follow directly from Redis's mechanics.** First, because expired-but-unvisited keys are not necessarily freed immediately, `used_memory` is a **lagging, noisy signal**, so a reward term penalising memory use will attribute memory to the wrong decisions. Reward on `evicted_keys` deltas and hit rate, and treat memory headroom as a **constraint (an action mask)** rather than a reward term. Second, because `volatile-*` degrades to `noeviction` when no key has a TTL, an agent whose TTL action space includes a "persist / no TTL" bucket can, by choosing it widely, **silently convert a `volatile-lru` cache into a write-erroring store**. That is a concrete argument for **action masking**: forbid the persist action unless the fraction of volatile keys stays above a floor. Third, LFU's default one-minute decay is roughly the same timescale as a sensible RL decision cycle, so the agent and Redis's own LFU adapt at comparable rates and can interact — either lengthen `lfu-decay-time` or shorten the decision cycle so the two loops are clearly separated in time.

Two gaps to check yourself. `OBJECT FREQ` is **not documented on the eviction page**, so its exact semantics and its requirement that `maxmemory-policy` be an LFU policy are unverified — check the command reference before relying on it. And the active-expire cycle's commonly cited constants (20 keys per database per iteration, repeating while more than 25% are found expired, at 10 Hz) are **not on the EXPIRE page**; do not state them without a primary citation. The authoritative place is `activeExpireCycle` in the Redis source's `expire.c`.

### The sidecar, and the coherence strategy

Redis's server-assisted client-side caching (RESP3 tracking) is essentially a built-in sidecar with automatic invalidation: the server records which keys each connection has read, and when a tracked key is written it sends an invalidation message to every client that had read it ([Redis client-side caching intro](https://redis.io/docs/latest/develop/clients/client-side-caching/)). Enabling it in redis-py is two lines, requiring `protocol=3`, redis-py ≥ 5.1.0 and Redis server ≥ 7.4:

```python
import redis
from redis.cache import CacheConfig
r = redis.Redis(protocol=3, cache_config=CacheConfig(), decode_responses=True)
```

**But it is the wrong L1 for you**, for three reasons. The local tier's lifetime is governed by server invalidation, not by your agent's TTL action, and redis-py exposes no per-key TTL knob on it. **redis-py does not implement opt-in, opt-out or broadcasting modes.** And **if any connection from a client drops — including one from a connection pool — the client flushes its entire local cache.** That last behaviour is a serious experimental hazard: one transient disconnect during a measurement run produces a hit-rate cliff that looks exactly like policy degradation, so **log disconnect events alongside hit rate** so you can annotate or exclude those intervals. Two more quirks worth knowing: cache granularity is per distinct *response*, not per key (so `JSON.GET mykey $` and `JSON.GET mykey $.myfield` are separate entries, and `MGET name:1 name:2` differs from `MGET name:2 name:1`), which means a cache of JSON aggregates will hold far fewer entries than a naive `budget / avg_item_size` calculation suggests; and there is a documented race in which an invalidation can arrive *before* the reply to the `GET` it concerns, mitigated by populating the local cache with a placeholder **before** sending the command.

Use client-side caching as a **baseline to beat** ("learned TTL versus server-invalidated CSC") and build your L1 as a structure your agent controls:

```python
# L1 honours the agent's PER-KEY TTL; L2 is Redis; writes invalidate both.
from cachetools import LRUCache
import time

L1 = LRUCache(maxsize=10_000)           # holds (value, expires_at_monotonic)

def l1_get(key):
    e = L1.get(key)
    if e is None: return None
    v, exp = e
    if time.monotonic() >= exp:
        L1.pop(key, None); return None
    return v

def l1_put(key, value, ttl_s):
    if ttl_s > 0:
        L1[key] = (value, time.monotonic() + ttl_s)

# Write path: write-around + explicit invalidation. Do NOT write-through to L1.
def update_result(student_id, course_id, assessment, marks):
    db_write(...)                                   # source of truth first
    key = f"res:{course_id}:{student_id}"
    r.unlink(key)                                   # L2 invalidated
    r.publish("cache:invalidate", key)              # fan out to all L1 instances
    L1.pop(key, None)                               # local L1
```

Note why this is not `cachetools.TTLCache`: **its TTL is per-cache, not per-key**, which collides head-on with a per-key TTL action. Storing `(value, expires_at)` tuples in an `LRUCache` and checking expiry on read honours the agent's per-key TTL in L1 exactly as in Redis. Subscribe each instance to `cache:invalidate` and pop from its own L1 — a hand-rolled, prefix-free version of what `CLIENT TRACKING BCAST` would do, necessary precisely because redis-py does not implement BCAST. The same invalidation-before-GET race applies, with the same placeholder mitigation.

**Write-strategy decisions, stated in terms of staleness risk.** Use **cache-aside (lazy read-through)** for reads — the standard, and the only one that makes a *miss* an observable RL event. Use **write-around plus invalidate** for writes: writes go to Postgres and delete the cache entries, and the next read repopulates with the agent's current policy, so the staleness window is bounded by invalidation propagation rather than by TTL. **Avoid write-through**: it is tempting because there is no miss after a write, but it writes a value into the cache *outside* the agent's decision path, contaminating the attribution of hits to decisions. And **never rely on TTL-only coherence with no invalidation** — for an LMS it means a student sees a stale mark for up to the agent's chosen TTL, and an agent rewarded purely on hit rate will learn to inflate TTLs and *increase* staleness. This is the single clearest reason the reward must contain an explicit staleness penalty and `results` writes must invalidate.

### Where the agent sits, and the key-group reduction that makes it tractable

**Hybrid placement is correct**: an out-of-band control loop decides policy *per key-group* every 30 seconds and writes it to a versioned policy table in Redis, while the request path does a single O(1) lookup of that table on a miss.

```
          ┌──────────── out-of-band control loop (every 30 s) ──────────────┐
          │ telemetry (Prometheus + INFO) -> state vector per key-group      │
          │ DQN forward pass (batched, 72 rows) -> joint action per group     │
          │ HSET policy:v<n> <keygroup> {ttl,prio,placement};  SET policy:cur │
          └─────────────────────────────┬────────────────────────────────────┘
                                        │ (async, off the critical path)
 request ──> L1 (LRUCache) ──hit──> respond
                │ miss                  ┌───────────────────────────┐
                └──> L2 Redis GET ──hit─┤ policy table in Redis hash │
                      │ miss            │ read once per miss, O(1)   │
                      └──> XFetch/mutex └───────────────────────────┘
                           └──> Postgres ──> apply(ttl, prio, placement) on write-back
```

The latency argument is decisive. A **hit** costs roughly 0.25 ms, so adding 1 ms of inference would inflate hit latency about fivefold and destroy your headline "cache hits are N times faster than the database" figure. A **miss** already costs 5–20 ms, so inference at 0.1–1 ms is 0.5–20% overhead — tolerable but pure added latency. So: **never infer on a hit**, and prefer not to infer synchronously on a miss either. The rule of thumb is to keep added p99 under about 2% of the path it sits on, which on a 10 ms miss path is 200 µs — a small MLP can meet that **only with no network hop**, so an inline agent would have to be in-process. A separate `rl-agent` container adds a localhost HTTP round trip of a few hundred microseconds to low milliseconds, which alone blows the inline budget. That is the decisive argument for out-of-band. **Note that no primary benchmark for Redis GET latency or localhost HTTP round-trip latency was sourced in this research** — measure both yourself with `redis-benchmark -t get -n 100000 -q` and a trivial FastAPI echo endpoint under `k6`, and report measured numbers. Your dissertation is stronger for measuring them than for citing someone else's.

**The key-group reduction is the single most important engineering decision in the project.** Decide per key-group, not per key:

```python
def keygroup(key: str, meta: dict) -> str:
    # e.g. "results|hot|volatile-high|large"
    entity = key.split(":")[0]                      # results | course | enrolment | leaderboard
    heat   = "hot" if meta["ewma_rate"] > HOT_T else ("warm" if meta["ewma_rate"] > WARM_T else "cold")
    vol    = meta["volatility_bucket"]              # from the prediction engine: low|med|high
    size   = "large" if meta["bytes"] > 8192 else "small"
    return f"{entity}|{heat}|{vol}|{size}"
```

Four entities × three heats × three volatilities × two sizes is **72 groups**, so 72 inferences every 30 seconds — about **2.4 inferences per second total**, against potentially thousands of requests per second. Inference cost becomes irrelevant, batching becomes trivial (one batched forward pass of 72 rows), and the state and action spaces stay small enough to converge on a student-scale dataset. It is also the honest answer to "how does this scale?"

The reduction additionally **solves the credit-assignment problem**. With per-key inline decisions, a TTL choice's reward arrives seconds to minutes later interleaved with thousands of other decisions. With per-key-group decisions on a fixed 30-second cycle, the tuple `(s_t, a_t, r_t, s_{t+1})` is well defined per group per cycle — which is what makes this a learnable MDP rather than a tangle. Keep a thin inline hook for one purpose only: an **action mask or override**, so that if the policy table says "sidecar-only" but `mem_fill` has just spiked, the inline code overrides to "L2-only" without waiting for the control loop. That is a guardrail, not a decision. A 30-second cycle means a stale policy is served for at most 30 seconds after conditions change, which for an LMS with diurnal load and exam-time spikes is well inside the timescale of real change.

### Telemetry, and the counter mistake everyone makes

```python
# services/lms_api/telemetry.py
from prometheus_client import Counter, Histogram, Gauge, make_asgi_app, REGISTRY
from fastapi import FastAPI

CACHE_REQS  = Counter("cache_requests_total", "Cache lookups", ["tier","result","keygroup"])
REQ_LAT     = Histogram("request_latency_seconds", "End-to-end latency", ["endpoint","path"],
                        buckets=(.0005,.001,.002,.005,.01,.02,.05,.1,.25,.5,1,2.5))
DB_LAT      = Histogram("db_query_seconds", "Backend query latency", ["query"],
                        buckets=(.001,.005,.01,.02,.05,.1,.25,.5,1,2.5,5))
DB_INFLIGHT = Gauge("db_inflight_queries", "Concurrent backend queries")
STALE       = Counter("cache_stale_serves_total", "Values served after source changed", ["keygroup"])
AGENT_LAT   = Histogram("agent_inference_seconds", "DQN inference latency",
                        buckets=(.0001,.00025,.0005,.001,.002,.005,.01,.025,.05))
AGENT_ACT   = Counter("agent_actions_total", "Chosen actions",
                      ["ttl_bucket","priority","placement","source"])  # source=policy|fallback|explore

app = FastAPI()
app.mount("/metrics", make_asgi_app(registry=REGISTRY))
```

`make_asgi_app(registry=REGISTRY, disable_compression=False)` returns an ASGI callable intended to be mounted at a path such as `/metrics`; the alternative `start_http_server(port, addr='0.0.0.0', registry=REGISTRY, ...)` returns a `(server, thread)` tuple stoppable with `server.shutdown()` ([prometheus_client exposition docs](https://tessl.io/registry/tessl/pypi-prometheus-client/files/docs/exposition.md)). **Explicit histogram buckets matter**: the default `prometheus_client` buckets start at 5 ms, which is coarser than a Redis hit and would collapse the whole L1/L2 hit distribution into one bucket — exactly the contrast your dissertation needs to show.

**The correctness point that trips everyone up.** Redis's `keyspace_hits` and `keyspace_misses` are **monotonic counters**, so the documented formula `keyspace_hits / (keyspace_hits + keyspace_misses) * 100` yields a **since-boot lifetime average** that is nearly useless as an RL state feature — by hour two of a run it barely moves no matter what the agent does. You must difference consecutive samples and divide by elapsed time. Build the state in-process from EWMAs, **not** from Prometheus queries, because Prometheus's scrape interval and `rate()` window add latency and smoothing the agent does not control.

```python
# services/rl_agent/state.py
import time, math, redis
from dataclasses import dataclass, field
r = redis.Redis(host="redis", decode_responses=True)

@dataclass
class Ewma:
    halflife_s: float
    value: float = 0.0
    _t: float = field(default_factory=time.monotonic)
    def update(self, x: float) -> float:
        now = time.monotonic(); dt = now - self._t; self._t = now
        a = 1.0 - math.exp(-dt * math.log(2) / self.halflife_s)   # time-aware decay:
        self.value += a * (x - self.value)                        # correct under irregular updates
        return self.value

class RedisRates:
    """Converts Redis' MONOTONIC INFO counters into windowed rates."""
    FIELDS = ("keyspace_hits", "keyspace_misses", "evicted_keys", "expired_keys")
    def __init__(self):
        self.prev = None; self.prev_t = None
        self.ewma = {f: Ewma(60.0) for f in self.FIELDS}
    def sample(self) -> dict[str, float]:
        info = r.info("stats"); now = time.monotonic(); out = {}
        if self.prev is not None:
            dt = max(now - self.prev_t, 1e-6)
            for f in self.FIELDS:
                out[f + "_rate"] = self.ewma[f].update((info[f] - self.prev[f]) / dt)
            h, m = out["keyspace_hits_rate"], out["keyspace_misses_rate"]
            out["hit_ratio_windowed"] = h / (h + m) if (h + m) > 0 else 0.0
        self.prev, self.prev_t = {f: info[f] for f in self.FIELDS}, now
        mem = r.info("memory")
        out["mem_fill"] = mem["used_memory"] / max(int(r.config_get("maxmemory")["maxmemory"]) or 1, 1)
        return out
```

For true sliding windows rather than EWMAs, use a fixed-width ring of per-bucket counters that are rotated and zeroed — not a deque of timestamps, which grows with request rate:

```python
class SlidingCounter:
    """60 one-second buckets -> exact 60 s sliding count, O(1) per event."""
    def __init__(self, n_buckets=60, bucket_s=1.0):
        self.n, self.w = n_buckets, bucket_s
        self.buf = [0]*n_buckets; self.last = int(time.monotonic()/bucket_s)
    def _rotate(self):
        now = int(time.monotonic()/self.w); gap = min(now - self.last, self.n)
        for i in range(1, gap+1): self.buf[(self.last+i) % self.n] = 0
        self.last = now
    def inc(self, n=1):  self._rotate(); self.buf[self.last % self.n] += n
    def total(self):     self._rotate(); return sum(self.buf)
```

**Window lengths**: a 60-second EWMA half-life sampled every 5 seconds for observation; a **30-second decision cycle**; and a 2–5 minute credit window, because TTL buckets in the tens-to-hundreds of seconds mean a TTL choice's consequence is not observable within one cycle. The justification — this is reasoning, not a sourced figure — is three constraints that jointly point at 30–60 seconds: the window must be long enough that hit-rate estimates are not Poisson-noise-dominated (at a few hundred requests per second a 60-second window gives tens of thousands of samples per key-group); it must be longer than the longest TTL the agent can choose, or the agent cannot observe the expiry it caused; and it must be comfortably longer than `lfu-decay-time` (default one minute) so your loop and Redis's own LFU adaptation are separable. Those constraints are also why the TTL buckets should top out around 300 s in the live deployment rather than 3600 s.

Two more telemetry points. `keyspace_hits` and `keyspace_misses` are **server-wide**, so they cannot be attributed per key-group — per-group hit rate must come from your own labelled counters, and Redis `INFO` is for *global* pressure features (eviction rate, expiry rate, memory fill). And `evicted_keys_rate > 0` is the single best memory-pressure state feature available: a direct, low-latency signal that your placement and priority decisions are colliding with `maxmemory`. **Measuring staleness requires instrumentation you must deliberately add**: stamp each cached value with the source row's `updated_at` and, on serve, compare with the current `updated_at` — sampled, not on every request, to keep it cheap. Without this the staleness penalty is unmeasurable and your whole reward design is open to the criticism that it only rewards hit rate.

One integration trap flagged but not resolved in this research: `prometheus_client`'s multiprocess mode (`PROMETHEUS_MULTIPROC_DIR`, `MultiProcessCollector`) is **not covered on the exposition page fetched**, yet it is essential if `lms-api` runs under Gunicorn or Uvicorn with multiple workers — otherwise each worker reports its own counters and `/metrics` returns whichever worker answered. Consult the multiprocess docs; the simplest workaround is **one Uvicorn worker for measurement runs**.

### Cache stampede, and why your guard also makes exploration safe

Cache stampede is the burst of identical backend queries when a hot key expires and many concurrent requests miss at once. Layer four mitigations: coalesce in-process first, serve fresh hits, trigger probabilistic background refresh, take a distributed lock when a real refresh is needed, and fall back to stale data otherwise ([OneUptime](https://oneuptime.com/blog/post/2026-01-30-cache-stampede-prevention/markdown)).

```python
import math, random, time, asyncio, redis
r = redis.Redis(host="redis", decode_responses=True)
_inflight: dict[str, asyncio.Future] = {}        # in-process coalescing
BETA_DEFAULT = 1.0

async def get_with_xfetch(key: str, loader, ttl_s: int, beta: float = BETA_DEFAULT):
    val, delta_s, expiry = r.hmget(key, "v", "delta", "exp")
    now = time.time()
    if val is not None and expiry and now < float(expiry):
        # XFetch: p = exp(-(expiry - now) / (delta * beta)); delta = MEASURED recompute cost
        remaining = float(expiry) - now
        p = math.exp(-remaining / (max(float(delta_s or 0.001), 0.001) * beta))
        if random.random() < p:
            asyncio.create_task(_refresh(key, loader, ttl_s))      # background, non-blocking
        return val
    return await _coalesced_load(key, loader, ttl_s)

async def _coalesced_load(key, loader, ttl_s):
    fut = _inflight.get(key)
    if fut is not None:
        return await fut                                  # share one in-flight load per process
    loop = asyncio.get_running_loop()
    _inflight[key] = fut = loop.create_future()
    try:
        lock = f"lock:{key}"
        got = r.set(lock, "1", nx=True, ex=10)            # distributed mutex
        if got:
            try:
                v = await _refresh(key, loader, ttl_s)
            finally:
                # atomic compare-and-delete so ONLY the owner releases
                r.eval("if redis.call('get',KEYS[1])=='1' then return redis.call('del',KEYS[1]) end",
                       1, lock)
        else:
            v = r.hget(f"stale:{key}", "v")               # stale-while-revalidate
            if v is None:
                for _ in range(50):                       # bounded poll
                    await asyncio.sleep(0.02)
                    v = r.hget(key, "v")
                    if v is not None: break
        fut.set_result(v)
        return v
    finally:
        _inflight.pop(key, None)

async def _refresh(key, loader, ttl_s):
    t0 = time.perf_counter()
    v = await loader()                                    # the expensive DB query
    delta = time.perf_counter() - t0                      # XFetch's delta, MEASURED
    pipe = r.pipeline(transaction=False)
    pipe.hset(key, mapping={"v": v, "delta": delta, "exp": time.time() + ttl_s})
    pipe.expire(key, ttl_s + 5)
    pipe.hset(f"stale:{key}", mapping={"v": v})
    pipe.expire(f"stale:{key}", ttl_s * 5)                # longer-lived stale copy
    pipe.execute()
    return v
```

Two design consequences. **The reward-hacking one, already stated in correction six**: short TTL plus large `delta` means near-continuous background refresh, so backend load scales with request rate rather than with TTL and the agent can inflate hit rate by hiding misses as invisible background database work. Measure backend load at the database boundary. **And the positive one**: with XFetch, a mutex and stale fallback in place, a badly chosen short TTL causes *extra backend work* rather than a user-visible latency cliff. That is exactly the property that makes bounded online exploration defensible, and you should present the stampede guard as your safety mechanism.

Keep `beta = 1.0` fixed. It is a natural secondary action dimension but would widen the action space for marginal benefit — mention it as future work. And note that storing `delta` in the same Redis hash as the value makes XFetch self-tuning at no extra cost while handing your state assembler a free per-key "how expensive is a miss here" feature, which is state dimension 8 and one of the more informative components available. Two sourcing cautions: the exponential form above comes from a secondary implementation write-up, and the VLDB PDF could not be fetched directly during this research, so **cite the paper itself and quote its formula from the PDF** ([Vattani et al., PVLDB 8](https://www.vldb.org/pvldb/vol8/p886-vattani.pdf)); and if you want the principled scale for your stampede reward term, the paper's λ=1 analysis gives an **expected stampede size of roughly 2.4 concurrent recomputations**, with Theorem 8 establishing that the exponential distribution is optimal among rate-oblivious strategies.

### Freeze the sibling contracts now

Freeze two JSON contracts today, version them, and build a mock server plus a schema validator. This lets you develop and measure independently and swap in your teammates' real components with no code change, and it is a concrete deliverable to show your supervisor. Note that **no existing standard schema for cache-policy or prediction interchange was found** — these are designed for this project, constrained by the sourced Redis capabilities.

Inbound, prediction engine → RL engine:

```json
{ "schema_version": "1.0", "horizon_seconds": 300,
  "predictions": [{
    "key_group": "results|hot|high|small",
    "predicted_request_rate": 182.4,
    "request_rate_ci": [151.0, 219.8],
    "volatility_score": 0.83,
    "volatility_bucket": "high",
    "predicted_optimal_ttl_seconds": 45,
    "hot_key_flag": true,
    "next_invalidation_eta_seconds": 62,
    "model": {"name": "lstm-v3", "trained_at": "2026-10-01T00:00:00Z", "mape": 0.11}
  }]}
```

```python
# services/rl_agent/contracts.py -- validate at the boundary, degrade gracefully
from pydantic import BaseModel, Field
from typing import Literal

class GroupPrediction(BaseModel):
    key_group: str
    predicted_request_rate: float = 0.0
    request_rate_ci: tuple[float, float] | None = None
    volatility_score: float = Field(0.5, ge=0.0, le=1.0)
    volatility_bucket: Literal["low","med","high"] = "med"
    predicted_optimal_ttl_seconds: int | None = None
    hot_key_flag: bool = False
    next_invalidation_eta_seconds: float | None = None

def predictor_features(p: GroupPrediction) -> list[float]:
    """Deterministic state-vector slice. With the predictor DOWN, the caller passes
    GroupPrediction() defaults and the agent still runs on telemetry alone."""
    lo, hi = p.request_rate_ci or (p.predicted_request_rate, p.predicted_request_rate)
    return [p.predicted_request_rate,
            (hi - lo) / max(p.predicted_request_rate, 1e-6),      # normalised uncertainty
            p.volatility_score,
            {"low":0.0,"med":0.5,"high":1.0}[p.volatility_bucket],
            1.0 if p.hot_key_flag else 0.0,
            min(p.next_invalidation_eta_seconds or 1e4, 1e4) / 1e4]
```

Four design decisions to defend. `volatility_bucket` alongside `volatility_score` means the DQN consumes the bucket (small, stable state space) while the score is logged for analysis, insulating the agent from the predictor's calibration changing. `request_rate_ci` is **not decoration** — its width is the predictor's uncertainty, and a wide interval is a legitimate trigger for a conservative fallback; without it the agent cannot tell a confident prediction from a guess. `predicted_optimal_ttl_seconds` is **advisory only**: if your engine simply obeyed it there would be no RL contribution, so log it as a baseline arm — "predictor-suggested TTL" becomes a third policy to beat, a free extra comparison. And **every field must be optional with a documented default**, so that a half-built predictor does not break your agent.

Outbound, RL engine → cache layer, carrying one honest caveat in the contract itself:

```json
{ "schema_version": "1.0", "policy_version": "v8", "valid_for_seconds": 60,
  "default": {"ttl_seconds": 60, "eviction_priority": 5, "placement": "both", "xfetch_beta": 1.0},
  "decisions": [{
    "key_group": "results|hot|high|small",
    "ttl_seconds": 45, "ttl_bucket": "T_45",
    "eviction_priority": 9,              // EMULATED -- Redis has no native per-key priority
    "placement": "both",                 // sidecar | redis | both
    "xfetch_beta": 1.0,
    "stale_while_revalidate_seconds": 120,
    "write_policy": "write_around_invalidate",
    "decision_source": "policy",         // policy | explore | fallback | default
    "q_margin": 0.0412,
    "explain": {"q_values": {"T_15":0.81,"T_45":0.85,"T_120":0.79}, "state_digest":"sha256:9f2c…"}
  }]}
```

Semantics the cache layer must honour. `ttl_seconds` is applied as `SET key val EX <ttl>`, and because `SET` **clears** any prior TTL while in-place mutators preserve it, the cache layer must **re-apply TTL on every write-back** rather than assuming it persists. `eviction_priority` 0–10 is **emulated**, implemented as the `ZADD cache:prio` index plus the watermark reaper, and that caveat belongs in the contract document so your teammate cannot miss it. `placement` has a coherence consequence that must be documented explicitly: **a sidecar-only placement on a volatile key is how stale data reaches a student's results page.** `decision_source` makes the rollout metrics computable with no extra instrumentation. And `q_margin` plus `explain.q_values` are not required by the cache layer but are what make shadow-mode analysis and the Q-value handover criterion possible, and they make your qualitative analysis far richer.

Plus a pull API so the cache layer never blocks on the agent — `GET /v1/policy/current` (cacheable, ETag), `GET /v1/policy/{key_group}` (O(1), from memory), and a fire-and-forget `POST /v1/outcome` as the reward channel, reported **per key-group per window** so that `(s, a, r, s')` is well defined:

```json
{ "policy_version": "v8", "key_group": "results|hot|high|small",
  "window_seconds": 30, "hits": 4821, "misses": 219, "l1_hits": 3902,
  "p50_latency_ms": 0.31, "p99_latency_ms": 14.2, "db_queries": 231,
  "evictions": 4, "expirations": 188, "stale_serves": 0,
  "rejected_writes": 0, "fallback_activations": 0 }
```

Ship all of this as a small `contracts/` package with the Pydantic models, a JSON Schema export and a conformance test suite any sibling implementation must pass — that converts "we agreed on an interface" into something checkable and is a legitimately impressive undergraduate artefact. Add a `schema_version` check that **fails loudly** on a major-version mismatch: silent field-name drift between three student-built components integrating in the final weeks is the single likeliest cause of a failed integration. And make the agent **fully functional with the predictor absent**, which is both an availability property and a clean ablation — "agent with telemetry only" versus "agent with telemetry plus predictions" quantifies the prediction engine's contribution, is valuable to your whole team, and is available to you even if your teammate's component never lands. On gRPC, mentioned as an option: at 72 groups every 30 seconds JSON over HTTP costs nothing measurable, and protobuf toolchain friction across three student-built components is a real integration risk. Use JSON plus Pydantic, documented well enough that a gRPC port is mechanical.
---

## Online adaptation done safely: climb the offline-RL ladder

**Reframe your headline claim.** "Continuously adapts online against live traffic" is not safely deliverable at undergraduate scope with an evaluation you can defend. This is, instead:

> Learns offline from logged traffic, is validated by off-policy evaluation, runs in shadow mode against live traffic, and adapts through periodic retraining with a heuristic fallback and bounded exploration.

That is closer to how production RL systems actually run, and it is a *stronger* result because it comes with a validation story. An unvalidated online-learning claim invites exactly the question you cannot answer: "how do you know it didn't get worse?" Note the precedent: **Cold-RL, a 2025 production system, trained offline only from historical NGINX logs replayed through a simulator and was explicitly not learned online in production** ([Cold-RL](https://arxiv.org/html/2508.12485v1)).

The danger is documented. Mao, Schwarzkopf, He and Alizadeh's "Towards Safe Online Reinforcement Learning in Computer Systems" (NeurIPS 2019) observes that RL policies can beat hand-written heuristics in networked systems but "may behave unpredictably in unusual situations, such as sudden workload changes", and that online RL must explore and make mistakes — harmless in simulation, dangerous live, "where a request backlog can become impossible to clear". Their mechanism is **training wheels**: the agent runs online but **falls back to a simple, known-safe policy when the system enters an unsafe region of the state space**, with **an extra reward penalty whenever the fallback is active** so the agent learns to avoid triggering it while still optimising the original objective. The fallback need not perform well; it only has to restore safety. Unsafe states are detected **not by out-of-distribution detection but by an explicit safety condition over the state** — theirs was a threshold on the longest server queue, `max(Q_j) < 100`. The results are instructive: in a simulated 10-server load balancer with three sudden workload changes, the agent with training wheels kept response time under a 100 ms SLO and adapted to each new workload, while **without training wheels response time grew without bound early in training**; workload-specific learned policies cut mean and p90 response time by **9.8% and 11.5%** versus the best fixed heuristic ([Training Wheels, NeurIPS 2019](https://cs.brown.edu/people/malte/pub/papers/2019-mlsys-training-wheels.pdf)).

**That 9.8–11.5% figure is the realistic target to frame expectations around — not CQL's "2 to 5 times higher final return", which is a D4RL benchmark claim that will not transfer**, because cache hit rate is bounded above by 100% and a good heuristic already gets most of the way there ([CQL, ar5iv](https://ar5iv.arxiv.org/html/2006.04779)).

### Stage 0 — Log with a deliberately stochastic policy (1–2 days of running)

This is the step students skip, and skipping it silently kills the entire offline pipeline. Off-policy evaluation requires a **known** behaviour policy `π_b` with support everywhere the candidate policy might act — so run your hand-tuned TTL and placement rules with **ε = 0.15 uniform random action**, and **log the action probabilities, not just the actions**.

```python
LOG_SCHEMA = {
  "ts": float, "keygroup": str,
  "state": list,            # the state vector, float32
  "action": int,            # index into the joint action space
  "action_probs": list,     # pi_b(a|s) for ALL actions  <-- REQUIRED for IS/WIS/DR
  "reward": float,          # computed at the END of the credit window
  "next_state": list,
  "terminal": bool,
  "fallback_fired": bool,   # training-wheels indicator
  "policy_version": str,
}
```

**Design the logging policy before you write any RL code.** A student who logs only `(state, action, reward)` from a *deterministic* heuristic has data on which no OPE estimator works, and will discover this after the collection window has closed.

### Stage 1 — Offline RL plus off-policy evaluation (the dissertation's core result)

```python
import d3rlpy, numpy as np
from d3rlpy.dataset import MDPDataset

ds = MDPDataset(observations=obs.astype("float32"),
                actions=acts.astype("int64").reshape(-1, 1),
                rewards=rews.astype("float32"),
                terminals=terms.astype("float32"))

# Discrete CQL: conservative, lower-bounds the policy's value, discrete-action capable
cql = d3rlpy.algos.DiscreteCQLConfig(
    learning_rate=3e-4, batch_size=256, alpha=1.0, target_update_interval=1000,
).create(device="cpu")
cql.fit(ds, n_steps=100_000)

# Baselines trained on the SAME data -- BC is NOT a strawman, see below
bc  = d3rlpy.algos.DiscreteBCConfig().create(device="cpu");  bc.fit(ds,  n_steps=50_000)
dqn = d3rlpy.algos.DQNConfig().create(device="cpu");         dqn.fit(ds, n_steps=100_000)
```

**Why CQL and not IQL.** CQL learns a conservative Q-function whose expected value under a policy **lower-bounds** that policy's true value, by adding a Q-value regulariser to the standard Bellman error. It is needed because off-policy value methods bootstrap from actions the dataset never covers, producing "erroneously optimistic value function estimates" that the policy — trained to maximise Q — is then drawn toward, and offline RL cannot correct these by trying the actions ([CQL](https://ar5iv.arxiv.org/html/2006.04779)). IQL is the more fashionable citation, and its mechanism is elegant — it "never needs to evaluate actions outside of the dataset", fitting a state-conditional **upper expectile** of the value function over dataset actions, then extracting the policy by advantage-weighted behavioural cloning ([IQL](https://ar5iv.arxiv.org/html/2110.06169)). But **IQL is continuous-only in d3rlpy**, so it is simply not available for your discrete action space without reformulating. State that explicitly as your reason for choosing CQL — it is a better answer than "CQL seemed popular". d3rlpy's discrete-control algorithms are **BC, NFQ, DQN, Double DQN, SAC, CQL and Decision Transformer**, with CQL supporting both discrete and continuous ([d3rlpy README](https://raw.githubusercontent.com/takuseno/d3rlpy/master/README.md)).

**Include behaviour cloning, and take it seriously.** CQL's own paper notes it is the only method beating simple BC on several realistic human-collected datasets — the implication being that **on realistic data BC is a strong baseline that many offline RL methods fail to beat.** If your CQL policy does not beat BC under OPE, that is the result, and reporting it is good science.

Then estimate each policy's value **without deploying it**, by three independent routes, and promote only if all three agree in direction. **Weighted importance sampling** `Ĵ_WIS = Σρ_τᵢR(τᵢ) / Σρ_τᵢ` is biased because the denominator is random, but WIS variants "typically ha[ve] drastically lower variance than their unweighted counterparts", and "the reduction in variance often outweighs the introduction of bias"; plain IS is often too unstable to use alone because the product of per-step ratios means the estimate "can be dominated by a tiny fraction of trajectories with enormous weights". **Doubly robust** combines a fitted Q̂ with the importance weights and is accurate if **either** the model **or** the weights are good ([OPE notes](https://apxml.com/courses/advanced-reinforcement-learning/chapter-7-offline-reinforcement-learning/offline-off-policy-evaluation); originating paper [Jiang and Li, ICML 2016](https://arxiv.org/pdf/1511.03722)). **Fitted Q Evaluation** fits a Q-function for the *candidate* policy on the logged data and reports its initial-state value.

**A disagreement between WIS and DR/FQE is itself a reportable finding**: it usually means support mismatch — the candidate wants to act where the logging policy never went — and that is precisely the regime where "no weighting scheme reliably fixes this". Note one gap: **d3rlpy's OPE API could not be verified for version 2.8.1** during this research (the docs site fetch was blocked), and the README mentions only `EnvironmentEvaluator`. Historically the classes were `d3rlpy.ope.FQE` / `DiscreteFQE` with `InitialStateValueEstimationEvaluator` and `SoftOPCEvaluator`, but that is unverified for 2.x. Be prepared to implement FQE yourself — it is about fifty lines: fit Q by Bellman backup using the candidate policy's action at `s'`, then report `E[Q(s_0, π(s_0))]`. Version context: d3rlpy's latest is **2.8.1, released 2025-03-02**, requiring Python ≥3.9 with classifiers for 3.9–3.11 only, depending on `torch>=2.5.0` and `gymnasium==1.0.0`, and **v2.x introduces breaking changes versus v1.x**. That `gymnasium==1.0.0` pin conflicts with the Gymnasium 1.4.0 you installed in Phase 0, so **install d3rlpy in a separate virtual environment** and exchange data through `.npz` files rather than fighting the pins.

### Stage 2 — Shadow mode (zero production effect)

Run the agent on live telemetry, record its chosen action and its Q-values, but **apply the heuristic's action**. Then compare per key-group: how often does the agent agree with the heuristic, and where it disagrees, does the Q-value gap predict the observed outcome?

Gassert and Althoff's shadow-mode work gives you the handover criterion. The agent trains on the real system "with the assistance of an existing conventional controller" that needs no training and performs reasonably from the start, and at each step control **switches** between baseline and agent rather than blending them, with the agent taking over only where it expects higher reward. Of their two criteria — neither based on uncertainty — the **Q-value criterion** is directly implementable and requires no extra hyperparameter: the agent acts when its Q-value for its own action exceeds the Q-value for the baseline's action. It needs a critic, which you have. Their reported results are what you should expect and should report *positively*: the successful configurations used **baseline actions in over 90% of steps** while strongly outperforming the baseline, and with no shadow mode at all under a sparse reward the agent **learned nothing** ([Stepping Out of the Shadows, arXiv:2410.23419](https://arxiv.org/pdf/2410.23419)). An agent that intervenes rarely is the expected and desirable outcome, not a failure. Two honesty notes: the paper **offers no formal safety guarantees** — its argument is practical, keeping regret low during training — and **its venue and year are not stated on the page fetched** (references run to 2024), so cite it as an arXiv preprint unless you can confirm a venue. The formal version of the action-masking idea is the safety-via-shielding line of work ([Alshiekh et al., arXiv:1708.08611](https://arxiv.org/pdf/1708.08611)).

For a dissertation this also hands you a free, honest result: **"shadow-mode agreement with the baseline was X%."**

### Stage 3 — Canary with training wheels and a bounded exploration budget

```python
# services/rl_agent/guardrails.py
SAFETY = dict(
    max_mem_fill      = 0.92,     # do not allow placements risking eviction storms
    max_p99_latency_s = 0.150,    # the SLO
    max_evict_rate    = 50.0,     # keys/s
    max_stale_rate    = 0.01,     # fraction of serves measurably stale
    min_volatile_frac = 0.80,     # guards volatile-* degrading to noeviction
)

def unsafe(state: dict) -> bool:
    """An EXPLICIT safety CONDITION over the state -- cf. Mao et al.'s max(Q_j) < 100.
    Note this is a state condition, not OOD detection: that choice is deliberate."""
    return (state["mem_fill"]          > SAFETY["max_mem_fill"]
         or state["p99_latency_s"]     > SAFETY["max_p99_latency_s"]
         or state["evicted_keys_rate"] > SAFETY["max_evict_rate"]
         or state["stale_rate"]        > SAFETY["max_stale_rate"]
         or state["volatile_frac"]     < SAFETY["min_volatile_frac"])

def decide(state_vec, state, policy, heuristic, eps_budget):
    if unsafe(state):
        return heuristic(state), "fallback"          # training wheels
    mask = legal_actions(state)                      # action masking / shielding
    if eps_budget.take() and mask.sum() > 1:
        return sample_legal(mask), "explore"         # BOUNDED exploration
    return policy.act_greedy(state_vec, mask), "policy"

def reward(obs, used_fallback: bool) -> float:
    return ( W_HIT   * obs["hit_ratio"]
           - W_LAT   * obs["p99_latency_s"]
           - W_LOAD  * obs["db_qps_norm"]            # closes the XFetch loophole
           - W_MEM   * max(0.0, obs["mem_fill"] - 0.8)
           - W_STALE * obs["stale_rate"]
           - (W_FALLBACK if used_fallback else 0.0) )   # Mao et al.: penalise the fallback
```

Make the exploration budget a **token bucket, not a constant ε** — at most 2% of decisions per hour may explore, and zero while any safety condition is near its threshold. Mao et al.'s pattern of *raising* entropy after repeated violations and then annealing it is worth implementing as the inverse control: more exploration when safe and stable, none when stressed.

Action masking is also where Redis's own semantics bite. Because `volatile-*` policies degrade to `noeviction` when no key has a TTL, **forbid a "persist / no TTL" action unless the volatile-key fraction stays above a floor** — otherwise the agent can turn the cache into a write-erroring store through its own action choices. Note the measured precedent for the inference-timeout guardrail: Cold-RL used a **hard 500 µs timeout with fallback to native LRU**, observed a fallback rate of **0.02%** mostly during spikes, and measured **p99 total eviction latency of 710 µs — exceeding its own 500 µs timeout**, so the fallback genuinely fires in the tail. Its production safety envelope is worth copying wholesale: shadow mode for counterfactual logging, a circuit breaker after N failures, percentage rollout, a single kill switch, a lock-free ring buffer, and hot model swap via SIGHUP ([Cold-RL](https://arxiv.org/html/2508.12485v1)).

### Stage 4 — Periodic retraining on a stratified buffer, not continuous SGD

**Do not run gradient steps on live transitions.** Accumulate transitions and retrain offline every N hours, then promote through Stages 2–3 again.

Buffer composition matters more than you would expect, and reservoir sampling's bias **runs opposite to intuition**: it tends to favour *earlier* tasks, so later ones get few stored samples and small buffers end up unbalanced — with a 200-sample buffer on Split-CIFAR10, **task 1 made up 23.5% of the buffer**. Empirically "reservoir sampling leads to greater forgetting" than herding, GSS and IPM in nearly all fixed-buffer cases, with the gap narrowing as buffer size grows and becoming competitive only at 5120 samples; the authors conclude it "should not be used blindly" and that no single strategy consistently won ([Brignac et al., arXiv:2308.01895](https://arxiv.org/pdf/2308.01895)). So stratify deliberately:

```python
def build_training_batch(buffers_by_era, keygroups, n=100_000):
    """Guarantee coverage of ERAS and KEY-GROUPS rather than relying on reservoir
    sampling alone, which is documented to increase forgetting at small buffers."""
    per_era = n // len(buffers_by_era)
    out = []
    for era, buf in buffers_by_era.items():
        per_group = max(per_era // max(len(keygroups), 1), 1)
        for g in keygroups:
            out += reservoir_sample(buf.filter(keygroup=g), per_group)
    return out
```

### The rollout ladder and its guardrails

| Stage | Traffic affected | Gate to advance |
|---|---|---|
| OPE | 0% | WIS, DR and FQE **all** estimate candidate ≥ incumbent |
| Shadow | 0% | ≥24 h with no safety-condition violation in the *would-have* trace |
| Canary | 5–10% of key-groups | No guardrail breach over ≥6 h; hit rate not worse |
| Interleaved | 50/50 by key-group | Paired per-group comparison significant and positive |
| Full | 100% | — |

**Interleave by key-group, not by request.** Splitting requests confounds, because the two policies share one Redis instance and one memory budget — policy A's evictions hurt policy B. Assign groups to arms by a stable hash and compare arms *paired within group strata*, which also controls for key-groups having wildly different baseline hit rates. **State honestly that even key-group splitting leaks through the shared `maxmemory` budget**, and that the clean alternative — the configuration to use for your headline number — is **two Redis containers with identical `maxmemory` and a mirrored workload, one agent-driven and one heuristic-driven, replaying the same key sequence.** That removes the shared-budget confound entirely and makes the comparison reproducible by an examiner. It is the most persuasive figure available to you.

Guardrails, which are **engineering judgement rather than sourced findings** — no source on A/B testing or canarying specifically for cache policies or RL-driven systems policies was found:

```yaml
rollback_if:
  p99_latency_seconds:         {gt: 0.150, for: 2m}            # user-facing SLO
  cache_hit_ratio:             {lt: baseline * 0.95, for: 5m}
  db_queries_per_second:       {gt: baseline * 1.20, for: 5m}  # catches XFetch cheating
  stale_serve_ratio:           {gt: 0.01, for: 1m}             # correctness: tightest guardrail
  redis_evicted_keys_rate:     {gt: 50, for: 5m}
  redis_rejected_writes:       {gt: 0, for: 0s}                # noeviction errors: never OK
  agent_fallback_ratio:        {gt: 0.25, for: 10m}            # the agent is out of its depth
  agent_inference_p99_seconds: {gt: 0.010, for: 5m}
```

```python
r.hset("policy:v8", mapping=encoded_policy_table); r.set("policy:cur", "v8")   # promote
r.set("policy:cur", "v7")                                                      # rollback: one SET
```

Because the policy lives in a versioned Redis hash, **rollback is a single atomic `SET` with no redeploy and no restart.** Two guardrails deserve comment. `redis_rejected_writes > 0` has zero tolerance specifically because of the documented `volatile-*`-degrades-to-`noeviction` behaviour: it is the failure mode where the agent's own action choices turn the cache into a write-erroring store. And **`agent_fallback_ratio` is the most informative single rollout metric** — it comes free from the training-wheels design, and a rising ratio means distribution shift, firing *earlier* than any outcome metric because it triggers before the fallback's protection is exhausted.

### Why non-stationarity is the real adversary

The single best-evidenced failure cluster in RL-for-systems comes from "Demystifying RL in Time-Varying Systems", and every item transfers to caching even though **the paper's case studies are straggler mitigation and adaptive bitrate streaming, not caching** — the transfer is an inference, though the mechanisms (a shared capacity-constrained resource, a time-varying arrival rate) are closely analogous ([Demystifying RL, arXiv:2201.05560](https://arxiv.org/pdf/2201.05560)).

**Catastrophic forgetting**: a single model trained on changing workloads overfits the current one and loses earlier behaviour. **Re-exploration cost**: every new environment requires exploration that temporarily hurts, and one-time exploration fails on new workloads. **Unsafe exploration**: without safeguards, tail latency can be **an order of magnitude worse** and sometimes grows without bound. **Generic change-point detection fails on real traces**: model-based change detection assumes predictable dynamics and persistent workloads, and on their Catalog trace it "launched models at random" while on the smoothly-changing Marketplace trace it misclassified environments. **Replay-buffer sizing has no universal answer**: "Large buffers starve new workloads, small buffers forget old ones, and no buffering strategy wins across all schedules", and **DQN specifically needs reward scaling across workloads**. **Offline training does not transfer**: policies trained on one workload degrade on mismatched ones, even similar ones. And the **compromise-policy effect**, which is the one most likely to bite you: a single-model agent performed reasonably at mid-range load but suboptimally at low and high arrival rates, because on the Catalog trace high-load periods produce much larger rewards, so the network prioritised them and underperformed in idle periods — producing "a compromise policy that serves the dominant regime". Separate experts avoided this.

Their four-part mitigation framework — an environment detector, per-environment exploration, one expert per environment, and a safety monitor falling back to a default policy — achieved **tail latency up to 2× better than single-model A2C at some points and 22% better on average** on Marketplace, with a **10% environment-classification error rate causing no measurable degradation**. Their safeguard handed control to a default policy when a queue exceeded 50 jobs and returned it once all queues dropped below 3 — hysteresis you should copy. And a caveat directly relevant to your design: **adding workload features to the observation matched multi-expert performance when workloads switch quickly, but not when they switch slowly**, because the features do not vary enough during convergence.

| Failure mode | Your mitigation | Source of the mitigation |
|---|---|---|
| Workload non-stationarity | Rate plus two-timescale variability in the state (dims 13–15); running normaliser with decaying statistics | [Demystifying RL](https://arxiv.org/pdf/2201.05560) |
| Catastrophic forgetting | Buffer 200k, not 10k and not 1M; **report an ablation at 20k/200k/1M because no size wins universally** | [Demystifying RL](https://arxiv.org/pdf/2201.05560) |
| Compromise / degenerate constant policy | Normalise reward terms so no regime dominates; **log the action histogram every window — a collapsed histogram is the detector**; hold ε ≥ 0.1 | [Demystifying RL](https://arxiv.org/pdf/2201.05560), [RLCache](https://arxiv.org/pdf/1909.13839) |
| Unsafe exploration live | Shadow mode first; safety monitor reverting to static-TTL + LRU with hysteresis; hard inference timeout with LRU fallback | [Demystifying RL](https://arxiv.org/pdf/2201.05560), [Cold-RL](https://arxiv.org/html/2508.12485v1) |
| Sparse / noisy reward | Prioritised replay so rare stale-read and stampede transitions are resampled; n-step(3) | [Rainbow](https://arxiv.org/pdf/1710.02298) |
| Partial observability | Multi-timescale counts (dims 3–6) as a hand-built history summary. **Do not reach for an LSTM policy** — you already have an LSTM for TTL prediction, and a recurrent Q-network adds a second source of instability. State this choice explicitly | Inference, grounded in [Zhong et al.](https://arxiv.org/pdf/1712.08132)'s 10/100/1000 windows |
| Contradictory joint sub-actions | Flat 45-action joint space, not independent sub-agents | [RLCache](https://arxiv.org/pdf/1909.13839)'s multi-agent failure |
| Proxy metric ≠ real objective | **Never report hit rate alone.** Report hit rate, p99 latency, stale-read rate, peak memory and backend QPS *together*, every window | [RLCache](https://arxiv.org/pdf/1909.13839)'s F1-versus-hit-rate result |
| Cold start | Warm up by behaviour-cloning a static-TTL + LRU policy, or pre-train offline on a replayed trace then go online | [Zhong et al.](https://arxiv.org/pdf/1712.08132), [Cold-RL](https://arxiv.org/html/2508.12485v1) (which needed **24–48 hours of logs** for cold start) |
| Run-to-run variance | Minimum 10 seeds; median and IQR, never the best run. RLCache's 3 runs is below current norms; **CACHEUS's practice of reporting both best and worst case is the standard to meet** (worst −15.12%, best +38.32%) | [CACHEUS](https://www.usenix.org/system/files/fast21-rodriguez.pdf), [Agarwal et al.](https://arxiv.org/pdf/2108.13264v4) |

One more documented RLCache failure worth internalising, because it is the strongest single argument against the architecture you might drift toward: at **small caches (1% of backend size) eviction interfered with TTL learning.** Coupling between action dimensions is real, it bites hardest exactly where caching matters most, and it is simultaneously the reason to use a joint action space and the reason to expect your gains to be capacity-dependent.

---

## Risk register

| Risk | Probability | Impact | Fallback |
|---|---|---|---|
| Plain-text Twitter trace unreachable from your connection | Medium — FTP was unreachable from the research sandbox and `git clone` timed out | **Project-defining**: no `op`/`TTL` columns means no volatility and no justified TTL head | Try CMU PDL FTP, then SNIA IOTTA (cookies required), then the repo's `samples/` directory with `GIT_LFS_SKIP_SMUDGE=1 git clone`. Last resort: synthetic Zipf with per-key λ plus `oracleGeneral` for Belady, and state in the thesis that the TTL action was evaluated on synthetic workloads only |
| The PyTorch DQN code does not run as written | Medium — **it was not execution-verified** | Days lost | Run the probe environments and the CartPole-versus-SB3 comparison *first*; expect to fix import paths only, but verify rather than trust |
| Volatility turns out near-constant on your chosen cluster | Medium | One third of the action space unjustifiable | Switch to a write-heavier cluster (12, 15, 31, 37); verify in Phase 1 with a distribution plot, not in Phase 5 |
| The agent collapses to a constant policy | **High** — it is the documented compromise-policy effect | Looks like total failure | Action-histogram entropy logged every window as the detector; ε floor at 0.1; normalise reward terms; if it persists, reduce to 15 actions by fixing priority |
| Tabular Q beats the DQN | Low–Medium | Embarrassing but survivable | It is a legitimate finding about state dimensionality; report it with the state-coverage figure and investigate whether your features carry signal via the cheat-agent test |
| Eviction priority contributes nothing measurable | **High** | Weakens one of three dimensions | Expected. Report it: arm C of the joint-action ablation is designed to detect exactly this, and "the gain is in TTL and placement, not eviction" is a good finding |
| Net latency gain is erased by inference cost | Medium | Undermines the systems claim | Do the arithmetic in **Phase 0**. The out-of-band key-group architecture (2.4 inferences/second) is the structural fix, and the numpy forward path at 13.6–15.4 µs is the tactical one |
| Teammate's predictor never arrives | **High** — none of the other three components exist | Would block a naive design | Already solved: the frozen contract plus `predictor_mock` plus the accuracy-knob ablation make the predictor an *independent variable* rather than a dependency |
| OPE is impossible because the logging policy was deterministic | Medium if you do not read Stage 0 | Kills the offline-RL result after data collection closes | Log `action_probs` for all actions from day one, with ε = 0.15 on the behaviour policy |
| Redis priority emulation makes the cache error on writes | Low with Option D | Demo outage during a measurement run | Hybrid design: `allkeys-lfu` as the backstop, reaper at a watermark *below* `maxmemory`, zero-tolerance guardrail on `rejected_writes` |
| Laptop thermal throttling confounds latency rewards | Medium | Silent measurement corruption | Reserve the budget for a short-lived clean VM for final runs; log throughput over time and watch for the gradual decay signature |
| Phase 8 consumes the time Phase 7 needed | **High** — it is the most seductive phase | Incomplete evaluation, which is where the marks are | **Phase 8 is explicitly deferrable.** Finish Phase 7 first. A complete evaluation with no Redis demo beats a Redis demo with no evaluation |
| Numbers in the dissertation disagree with each other | Medium — it happens to NSDI papers | Credibility | Generate every number from one `results.csv` by script; record seeds and the commit hash |

---

## Reading list, in priority order

1. **RLCache (Alabed, arXiv:1909.13839)** — [read it first and read it twice](https://arxiv.org/pdf/1909.13839). The only prior work jointly learning TTL, admission and eviction; the source of your continuing-formulation justification, your joint-versus-factored argument, the cache-utility state feature, the expiry-queue credit mechanism, the exploration-floor trade-off, and four cautionary negative results. It is an arXiv preprint in thesis form, so cite it as the closest prior attempt and a source of negative results, **not as methodological authority**.
2. **SIEVE (NSDI 2024)** — [the bar you must clear](https://junchengyang.com/publication/nsdi24-SIEVE.pdf). One FIFO queue, one hand pointer, one bit per object, beating ARC by a mean of 1.5% across 1,559 traces. Read it to understand why "simplicity is the contribution" in 2026 and why beating LRU proves nothing.
3. **S3-FIFO (SOSP 2023)** — [the other bar, plus the field's critiques](https://www.pdl.cmu.edu/PDL-FTP/Storage/FIFOqueues-SOSP23.pdf). Also your single best source for the standard criticisms of ML-for-caching work, the quick-demotion insight, and the one-hit-wonder statistics (median 26% on full traces, 78% on 1% windows) that motivate admission control.
4. **Agarwal et al., "Deep RL at the Edge of the Statistical Precipice" (arXiv:2108.13264)** — [how to report results so nobody can dismiss them](https://arxiv.org/pdf/2108.13264v4). IQM, stratified bootstrap CIs, performance profiles, probability of improvement, and the explicit instruction to avoid p < 0.05 and compute intervals on differences instead.
5. **Andy Jones, "Debugging RL, Without the Agonizing Pain"** — [read before you write the DQN](https://andyljones.com/posts/rl-debugging.html). The five probe environments, the cheat/automaton/tabular probe agents, the entropy and residual-variance diagnostics, and "assume you have a bug".
6. **LRB (NSDI 2020)** — [the honesty standard for overhead reporting](https://www.cs.princeton.edu/~wlloyd/papers/lrb-nsdi20.pdf). Also the source of log(time-to-next-request) as the natural target, the 32-delta feature design, the Belady-boundary relaxation, and the practice of charging metadata against capacity.
7. **Berger et al., "Practical Bounds on Optimal Caching" (PFOO)** — [why Belady is not a bound when sizes vary](https://www.pdl.cmu.edu/PDL-FTP/associated/pomacs32-berger.pdf). Variable-size OPT is strongly NP-complete, and the 11–43% headroom figure calibrates what a good policy can possibly win.
8. **Mao, Schwarzkopf, He, Alizadeh, "Towards Safe Online RL in Computer Systems" (NeurIPS 2019)** — [your safety architecture and your realistic target](https://cs.brown.edu/people/malte/pub/papers/2019-mlsys-training-wheels.pdf). Training wheels, explicit state-based safety conditions, the fallback reward penalty, and the 9.8–11.5% improvement figure.
9. **"Demystifying RL in Time-Varying Systems" (arXiv:2201.05560)** — [every way non-stationarity will hurt you](https://arxiv.org/pdf/2201.05560). Catastrophic forgetting, the compromise-policy effect, the no-universal-buffer-size finding, and the four-part mitigation framework. Case studies are not caching, so transfer it explicitly as an analogy.
10. **Cold-RL (arXiv:2508.12485, 2025)** — [the most directly transferable deployed design](https://arxiv.org/html/2508.12485v1). Dueling DQN with ~10k parameters, int8 ONNX, a 500 µs timeout with LRU fallback at a 0.02% fallback rate, offline training only — plus the published cautionary case of a one-sided all-positive reward, and size-stratified results that support your bandit-gap prediction.
11. **LeCaR (HotStorage 2018) and CACHEUS (FAST 2021)** — [the bandits that beat heavier methods](https://www-users.cselabs.umn.edu/Spring-2020/csci5980/papers/AI&ML/leCaR.pdf) and [the paper that shows more experts hurt](https://www.usenix.org/system/files/fast21-rodriguez.pdf). Read together: LeCaR for the two-weight regret mechanism and the phase-change protocol you will reuse, CACHEUS for the three-levels-not-five argument and its variance-reporting discipline.
12. **Hasslinger et al., "Overview of Analysis Methods" (arXiv:2308.02875)** — [warm-up, value hit ratio, and the weak-baselines charge](https://arxiv.org/pdf/2308.02875). The LRU-converges-in-1,501-requests-while-LFU-is-still-1%-off-after-50,000 figure is what justifies your warm-up protocol.
13. **Rainbow (arXiv:1710.02298)** — [which DQN extensions actually matter](https://arxiv.org/pdf/1710.02298). The ablation naming prioritised replay and multi-step learning as the two whose removal hurts most, plus a complete hyperparameter table.
14. **CQL (arXiv:2006.04779)** — [why offline RL needs conservatism](https://ar5iv.arxiv.org/html/2006.04779). Read for the mechanism and for the observation that BC is a strong baseline on realistic data. Note its venue/year could not be confirmed from a primary source in this research.
15. **BDQ (arXiv:1711.08946)** — [skim only, for the "why not branching?" answer](https://arxiv.org/abs/1711.08946). The 6×10⁴-action infeasibility datum is the number you need; you will not implement it.
16. **Zhong, Gursoy, Velipasalar (arXiv:1712.08132)** — [skim for the 10/100/1000 multi-timescale state idiom](https://arxiv.org/pdf/1712.08132) and the short-term-plus-long-term reward decomposition.
17. **Jung, Berger, Balakrishnan, "Modeling TTL-based Internet Caches" (INFOCOM 2002)** — [the TTL hit-rate model and the diminishing-returns curve](https://people.csail.mit.edu/awberger/papers/modeling_ttl_based_internet_caches_infocom2002.pdf). Hit rate above 80% at a 15-minute TTL rising to 94–97% at 24 hours, plus the clean statement that "the trade-off in TTL-based caching is between consistency and scalability", plus the modelling caveat that a *varying* TTL gives only an upper bound under their model.
18. **Vattani, Chierichetti, Lowenstein, "Optimal Probabilistic Cache Stampede Prevention" (PVLDB 8)** — [read the PDF and quote its own formula](https://www.vldb.org/pvldb/vol8/p886-vattani.pdf), because this research could only reach a secondary write-up of the trigger condition.
19. **Ng, Harada, Russell (ICML 1999)** — [cite the original, not a lecture deck](https://andrewng.org/publications/policy-invariance-under-reward-transformations-theory-and-application-to-reward-shaping). One paragraph, but it is the difference between knowing and not knowing what "shaping" means.
20. **ARC (FAST 2003)** — [skim for the offline-tuned-baseline device](https://www.usenix.org/legacy/events/fast03/tech/full_papers/megiddo/megiddo.pdf), which is the single cheapest way to defuse the "you tuned your method but not the baselines" criticism.

---

## Open gaps the research could not resolve

Be explicit about these in your thesis's limitations section; they are the boundary of what is known, not oversights.

**Verification gaps you must close yourself.** The exact filenames on `ftp.pdl.cmu.edu` are unverified — the research sandbox's proxy returned HTTP 403 on CONNECT, which is a policy denial and **not evidence the server is down** — and `git clone` of `twitter/cache-trace` timed out at two minutes, so the `samples/` directory's contents are unenumerated. Per-file listings inside `cache_dataset_txt/2022_metaKV/` and `.../2019_wiki/` could not be retrieved because the fetch tool cached per host and ignored the `prefix` parameter. The Alibaba `clusterdata` repo returned `ROBOTS_DISALLOWED`, so **its schemas, file names, total size and licence are unverified from the primary source** and its release duration is genuinely ambiguous (12 hours for collection versus 7 days for the study). **PyTorch could not be installed**, so every torch timing in this report is an estimate anchored to a measured numpy proxy, and the hand-written DQN code is **not execution-verified**. libCacheSim's **multi-tier support could not be verified from the Python binding**, and its TTL *semantics* (lazy versus eager expiry, how `Request.clock_time` interacts with `default_ttl`) are undocumented in what could be fetched — the fields exist, the behaviour is unverified. Treat Python-side multi-tier as unavailable until you check. CleanRL's *repository* state (as opposed to its stale PyPI package) is unverified. d3rlpy's OPE class names for 2.8.1 are unverified. `OBJECT FREQ`, the active-expire cycle's constants, `tracking-table-max-keys`, and the `CLIENT UNTRACKING key` subcommand all need checking against primary Redis references; the documented mechanism for excluding a key in OPTOUT mode elsewhere is `CLIENT CACHING NO`. Kubernetes native-sidecar semantics were not verified against primary documentation. And current patch tags for Postgres 17.x, Grafana, Prometheus, k6, ONNX Runtime and `prometheus_client` were not confirmed.

**Genuine gaps in the literature, which are opportunities.** No published cache-RL paper reports a complete hyperparameter set — RLCache omits γ, batch size and replay size; Cold-RL omits buffer, batch, learning rate, target schedule and ε; Zhong et al. omit learning rates and τ; AWFDRL omits target period and exploration entirely. **No paper specifies a normalisation scheme for RL cache state features.** **No cache-RL paper publishes numeric multi-objective reward weights.** **No cache-RL paper discusses reward hacking or specification gaming**, and none reports a degenerate-constant-policy failure in caching specifically. **No published head-to-head comparison of contextual bandits versus DQN for cache management exists** — the MAB-DFDC paper makes no empirical comparison at all. **No published cache-RL paper uses BDQ**, so the branching-versus-flat comparison for caching is untested. **No published study measures how cache-policy RL degrades with predictor accuracy.** **No paper computes a TTL-aware offline optimal for a key-value cache with writes.** **No published baseline suite, metric convention or evaluation protocol exists for application-level sidecar-plus-Redis two-tier placement.** **No source establishes a standard definition of a cache "volatility score", a canonical stale-read rate for key-value caches, a standard TTL baseline set, or formal definitions of "dip depth" and "time to recover".** **No standardised benchmark for cache workload-shift evaluation exists** — nothing analogous to ALE. **No source reports inference overhead for a *deep* RL cache controller on the request path** (LRB uses GBM; RLCache declined to measure it), so your own measurement would be a genuine, if small, contribution. **No dedicated reproducibility-critique paper for ML-in-caching exists.** And **no ground-truth staleness label exists in any public trace** — staleness must be simulated by replaying writes against simulated cache contents, which is a modelling assumption to state plainly. RGCache ("Caching with Deep Reinforcement Learning", Springer 2025) appeared in search and is likely relevant, but the publisher returned HTTP 429 and its state, action and reward are unverified.

**Constructions that are yours, not prior work.** You will be examined on these, so never cite them as literature: the TTL-constrained Belady bound; the placement baseline lattice; the volatility and predicted-TTL formulas; the three-way fresh/stale/miss classification; the adaptation metrics (dip depth, recovery time, cumulative regret, area under the dip); the TTL baseline ladder; the reward weights; the normalisation scheme; the 19-dimensional state vector; the sibling JSON contracts; the A/B guardrail thresholds; the mapping of rliable's task-and-run structure onto (trace × capacity) and seed; and every effort estimate in the roadmap.

---

## Conclusion

The research reframes this project in one decisive way: **your contribution is not a better eviction policy, and attempting to claim one is the fastest route to a weak dissertation.** SIEVE needs a single bit per object to come within 1.5% of ARC across 1,559 traces, S3-FIFO runs six times faster than optimised LRU, and the field has already judged LRB a loss against S3-FIFO on the grounds that equal performance at higher complexity is not progress. A 20,500-parameter neural network cannot win that argument on eviction. But neither SIEVE nor S3-FIFO nor ARC makes a TTL decision, and none of them makes a placement decision, and the trade-off those decisions govern — hit ratio against stale-read rate — is a *two-dimensional* objective that classical eviction research simply does not address. That is where your 45-action joint policy has something to say that nothing in the literature says, and it is why the right headline is Pareto dominance in a plane rather than a scalar win on a line.

Three practical consequences follow, and they reorder the work. First, the project's gating risk is a file download, not an algorithm: without the plain-text Twitter trace's `op` and `TTL` columns, two of your three action dimensions lose their justification, so **Monday morning's task is the FTP listing and nothing else.** Second, almost every performance instinct a programmer brings to this problem is wrong here — the simulator is twelve times faster than the network, the C library's plugin path is slower than Python, vectorisation costs 1.8×, and the GPU is dead weight — so the engineering time you would have spent on speed should go into the reward design and the evaluation protocol, which is where the dissertation's marks live. Third, the two things most likely to be read as weaknesses are already fixable into strengths: your missing predictor becomes a controlled independent variable through the accuracy-knob ablation, and the unsafety of live online learning becomes a four-stage offline-RL-to-shadow-to-canary validation story that is both more honest and closer to how production RL actually runs. Plan to report that eviction priority contributes little and that the gains concentrate in TTL and placement. A dissertation that knows exactly where its method wins, where it loses, and how far it is from the optimum is a better dissertation than one that claims more and can defend less.

---

## References

**Prior work in RL and ML for caching**
- RLCache (Alabed), arXiv:1909.13839 — https://arxiv.org/pdf/1909.13839
- Cold-RL, arXiv:2508.12485 (2025) — https://arxiv.org/html/2508.12485v1
- Zhong, Gursoy, Velipasalar, DRL content caching, arXiv:1712.08132 — https://arxiv.org/pdf/1712.08132
- AWFDRL (Wang et al.) — https://acris.aalto.fi/ws/portalfiles/portal/53663390/Wang_Attention_weighed_federated_deep_reinforcement.pdf
- LRB, NSDI 2020 — https://www.cs.princeton.edu/~wlloyd/papers/lrb-nsdi20.pdf
- DeepCache, SIGCOMM MECOMM 2018 — https://classpages.cselabs.umn.edu/Spring-2019/csci8980/papers/deepcache.pdf
- Robust Learning-Augmented Caching, arXiv:2106.14693 — https://arxiv.org/pdf/2106.14693
- DRLCache — https://github.com/peihaowang/DRLCache
- RL for Caching with Space-Time Popularity Dynamics, arXiv:2005.09155 — https://arxiv.org/pdf/2005.09155
- US Patent 11,403,525 — https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11403525
- US Patent 12,675,704 — https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/12675704

**Classical and modern cache policies**
- SIEVE, NSDI 2024 — https://junchengyang.com/publication/nsdi24-SIEVE.pdf
- S3-FIFO, SOSP 2023 — https://www.pdl.cmu.edu/PDL-FTP/Storage/FIFOqueues-SOSP23.pdf
- ARC, FAST 2003 — https://www.usenix.org/legacy/events/fast03/tech/full_papers/megiddo/megiddo.pdf
- TinyLFU / W-TinyLFU — https://ar5iv.labs.arxiv.org/html/1512.00727
- LeCaR, HotStorage 2018 — https://www-users.cselabs.umn.edu/Spring-2020/csci5980/papers/AI&ML/leCaR.pdf
- CACHEUS, FAST 2021 — https://www.usenix.org/system/files/fast21-rodriguez.pdf
- MAB-DFDC / OLeCaR, arXiv:2009.11330 — https://arxiv.org/pdf/2009.11330
- Hasslinger et al., Overview of Analysis Methods, arXiv:2308.02875 — https://arxiv.org/pdf/2308.02875
- Berger et al., Practical Bounds on Optimal Caching (FOO/PFOO) — https://www.pdl.cmu.edu/PDL-FTP/associated/pomacs32-berger.pdf
- Jung, Berger, Balakrishnan, Modeling TTL-based Internet Caches, INFOCOM 2002 — https://people.csail.mit.edu/awberger/papers/modeling_ttl_based_internet_caches_infocom2002.pdf
- Vattani, Chierichetti, Lowenstein, Optimal Probabilistic Cache Stampede Prevention, PVLDB 8 — https://www.vldb.org/pvldb/vol8/p886-vattani.pdf

**Reinforcement learning methods**
- Rainbow, arXiv:1710.02298 — https://arxiv.org/pdf/1710.02298
- BDQ (Tavakoli et al., AAAI 2018), arXiv:1711.08946 — https://arxiv.org/abs/1711.08946
- CQL, arXiv:2006.04779 — https://ar5iv.arxiv.org/html/2006.04779
- IQL, arXiv:2110.06169 — https://ar5iv.arxiv.org/html/2110.06169
- Levine et al., Offline RL Tutorial/Review, arXiv:2005.01643 — https://arxiv.org/pdf/2005.01643
- Jiang and Li, Doubly Robust OPE, ICML 2016, arXiv:1511.03722 — https://arxiv.org/pdf/1511.03722
- Off-policy evaluation notes (IS/PDIS/WIS/DR) — https://apxml.com/courses/advanced-reinforcement-learning/chapter-7-offline-reinforcement-learning/offline-off-policy-evaluation
- Ng, Harada & Russell 1999, policy invariance under reward transformations — https://andrewng.org/publications/policy-invariance-under-reward-transformations-theory-and-application-to-reward-shaping
- Reward-shaping lecture notes (secondary) — https://cs.brown.edu/courses/cs2951f/shaping.pdf
- Agarwal et al., Deep RL at the Edge of the Statistical Precipice, arXiv:2108.13264 — https://arxiv.org/pdf/2108.13264v4
- Mao et al., Towards Safe Online RL in Computer Systems, NeurIPS 2019 — https://cs.brown.edu/people/malte/pub/papers/2019-mlsys-training-wheels.pdf
- Gassert & Althoff, Stepping Out of the Shadows, arXiv:2410.23419 — https://arxiv.org/pdf/2410.23419
- Alshiekh et al., Safe RL via Shielding, arXiv:1708.08611 — https://arxiv.org/pdf/1708.08611
- Demystifying RL in Time-Varying Systems, arXiv:2201.05560 — https://arxiv.org/pdf/2201.05560
- Brignac et al., Replay Sample Selection and Storage, arXiv:2308.01895 — https://arxiv.org/pdf/2308.01895
- Continual World, arXiv:2105.10919 — https://arxiv.org/pdf/2105.10919

**Datasets and traces**
- twitter/cache-trace — https://github.com/twitter/cache-trace
- SNIA IOTTA key-value trace 29954 — https://iotta.snia.org/traces/key-value/29954
- cacheMon/cache_dataset — https://github.com/cacheMon/cache_dataset
- Live S3 listing of the `cache-datasets` bucket — https://s3.amazonaws.com/cache-datasets/index.html
- Tiwari, Distributed Traces of Microservices Architecture — https://www.abhishek-tiwari.com/distributed-traces-of-microservices-architecture-publicly-available-datasets/
- alibaba/clusterdata — https://github.com/alibaba/clusterdata
- YCSB workloada — https://gitlab.cs.washington.edu/adnana2/ycsb/-/blob/c2aadd3615dbf2f282f8d8030e330a08f0429905/workloads/workloada
- YCSB workloadc — https://gitlab.cs.washington.edu/adnana2/ycsb/-/blob/ef3333685971d3f4d65f37e3d813fe41bca93950/workloads/workloadc

**Tools and libraries**
- Gymnasium, create a custom environment — https://gymnasium.farama.org/introduction/create_custom_env/
- Stable-Baselines3 DQN — https://stable-baselines3.readthedocs.io/en/master/modules/dqn.html
- Stable-Baselines3 DQN source (defaults) — https://stable-baselines3.readthedocs.io/en/v2.7.1/_modules/stable_baselines3/dqn/dqn.html
- Stable-Baselines3 RL Tips and Tricks — https://stable-baselines3.readthedocs.io/en/master/guide/rl_tips.html
- sb3-contrib — https://sb3-contrib.readthedocs.io/en/master/
- CleanRL dqn.py — https://raw.githubusercontent.com/vwxyzjn/cleanrl/master/cleanrl/dqn.py
- PyTorch DQN tutorial — https://docs.pytorch.org/tutorials/intermediate/reinforcement_q_learning.html
- libCacheSim — https://github.com/1a1a11a/libCacheSim
- libcachesim on PyPI — https://pypi.org/project/libcachesim/
- libCacheSim algorithm overview — https://deepwiki.com/1a1a11a/libCacheSim/3.1-algorithm-overview-and-categories
- libCacheSim oracle and optimal algorithms — https://deepwiki.com/1a1a11a/libCacheSim/3.8-oracle-and-optimal-algorithms
- Caffeine simulator — https://github.com/ben-manes/caffeine/wiki/Simulator
- rliable on PyPI — https://pypi.org/project/rliable/
- d3rlpy README — https://raw.githubusercontent.com/takuseno/d3rlpy/master/README.md
- d3rlpy on PyPI — https://pypi.org/project/d3rlpy
- ONNX Runtime for PyTorch — https://onnxruntime.ai/pytorch
- Andy Jones, Debugging RL Without the Agonizing Pain — https://andyljones.com/posts/rl-debugging.html

**Redis and deployment**
- Redis EXPIRE — https://redis.io/docs/latest/commands/expire/
- Redis key eviction — https://redis.io/docs/latest/develop/reference/eviction/
- Redis diagnosing latency issues — https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/
- Redis client-side caching introduction — https://redis.io/docs/latest/develop/clients/client-side-caching/
- Redis client-side caching reference — https://redis.io/docs/latest/develop/reference/client-side-caching/
- redis-py connect guide — https://redis.io/docs/latest/develop/clients/redis-py/connect/
- Redis version and release guide — https://unanswered.io/guide/redis-latest-version-release-dates-and-updates
- prometheus_client exposition docs — https://tessl.io/registry/tessl/pypi-prometheus-client/files/docs/exposition.md
- OneUptime, cache stampede prevention — https://oneuptime.com/blog/post/2026-01-30-cache-stampede-prevention/markdown
