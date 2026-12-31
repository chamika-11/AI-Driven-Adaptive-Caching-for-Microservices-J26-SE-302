# Backup screenshots of the live dashboard (real Twitter cluster 52 sample, 5.7 h, 1% cache; model = demo model trained on it)

Taken 2026-10-19 from the running demo (`live\start_demo.ps1`). Use them only if the live demo cannot run; say "recorded earlier from the same system".
For sharper backups, take your own full-resolution screenshots during rehearsal (Win + Shift + S) and a short screen recording (Win + Alt + R, Xbox Game Bar).

| file | shows |
|---|---|
| `demo_01_overview_decision_log.png` | top numbers (hit ratio, stale reads, utility, progress) and the decision log of the latest cache misses |
| `demo_02_hit_stale_utility.png` | model vs four rules over time: hit ratio, stale reads, utility, cache fullness |
| `demo_03_actions_sees_thinks.png` | where each policy stores items, TTL and priority mix; the 19 inputs the model sees; the model's best score per kind of action |
| `demo_04_confidence_totals.png` | model confidence and scores, backend load, and whole-replay totals per policy |

## Presentation dashboard (2026-10-21, same data)
| file | shows |
|---|---|
| `demo_05_presentation_json_in_process_out.png` | the main page: 1 INPUT JSON, 2 PROCESS (check, scale, score 45 actions, decode), 3 OUTPUT JSON, then the live numbers |
| `demo_06_presentation_full_page.png` | the whole presentation dashboard including decision log and model-vs-rules charts |
The four screenshots above (`demo_01`-`demo_04`) are from the *technical details* dashboard.
