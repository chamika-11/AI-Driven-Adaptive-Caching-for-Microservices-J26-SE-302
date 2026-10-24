# Code explanation

This document follows directory order first, then walks through execution. The application is TypeScript running on Node.js; app, sidecar and workflow are separate processes using one image.

## Directory map and file responsibilities

### Root configuration

- .dockerignore excludes generated dependencies, builds, results and local tooling from Docker context.
- .env contains local Compose settings; .env.example is the shareable template.
- .gitignore excludes generated files and local configuration.
- .nvmrc selects the development runtime major version.
- compose.yaml defines all services, private networking, health checks, startup dependencies, ports and named volumes. The tools and test services use profiles and do not run during normal startup.
- compose.smoke.yaml overrides TTLs and workflow delay for expiry/outage verification.
- Dockerfile installs locked dependencies, compiles source and tests in a build stage, then installs runtime-only dependencies in a non-root runtime stage. Shell wrappers select the command passed to main.js.
- Makefile offers shortcuts for startup, tests, seeding, smoke and load generation.
- package.json defines npm commands and direct dependencies. package-lock.json records the resolved dependency tree.
- tsconfig.json defines strict TypeScript compilation and output under dist/.
- prometheus.yml defines scrape targets and one-second sampling.
- README.md is the startup entry point. Other Markdown guides explain demos, development, decisions and verification.

### evidence/

Saved test/startup logs and measurement reports. These document particular runs; they are not executable configuration or proof of performance under other workloads.

### examples/

Example JSON payloads illustrate HTTP analysis/decision contracts. Runtime validation is defined in src/contracts.ts; examples do not drive execution.

### migrations/001_products.sql

Creates the authoritative products table and inserts seed products when absent. PostgreSQL's initialization directory handles a fresh volume. The bootstrap service also runs this idempotent SQL on startup so an existing volume receives any missing seed rows. It does not overwrite existing product values. This is a prototype bootstrap, not a versioned migration engine.

### observability/grafana/

provisioning/datasources/prometheus.yaml registers the Prometheus datasource. Dashboard provisioning loads JSON from dashboards/.

demo-flow.json presents application rate, workflow rate, waiting jobs, active workers, peak queue, queue capacity, oldest waiting age, dropped batches and lookup tiers. request-path.json focuses on serving/cache/database metrics. background-ai.json focuses on batching, analysis and policy updates. Other provisioned dashboard files provide their named operational views.

Grafana queries metrics rather than intercepting application requests. Rate charts are sampled and smoothed, not exact per-request traces.

### Pseudocode/

Original design sketches retained as reference. They are not compiled or executed. Follow src/ for actual behavior.

### results/

Load-generator reports and optional per-request samples written through the tools container's host mount. Generated measurements are separate from PostgreSQL product storage.

### scripts/

smoke.ps1 orchestrates a short-TTL run and workflow-outage checks. benchmark.ps1 orchestrates workload comparisons and report generation. Settings used for demonstrations, especially artificial latency, must be recorded or disabled for meaningful benchmarking.

### src/bench.ts

Provides reproducible random/key selection for load scenarios, bounded response sampling, counter comparisons and freshness evaluation. A returned version is assessed against updates that existed when a request began, avoiding falsely classifying a response using a future update. This is testing/measurement support, not request-path cache logic.

### src/cache.ts

Cache owns the local LRU and per-key policy LRU. A mutex serializes asynchronous cache mutations. lookup validates local expiry, then reads Redis and promotes usable entries. fill checks source version and original-fetch expiry, writes Redis, then memory.

apply validates TTL bounds, changes Redis expiry conditionally against the envelope it read, stores the policy, and changes local expiry. invalidate removes one local and shared key. maintain removes expired local entries/policies and updates gauges. Policies expire independently of product data. The freshness ceiling always measures age from fetchedAt.

### src/config.ts

Converts environment variables into a typed Config. Parses durations with explicit units and rejects invalid numeric/bound settings. Supplies cache capacities, timeouts, TTL bounds, batching, workers, retry settings and dependency URLs. ENABLE_DEMO gates the presentation page/reset route. Node does not automatically read the root .env file; Compose supplies environment values.

### src/contracts.ts

Defines Zod runtime schemas plus inferred TypeScript types for product/cache envelopes, lookup/insertion, batch analysis and decisions. HTTP peers cannot rely only on compile-time types, so schemas reject malformed payloads at boundaries. Endpoint identity groups parameterized product requests without creating a metric label per product.

### src/demo.ts

