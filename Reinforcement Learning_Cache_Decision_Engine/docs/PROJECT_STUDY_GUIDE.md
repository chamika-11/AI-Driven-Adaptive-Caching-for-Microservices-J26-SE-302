# Comprehensive Research Study Guide: Reinforcement Learning Cache Decision Engine (RLCache)

**Project Code:** J26-SE-302 (Component 1)  
**Project Title:** Multi-Tier RL Cache Decision Engine (TTL × Eviction Priority × Placement)  
**Researcher / Author:** Thennakoon T.M.N.C. (Registration No: IT23286764)  
**Supervisor:** Mr. Jagath Wickramaratne  
**Institution:** Faculty of Computing / Software Engineering Research  
**Primary Language & Frameworks:** Python 3.10+, NumPy, PyTorch (CPU-optimized), Gymnasium, SciPy, Pandas  

---

## 1. Executive Summary & Project Purpose

### 1.1 What is this Project?
This project is an advanced, production-grade systems-research simulation and reinforcement learning (RL) framework named **`rlcache`**. Its goal is to replace fixed caching heuristics (such as LRU, LFU, and static TTLs) with an autonomous, reinforcement-learning-driven **Cache Decision Engine**.

In high-throughput, latency-critical distributed web architectures (such as social networks, LMS platforms, and e-commerce APIs), caching is organized across multiple tiers:
1. **L1 Local Sidecar Cache:** In-process or host-local cache (e.g., local memory / sidecar container) with ultra-low retrieval latency (~1 µs) but severely restricted byte capacity.
2. **L2 Shared Remote Cache:** Distributed network cache (e.g., Redis cluster) with moderate latency (~300 µs) and larger capacity.
3. **Persistent Backend / Database:** Authoritative storage (e.g., PostgreSQL, microservices) with high latency (~8,000 µs = 8 ms).

Modern systems face a fundamental dilemma:
- If objects are cached with **long TTLs**, cache hit ratios improve, reducing backend database load and improving latency. However, when database records are updated, cached copies become **stale** unless invalidations propagate instantaneously. In reality, network partitions, asynchronous queues, and packet losses cause invalidation messages to be delayed or lost ("lossy invalidation").
- If objects are cached with **short TTLs**, data freshness improves, but hit ratios collapse, creating massive cache churn and triggering backend thundering-herd problems (stampedes).
- Fixed-placement strategies either flood the small L1 cache or under-utilize it by delegating all keys to L2.

### 1.2 What Does this Project Do?
`rlcache` formulates caching as a **joint multi-objective, continuing Semi-Markov Decision Process (SMDP)**. On every cache miss (or backend read that must populate the cache), the Decision Engine observes a comprehensive **19-dimensional state vector** capturing key access recency, frequency, object size, backend latency, key volatility, cache utilization, and system-wide traffic volatility.

The agent outputs a **flat 45-action decision** that simultaneously chooses:
1. **Placement Tier (3 options):** `local` (L1 only), `redis` (L2 only), or `both` (L1 + L2).
2. **TTL Duration (5 buckets):** 5 seconds, 30 seconds, 120 seconds, 600 seconds, or 3,600 seconds.
3. **Eviction Protection / Priority (3 levels):** `low` (0.5× multiplier), `normal` (1.0× multiplier), or `high` (2.0× multiplier) against sampled-LRU eviction.

The engine collects multi-objective rewards across the lifetime of the cached insertion (accumulating hits, latency savings, staleness penalties, memory occupancy costs, and backend fetch penalties) and trains:
- **Double Dueling Deep Q-Networks (DQN)** in PyTorch (with an exact pure-NumPy manual backpropagation reference implementation).
- **Tabular Q-learning** over quantile-discretized state bins.
- **Contextual Bandits** ($\gamma = 0$ ablation) to decouple credit assignment from temporal discounting.

### 1.3 Core Research Invariants & Hypothesis
The research is governed by 9 non-negotiable invariants:
- **INV-1:** Exactly 19 state features (10 per-key, 8 cache-wide, 1 predictor flag); zero key-identity memorization; strictly causal (zero future leakage).
- **INV-2:** Flat `Discrete(45)` joint action space ($3 \text{ placements} \times 5 \text{ TTLs} \times 3 \text{ priorities}$).
- **INV-3:** Learner architecture: Double Dueling DQN (MLP $19 \to 128 \to 128 \to$ dueling heads $V(s)$ and $A(s, a)$).
- **INV-4:** Multi-objective reward: balancing object hits, latency, staleness age, backend load, memory byte-seconds, utilization gating, and stampede mitigation.
- **INV-5:** TTL decisions assigned from discrete geometric buckets: $\{5, 30, 120, 600, 3600\}$ s.
- **INV-6:** Eviction protection priority levels: `low`, `normal`, `high`.
- **INV-7:** Placement choices: `local`, `redis`, `both`.
- **INV-8 (Headline Hypothesis):** The learned policy achieves **Pareto dominance in the (Object Hit Ratio, Stale-Read Rate) plane** over the concave envelope of non-bound heuristic baselines at equal total byte capacity and identical eviction mechanisms.
- **INV-9:** Tabular Q-learning serves as the core proposal RL baseline and methodological ablation.

---

## 2. Experimental Reality & Empirical Findings

This codebase stands out in machine learning research for its **uncompromising methodological honesty and pre-registration rigor**. All experiments, statistical hypotheses, seeds, and gating criteria were frozen in writing *before* evaluation models were executed.

### 2.1 The Reality of the Findings
1. **Hypothesis INV-8 (Pareto Dominance) is NOT Supported:**
   Across all 10 evaluation seeds on synthetic workloads under the pre-registered `harsh` staleness regime, **no learned DQN variant lies beyond the baseline concave envelope at any cache capacity (0/10 seeds everywhere)**. The learned DQN does not beat the state-of-the-art heuristic frontier in the (Hit Ratio vs. Stale-Read Rate) trade-off plane.
2. **Small Capacity (1% Footprint):**
   - The specified Double Dueling DQN statistically outperforms a uniformly random agent ($\Delta U = +0.0226$, 8/10 seeds won).
   - However, the DQN only **ties** a simple heuristic rule: `place_size:p25` (placing small objects $\le 25\text{th}$ percentile into L1 and larger into L2) and ties Tabular Q-learning.
   - At 1% capacity, the cache is dominated by capacity evictions. TTL expiration has virtually zero influence on hit ratios because items are evicted long before their TTL expires. Thus, the problem reduces almost entirely to a capacity-partitioning (placement) task.
3. **Medium & Large Capacity (5% and 25% Footprint):**
   - At 5% and 25% capacities, the specified Double Dueling DQN ($\gamma = 0.95$) degrades relative to simple rules. At 25% capacity, DQN serves ~12.6% stale reads and is heavily outperformed by both the size-partitioning rule and fixed rules.
4. **Bootstrapping Failure & The "Successor State" Problem:**
   - In standard RL for games or robotics, the successor state $s'$ represents the same agent/robot one time-step later.
   - In caching, when an insertion closes (after minutes or hours), setting $s'$ to the observation of the *next arriving request of an arbitrary key* creates severe noise: the Q-value $\max_{a'} Q(s', a')$ reflects the caching situation of a completely unrelated key.
   - Consequently, **bootstrapping ($\gamma = 0.95$) degrades performance**. The contextual bandit arm (`dqn_bandit`, $\gamma = 0$) consistently matches or beats the bootstrapped DQN at 5% and 25% capacity (e.g., at 5% capacity, utility $U = 0.9587$ for bandit vs. $0.9194$ for DQN).
