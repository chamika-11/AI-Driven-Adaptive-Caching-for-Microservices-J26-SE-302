# Node.js development guide

TypeScript compiles to JavaScript and runs on Node.js 24 in Docker. Use `docker compose up` for the complete system.

- `npm ci`: install locked dependencies for editing.
- `npm run build`: type-check and emit dist/.
- `npm test`: run tests; real-dependency tests skip without TEST_DATABASE_URL and TEST_REDIS_ADDR.
- `docker compose --profile test run --build --rm verify`: run the full suite against PostgreSQL and Redis.
- `npm run format`: format source and tests.
- `docker compose run --rm tools -mode seed -keys 1000 -payload 1024`: seed products.
- `docker compose run --rm --entrypoint /load tools -url http://app:8080 -sidecar http://sidecar:8081 -duration 5s -rate 100 -keys 1 -scenario hot -out /results/demo.json`: generate traffic.

src/tools.ts defines data, load, validate and smoke commands. scripts/smoke.ps1 uses compose.smoke.yaml for short-expiry and outage checks; that override disables simulated inference delay. Restore ordinary Compose settings before presenting. Benchmark comparisons should explicitly set AI_LATENCY=0s and document configuration.

.env supplies Compose interpolation; Node itself reads process environment via src/config.ts, not an automatic dotenv loader. Internal service addresses are set in compose.yaml. Native npm start launches only the API and needs explicitly reachable dependencies; normal Compose does not publish database/cache ports.

The image contains /app, /sidecar and /workflow wrappers selecting roles in the same compiled source. Compose rebuilds on startup using layer caching. Runtime source is src/, tests are test/system.test.ts; dist/, node_modules/, logs, local tool downloads and results are generated.