Exports the demo HTML served by the API. Browser JavaScript sends real GETs and the narrow product-1 reset request, displays actual headers/body/timing, and can generate a bounded request burst. Flow highlights derive from X-Cache-Tier; they are an explanation of the returned tier, not instrumented distributed spans. Dashboard links open the local Grafana installation.

### src/http.ts

Provides the native Node HTTP server, common health/readiness/metrics endpoints, JSON responses, bounded request-body parsing, schema-validated HTTP POST responses and cancellation/deadline helpers. Size/time limits prevent an unresponsive peer or oversized JSON from holding work indefinitely.

### src/main.ts

Entry point for all roles. Chooses app, sidecar or workflow from the command argument, otherwise dispatches a utility command. The app creates a PostgreSQL adapter and verifies connectivity. The sidecar creates Redis, Cache, Pipeline and Sidecar. The workflow constructs mock predictor/policy dependencies. Each role listens on its configured port and drains/closes resources on termination with a final deadline.

### src/metrics.ts

Creates an independent Prometheus registry per process. Histograms measure product serving, database reads, cache lookups and analysis duration. Bounded event labels count fills, batches, calls, errors and policy changes. State gauges track cache/queue state. Standard Node process metrics describe CPU, memory and event-loop behavior. Prometheus distinguishes containers through scrape target labels.

### src/pipeline.ts

Maintains one aggregate buffer per configured endpoint, bounded historical batches and fill observations. record updates access statistics; fill records source/version/cost observations. A batch threshold or timer flushes a snapshot into a bounded queue.

Workers consume jobs asynchronously and POST to the workflow with timeout/retry limits. Response validation rejects wrong job IDs, duplicate/unknown keys and invalid TTLs. Sequence checks stop late old results from replacing newer policies. An application mutex coordinates policy updates. queueMetrics reports waiting depth, peak depth, active workers, capacity and oldest waiting age. Saturation drops background batches and increments a counter. close stops new batches and bounds shutdown.

### src/primitives.ts

LRU uses insertion-ordered Map entries and evicts least-recently-used entries at capacity. Mutex serializes asynchronous sections. Singleflight shares an in-progress promise per key and removes it when settled. Sleep/deadline helpers handle cancellation. These coordinate asynchronous operations within one Node process; they are not cross-container locks.

### src/services.ts

App.handler serves the product endpoint and optional demo page/reset. For product requests it asks the sidecar, returns hits, or falls back to PostgreSQL and attempts a bounded fill. It sets X-Cache-Tier and prevents browser caching. Shared reads use Singleflight; successful database responses survive cache failures.

Sidecar.handler implements POST /cache/lookup, /cache/insert and /cache/invalidate. It validates schemas and configured endpoint identity, invokes Cache, and reports lookup/fill observations to Pipeline. Invalid requests receive client errors; dependency failures receive service errors. The app can fall back when lookup fails.

### src/storage.ts

Postgres wraps a pg connection pool, connectivity checks, product reads and data-tool operations with time limits. RedisStore wraps ioredis and serializes cached envelopes. Lua scripts enforce atomic source-version checks and conditional expiry updates. Redis readiness and command timeouts are explicit. This is the boundary between in-process classes and actual storage services.

### src/tools.ts

Dispatches data, load, validate and smoke utilities. Data commands seed/update product rows. Load commands issue scheduled requests and write measurements. Validation assesses recorded samples; smoke checks tier transitions, expiration and dependency failures. These utilities run on demand and are not part of the normal GET path.

### src/workflow.ts

Defines Predictor and PolicyAgent interfaces and the default MockLSTM/MockRL implementations. The predictor combines current rate with weighted historical rates. The policy agent derives a bounded TTL using deterministic rules. Workflow.handler validates /analyze input, applies optional simulated delay/failure modes, calls both interfaces and returns the job-correlated decisions. There is no training or neural inference.

### test/system.test.ts

Uses Node's test runner and HTTP fixtures to verify schemas/configuration, LRU and TTL behavior, singleflight, aggregation/queue saturation, response ordering, mock rules, retries, fallback and cancellation. Real integration tests use environment-provided PostgreSQL/Redis and clean up their temporary rows/keys. Demo tests verify the reset affects only product 1 and routes can be disabled.

### Generated directories

node_modules/ holds installed packages; dist/ holds compiled JavaScript; .tools/ may hold a local Node runtime; .cache/ holds local generated caches. These are not the maintained implementation. Docker installs and compiles from source itself.

## End-to-end execution

### 1. Startup

