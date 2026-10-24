# Container verification

Verified on 2026-10-20 using the Compose Node.js build.

- Full suite: 18 tests passed, zero failed and zero skipped, including real PostgreSQL/Redis integration and the demo reset boundary. See evidence/container-tests.txt.
- Plain docker compose up builds and starts the stack; health dependencies and bootstrap complete. See evidence/container-startup.txt.
- Reset product 1, GET, wait three seconds, GET: database then local with identical response bodies. See evidence/container-flow.json.
- A 500-request load produced a peak waiting queue of 30 and two active workers; Prometheus observed workflow calls. See evidence/container-dashboard-queries.json. Metrics are sampled; increases/rates may be fractional.
- Node commands cover API, sidecar, workflow, data generation, load generation, freshness validation and smoke checks. Current implementation lives entirely in src/.
- Defaults include 500 ms simulated analysis latency to expose the queue. These checks demonstrate functionality, not a trained model or research performance advantage.

The load report and samples are saved in results/container-demo.json and results/container-demo-samples.jsonl. Existing node-prefixed evidence records earlier Node runs and may use different settings. Only current container-prefixed evidence describes this demo configuration.
