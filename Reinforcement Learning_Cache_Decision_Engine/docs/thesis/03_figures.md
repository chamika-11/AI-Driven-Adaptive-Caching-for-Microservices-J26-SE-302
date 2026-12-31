# Figures for the thesis (files in `docs/thesis/figures/`)

Every figure is SYNTHETIC or REAL as stated in its title. All come from `results/*.csv` (regenerate with `python scripts/make_thesis_material.py` and `python scripts/make_artifacts.py`).

| # | File | What it shows | How to read it / what to say |
|---|---|---|---|
| 1 | `fig1_ranking_all_datasets.png` | Mean utility U of the agents (orange), simple rules (green) and random (purple) on synthetic traffic and on the two real clusters, 1% cache | Simple rules (green, e.g. S3-FIFO/FIFO/LRU with a 1-hour TTL) sit at the top on all three data sets; the agents are in the middle or bottom. Error bars = spread over seeds. **This is the headline figure.** |
| 2 | `fig2_hit_vs_stale_real.png` | Hit ratio (up is better) against stale reads (left is better) on the two real clusters; grey = all baselines, green line = the best the baselines can do together, orange = agents | An agent would have to be above or left of the green line to "dominate" the baselines. None is. This is the Pareto-dominance (INV-8) test, which fails on both real traces. |
| 3 | `fig3_cross_trace.png` | The agent trained on cluster A and tested on cluster B, compared with the same agent trained on B | Bars close together = what it learned transfers. The no-future-planning variant loses almost nothing; neither version reaches the dashed S3-FIFO line. |
| 4 | `fig4_synthetic_pareto_F2.png` | The same hit-vs-stale picture for synthetic traffic at the three cache sizes (project figure F2) | The baseline frontier, the fixed-TTL ladder and the bounds. |
| 5 | `fig5_miss_ratio_curves_F1.png` | Miss ratio against cache size for the baselines (0.1% to 25% of the working set), with Belady bounds (project figure F1) | The standard cache picture; strong eviction rules sit lowest among practical policies. Agents only at 1/5/25%. |
| 6 | `fig6_iqm_intervals_F3.png` | Interquartile-mean score of each agent against random, with 95% intervals (project figure F3) | Shows the agents are slightly above random on average, with overlapping intervals between agents. |
| 7 | `fig7_prob_of_improvement_F5.png` | Probability that the row agent beats the column agent on a random seed and cache size (project figure F5) | Values near 0.5 mean no clear winner; the no-future-planning variants are slightly ahead. |
| 8 | `fig8_adaptation_shifts_F7.png` | Hit ratio over time around four injected workload shifts (project figure F7) | The dashed line is the moment of the shift; the agents (purple/brown/pink) do not recover faster than S3-FIFO or SIEVE, which stay higher throughout. |

Also useful for the viva: the **live dashboard** (`docs/LIVE_DASHBOARD.md`) shows the same comparison moving in real time, including the 19 inputs and the action scores of the model.

## Suggested figure order in the thesis
Chapter "Results": Fig 1 (overview) -> Fig 4/5 (synthetic detail) -> Fig 6/7 (statistics) -> Fig 8 (shifts) -> Fig 2/3 (real data and transfer).
Appendix: the dashboard screenshots and training curves (training curves were not saved by the evaluation runs; only diagnostics in the logs).