Docker builds the shared Node image. PostgreSQL and Redis start and pass health checks. Bootstrap creates/seeds the database. Workflow starts. Sidecar waits for Redis/workflow readiness and creates its in-memory caches, buffers and timers. API waits for bootstrap and sidecar, opens its database pool and serves requests. Prometheus scrapes all three processes; Grafana loads the dashboards.

### 2. First request after reset

The browser sends GET /products/1. App validates ID 1 and derives product:1. The sidecar checks local memory and Redis; both miss. It records this access, potentially triggering a batch. App reads the product row, captures fetch time/version, and posts the result for insertion.

The sidecar applies an existing policy or the 60-second demo default, stores Redis then local, and acknowledges. The app returns the product with X-Cache-Tier: database. Cache work has a bounded timeout; AI inference is not awaited.

### 3. Repeat request

App calls the sidecar again. Its local envelope is unexpired, so it returns the value immediately and records another access. App returns X-Cache-Tier: local. If local memory has been lost/evicted but Redis still has a valid envelope, the header is redis and the sidecar promotes it. If both expire, the app reads the database again.

### 4. Background decision

After ten accesses or a two-second timer, the demo sidecar snapshots a batch. One of two workers sends it to workflow. If both workers are busy, jobs wait in the sidecar queue. Workflow waits the configured simulated 500 ms, predicts reuse and calculates TTLs. The sidecar validates the response and applies eligible policies. Original fetch timestamps remain unchanged.

### 5. Observe the burst

Five hundred requests quickly create about fifty full batches, with timing/concurrency affecting the exact count. Product rate rises; the slower background workers make the queue visible and continue draining after traffic stops. Peak depth remains as a since-start gauge. Dashboard rate windows smooth activity; no chart fabricates a request or a model decision.

### 6. Failure and shutdown

Cache lookup failure falls back to the database. Workflow failure leaves serving on existing/default policies and triggers bounded retries. Full analysis queues drop batches, not foreground HTTP requests. Process restart loses local policies/history/queue. PostgreSQL and metric histories persist in named volumes. Redis persistence is deliberately disabled. This prototype does not promise durable job replay or cross-sidecar invalidation.

## Detailed code walkthrough: follow one product from request to expiry

Added 22 October 2026. This section expands the directory guide above without replacing it. Read it in order while opening the referenced functions. Configuration values below are the Compose demo defaults; environment overrides can change them.

### A. Know which component owns each responsibility

| Component | Responsibility | Main code |
|---|---|---|
| Main app | Receive GET, ask the cache, fetch PostgreSQL on a miss, return the response | [src/services.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/services.ts) — App.handler |
| Sidecar | Look up and insert cache data; record accesses and fill observations | [src/services.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/services.ts) — Sidecar.handler |
| Cache | Local LRU, Redis access, per-key policies and expiry enforcement | [src/cache.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/cache.ts) — Cache |
| Aggregator and queue | Summarize accesses, form batches and hold waiting analysis jobs | [src/pipeline.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/pipeline.ts) — Pipeline |
| Workers | Take jobs, call analysis, retry failures, validate and apply decisions | [src/pipeline.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/pipeline.ts) — pump, process, apply |
| Workflow | Predict reuse and propose TTLs with the current mock implementations | [src/workflow.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/workflow.ts) — Workflow, MockLSTM, MockRL |
| Storage adapters | Execute PostgreSQL queries and atomic Redis operations | [src/storage.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/storage.ts) |

The queue and workers are objects/tasks inside the sidecar process. There is no separate worker container and no Redis-backed job queue. Redis stores cached product data.

### B. Startup: how these objects are connected

Start with [compose.yaml](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/compose.yaml) and [src/main.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/main.ts).

The same compiled main.js runs with a different command for each container. For the app role, main creates Postgres and App. For the sidecar role, it creates RedisStore, then Cache, Pipeline and Sidecar, passing references to the same cache and pipeline objects. For the workflow role, it creates Workflow, whose default dependencies are MockLSTM and MockRL.

Constructing Pipeline starts two periodic tasks: a flush timer that checks pending aggregates, and maintenance approximately every second to update gauges and clean expired entries. The HTTP handlers are then attached to listening servers.

This wiring explains why Sidecar.handler can call pipeline.record and why a worker can later call cache.apply: those objects already exist inside the same process.

### C. The first GET: assume both caches are empty

**Step 1 — Validate the request.** App.handler receives GET /products/1, checks that the ID is a positive safe integer, and builds the cache key product:1. The normalized endpoint identity groups product requests under GET:/products/:id while keeping each product's statistics separate by key.

