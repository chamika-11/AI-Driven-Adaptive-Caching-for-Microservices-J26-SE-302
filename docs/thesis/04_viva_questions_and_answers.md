# Likely viva questions, with answers (plain language, with the evidence to point to)

How to use: answer in 3-4 sentences, then point to the table or figure. Numbers are from `02_key_tables.md`, `docs/REAL_TRACE_R1.md`, `docs/REAL_TRACE_R2.md`,
`docs/M9_DQN_EVAL.md`, `docs/M11_ESSENTIALS.md` and `docs/IMPLEMENTATION_DECISIONS.md` (the decision/contradiction log).

## A. The idea and the design

**1. What problem does your research solve?**
When a cache misses, someone must choose how long to keep the item, how protected it is, and where to store it. Fixed rules ignore how the traffic behaves. I built and
tested a reinforcement-learning agent that chooses these three things per miss, to see whether it can beat fixed rules on both hit ratio and stale reads.

**2. Why reinforcement learning rather than a simple model?**
The effect of a decision (hits, stale reads, memory use) only appears later, when the copy leaves the cache, and the choices interact (TTL, protection, placement).
RL is designed for delayed, interacting rewards. I also tested the "no future planning" version (a contextual bandit) to check whether planning ahead matters, and it did not.

**3. Why 45 actions and exactly 19 inputs?**
They come from the research proposal: 5 keep-times x 3 protection levels x 3 placements, and 19 numbers (recency, frequency, size, volatility, predicted TTL, cache fullness,
request rate, ...) all computed from the trace fields and the simulator state with no look-ahead. I kept the specification fixed so the result is about the method, not about re-designing it.

**4. Why a simulator and not a real Redis?**
A simulator lets me replay the same traffic through every policy under identical conditions, run many seeds, and compute bounds. The price is that latency and staleness are
modelled. A live Redis demo is the planned extension and is not built; I state that limitation openly.

**5. How is staleness measured if the trace doesn't record it?**
It cannot be measured from any public trace. I use a configurable staleness model driven by the trace's real write events (a write invalidates the copy with some probability
and delay). The primary setting ("harsh": 20% invalidation probability, 10 s delay, 30% bypass) was fixed in advance; "lossy" and "TTL-only" were declared as sensitivity settings.

## B. Methods and honesty

**6. How do you know the agent's code is correct?**
Three independent checks: the PyTorch learner equals a separate numpy implementation to about 1e-7 (forward pass, loss, gradients, optimiser step); it recovers the exact
values on five textbook probe problems; and 282 automated tests pass, including no-look-ahead and invariant tests for the simulator. One check **failed**: on CartPole the full
design reached the target in 1/5 and 2/5 runs (3 needed), while the plain version passed 4/5. I disclosed this next to every agent number and did not tune around it.

**7. What is pre-registration and why did you do it?**
Before each experiment I wrote down the exact pass mark and the decision rule, then ran it once. Anything added later (e.g. the placement rules, the extra statistics) is labelled "post-hoc".
It prevents tuning until the answer looks good, and it makes a negative result trustworthy.

**8. How did you avoid cherry-picking and data leakage?**
Time-ordered splits (fit 0-30%, train 30-70%, validation 70-80%, test 80-100%); features use only the past; the evaluation seeds were used once and never overwritten; development seeds
and evaluation seeds are separate; every repair attempt needed a new written plan and fresh seeds.

**9. What statistics did you use and why?**
Paired comparisons by seed with bootstrap confidence intervals (not just means), Wilcoxon tests with Holm correction across the family of comparisons, interquartile mean and
probability-of-improvement summaries. With 5-10 seeds, a result counts only if the interval excludes zero.

**10. Why 1% of the working set as the main cache size?**
It is a realistic "small cache" regime where the policy matters; I nominated it before running anything. I also report 5% and 25%.

**11. Why sample 1% / 2% of the keys of the real traces?**
The full traces are terabytes. Sampling keys consistently (the same hash rule for every file) keeps every request of the chosen keys, so the access pattern per key is preserved, and I scale
the cache size with the sampled footprint, as is standard (SHARDS-style spatial sampling).

## C. Results

**12. What is your main result?**
The agent is slightly better than random choice, ties a simple size rule, and is clearly worse than strong simple rules such as S3-FIFO with a 1-hour TTL. On the synthetic 1%
cache: agent U 0.666, size rule 0.668, S3-FIFO rule 0.753. On two real clusters the picture is the same (Table C1, C2). No agent ever beat the best baselines on hit ratio and stale reads together.