5. **CartPole Correctness Gate (Gate C3):**
   - The PyTorch Double Dueling DQN passed mathematical gradient checks (Gate C1, numerical equivalence to NumPy reference $< 10^{-7}$) and solved all 5 custom single-step/two-step probe Markov environments (Gate C2).
   - On the standard benchmark `CartPole-v1` (Gate C3), the specific dueling + Double DQN architecture solved the task intermittently (hitting returns of 500) but experienced post-convergence policy collapses, failing the strict pre-registered gate (scoring $\ge 300$ in only 2 of 5 seeds). A vanilla DQN ablation (no dueling, no Double target) passed CartPole (4 of 5 seeds $\ge 300$). This instability was fully documented and disclosed prior to cache experiment evaluation.

---

## 3. System Architecture & Theory: How Each Part Works

```
                                  +---------------------------------------------+
                                  |            Request Stream (Trace)           |
                                  |    Read / Write Operations with Timestamps   |
                                  +---------------------------------------------+
                                                         |
                                                         v
                                  +---------------------------------------------+
                                  |              Feature Tracker                |
                                  |   Builds 19-dim State Vector at Miss Time   |
                                  +---------------------------------------------+
                                                         |
                                                         v
                                  +---------------------------------------------+
                                  |            Cache Decision Engine            |
                                  |  (Double Dueling DQN / Tabular Q / Bandit)  |
                                  +---------------------------------------------+
                                                         | Action a in [0, 44]
                                                         | (Placement x TTL x Priority)
                                                         v
+-------------------------------------------------------------------------------------------------------------------+
|                                            Event-Driven Simulator (Engine)                                        |
|                                                                                                                   |
|      +-----------------------------------------+                 +-----------------------------------------+      |
|      |          L1 Local Sidecar Cache         |                 |          L2 Shared Redis Cache          |      |
|      |    Byte Capacity: 10% of L2 (~1 us)     |                 |       Byte Capacity: 1% - 25% (~300 us) |      |
|      |  Sampled-LRU Eviction (Priority Scaled) |                 |  Sampled-LRU Eviction (Priority Scaled) |      |
|      +-----------------------------------------+                 +-----------------------------------------+      |
|                           ^                                                           ^                           |
|                           |                                                           |                           |
|                           +-----------------------------+-----------------------------+                           |
|                                                         |                                                         |
|                                    +-----------------------------------------+                                    |
|                                    |       Min-Heap Event Priority Queue     |                                    |
|                                    | Materialize / Expire / Invalidate / Cap |                                    |
|                                    +-----------------------------------------+                                    |
+-------------------------------------------------------------------------------------------------------------------+
                                                         |
                                                         | Insertion Closes (Last Copy Evicted / Expired / Invalidated)
                                                         v
                                  +---------------------------------------------+
                                  |           Multi-Objective Reward            |
                                  |   r = gate * (Hits + Lat - Stale - Backend) |
                                  +---------------------------------------------+
                                                         |
                                                         v
                                  +---------------------------------------------+
                                  |            Transition Assembler             |
                                  | Assembles (s, a, r, s') and pushes to Replay|
                                  +---------------------------------------------+
```

### 3.1 The 19-Dimensional State Representation (`features_spec.py`, `features.py`)
To prevent future leakage and guarantee causal consistency, observation vectors are sampled as-of request $i$ at timestamp $t_i$. The vector is strictly composed of past history $H_i = \{j < i\}$:

| Index | Feature Name | Block | Meaning & Normalization |
|:---:|:---|:---:|:---|
| `0` | `log_recency_1` | Per-Key | Time since the immediate last request of this key: $\min(1, \frac{\ln(1 + \Delta t)}{\ln(1 + 86400)})$. Sentinel $1.0$ if never seen. |
| `1` | `log_recency_2` | Per-Key | Time between the 1st and 2nd prior requests of this key. Sentinel $1.0$ if never seen. |
| `2` | `count_10` | Per-Key | Key request occurrences in the last 10 requests $\div 10$. |
| `3` | `count_100` | Per-Key | Key request occurrences in the last 100 requests $\div 100$. |
| `4` | `count_1000` | Per-Key | Key request occurrences in the last 1,000 requests $\div 1000$. |
| `5` | `edc` | Per-Key | Exponentially Decayed Counter with half-life $\tau = 60\text{ s}$, normalized by running historical maximum. |
| `6` | `size` | Per-Key | Object payload size in bytes: $\frac{\ln(1 + \text{bytes})}{\ln(1 + \text{size\_max})}$. |
| `7` | `backend_latency` | Per-Key | Simulated per-key backend database retrieval latency (log-normal distribution), normalized via running Welford/EMA z-score clipped to $[-5, 5] \div 5$. |
| `8` | `predicted_ttl` | Per-Key | Predictor's estimated inter-write gap (20th percentile of inter-write intervals), normalized: $\frac{\ln(1 + \text{TTL})}{\ln(1 + 3600)}$. |
| `9` | `volatility` | Per-Key | Predictor-estimated key update frequency: $0.5 \cdot f_{\text{norm}} + 0.3 \cdot \text{ratio} + 0.2 \cdot \text{CV}_{\text{gaps}} \in [0, 1]$. |
| `10` | `utilisation` | Cache-Wide | Total bytes currently cached across L1 and L2 $\div$ Total capacity in bytes $\in [0, 1]$. |
| `11` | `hit_ratio` | Cache-Wide | Rolling hit ratio over the last 1,000 read requests $\in [0, 1]$ (reads only, never miss ratio). |
| `12` | `request_rate` | Cache-Wide | Total requests per second over the last 10 completed seconds (z-score normalized). |
| `13` | `rate_cov_10s` | Cache-Wide | Coefficient of Variation of arrival rates across 1-second bins in the last 10 seconds. |
| `14` | `rate_cov_300s` | Cache-Wide | Coefficient of Variation of arrival rates across 10-second bins in the last 300 seconds. |
| `15` | `top10_share` | Cache-Wide | Fraction of requests in the last 1,000 requests consumed by the top 10 hottest keys $\in [0, 1]$. |
| `16` | `invalidation_rate`| Cache-Wide | System-wide write mutations per second over the last 300 seconds (z-score normalized). |
| `17` | `backend_load` | Cache-Wide | Number of concurrent in-flight backend database fetch windows $\div \text{max\_inflight} (64)$. |
| `18` | `hot_key_flag` | Predictor | Binary indicator $\{0.0, 1.0\}$: whether the key is in the top 1% frequency list in the fit split. |

### 3.2 Action Space Encoding & Decoding (`actions.py`)
Actions are packed into an integer $a \in [0, 44]$ using fixed strides:
$$a = p \times 15 + t \times 3 + e$$
- **Placement ($p \in \{0, 1, 2\}$):** `0: local` (L1 sidecar only), `1: redis` (L2 shared Redis only), `2: both` (mirrored in L1 and L2).
- **TTL Index ($t \in \{0, 1, 2, 3, 4\}$):** $0: 5\text{ s}, 1: 30\text{ s}, 2: 120\text{ s}, 3: 600\text{ s}, 4: 3600\text{ s}$.
- **Priority / Eviction Protection ($e \in \{0, 1, 2\}$):** $0: \text{low } (0.5\times), 1: \text{normal } (1.0\times), 2: \text{high } (2.0\times)$.