**Step 2 — Ask the sidecar.** The app uses the post helper from [src/http.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/http.ts) to call POST /cache/lookup. It sends the cache key and endpoint, supplies a timeout signal, and validates the response against lookupResponseSchema.

**Step 3 — Check local memory, then Redis.** Sidecar.handler validates the lookup body and calls Cache.lookup. An unexpired local entry wins immediately. Otherwise Cache.lookup checks Redis; a usable Redis entry is copied into local memory. When neither tier contains usable data, it returns hit: false and tier: miss.

**Step 4 — Record the access before replying to the app.** Sidecar.handler calls pipeline.record with key, endpoint, tier, hit status, timestamp and lookup duration. This also happens for hits. A cache operation error is recorded as a miss and separately counted as lookup_error.

The essential code order is:

```typescript
// Simplified from Sidecar.handler; validation/error handling omitted.
const hit = await this.cache.lookup(q.cacheKey, signal);
this.pipeline.record({
  key: q.cacheKey,
  endpoint: q.endpoint,
  tier: hit.tier,
  hit: hit.hit,
  timestamp: Date.now(),
  duration: (performance.now() - start) / 1000,
});
json(res, 200, hit);
```

Recording updates counters synchronously and can enqueue a batch. It does not await remote inference. If the sidecar is unreachable, it cannot record that request; the app can still fall back to the database.

**Step 5 — Fetch PostgreSQL.** After a miss or lookup failure, App.handler enters flight.do(key, ...). Singleflight in [src/primitives.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/primitives.ts) allows overlapping misses for the same key to share one database operation. Inside that operation, the app captures fetchedAt just before reading, calls db.product(id), and measures the read duration.

**Step 6 — Insert the fetched value.** The app calls POST /cache/insert with:

| Field | Meaning |
|---|---|
| cacheKey | product:1 |
| endpoint | The normalized product endpoint |
| value | The product returned by PostgreSQL |
| sourceVersion | The product's version number |
| fetchedAt | Timestamp captured before the database read |
| dbFetchSeconds | Measured database read duration |

Sidecar.handler invokes Cache.fill. It selects an unexpired per-key TTL policy or the default TTL, constructs an envelope, rejects invalid/stale fills, writes Redis and then local memory.

An illustrative envelope is:

```json
{
  "value": {"id": 1, "name": "Product 1", "version": 10},
  "sourceVersion": 10,
  "fetchedAt": "2026-10-22T04:30:00.000Z",
  "expiresAt": "2026-10-22T04:31:00.000Z"
}
```

The product shown is abbreviated; actual product responses also contain payload and updatedAt. The timestamps above illustrate a 60-second initial TTL.

**Step 7 — Record the fill observation.** Sidecar.handler calls pipeline.fill(f, outcome). This stores version, timing, payload size and observed update information in the sidecar's bounded observation storage. It does not increment the access count or create a workflow job itself.

**Step 8 — Return the response.** The main app returns the product with X-Cache-Tier: database. The app awaits the bounded insertion attempt before responding, but it does not await background analysis. If insertion fails, a successful database result still reaches the user.

### D. The first miss can already trigger analysis

A second request is not required. Step 4 recorded the first miss, so the next periodic flush can submit a batch containing that one access.

The timer runs on a repeating schedule from sidecar startup. A two-second interval does not mean an exact two-second delay after each request; the next tick can arrive sooner. Empty buffers do not produce jobs.

There are two independent branches after recording:

```mermaid
flowchart TD
    L["Sidecar completes lookup"] --> R["Record hit or miss"]
    R --> A["Reply to main app"]
    A --> D["On miss: read PostgreSQL"]
    D --> I["Insert into Redis and local memory"]
    I --> F["Record fill observation"]
    F --> U["Return product to user"]
    R --> B["Batch threshold or periodic flush"]
    B --> Q["Waiting queue"]
    Q --> W["Available worker"]
    W --> M["Workflow proposes TTL"]
    M --> P["Validate and apply policy"]
```

These branches can overlap. A batch may flush before the database read/insertion finishes. Its observation snapshot then lacks that new fill; it is not retroactively updated. A later batch involving the key can include the observation. Policy and resource snapshots are collected by the worker when it begins processing.

### E. What record and flushBuffer actually do

Open [src/pipeline.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/pipeline.ts).

record increments access metrics, then in adaptive mode updates the endpoint's current aggregate: total requests, hits, misses and per-key access counts, lookup time and tier counts. Individual Access objects are not appended to a durable event log.

At the demo threshold of 10 accesses, record calls flushBuffer. The repeating flush timer also calls it for nonempty buffers. The count is per endpoint aggregate, so ten accesses can involve multiple product keys.