**13. So your research failed?**
No. The research question was open: can RL beat strong rules? I built a validated engine and tested it fairly on synthetic and real traffic, with the tests fixed in advance. The answer,
under these conditions, is no. That is a contribution: it shows that careful RL is not enough when simple rules are already close to the theoretical hit-ratio limit (for example 85.0% vs the Belady bound 85.2% on real cluster 52).

**14. Why does the simple rule win?**
For these workloads the hit ratio is already near its limit, so the only room is in the stale-read trade-off, and the agent's inputs say little about when a key will next change (shown in my signal tests).
Also S3-FIFO's eviction is much better than the simulator's default sampled-LRU that the agent used (+8 hit-ratio points). When I let the agent sit on top of S3-FIFO on real data it still did not win.

**15. Did you try to fix the agent?**
Yes, in a disciplined way: a pre-registered repair of how one decision links to the next (it failed its criteria), a published CartPole recipe (the full design still failed that check), a plain-DQN variant, a stale-penalty sweep
(the stale rate went up, not down), and an agent on S3-FIFO (on synthetic development seeds it beat the plain S3-FIFO rule on average, +0.025 U, but in 7 of 10 seeds, short of my 8-of-10 bar, and it was not beyond the frontier). Each was written down first and reported whatever happened.

**16. Why did the stale-penalty sweep go the wrong way?**
I don't know; I report it as an unexplained negative result. Candidates (untested): the reward is scaled and clipped so stale cost is a small share of it at 1% cache, and the inputs carry little
information about future writes. I would test these next with a controlled experiment.

**17. What does the cross-trace test show?**
Training on one real cluster and testing on the other costs the no-future-planning agent almost nothing (U 0.933 vs 0.938 on cluster 22), so it learns something general, but still not enough
to beat the S3-FIFO rule. It also shows that the weak results are not simply overfitting to one trace.

**18. Why is the no-future-planning (gamma = 0) agent as good or better?**
The effect of a decision is already captured in its own reward (it accumulates all the reads until the copy leaves the cache). The next decision is about an unrelated key, so adding "future value"
adds noise. This is consistent in four independent data sets (two synthetic, two real). It suggests the cache problem is only weakly sequential.

**19. What about the workload-shift experiments?**
I injected four shifts (hot set changes, flash crowd, daily rhythm, 10x faster data changes) and compared frozen and online-learning agents with adaptive rules. The agent did not adapt better, and under the
10x write shift it did not shorten its keep-times, so I cannot claim adaptation. 5 seeds and a hindsight-based reference are stated limitations.

## D. Limitations and next steps

**20. What are the main limitations?**
Synthetic data from one generator; two real clusters from one company; keys sampled; staleness and latency modelled; 5-10 seeds; no ARC / W-TinyLFU / LeCaR baselines; the CartPole check failed
for the full agent design; real windows of 2.2-10 hours. All are listed in `docs/THREATS_TO_VALIDITY.md` against the twelve standard criticisms.

**21. Could this be used in production?**
Not as it stands. It has only run in a simulator, it is not connected to Redis, and a plain S3-FIFO cache performs better on the data I tested. The deliverable is the validated method and the evidence.

**22. What would you do with more time?**
(1) Study why the agent on S3-FIFO beats the plain S3-FIFO rule on synthetic development seeds (+0.025 U, 7 of 10 seeds) but ties a simple size rule and does worse on real traces. (2) More real clusters and longer windows. (3) Richer inputs about write behaviour (needs supervisor approval because
it changes the "19 inputs" specification). (4) The live Redis deployment to close the simulation gap.

**23. What is the contribution to knowledge?**
A reproducible, pre-registered comparison of an RL cache controller against strong simple rules on synthetic and real traffic, a documented set of negative results (including an unexplained one), and a complete,
tested open implementation (simulator, agent, baselines, evaluation and live dashboard) that others can extend.

## E. Short "traps" and one-line answers

* *"Your agent loses to a rule, so RL is useless?"* - Not shown: only for this workload family, this feature set and this budget. It is evidence that the bar is high, not a proof for all caches.
* *"Is the real-data result trustworthy if the traces were sampled?"* - Sampling keeps per-key behaviour; capacities scale with the sample; the same rule was used for every file; results agree with the synthetic study.
* *"Why report the CartPole failure?"* - Because hiding it would be dishonest; it limits what can be said about the learner and the claim is worded accordingly.
* *"Did you tune on the test set?"* - No. Test seeds were used once; development seeds are separate; the pre-registration log shows every change.
* *"What is Pareto dominance?"* - Being better on both axes at once (more hits and fewer stale reads). No agent achieved it on any data set.