### 3.3 Event-Driven Two-Tier Simulation Mechanics (`engine.py`)
1. **Request Lookup Chain:**
   - Read request arrives for key $k$ at time $t$.
   - Simulator inspects L1. If found and $t < \text{expires\_at}$, it's an **L1 Hit** (latency = $1\text{ µs}$).
   - If missing in L1, simulator inspects L2. If found and $t < \text{expires\_at}$, it's an **L2 Hit** (latency = $300\text{ µs}$).
   - Freshness verification: An item is classified as **Fresh** if its cached version equals the source version at the database. If the source version has incremented, it is classified as a **Stale Read**, and stale age is recorded: $\text{age} = t - t_{\text{superseding\_write}}$.
   - If missing in both, it is a **Cache Miss**.
2. **Decision Trigger & Stampede Window:**
   - A miss triggers `policy.decide(ctx)` at fetch start $t_{\text{miss}}$.
   - Backend fetch completes at $t_{\text{materialize}} = t_{\text{miss}} + \text{latency}_{\text{backend}}(k)$.
   - Any concurrent read for the same key arriving during $[t_{\text{miss}}, t_{\text{materialize}}]$ is treated as a concurrent miss (stampede), incrementing the `concurrent` counter without spawning duplicate backend queries.
3. **Write Mutations & Lossy Staleness Model:**
   - When a write request arrives, the authoritative database version increments.
   - L2 invalidation: invalidated synchronously with probability $1 - p_{\text{bypass}}$.
   - L1 invalidation: invalidated with probability $p_{\text{inv\_l1}}$ after delay $d_{\text{inv\_l1}}$.
   - Primary `harsh` staleness regime: $p_{\text{inv\_l1}} = 0.20$, $d_{\text{inv\_l1}} = 10\text{ s}$, $p_{\text{bypass}} = 0.30$.
4. **Eviction Policy:**
   - Byte-based sampled-LRU: selects 8 random candidate objects in the tier.
   - Computes eviction score: $\text{score} = \frac{t_{\text{now}} - t_{\text{last\_access}}}{\text{priority\_multiplier}}$. The candidate with the highest score is evicted.

### 3.4 Multi-Objective Reward Formulation (`reward.py`)
Each cache decision creates an `Insertion` tracking all served reads until the last copy is evicted or expired:
$$r_{\text{raw}} = u \cdot \left[ w_{\text{hit}} H + w_{\text{lat}} \sum e^{-L / L_0} - w_{\text{stale}} \sum \min\left(1, \frac{\text{age}}{\text{TTL}}\right) - w_{\text{backend}} \frac{F}{F_{\text{ref}}} - w_{\text{mem}} \frac{\text{byte\_seconds}}{\text{Cap} \cdot T_{\text{window}}} \right] - w_{\text{stampede}} \frac{\max(0, c - 1)}{2.4}$$

- **Weights:** $w_{\text{hit}} = 1.0, w_{\text{lat}} = 0.5, w_{\text{stale}} = 3.0$ (strictly enforces $w_{\text{stale}} > w_{\text{hit}}$), $w_{\text{backend}} = 1.0, w_{\text{mem}} = 0.3, w_{\text{stampede}} = 2.0$.
- **Utilization Gate ($u$):** If memory utilization exceeds 90%, $u = 1 - \frac{\text{util} - 0.90}{0.10}$, falling linearly to 0 at 100% capacity.
- **Reference Backend Fetches ($F_{\text{ref}}$):** The baseline without a cache: $F_{\text{ref}} = c + H$.
- **Reward Scaling (Decision D-32):** To prevent hot-key reward saturation while bounding learning targets:
$$r_{\text{learner}} = \text{clip}\left(\frac{r_{\text{raw}}}{100.0}, -10.0, +10.0\right)$$

### 3.5 Double Dueling DQN Architecture (`dqn_torch.py`, `qnet_numpy.py`)
- Input: 19 continuous features.
- Body: Fully-connected layers: $\text{FC1}(19 \to 128) \to \text{ReLU} \to \text{FC2}(128 \to 128) \to \text{ReLU}$.
- Value Stream: $V(s) \in \mathbb{R}^1$.
- Advantage Stream: $A(s, a) \in \mathbb{R}^{45}$.
- Identifiability aggregation:
$$Q(s, a) = V(s) + \left( A(s, a) - \frac{1}{45} \sum_{a'=0}^{44} A(s, a') \right)$$
- Target Calculation (Double DQN):
$$y = r + \gamma (1 - \text{done}) Q_{\text{target}}\left(s', \arg\max_{a'} Q_{\text{online}}(s', a')\right)$$
- Loss: Smooth L1 (Huber) loss; Optimizer: AdamW ($\text{lr} = 2.5 \times 10^{-4}$, $\text{weight\_decay} = 0.01$, AMSGrad enabled, gradient norm clipped to 10.0).

---

## 4. Comprehensive File-by-File Breakdown (Non-Markdown Files Only)

Every non-markdown file in the project repository is cataloged and explained below by directory.

### 4.1 Root Files
- **`pyproject.toml`**  
  Standard Python packaging and build configuration. Defines package metadata (`rlcache` v0.1.0, requiring Python $\ge 3.10$), registers the `src/` directory in the Python path, and configures `pytest` testpaths, verbosity options, and custom test markers (`slow`, `realdata`).
- **`requirements.txt`**  
  Pinned dependencies for local development and CPU execution. Includes `numpy`, `pandas`, `scipy`, `gymnasium`, `torch` (CPU wheel), `zstandard` (trace decompression), and `matplotlib`.
- **`requirements-colab.txt`**  
  Minimal dependency specifications tailored for execution inside Google Colab CPU runtimes.
- **`requirements-offline.txt`**  
  Pinned dependency list excluding packages requiring direct internet access or specialized binaries.
- **`.gitignore`**  
  Git exclusion rules ignoring `.venv/`, Python bytecode caches (`__pycache__/`, `*.pyc`), pytest caches, test outputs, and large local scratch datasets.

### 4.2 Configuration Directory (`configs/`)
- **`configs/default.yaml`**  
  The primary YAML experiment configuration file. Contains default parameters mirroring dataclass fields in `src/rlcache/config.py`:
  - `latency`: L1 (1 µs), L2 (300 µs), Backend (8000 µs), L0 normalizer (8000 µs), seed.
  - `reward`: Multi-objective weights ($w_{\text{hit}}=1.0, w_{\text{lat}}=0.5, w_{\text{stale}}=3.0$, etc.).
  - `staleness`: Default preset set to `harsh` ($p_{\text{inv\_l1}}=0.2, d_{\text{inv\_l1}}=10.0\text{ s}, p_{\text{bypass}}=0.3$).
  - `cache`: 64 MB L2 base capacity, L1 set to 10% of L2, sampled-LRU with 8 candidates, priority multipliers $(0.5, 1.0, 2.0)$.
  - `split`: Split fractions (predictor fit ending at 30%, training ending at 70%, validation ending at 80%, test on [80%, 100%]).
  - `dqn`: 128 hidden units, learning rate $2.5 \times 10^{-4}$, $\gamma = 0.95$, batch size 128, replay buffer 200,000, 300,000 decision budget, Double and Dueling enabled.
  - `tabular`: 4 bins per feature, $\alpha = 0.1, \gamma = 0.95, \epsilon = 0.1$.
  - `workload`: Synthetic traffic generator parameters (600,000 requests, 4,000 keys, Zipf $\alpha = 0.99$, 8 hours duration, median write interval 7,200 s).