flushBuffer closes the time window, computes request rate and constructs an Analysis request containing:

- A schema version, unique job ID, endpoint and increasing sequence number.
- The current aggregate and bounded previous-batch history.
- Available fill observations for keys in this batch.
- TTL bounds, plus fields populated with current policies/resources by the worker.

It adds the completed aggregate to history and replaces the current buffer with an empty one. If the queue already has 64 waiting jobs, it counts a dropped batch; otherwise it pushes the job and calls pump.

The waiting queue does not contain product GET requests. It contains analysis jobs summarizing accesses that have already happened.

### F. What a worker is in this implementation

There is no Worker class, worker-thread pool or worker executable. Pipeline.pump and Pipeline.process implement the worker behavior with asynchronous promises.

pump checks whether active.size is below the configured worker count. With the demo's two workers, at most two jobs are actively processing. It removes the oldest waiting job with queue.shift(), starts process(job), and adds that promise to the active set. On completion, it removes the promise and pumps the next job.

process(job) performs the following sequence:

1. Read current policies for the keys and capture resource information.
2. POST the Analysis payload to http://workflow:8082/analyze.
3. Apply the configured per-attempt timeout and retry eligible call/schema failures. Two retries permit up to three attempts, with short exponential backoff.
4. Pass a received response to Pipeline.apply.
5. Record analysis duration and success/failure.

Retries occupy a worker slot. The worker's active time includes obtaining snapshots, HTTP calls, retries and applying decisions; it is not purely model computation time.

### G. What the workflow does with the batch

Open [src/workflow.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/workflow.ts). Workflow.handler handles POST /analyze and validates its body using analysisSchema from [src/contracts.ts](E:/SLIIT/Y4%20S1/IT4010%20-%20Research/AI%20Adaptive%20Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed%20adaptive%20cache%20management%20framework/src/contracts.ts).

For valid input it counts workflow_call, waits the configured simulated delay, then executes:

```typescript
const predictions = await this.predictor.predict(input);
const decisions = await this.agent.decide(predictions, input);
```

MockLSTM estimates reuse from accesses per second. With history, it blends the current rate equally with a weighted historical rate; newer history entries carry more weight.

MockRL uses default TTL until two historical batches exist. Thereafter its proposal is minimum TTL plus truncate(log(1 + reuse) × 15), optionally capped at half an observed update interval, then clamped to the configured minimum/maximum TTL.

For example, with minimum TTL 30 and predicted reuse 1 per second, the uncapped proposal is 30 + truncate(log(2) × 15) = 40 seconds. This is an illustration, not a guarantee that a particular request produces that result.

Both implementations are deterministic mocks. There is no trained LSTM, reinforcement-learning training loop or external model provider. The 500 ms demo delay is artificial and makes queue buildup visible.

The workflow returns job-correlated decisions such as:

```json
{
  "schemaVersion": 1,
  "jobId": "GET:/products/:id:1",
  "decisions": [{"cacheKey": "product:1", "ttlSeconds": 60}]
}
```

It returns metadata, not a product response. The worker receives it; the user does not call this endpoint during an ordinary GET.

### H. How the returned decision changes the cache

Pipeline.apply checks the response's job ID, schema, unique/known keys and TTL bounds. A sequence check rejects an older result that arrives after a newer result for the endpoint. It then invokes Cache.apply for each decision.

Cache.apply conditionally updates a Redis envelope's expiry, stores the new policy in sidecar memory, and adjusts a local entry if present. The Redis compare-and-set operation prevents changing an envelope that has changed since it was read.

There is no database fetch in policy application. If data is absent, storing a policy does not magically recreate its value. A later ordinary miss fetches the product and uses the policy when inserting it. Applying several decisions is not a cross-key transaction; a storage failure can leave earlier decisions applied.

### I. The next GET while the entry is valid

App.handler asks the sidecar again. Cache.lookup finds the valid local envelope; Sidecar.handler records the hit, then responds. App.handler returns its value with X-Cache-Tier: local and does not query PostgreSQL or insert again.

That hit contributes to the next aggregate and can trigger analysis under the same batching rules as a miss. A Redis hit follows the same principle, with promotion into local memory.

### J. Expiry, eviction and the next database read

Cache.expiry calculates:

```text
expiresAt = fetchedAt + min(policy TTL, maximum freshness age)
```

Suppose the database fetch began at 10:00:00. An initial 60-second TTL gives expiry at 10:01:00. If analysis at 10:00:05 changes TTL to 40 seconds, expiry becomes 10:00:40, not 10:00:45. Reading at 10:00:35 does not reset that clock.

