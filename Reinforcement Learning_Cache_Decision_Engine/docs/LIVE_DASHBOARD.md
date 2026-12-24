# Live Grafana dashboard for the RL cache model (simulator replay)

**Two dashboards (2026-10-21).** *Presentation* (home page, `rl_cache.json`): the JSON page (input JSON -> process -> output JSON; paste, edit or upload your own request), four live numbers,
the decision log, and model-vs-rules hit-ratio / stale-read charts plus the whole-replay utility. *Technical details* (`rl_cache_technical.json`, link at the top): the previous 23 panels
(cache fullness, action mixes, the 19 inputs, scores, confidence, backend load, totals). `live\start_demo.ps1` starts everything and picks free ports (it prints them; another program may use 3000/8000).
The JSON page and its endpoints: `docs/JSON_INTERFACE.md`. Regenerate both dashboards: `python scripts/make_grafana_dashboard.py [--metrics-port N]`.

What it shows: the trained model and four simple rules replay the SAME stream of cache requests in the simulator, side by side and
fast-forwarded. The dashboard shows hit ratio, stale reads, utility, where/how long the policies keep items, how full the caches are,
what the model "sees" (its 19 inputs at the last decision), what it "thinks" (best Q score per kind of action, confidence) and the
backend load. Synthetic or real data - the info is in the metrics; the dashboard is the same either way.

## Pieces (all in the project)
| file | job |
|---|---|
| `scripts/live_dashboard.py` | replays the policies in the simulator at `--speed` x real time and serves `http://localhost:8000/metrics` |
| `src/rlcache/live/` | the metric server (no extra packages) and the paced, instrumented runner |
| `live/docker-compose.yml`, `live/prometheus.yml` | Prometheus (collects the metrics every second) + Grafana (the dashboard) |
| `live/grafana/dashboards/rl_cache.json` | the dashboard (regenerate with `python scripts/make_grafana_dashboard.py`) |
| `scripts/train_live_checkpoint.py` | trains one demo model on a prepared real trace and saves it |

## Run it (three terminals or three commands)
1. **Start the replay** (synthetic world, existing saved model):
   ```
   .venv\Scripts\python.exe scripts\live_dashboard.py --trace synthetic --seed 0 --cap 0.01 --model results\dqn_ckpt\dqn_cap0.01_s0.npz --speed 60 --loop
   ```
   or the REAL Twitter sample (after `scripts/train_live_checkpoint.py` has made the model):
   ```
   .venv\Scripts\python.exe scripts\live_dashboard.py --trace real --prepared data\processed\cluster52_000_k1.npz --cap 0.01 --model results\dqn_ckpt\real_cluster52.000_k1_dqn_cap0.01_s0.npz --speed 20 --loop
   ```
2. **Start Grafana + Prometheus** (needs Docker Desktop running; the first start downloads the two images):
   ```
   docker compose -f live\docker-compose.yml up -d
   ```
3. **Open** `http://localhost:3000` - the dashboard "RL cache decision engine - live replay" is the home page (no login). Use the **policy** drop-down
   to see the action mix of any policy. Stop with `docker compose -f live\docker-compose.yml down` and Ctrl+C in the replay window.

`--speed 60` means one simulated minute per real second. `--loop` restarts the replay when it ends. Allow the Windows firewall prompt for Python
(Docker reaches the metrics through `host.docker.internal:8000`).

## After retraining on more files (parts 0001, 0002, other clusters)
1. Prepare the longer trace: `scripts/prepare_real_trace.py ...` (a new `.npz`).
2. Train a demo model on it: `scripts/train_live_checkpoint.py --prepared <new.npz>`.
3. Start the replay with the new `--prepared` and `--model`. The dashboard, Prometheus and Grafana files do not change.

## Honest notes
* The replay is a fast-forwarded simulation, not a live cache; the "decisions per second" are simulated cache misses per REAL second.
* The utility U on the dashboard is the project's selection score, not the evaluation statistic (that is the frontier / paired tests in the tables).
* The model shown is one saved demo model (one seed). It is NOT an evaluation result; the evaluation numbers are in the results tables.
* Staleness and latency are modelled (see the data notes); on the real trace only the request stream is real.

## One-click scripts
* Start: `powershell -ExecutionPolicy Bypass -File livestart_demo.ps1` (real Twitter sample by default; add `-Trace synthetic` for made-up traffic, `-Speed N`, `-NoBrowser`). It starts Docker containers and the replay, waits until data flows and opens the dashboard. The decision-log table lists the latest cache misses and the action the model chose.
* Stop: `powershell -ExecutionPolicy Bypass -File live\stop_demo.ps1`.
* Docker Desktop must be running. Images used: `prom/prometheus:v2.54.1` (386 MB on disk) and `grafana/grafana:11.2.0` (635 MB on disk).