### 4.3 Core Library (`src/rlcache/`)
- **`src/rlcache/__init__.py`**  
  Package initialization file. Exposes core public APIs (`Config`, `load_config`, `Action`, `encode_action`, `decode_action`).
- **`src/rlcache/config.py`**  
  Central configuration definitions using frozen Python dataclasses:
  - Defines fixed research invariants (`N_FEATURES = 19`, `N_ACTIONS = 45`, `TTL_BUCKETS_S = (5, 30, 120, 600, 3600)`).
  - Dataclasses: `LatencyConfig`, `RewardWeights`, `StalenessConfig`, `CacheConfig`, `SplitConfig`, `DQNConfig`, `TabularQConfig`, `FeatureConfig`, `WorkloadConfig`, and parent `Config`.
  - Built-in staleness presets: `"harsh"` (primary), `"lossy"`, `"ttl_only"`, `"perfect"`.
  - Provides `load_config(path)` to parse YAML configurations and `Config.digest()` to generate deterministic 12-character SHA-256 configuration hashes.
- **`src/rlcache/actions.py`**  
  Codec for the flat `Discrete(45)` action space:
  - Implements `Action` namedtuple (`placement`, `ttl_idx`, `priority`).
  - `encode_action(p, t, e)`: maps coordinates to an integer $a \in [0, 44]$ via $p \times 15 + t \times 3 + e$.
  - `decode_action(a)`: inverts flat action ID back to semantic indices.
  - Pre-decoded vectorized lookup arrays: `PLACEMENT_OF`, `TTL_IDX_OF`, `PRIORITY_OF`, and `TTL_S_OF`.
  - `nearest_ttl_idx(ttl_s)`: utility snapping continuous seconds into the nearest geometric discrete TTL bucket in log-space.
- **`src/rlcache/features_spec.py`**  
  Defines the rigorous schema of the 19 observation features:
  - Declares `FeatureSpec` dataclass recording feature index, feature name, block category (`per_key`, `cache_wide`, `predictor_flag`), source, temporal window, and normalization type.
  - Defines strict temporal slice boundaries ending strictly prior to the current request index $i$ to prevent data leakage.
  - Defines `TABULAR_FEATURE_IDX`: indices of the 5 features used by Tabular Q-learning (`utilisation`, `hit_ratio`, `count_1000`, `volatility`, `predicted_ttl`).
  - Defines `STATE_LADDER`: strict nested feature subsets `S0` through `S5` for future ablation studies.
- **`src/rlcache/features.py`**  
  State builder and feature tracker implementation:
  - `_EmaZ`: Online mean and variance tracker using Welford's algorithm for initial samples transitioning into an Exponential Moving Average (EMA), computing running z-scores clipped to $[-5, 5]$.
  - `Normalizer`: Transforms raw physical feature values into neural-network-ready tensors in $[0, 1]$ or $[-1, 1]$. Implements `freeze()`, `state_dict()`, and `load_state_dict()` to serialize normalization statistics into model checkpoints.
  - `FeatureTracker`: State tracker maintaining fixed-size circular rings and arrays ($O(n_{\text{keys}})$ memory) tracking per-key recency, sliding window frequency counts, exponential decay counters (EDC), global read hit ratios, arrival rate coefficients of variation, and top-10 popularity shares.
- **`src/rlcache/reward.py`**  
  Multi-objective reward engine:
  - Defines `RewardParts` dataclass storing individual reward constituents: hit reward, latency score, staleness penalty, backend fetch cost, memory byte-seconds cost, stampede penalty, utilization gate, raw total, and clipped learner-facing reward.
  - `utilisation_gate(util, start=0.9)`: evaluates penalty threshold when cache capacity exceeds 90%.
  - `compute_reward(ins, w, cap_total_bytes, util_at_decision)`: executes the exact multi-objective formula, scales by 100, and clips to $[-10, 10]$ per Decision D-32.