Cache.lookup rejects expired entries immediately. Cache.maintain removes expired local entries on its periodic run; Redis enforces its own expiration. The next request missing both tiers goes back to PostgreSQL and begins a new fetch/expiry cycle.

Capacity eviction is another reason an entry can disappear before TTL: local LRU can evict less recently used keys, and Redis is configured with a memory limit/eviction policy. The demo reset also explicitly invalidates product:1. None of these deletes the authoritative product row.

### K. Match visible graphs to code

| What you see | Code action | What it counts/measures |
|---|---|---|
| Product request spike | App.handler observes requests histogram | Product API requests |
| Access count/tier chart | Pipeline.record | Sidecar lookups, including hits/misses |
| Batch activity | flushBuffer enqueues successfully | Accepted analysis batches |
| Waiting jobs | queue.length | Jobs not yet being processed |
| Active workers | active.size | Jobs currently processing |
| Workflow calls | Workflow.handler increments workflow_call | Valid analysis attempts; retries may add calls |
| Policy updates | Cache.apply increments policy_update | Applied per-key policy updates |
| Dropped batches | Queue full in flushBuffer | Background batches discarded |

These numbers need not match. Ten accesses may form one batch, one batch may contain multiple keys, and a retry may call the workflow again. Prometheus samples service metrics and Grafana queries them; neither component runs cache decisions.

### L. Questions to check your understanding

**Does insertion call the workflow?** No. Cache.fill stores values; Pipeline.fill stores observations. Access aggregation and flushing create analysis jobs.

**Can one first-ever miss run the workflow?** Yes, at the next flush, even without another request.

**Does a cache hit run the workflow immediately?** It records an access. A batch threshold/timer decides when a job is submitted.

**Does the user wait for analysis?** No. The user waits for the request's lookup and, on a miss, database read and bounded insertion attempt. Remote analysis is separate.

**What happens if workflow fails?** Workers retry within limits and count failure. Existing/default cache policy remains usable; it can still expire normally.

**Where are history and the queue stored?** In sidecar memory. Restarting it loses these; Redis does not provide durable job replay.

**Which files should I read in execution order?** main.ts → services.ts (App, then Sidecar) → cache.ts → storage.ts → pipeline.ts (record, fill, flushBuffer, pump, process) → workflow.ts → pipeline.ts (apply) → cache.ts (apply, lookup, maintain).

## Environment settings: what they change and why

This section describes the .env file inspected on 22 October 2026. Its current WORKERS value is **10**; earlier sections describe the original two-worker demo default. File contents are not proof of the environment already running in a container.

### How settings reach the application

Docker Compose reads .env for substitution into compose.yaml. For example, WORKERS is substituted into the sidecar's environment; src/config.ts then converts that string into a worker count. Compose uses its fallback when the variable is unset or empty. An environment variable already set in your terminal can override the .env substitution.

Only variables wired into compose.yaml reach the appropriate container this way. Adding an arbitrary setting to .env alone does not automatically pass it into Node. Native npm start also does not automatically load this file.

After editing settings, apply them from this folder:

```powershell
docker compose up -d
```

Compose recreates affected services as needed. A simple docker compose restart does not apply changed environment values. Recreating the sidecar clears its local cache, policies, history and queue; existing Redis entries can remain until expiry. Therefore a restart can initially produce a redis hit rather than database. Reset product 1 before repeating the cold-request demonstration.

### Serving mode and access ports

| Setting | Current value | Behavioral effect |
|---|---|---|
| MODE | adaptive | Enables caching plus access aggregation and background TTL decisions. |
| APP_PORT | 18080 | Host port for the product API/demo. Changing to 18090 changes your URL to http://localhost:18090/demo. Internal app port remains 8080. |
| GRAFANA_PORT | 13000 | Host port for Grafana. Internal Grafana port remains 3000. |
| GRAFANA_ADMIN_PASSWORD | Local value intentionally not reproduced here | Supplies Grafana's administrator bootstrap password. It does not affect caching or inference and is not a PostgreSQL password. Do not assume changing it resets an existing account in the persisted Grafana volume. |

MODE accepts three values:

- **none:** the app bypasses cache lookup/insertion and reads PostgreSQL. No cache accesses are submitted by the ordinary product path.
- **fixed:** the app uses local/Redis caching with the configured default TTL. Sidecar lookup metrics are still recorded, but Pipeline.record and Pipeline.fill skip adaptive aggregation/observations. No new adaptive analysis batches are created.
- **adaptive:** cache hits and misses contribute to batches and workers apply returned TTL policies.

