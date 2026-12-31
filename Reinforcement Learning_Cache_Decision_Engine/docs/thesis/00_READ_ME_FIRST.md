# Thesis write-up material (generated 2026-10-18)

| file | what it is |
|---|---|
| `01_plain_language_summary.md` | the whole project and every result, in plain words (start here) |
| `02_key_tables.md` | the key result tables, generated from the result files (synthetic 1/5/25%, real cluster 52 and 22, cross-trace) |
| `03_figures.md` + `figures/` | 8 figures with captions and a suggested order |
| `04_viva_questions_and_answers.md` | 23 likely viva questions with answers and traps |
| `05_glossary.md` | the terms in plain words |

Evidence trail (for any number you quote): `docs/IMPLEMENTATION_DECISIONS.md` (requirements, decisions, contradictions, change log), `docs/PREREGISTRATION.md` (what was decided before each run),
`docs/M9_DQN_EVAL.md`, `docs/M11_ESSENTIALS.md`, `docs/REAL_TRACE_R1.md`, `docs/REAL_TRACE_R2.md`, `docs/THREATS_TO_VALIDITY.md`, `docs/LIVE_DASHBOARD.md`.
Regenerate tables and figures: `python scripts/make_thesis_material.py` (needs `results/results.csv`, `results/real_cluster52.csv`, `results/real_r2.csv`).

Status at the time of writing: all results are SYNTHETIC or REAL-TRACE with MODELLED staleness/latency; the specified agent does not beat strong simple rules; the CartPole check was not met for the full agent design;
the live Redis demo is not built; the S3-FIFO development run (Addendum M11-F) finished: the agent on S3-FIFO beat the plain S3-FIFO rule on average (+0.025 U, 7 of 10 seeds) but missed the pre-set 8-of-10 bar, did not go beyond the frontier, and tied a simple size rule under S3-FIFO.