- **`src/rlcache/transitions.py`**  
  Assembles delayed $(s, a, r, s')$ transition tuples from asynchronous cache insertion lifetimes:
  - Defines `Transition` dataclass storing state $s$, action $a$, clipped reward $r$, successor state $s'$, $done = \text{False}$, duration $\Delta t = t_{\text{close}} - t_{\text{decision}}$, raw pre-clipped reward, timestamps, key ID, and closure reason.
  - `TransitionAssembler`: Policy adapter plugging into the simulator. Buffers open insertions, associates the decision observation $s$, listens for insertion closure events, computes multi-objective reward upon closure, and attaches successor observation $s'$ (from the subsequent decision point, supporting both `successor="any"` and `successor="same_key"` modes).
- **`src/rlcache/env.py`**  
  Gymnasium-compatible environment adapter (`CacheEnv`):
  - Wraps the event-driven simulator into standard Gym API (`reset()`, `step()`) for compliance and verification via `gymnasium.utils.env_checker.check_env`.
  - Exposes `action_space = Discrete(45)` and `observation_space = Box(-1.0, 1.0, (19,))`.
  - Emphasizes intentional deviation from textbook RL: `step()` returns accounting rewards of insertions closed during that step, while actual policy learning occurs via `TransitionAssembler`.
- **`src/rlcache/runner.py`**  
  Convenience orchestration helper:
  - Defines `Run` dataclass binding simulator, transition assembler, and feature tracker.
  - `make_run(...)`: unified factory instantiating and wiring simulator engine, feature normalizers, predictor tables, and transition assemblers with configurable byte capacities.
- **`src/rlcache/evaluation.py`**  
  Evaluation harness implementing the pre-registered evaluation protocol:
  - `EvalContext`: Prepares experiment evaluation context for a given seed, capacity fraction, staleness arm, and trace. Pre-fits predictor tables and gap statistics exclusively on the fit split $[0, 30\%)$.
  - `evaluate_sim_policy(...)`: Executes a policy on the validation $[70\%, 80\%)$ or test $[80\%, 100\%]$ slice starting from a cold cache, discards the first 10% as warm-up, tracks microsecond latencies, computes object hit ratio (OHR), byte hit ratio (BHR), stale-read rates, action entropy, and validation utility $U$.
  - `evaluate_belady(...)`: Evaluates offline Belady bounds on the slice.
- **`src/rlcache/results_schema.py`**  
  Enforces relational schema and integrity for the master dataset `results.csv`:
  - Declares all 44 column names and types (provenance, event counts, headline metrics, decision behavior, utility, diagnostics).
  - `validate_row(row)`: Validates value ranges (ensuring ratios $\in [0, 1]$, non-negativity, fresh + stale + miss == reads).
  - `append_rows(path, rows)` and `read_rows(path)`: Safe appending and reading functions.

### 4.4 Trace Ingestion, Synthesis & Oracles (`src/rlcache/trace/`)
- **`src/rlcache/trace/__init__.py`**  
  Package initialization exporting trace structures and generators.
- **`src/rlcache/trace/record.py`**  
  In-memory columnar trace representation:
  - Defines 11 supported Twemcache operations: `get`, `gets`, `set`, `add`, `replace`, `cas`, `append`, `prepend`, `delete`, `incr`, `decr`.
  - Classifies operations into reads vs. writes (source-of-truth mutations).
  - `Trace`: Columnar struct storing NumPy arrays: `ts` (timestamps), `key` (integer key IDs), `size` (bytes), `client` (client ID), `op` (operation code), and `ttl` (client-specified TTL).
  - `Trace.with_spread_timestamps()`: Distributes sub-second requests sharing identical integer seconds across fractional intervals to prevent artificial concurrent stampedes.
  - `Trace.footprint_bytes()`: Calculates total byte footprint of unique objects across the trace.
- **`src/rlcache/trace/parser.py`**  
  Streaming parser for real-world Twitter Twemcache traces:
  - Parses comma-separated ASCII trace rows: `[timestamp, key, key_size, val_size, client_id, op, ttl]`.
  - Supports streaming decompression of `.zst` (Zstandard) archives without decompressing full multi-gigabyte files to disk.
  - Automatically infers namespace delimiters (e.g., `:`, `|`) to anonymize string keys into dense integer IDs.
  - Causally forward-fills object sizes from preceding write operations onto read operations.
- **`src/rlcache/trace/splits.py`**  
  Implements the pre-registered chronological split:
  - `Splits`: Dataclass storing slice ranges: `fit = [0, 30%)`, `train = [30%, 70%)`, `val = [70%, 80%)`, `test = [80%, 100%]`.
  - `chronological_split(n_requests, cfg)`: Partitions request indices deterministically.
- **`src/rlcache/trace/synthetic.py`**  
  Synthetic trace generator implementing complex production traffic characteristics:
  - Reads generated from an inhomogeneous Poisson arrival process with sinusoidal diurnal intensity variations.
  - Key distribution drawn from a truncated Zipf distribution ($\alpha \in \{0.6, 0.8, 0.99, 1.2\}$) with a temporal locality redraw mechanism (probability $p = 0.3$ drawing from the recent 1,000 requests).
  - Writes generated as independent per-key Poisson processes with log-normally distributed update rates, ensuring key update volatility varies realistically.
  - Supports dynamic traffic shift injectors: `PopularityShift` (rank permutation), `FlashCrowd` (temporary concentration onto hot keys), and `WriteRateShift` (multiplication of write intensity).
- **`src/rlcache/trace/oracle.py`**  
  Two-pass offline oracle annotator:
  - `Oracle`: Dataclass storing lookahead arrays: `next_access_idx`, `next_write_idx`, `next_access_ts`, and `next_write_ts`.
  - `annotate_oracle(trace)`: Runs a reverse sweep ($N-1 \to 0$) computing the exact future request index of the next read access and next write mutation for every request.
  - Strictly sequestered from feature code to guarantee zero lookahead leakage into agent observations.

### 4.5 Predictor Stand-in & Ablation Instruments (`src/rlcache/predictor/`)
- **`src/rlcache/predictor/__init__.py`**  
  Package initialization exporting predictor tables.
- **`src/rlcache/predictor/standin.py`**  
  Mock upstream predictor representing ML forecasting models (e.g., LSTM/ARIMA):
  - Fits exclusively on the predictor-fit split ($[0, 30\%)$).
  - `compute_volatility(trace)`: Combines squashed write rate, write-to-access ratio, and coefficient of variation of inter-write intervals into a volatility score in $[0, 1]$.
  - `compute_predicted_ttl(trace)`: Computes the 20th percentile of inter-write intervals clipped to $[1, 3600]\text{ s}$ (defaulting to 3,600 s for read-only keys).
  - `compute_hot_flag(trace)`: Flags keys in the top 1% access frequency.
  - `PredictorTables`: Container storing frozen per-key arrays.
  - `with_accuracy(accuracy, rng, mode="mixture")`: Degrades predictor quality to test policy sensitivity. The `mixture` mode replaces true predictions with random key values with probability $(1 - \text{accuracy})$, preserving marginal distributions without shrinking variance.

### 4.6 Two-Tier Simulator (`src/rlcache/sim/`)
- **`src/rlcache/sim/__init__.py`**  
  Package initialization exporting simulation primitives.
- **`src/rlcache/sim/engine.py`**  
  The core high-performance, discrete-event two-tier cache simulator:
  - Manages byte capacities for L1 (local sidecar) and L2 (shared Redis).
  - `Insertion`: Tracks an active placement decision, materialization timestamp, served L1/L2 hits, staleness accumulators, and closure reasons (`expiry`, `eviction`, `invalidation`, `hardcap`, `truncated`).
  - `_Copy`: Represents an instance of an object stored in L1 or L2 with size, expiration timestamp, and access history.
  - Min-Heap Event Queue: Manages exact timestamp events: `_EV_MATERIALIZE` (fetch completion), `_EV_EXPIRE` (TTL expiration), `_EV_L1_INVAL` (delayed sidecar invalidation), and `_EV_HARDCAP` (safety timeout).
  - Sampled-LRU Eviction: Selects random resident candidates and evicts the highest idle-time candidate weighted by priority multiplier.
  - Resumable Loop Interface: Exposes `begin()`, `next_decision()`, `commit(action)`, and `run()`.
- **`src/rlcache/sim/policy.py`**  
  Elementary simulation policies for unit testing:
  - `FixedActionPolicy`: Always returns an identical encoded action.
  - `RandomPolicy`: Draws actions uniformly from the 45 action space.
  - `SequencePolicy`: Replays a predefined list of actions for deterministic testing.

### 4.7 Agents & Neural Network Implementations (`src/rlcache/agents/`)
- **`src/rlcache/agents/__init__.py`**  
  Package initialization for RL agents.
- **`src/rlcache/agents/replay.py`**  
  Pure-NumPy circular ring replay buffer (`ReplayBuffer`):
  - Stores float32 transitions: `obs`, `next_obs`, `actions`, `rewards`, `dones`.
  - Owns an independent NumPy random generator for deterministic uniform batch sampling without external framework dependencies.
- **`src/rlcache/agents/qnet_numpy.py`**  
  Pure-NumPy implementation of the Double Dueling Q-Network:
  - Provides a complete, dependency-free reference implementation featuring manual analytical backpropagation.
  - Implements exact AdamW optimizer with decoupled weight decay and AMSGrad variance tracking.
  - Serves as the mathematical ground truth for PyTorch numerical equivalence testing (Gate C1) and provides a fast inference path for evaluations.
- **`src/rlcache/agents/dqn_torch.py`**  
  PyTorch implementation of the Double Dueling DQN:
  - `QNet`: PyTorch module implementing MLP feature extractor ($19 \to 128 \to 128$) splitting into value head $V(s) \in \mathbb{R}^1$ and advantage head $A(s, a) \in \mathbb{R}^{45}$.
  - `TorchLearner`: Manages online and target networks, Smooth L1 (Huber) loss computation, Double DQN target evaluation, AdamW optimizer updates, and Polyak soft target syncing ($\tau = 0.005$).
- **`src/rlcache/agents/dqn_train.py`**  
  Backend-agnostic training driver for DQN models:
  - Drives training across the training split $[30\%, 70\%)$ over 300,000 decisions.
  - Runs initial calibration pass (40,000 requests) to fit and freeze feature normalizers.
  - Handles linear $\epsilon$-greedy exploration decay ($1.0 \to 0.10$ over the first 30% of decisions).
  - Interacts with `TransitionAssembler` and logs training curves (loss, mean Q, max Q, target mean).
  - Provides `GreedyPolicy`: NumPy-based evaluation policy executing forward passes from serialized weight dictionaries.
- **`src/rlcache/agents/tabular_q.py`**  
  Tabular Q-learning agent across discretized state features:
  - `Discretizer`: Discretizes the 5 selected features into 4 bins ($4^5 = 1,024$ states). Supports quantile binning (`qbin`, equal-frequency) and uniform binning (`ewidth`, equal-width).
  - `TabularQ`: Q-table of shape $(1024, 45)$ updated via Bellman equation:
    $$Q(s, a) \leftarrow Q(s, a) + \alpha \left( r + \gamma \max_{a'} Q(s', a') - Q(s, a) \right)$$
  - Implements Amendment M8-a: greedy evaluation selects only actions tried at least once during training, falling back to the visit-weighted global-best action for unvisited states.
- **`src/rlcache/agents/probes.py`**  
  Probe environments for Gate C2:
  - Implements 5 minimal diagnostic Markov environments with analytically known optimal Q-values to prove learner arithmetic correctness.
- **`src/rlcache/agents/dqn_checks.py`**  
  Gate execution test suite:
  - Implements functions to verify Gate C1 (PyTorch vs. NumPy numerical equivalence) and Gate C2 (Probe convergence).

### 4.8 Baselines & Theoretical Bounds (`src/rlcache/baselines/`)
- **`src/rlcache/baselines/__init__.py`**  
  Package initialization exporting baseline registries.
- **`src/rlcache/baselines/policies.py`**  
  Heuristic baseline policy implementations:
  - `StatTTLPolicy`: Snaps per-key inter-write interval statistics (mean, median, 10th percentile from fit split) into the nearest TTL bucket.
  - `PredTTLPolicy`: Uses predictor stand-in `predicted_ttl` snapped to TTL buckets.
  - `AIMDPolicy`: Adaptive Additive Increase Multiplicative Decrease TTL rule (increases TTL by $\alpha$ upon fresh hits; multiplies by $\beta$ upon stale reads).
  - `ZeroStaleOracleTTL`: Theoretical bound setting TTL to the largest bucket less than or equal to the time of the key's next write mutation.
  - Placement Rules (Post-Hoc Addendum M6-B): `HashPlacementPolicy` (static hash-based key tiering), `SizePlacementPolicy` (sizes $\le$ percentile go to L1, larger to L2), and `FreqPlacementPolicy` (frequently accessed keys go to L1).
  - `registry()`: Constructs the frozen roster of 67 heuristic policies + 4 bounds.
- **`src/rlcache/baselines/bounds.py`**  
  Theoretical offline Belady bounds:
  - `belady_bound(...)`: Implements the optimal offline replacement algorithm (MIN/Belady) using future access lookups.
  - Supports classic Belady (`plain`) and `ttl_constrained` Belady (own construction, which invalidates objects immediately when a write mutation occurs, establishing an upper bound on hit ratio for any zero-stale policy).

### 4.9 Analysis & Reporting (`src/rlcache/analysis/`)
- **`src/rlcache/analysis/__init__.py`**  
  Package initialization exporting analysis utilities.
- **`src/rlcache/analysis/pareto.py`**  
  Pareto frontier extraction and geometry:
  - `pareto_mask(stale, ohr)`: Computes non-dominated points in the (Stale-Read Rate, Object Hit Ratio) plane.
  - `envelope(stale, ohr)`: Builds the upper concave envelope via monotone-chain convex hull algorithms.
  - `envelope_ohr(env, stale)` and `delta_ohr(point, env)`: Computes the primary statistic $\Delta\text{OHR}$, measuring an agent's vertical hit ratio gain or deficit relative to the baseline frontier envelope at the same stale-read rate.
  - `hypervolume(...)`: Computes area under the frontier curve.
- **`src/rlcache/analysis/signal.py`**  
  Implements the M7 cheat-agent signal test:
  - Evaluates whether an accurate predictor improves performance over a degraded/shuffled predictor under the heuristic policy.
  - Evaluates pre-registered gating criteria G1 through G4 across development seeds.
  - Trains an MLP regressor on the 19 features to test whether observation features contain predictive signal for ideal TTL targets.
- **`src/rlcache/analysis/report.py`**  
  Automated generator for tables and figures from `results.csv`:
  - `best_by_val(...)`: Selects the single best representative policy per heuristic family using validation split utility $U$.
  - `t2_table(...)` and `t2_markdown(...)`: Formats Table T2 displaying mean $\pm$ sample standard deviation across evaluation seeds.
  - `plot_f2(...)`: Plots the Pareto comparison figure F2.

### 4.10 Execution & Experiment Scripts (`scripts/`)
- **`scripts/run_baselines.py`**  
  CLI script running the frozen set of 67 heuristic baselines and 4 bounds across evaluation seeds 0–9, 3 capacities (1%, 5%, 25%), and validation/test splits, appending validated rows to `results/results.csv`.
- **`scripts/run_tabular_q.py`**  
  CLI script training and evaluating Tabular Q-learning (`tabq:qbin`, `tabq:ewidth`, `tabq:bandit`) across evaluation seeds 0–9.
- **`scripts/run_dqn.py`**  
  Master CLI experiment runner for Deep Q-Networks. Supports `--stage dev` (seeds 100–104) and `--stage eval` (seeds 0–9) across variants (`dqn`, `dqn_bandit`, `dqn_vanilla`, `dqn_perkey`). Features multiprocessing pool execution, checkpoint saving, and resumption.
- **`scripts/dqn_checks.py`**  
  Automated runner for Gate C1 (PyTorch vs. NumPy parity check) and Gate C2 (Probe puzzles).
- **`scripts/dqn_cartpole.py`**  
  Runner for Gate C3 on Gymnasium `CartPole-v1`. Evaluates presets H1–H4 and published RL-Zoo recipe presets H5 (Dueling+Double) and H5v (Vanilla).
- **`scripts/dqn_eval_summary.py`**  
  Parses `results/dqn_eval.csv` and outputs `results/dqn_eval_summary.json`, computing paired $\Delta\text{OHR}$ and $\Delta U$ against reference rules.
- **`scripts/dqn_repair_report.py`**  
  Analyzes the Amendment M9-e repair run comparing the `same_key` successor arm (`dqn_perkey`) against baseline DQN.
- **`scripts/make_colab_bundle.py`**  
  Packages the entire codebase into `colab_bundle/rlcache_colab.zip` and programmatically generates ready-to-run Jupyter notebooks for Google Colab execution.
- **`scripts/make_f2_t2.py`**  
  Reads master `results/results.csv`, performs validation-based baseline selection, outputs summary Table T2 (in Markdown and CSV format for 1%, 5%, and 25% capacity), extracts Pareto envelopes, and plots Figure F2 (`results/F2_pareto_harsh.png`).
- **`scripts/placement_signal.py`**  
  Scans synthetic traffic to quantify the utility signal available in placement tiering versus TTL optimization.
- **`scripts/profile_trace.py`**  
  Inspects real-world Twitter Twemcache sample files, prints schema rows, and computes baseline request statistics.
- **`scripts/reward_scaling.py`**  
  Evaluates reward clipping and scaling hypotheses on development seeds, comparing literal D-10 clipping against scaled D-32 clipping.
- **`scripts/signal_test.py`**  
  Executes the M7 signal test across accuracy levels $(0.0, 0.25, 0.5, 0.75, 1.0)$ on development seeds.
- **`scripts/sim_grid.py`**  
  Runs diagnostic simulator parameter sweeps.
- **`scripts/tabq_coverage.py`**  
  Evaluates state visitation coverage of Tabular Q-learning under quantile binning vs. equal-width binning, generating `results/F_tabq_coverage.png`.
- **`scripts/tabq_gate.py`**  
  Executes the pre-registered development gate for Tabular Q-learning on development seeds 100–109.

### 4.11 Verification & Test Suite (`tests/`)
- **`tests/helpers.py`**  
  Test fixtures, small trace generators, and assertion helpers used across the test suite.
- **`tests/fixtures/twitter_mini.csv`**  
  Small 10-line CSV snippet of real Twitter Twemcache data used to test raw parser parsing and operation decoding.
- **`tests/test_actions.py`**  
  Exhaustive round-trip tests covering all 45 actions, validating stride orders, boundary conditions, and invalid input rejections.
- **`tests/test_baselines_eval.py`**  
  Tests for all heuristic baseline rules, placement rules, offline Belady bounds, and the evaluation slice runner.
- **`tests/test_config_and_schema.py`**  
  Validates YAML config loading, dataclass immutability, configuration hashing, and `results.csv` schema validation rules.
- **`tests/test_dqn_numpy.py`**  
  Unit tests for the pure-NumPy Q-network: analytical gradient verification against finite differences, AdamW optimizer tracking, replay buffer ring operations, training loop determinism, and checkpoint serialization.
- **`tests/test_dqn_torch.py`**  
  Pre-registered Gate C1 test suite: asserts numerical equivalence between PyTorch and NumPy implementations for forward Q-values ($< 10^{-5}$), Huber loss ($< 10^{-4}$), gradients ($< 10^{-3}$), and weights after AdamW steps ($< 10^{-4}$).
- **`tests/test_features.py`**  
  Exhaustive tests for all 19 observation features, Welford/EMA z-score updates, normalizer freezing, and temporal leakage prevention (verifying identical observations when future requests are scrambled).
- **`tests/test_predictor.py`**  
  Tests for predictor stand-in calculations: volatility, predicted TTL quantiles, hot key flags, and accuracy degradation mechanisms.
- **`tests/test_reward_transitions_env.py`**  
  Validates multi-objective reward calculations, utilization gating, asynchronous transition assembly, and Gymnasium environment compatibility (`check_env`).
- **`tests/test_signal.py`**  
  Unit tests for the M7 signal test runner and regression diagnostic.
- **`tests/test_simulator.py`**  
  Comprehensive test suite for the two-tier cache simulator: verifying L1/L2 byte capacity limits, sampled-LRU eviction priorities, exact min-heap TTL expiration, lossy invalidation, and concurrent miss stampedes.
- **`tests/test_synthetic_split_oracle.py`**  
  Tests synthetic workload generation, chronological split boundaries, and two-pass lookahead oracle annotations.
- **`tests/test_tabular_q.py`**  
  Tests for Tabular Q-learning: quantile discretization, Bellman table updates, greedy action selection, and unvisited state fallbacks.
- **`tests/test_trace_parser.py`**  
  Validates Twitter Twemcache trace parsing, 11-operation classification, timestamp spreading, and Zstandard streaming.

### 4.12 Cloud Execution Bundle (`colab_bundle/`)
- **`colab_bundle/M9_dqn_colab.ipynb`**  
  Interactive Jupyter notebook configured for Google Colab CPU runtimes. Automatically unzips code, installs dependencies, runs Gates C1–C3, and executes DQN training and evaluation.
- **`colab_bundle/M9e_repair_colab.ipynb`**  
  Jupyter notebook for running the Amendment M9-e repair experiments (`dqn_perkey`) on Google Colab.
- **`colab_bundle/rlcache_colab.zip`**  
  Byte-for-byte portable ZIP archive containing the complete codebase, configurations, scripts, and tests for cloud execution.

### 4.13 Raw Traces (`data/`)
- **`data/raw/twitter_samples_2020Mar/cluster012`**  
  Plaintext ASCII sample trace from Twitter Twemcache cluster 12 (write-heavy cluster, ~66.5 MB, 1 million requests spanning ~58 seconds). Used for parser and schema verification.
- **`data/raw/twitter_samples_2020Mar/cluster022`**  
  Sample trace from Twitter Twemcache cluster 22 (~73.9 MB).
- **`data/raw/twitter_samples_2020Mar/cluster052`**  
  Sample trace from Twitter Twemcache cluster 52 (~44.1 MB).

### 4.14 Results & Artifacts (`results/`)
- **`results/results.csv`**  
  The master experiment database containing 4,620 validated evaluation rows covering all heuristic baselines, offline bounds, Tabular Q-learning variants, and DQN variants across 10 evaluation seeds, 3 capacities, and validation/test splits.
- **`results/dev_results.csv`**  
  Development-phase experiment rows on development seeds ($100+$).
- **`results/dqn_dev.csv` & `results/dqn_dev.json`**  
  Results and JSON summary of the pre-registered DQN development gate (seeds 100–104).
- **`results/dqn_eval.csv` & `results/dqn_eval_summary.json`**  
  Results and summary metrics for the formal 10-seed evaluation run of DQN variants.
- **`results/dqn_eval_stdout.log`**  
  Complete execution terminal log from the 8-hour evaluation run of `scripts/run_dqn.py`.
- **`results/dqn_repair_dev.csv` & `results/dqn_repair_report.json`**  
  Outputs of the Amendment M9-e repair run on dev seeds 110–119.
- **`results/dqn_repair_stdout.log`**  
  Execution terminal log of the M9-e repair run.
- **`results/F2_pareto_harsh.png`**  
  The headline visual result: high-resolution Pareto plot showing Object Hit Ratio versus Stale-Read Rate across all policies and concave envelopes at 1%, 5%, and 25% capacities.
- **`results/F_tabq_coverage.png`**  
  Bar plot illustrating state visitation coverage of Tabular Q-learning under quantile binning (322 states visited) versus equal-width binning (44 states visited).
- **`results/frontier_harsh_cap0.01.json`, `cap0.05.json`, `cap0.25.json`**  
  JSON files containing vertex coordinates for the baseline non-dominated sets and concave envelopes at each capacity.
- **`results/signal_test.csv` & `results/signal_test.json`**  
  Metrics and gating evaluation records for the M7 cheat-agent signal test.
- **`results/T2_harsh_cap0.01.csv` & `T2_harsh_cap0.01.md`**  
  Summary Table T2 for 1% capacity reporting mean and standard deviation across seeds for all policy families.
- **`results/T2_harsh_cap0.05.csv` & `T2_harsh_cap0.05.md`**  
  Summary Table T2 for 5% capacity.
- **`results/T2_harsh_cap0.25.csv` & `T2_harsh_cap0.25.md`**  
  Summary Table T2 for 25% capacity.
- **`results/tabq_dev.csv` & `results/tabq_dev.json`**  
  Execution records for the Tabular Q development gate.
- **`results/tabq_eval_summary.json`**  
  Evaluation summary for Tabular Q-learning across evaluation seeds 0–9.
- **`results/dqn_ckpt/` & `results/dqn_ckpt_repair/`**  
  Directories storing serialized `.npz` model checkpoints containing exported weights (`W1`, `b1`, `W2`, `b2`, `Wa`, `ba`, `Wv`, `bv`) and frozen `Normalizer` state dictionaries for all trained seeds and variants.

### 4.15 Scratch & Diagnostic Directory (`scratch/`)
This directory contains utility scripts, one-off diagnostic tools, test sandboxes, and verification logs generated during research milestones:
- **Diagnostic Scripts:**
  - `random_diag.py`: Investigates why random action selection beat fixed rules at 1% capacity (discovering the placement-mixing effect where random policies accidentally achieve disjoint L1/L2 utilization).
  - `diag_q.py`: Analyzes learned Q-values to check for value collapse or degeneracy.
  - `dt_stats.py`: Measures the empirical distribution of decision-to-closure durations $\Delta t$.
  - `parts_stats.py`: Deconstructs multi-objective reward components across decisions.
  - `profile_shard.py`: Benchmarks memory consumption and throughput of trace loading.
  - `fisher.py`: Computes Fisher's exact test comparing CartPole H5 and H5v success rates.
  - `paired.py` & `dqn_dev_paired.py`: Computes paired bootstrap confidence intervals between policies on development seeds.
  - `learned_summary.py`: Formats comparison tables for learned policies.
  - `test_write.py`: Minimal file I/O verification script.
  - `append_dqn_eval.py`: Idempotently validates and appends evaluation rows to `results.csv`.
- **Patch & Maintenance Scripts:**
  - `patch_engine.py`, `patch_cartpole.py`, `patch_bundle.py`, `patch_successor.py`, `patch_m6b.py`, `patch_vanilla.py`, `patch_h5.py`, etc.: Incremental maintenance scripts used to refactor code blocks, update gym loops, or synchronize documentation during milestones.
- **Logs:**
  - Execution logs: `cartpole_numpy.log`, `cartpole_torch.log`, `c3_H5.log`, `c3_H5v.log`, `tune_H1.log` through `tune_H4.log`, `dqn_dev_run.log`, `signal_test.log`, `tabq_gate.log`, `run_baselines_eval.log`, `run_tabq_eval.log`.
- **Intermediate Checkpoints & Data:**
  - `smoke_ckpt/`, `smoke2_ckpt/`: Checkpoints from end-to-end smoke testing.
  - `placement_classes.json`, `placement_oracle.json`, `reward_scaling.json`, etc.: Serialized intermediate analysis outputs.
- **Mutation & Bundle Verification Sandboxes:**
  - `scratch/mut/`, `scratch/mut2/`, `scratch/mut3/`, and `scratch/bundle_check/`: Isolated code trees used during milestone transitions to verify that refactorings and zip bundles cleanly pass full test suites.

---

## 5. End-to-End Data Lifecycle & Operational Workflow

To understand how the entire codebase executes as a unified pipeline, follow this end-to-end workflow:

```
[1. Trace Generation / Ingestion]
        |
        +---> Synthetic Traffic (`generate_synthetic`): 600k requests, Zipf(0.99), 4000 keys, 8 hours
        |     OR Real Twitter Traces (`TwemcacheParser`): Streaming decompressed .zst shards
        |
[2. Oracle Annotation & Chronological Partitioning]
        |
        +---> `annotate_oracle`: Reverse sweep computes next_access_idx and next_write_idx
        +---> `chronological_split`: Partition into Fit [0, 30%), Train [30, 70%), Val [70, 80%), Test [80, 100%]
        |
[3. Upstream Forecasting Stand-in]
        |
        +---> `PredictorTables.fit`: Computes volatility, predicted TTL, and hot key flags on Fit split [0, 30%) ONLY
        |
[4. Offline Calibration Pass]
        |
        +---> Random policy runs on the first 40k requests of Train split [30, 70%)
        +---> Learns running z-scores and maximum bounds in `Normalizer`, then calls `norm.freeze()`
        +---> (For Tabular Q): Fits equal-frequency quantile bin edges in `Discretizer`
        |
[5. Training Execution Loop (`run_dqn.py` / `run_tabular_q.py`)]
        |
        +---> Simulates Train split from cold start
        +---> On Cache Miss:
        |       1. `FeatureTracker` builds 19-dim observation vector s as-of request i-1
        |       2. Epsilon-greedy policy selects action a in [0, 44] (Placement x TTL x Priority)
        |       3. Simulator creates `Insertion`, begins fetch window [t, t + latency]
        +---> During Insertion Lifetime:
        |       - Tracks L1/L2 hits, staleness ages, byte-seconds, concurrent stampede misses
        +---> On Insertion Closure (Last copy evicted, expired, or invalidated):
        |       1. `compute_reward` evaluates multi-objective formula, clips to [-10, 10]
        |       2. `TransitionAssembler` awaits next decision to obtain s'
        |       3. Emits transition (s, a, r, s', done=False) into `ReplayBuffer`
        +---> Optimization Step (Every 4 decisions after 10k decisions):
        |       1. Samples batch of 128 transitions from `ReplayBuffer`
        |       2. Computes Double DQN target via online argmax and target evaluation
        |       3. Updates QNet via AdamW with gradient clipping (norm 10.0)
        |       4. Performs soft target update: target = (1 - tau) * target + tau * online
        |
[6. Evaluation & Benchmarking (`evaluation.py`, `run_baselines.py`)]
        |
        +---> Runs frozen policies on Validation [70, 80%) and Test [80, 100%] splits from cold start
        +---> Discards initial 10% of requests as cache warm-up
        +---> Records metrics: OHR, BHR, stale rate, mean/p95 latency, evictions, expirations
        +---> Validates schema and appends rows to `results/results.csv`
        |
[7. Frontier Extraction & Primary Analysis (`make_f2_t2.py`, `pareto.py`)]
        |
        +---> Filters validation split to select the best policy per heuristic family via Utility U
        +---> Extracts non-dominated Pareto frontier points on Test split in (Stale Rate, OHR) plane
        +---> Constructs concave upper envelope via monotone-chain convex hull
        +---> Calculates primary test statistic: Delta_OHR = OHR_agent - OHR_envelope(stale_agent)
        +---> Generates summary Tables T2 and renders publication Figure F2
```

---

## 6. Key Takeaways for Research & Viva Presentation

If you are uploading this study guide to an LLM or using it to prepare for a thesis defense (viva), emphasize these core intellectual contributions:

1. **System Modeling Fidelity:**  
   Unlike toy RL caching papers that assume unit object sizes, instant invalidations, and synchronous single-request rewards, `rlcache` implements a byte-accurate, two-tier cache with asynchronous delayed credit assignment, concurrent fetch stampedes, and realistic lossy invalidations.
2. **Methodological Rigor & Pre-Registration:**  
   Every baseline, hyperparameter, seed partition, and statistical test was pre-registered in markdown documentation before executing models. When Gate C3 failed on CartPole, the failure was formally disclosed rather than swept under the rug.
3. **Scientific Value of the Findings:**  
   The project demonstrates that Deep RL does not magically solve multi-tier caching:
   - At small capacities (1%), caching is dominated by capacity pressure where simple size-based placement heuristics match or beat DQN.
   - Across transitions, state temporal decoupling breaks bootstrapping, making Contextual Bandits ($\gamma = 0$) superior to standard bootstrapped RL ($\gamma = 0.95$).
4. **Reproducibility:**  
   The entire framework is deterministically seeded, verified via dual PyTorch and NumPy implementations, and equipped with single-command reproduction scripts (`make_f2_t2.py`) and self-contained Google Colab execution bundles.