Switching mode is not a cache flush. Already-cached Redis envelopes can retain expiry from the previous mode; reset the test key when comparing modes.

The demo page's Grafana links currently use port 13000. Changing GRAFANA_PORT alone changes the exposed dashboard address, but does not rewrite those links; open the new port manually or update src/demo.ts.

### Cache lifetime settings

These four values are positive integer **seconds**, without a unit suffix.

| Setting | Current value | If you increase it | If you decrease it |
|---|---|---|---|
| DEFAULT_TTL_SECONDS | 60 | New fills without a valid policy survive longer; the mock also uses this during its initial history warm-up. | More frequent expiry/refetch before adaptive policies take effect. |
| MIN_TTL_SECONDS | 30 | Raises the floor of accepted/proposed TTL decisions. | Allows shorter adaptive TTLs and potentially more database reads. |
| MAX_TTL_SECONDS | 3600 | Allows the workflow to propose longer lifetimes; it does not force every entry to last that long. | Limits how long an adaptive policy can retain a fetched value. |
| MAX_FRESHNESS_SECONDS | 3600 | Permits a larger maximum age from the original fetch; does not itself extend TTL. | Tightens the age ceiling, provided the other bounds are reduced consistently. |

src/contracts.ts enforces:

```text
0 < MIN_TTL_SECONDS
MIN_TTL_SECONDS <= DEFAULT_TTL_SECONDS
DEFAULT_TTL_SECONDS <= MAX_TTL_SECONDS
MAX_TTL_SECONDS <= MAX_FRESHNESS_SECONDS
```

Invalid bounds prevent startup. For example, DEFAULT_TTL_SECONDS=10 with MIN_TTL_SECONDS=30 is invalid.

Expiry is anchored to fetchedAt, not the last hit or the time a policy arrives. A 60-second TTL starting at 10:00:00 expires at 10:01:00 even after repeated hits. A later policy can alter that expiry, but always uses the same fetch timestamp.

Minimum TTL is not a minimum remaining lifetime when a decision arrives: a 30-second TTL applied to a 25-second-old fetch leaves roughly five seconds. Entries can also disappear earlier through capacity eviction or explicit invalidation. TTL limits stale-data exposure but does not guarantee a value matches the database immediately after an update.

Editing defaults does not retroactively rewrite all Redis envelopes. New fills use the new values, while subsequent policy applications may update existing entries.

### Batch creation

| Setting | Current value | What changes |
|---|---|---|
| BATCH_SIZE | 10 | Access count at which one endpoint aggregate is flushed. Smaller batches generate more jobs/calls; larger batches summarize more accesses per job. |
| FLUSH_INTERVAL | 2s | How often the sidecar checks for nonempty buffers and flushes them even below the size threshold. Shorter intervals submit low-volume activity sooner and can produce more small batches. |

Either trigger can flush a batch. Ten accesses across different products under the same product endpoint can fill one batch. Ten accesses are not required for each individual product.

The flush timer repeats from process startup. A request can be flushed at the next tick, which may be less than two seconds away. Empty buffers produce no jobs. Raising BATCH_SIZE may have little effect under low traffic because the timer continues flushing small batches.

### Queue and workers

| Setting | Current value | What changes |
|---|---|---|
| QUEUE_CAPACITY | 64 | Maximum waiting analysis jobs, excluding active jobs. Larger queues absorb longer bursts but use more memory and can delay decisions. Smaller queues drop background batches sooner. |
| WORKERS | 10 | Maximum concurrently processing analysis jobs inside the sidecar. More workers usually reduce waiting, but increase concurrent calls and pressure on shared resources. |

WORKERS counts asynchronous jobs, not containers, CPU cores or operating-system threads. With 10 workers and queue capacity 64, up to 10 jobs can be processing while 64 more wait. When the waiting queue is full, a batch is dropped and counted; the associated product requests are not queued there or rejected because of that saturation.

Why your queue may now look almost empty:

```text
Example offered traffic: 100 accesses/second
Batch size:              10
Approximate job arrival: 10 jobs/second

Simulated latency:      0.5 seconds/job
2 workers:              roughly 4 jobs/second capacity
10 workers:             roughly 20 jobs/second capacity
```

These are idealized estimates ignoring HTTP overhead, policy application, retries, timer-created partial batches and contention. Two workers would tend to accumulate waiting jobs in this example; ten may keep up, so little waiting is expected.

For reproducing the earlier visible-queue demo, WORKERS=2 with BATCH_SIZE=10 and AI_LATENCY=500ms is an illustrative configuration. Your current WORKERS=10 has been left unchanged.

### Timeouts, retries and simulated workflow behavior

Duration values require units such as 500ms, 2s, 1m or 1h. A bare 500 is not a valid duration in src/config.ts.

| Setting | Current value | Meaning and effect |
|---|---|---|
| CACHE_TIMEOUT | 500ms | Time budget for the app's sidecar calls and sidecar cache-operation signals. Too short can cause database fallback or failed fills; longer permits more waiting on cache operations before failure/fallback. It is not a TTL or the total database request deadline. |
| AI_TIMEOUT | 2s | Timeout for each worker HTTP analysis attempt. Shorter values abandon slow calls sooner; longer values hold worker slots longer when the workflow is slow. |
| AI_RETRIES | 2 | Extra attempts after a failed analysis call. Two retries allow up to three attempts. More retries may recover transient failures but add calls and delay queue draining. Zero means one attempt only. |
| AI_LATENCY | 500ms | Artificial wait inside workflow before mock computation. Higher values make workers busy longer and queue buildup easier to see. 0s removes the delay. It does not directly delay a cache hit by that amount. |
| AI_FAILURE | Empty | Empty selects normal mock behavior. unavailable returns a simulated HTTP 503. malformed returns a deliberately invalid decision response. |

AI_TIMEOUT covers an attempt once a worker sends it, not how long the job previously waited in the queue. With retries, total processing can exceed one timeout; the worker adds 50 ms then 100 ms backoff before the second and third attempts when two retries are enabled.

Keep AI_TIMEOUT greater than AI_LATENCY with room for scheduling, HTTP handling and response validation. For example, AI_LATENCY=3s with AI_TIMEOUT=2s is expected to time out repeatedly rather than produce normal policies.

The failure modes are useful for demonstrating that foreground serving continues while background analysis fails. In the current implementation, malformed passes the basic response shape but fails later semantic validation, so it is rejected during application rather than retried as a failed HTTP call. Unknown AI_FAILURE strings are not rejected by config; use only the documented values for predictable demonstrations.

Timeout signals bound waiting at the HTTP layer, but not every underlying operation is instantaneously interruptible. PostgreSQL/Redis also have adapter-specific time limits. Avoid interpreting CACHE_TIMEOUT as a hard end-to-end request latency guarantee.

### What is configured elsewhere

Some important settings are supported by src/config.ts but are not exposed by the current Compose .env wiring:

| Setting | Code default | Purpose |
|---|---|---|
| LOCAL_CAPACITY | 1000 | Maximum local cached entries before LRU eviction |
| POLICY_CAPACITY | 10000 | Bounds policy and observation storage |
| HISTORY_SIZE | 8 | Number of previous aggregate windows retained |
| POLICY_LIFETIME | 10m | How long a stored TTL policy remains eligible for later fills |
| DB_TIMEOUT | 2s | Database adapter time limit |
| BODY_LIMIT | 1048576 | Maximum accepted JSON body size in bytes |
| SHUTDOWN_TIMEOUT | 10s | Graceful shutdown time budget |

To change these for containers, explicitly wire them into the relevant service environment in compose.yaml. Merely adding them to .env is insufficient.

Database/Redis addresses, ENABLE_DEMO, Redis's 128 MB memory limit, Prometheus scrape interval and Grafana refresh settings are also configured elsewhere. APP_PORT and GRAFANA_PORT change published ports, not internal Docker service names.

### Small experiments to connect settings to behavior

Change one variable at a time, apply it with docker compose up -d, reset product 1, and repeat the same request pattern.

| Experiment | Expected observation |
|---|---|
| Compare WORKERS=2 with WORKERS=10 using the same burst | Two workers generally produce a higher/longer waiting queue. |
| Compare BATCH_SIZE=10 with BATCH_SIZE=50 | Fewer size-triggered workflow calls at 50, although timer flushes still occur. |
| Change FLUSH_INTERVAL to 5s and send only one GET | The first miss still triggers analysis at the next timer tick, without a second GET. |
| Set AI_LATENCY=0s | Analysis generally drains faster and queue spikes may be too short to observe. |
| Set AI_FAILURE=unavailable | Background failures/retries increase; cached products can still be served until normal expiry. |
| Set MODE=fixed | Cache hits remain possible, but new adaptive workflow calls stop after the change takes effect. |

Restore any failure simulation after testing. Dashboard rates use sampled windows, so they briefly retain earlier activity after a configuration change. These examples explain behavior; they are not benchmark results.
