# Caching decisions, mock models and data storage

This guide describes the current Go prototype, checked against its source on 18 October 2026. It explains what makes a caching decision while the real LSTM and reinforcement-learning components are not yet connected.

**The running system uses real HTTP services, PostgreSQL, Redis and background workers. Its prediction and TTL-selection algorithms are deterministic mocks.** Their outputs depend on observed traffic; they are not random responses, trained neural-network predictions or learned RL actions.

## 1. Which caching decisions exist today?

| Question | Current decision |
|---|---|
| Where do we look for a product? | Fixed order: sidecar local memory → Redis → PostgreSQL through the app. |
| Where do we put a fetched product? | An accepted fill writes Redis first, then the sidecar's local cache. |
| How long may it remain cached? | A valid per-key TTL policy, or the default TTL when no valid policy exists. Background mocks propose new TTLs in adaptive mode. |
| What happens when local memory reaches capacity? | The local LRU removes the least recently used entry. |
| What happens when an entry expires? | It is no longer usable; the next request fetches the database if no valid cache copy remains. |
| Does AI choose LOCAL versus REDIS? | No. The original pseudocode sketches placement decisions, but the implemented decision contains only a key and TTL. |

TTL means **time to live**, measured in seconds. LRU means **least recently used**, a capacity-eviction rule. These are separate: an entry can be evicted because memory is full before its TTL expires.

The default mode is `adaptive`. In `fixed` mode, lookups/fills still run, but the sidecar does not generate adaptive analysis. In `none` mode, the app skips cache lookup/fill. Defaults can be overridden by configuration.

## 2. Exact file locations: where the mocks are created and called

The following links point into the current component folder. Line numbers describe the source as inspected for this guide.

| Role | File and location | What to find |
|---|---|---|
| Create the mock implementations | [cmd/workflow/main.go:8](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/cmd/workflow/main.go:8>) | `main` constructs `Workflow` with `MockLSTM{}` and `MockRL{}`. |
| Define replacement interfaces | [internal/system/workflow.go:16](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:16>) | `Predictor` and `PolicyAgent`. |
| Implement mock prediction | [internal/system/workflow.go:25](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:25>) | `MockLSTM.Predict`. |
| Implement mock TTL choice | [internal/system/workflow.go:46](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:46>) | `MockRL.Decide`. |
| Register the HTTP route | [internal/system/workflow.go:69](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:69>) | `Workflow.Handler` registers `POST /analyze`. |
| Call both mocks | [internal/system/workflow.go:81](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:81>) | `Workflow.analyze` calls the predictor, then the agent. |
| Make the HTTP analysis call | [internal/system/pipeline.go:204](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/pipeline.go:204>) | `Pipeline.process` POSTs to `AIURL + "/analyze"`. |
| Encode/send/decode that HTTP call | [internal/system/http.go:35](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/http.go:35>) | Shared `post` helper. |
| Configure the service address | [compose.yaml](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/compose.yaml>) | Sidecar has `AI_URL: http://workflow:8082`; workflow runs the `/workflow` executable. |
| Validate/apply the returned decisions | [internal/system/pipeline.go:242](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/pipeline.go:242>) | `validateDecisions` and `Pipeline.apply`. |
| Save a policy/change entry expiry | [internal/system/cache.go:90](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/cache.go:90>) | `Cache.Apply`. |
| Change Redis safely | [internal/system/redis.go:60](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/redis.go:60>) | `Redis.CompareExpiry` and its Lua script. |

The construction in `cmd/workflow/main.go` is:

```go
w := &system.Workflow{
    Config:    c,
    Predictor: system.MockLSTM{},
    Agent:     system.MockRL{},
    Metrics:   system.NewMetrics(),
}
```

The HTTP handler invokes those configured implementations:

```go
predictions, e := wf.Predictor.Predict(r.Context(), input)
// Error handling occurs here.
decisions, e := wf.Agent.Decide(r.Context(), predictions, input)
```

These two calls are ordinary Go calls **inside the workflow process**. There is one HTTP call from sidecar to workflow; there are no additional HTTP calls to separate LSTM or RL servers in the current implementation.

The sidecar's outbound call is:

```go
err = post(ctx, p.client, p.config.AIURL+"/analyze", req, &response)
```

The main product application never invokes either mock directly.

## 3. Call flow from a product request to a policy

```mermaid
sequenceDiagram
    participant A as Product app
    participant S as Sidecar handler/cache
    participant Q as Aggregate and job queue
    participant W as Background worker
    participant F as Workflow service
    A->>S: POST /cache/lookup
    S->>Q: Record lookup observation
    S-->>A: Hit, miss or error
    Note over A,S: On a miss, app reads PostgreSQL and attempts a cache fill
    Q->>Q: Flush on count threshold or timer
    Q->>W: Analysis job
    W->>F: POST /analyze
    F->>F: MockLSTM.Predict
    F->>F: MockRL.Decide
    F-->>W: Key and TTL decisions
    W->>S: Validate, order-check and apply
    Note over S: Store policy; adjust local/Redis expiry
```

1. [internal/system/app.go:52](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/app.go:52>): `App.product` asks the sidecar for `product:1`.
2. [internal/system/sidecar.go:30](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/sidecar.go:30>): the inline lookup handler checks the cache and calls `Pipeline.Record`.
3. [internal/system/pipeline.go:65](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/pipeline.go:65>): `Record` increments metrics and, in adaptive mode, accumulates the current endpoint window.
4. [internal/system/pipeline.go:120](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/pipeline.go:120>): `flushLocked` constructs a job after the configured access threshold, or when the timer flushes a nonempty window.
5. [internal/system/pipeline.go:191](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/pipeline.go:191>): a worker receives the job; `process` attaches policies/resources and calls the workflow.
6. [internal/system/workflow.go:81](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:81>): the workflow predicts reuse, chooses TTLs and returns a response.
7. [internal/system/pipeline.go:255](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/pipeline.go:255>): `apply` validates the result and rejects obsolete sequence numbers.
8. [internal/system/cache.go:90](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/cache.go:90>): `Cache.Apply` stores the recommendation and updates existing entry expiry.

Defaults are 100 accesses per batch or a five-second flush tick, eight previous windows, a queue of 64 waiting jobs and two workers. These values are from [internal/system/config.go:19](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/config.go:19>); they may differ from a running container's overridden settings.

Recording an access occurs before the lookup response. Waiting for model analysis does not. A full analysis queue drops the new batch instead of waiting for queue space.

## 4. Where the input observations come from

### Request observations

`Pipeline.Record` counts accesses, hits, misses, local hits, Redis hits and lookup durations. It groups them by normalized endpoint and then by key:

```text
Endpoint: GET:/products/:id
    product:1: accesses, hits, misses, lookup duration ...
    product:2: accesses, hits, misses, lookup duration ...
```

The endpoint's history is shared across its product IDs. Each key still has its own statistics and TTL decision. History contains previous nonempty windows, not raw request records. A flushed window is retained as history even if its analysis job is dropped.

### Database fill observations

[internal/system/pipeline.go:98](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/pipeline.go:98>): `Pipeline.Fill` records a fill's source version, timestamp, database duration, payload size and outcome. It does not count the fill as an extra product access.

When a later observed fill has a higher version, it estimates:

```text
update interval = (new fetch time - previous fetch time)
                  / (new source version - previous source version)
```

A version increase of 2 over 16 seconds estimates an 8-second update interval. This is an estimate from sampled fills, not continuous observation of every database update. Unknown intervals are `null`; they are not zero. A batch can flush before its associated database fill arrives, so that batch may lack the observation.

### What gets sent versus what gets used

The full contract is [internal/system/types.go:84](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/types.go:84>): `AnalysisRequest`.

| Input | Used by the current mock decision? |
|---|---|
| Per-key access counts and window durations | Yes, to calculate reuse rate. |
| Historical per-key access rates | Yes, to smooth the rate. |
| Number of historical windows | Yes, to decide whether to use the default TTL. |
| Observed update interval | Yes, optionally to shorten TTL after sufficient history exists. |
| Minimum/maximum/default TTL bounds | Yes. |
| Hit/miss counts, lookup duration, database cost, payload size | Sent as context, but not directly used by today's mock TTL formula. |
| Current policies and local/queue/heap resource context | Sent, but not used by today's mock formula. |
| Redis memory and CPU utilization | Currently unknown, sent as `null`. |

A field appearing in the analysis JSON does not establish that the mock learns from it. Aggregate/history/fill observations are captured at flush time; policies and resources are added when a worker processes the job.

## 5. How MockLSTM predicts reuse

Implementation: [internal/system/workflow.go:25](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:25>).

For each key appearing in the current window:

```text
currentRate = current accesses / current window duration

historicalRate =
    sum(weight × key's rate in that historical window) / sum(weights)

reuse = currentRate                                  if history is empty
reuse = 0.5 × currentRate + 0.5 × historicalRate       otherwise
```

Weights are `1, 2, 3, ...` from oldest to newest window. A missing key in a historical window contributes zero accesses. Durations have a 0.001-second floor. Results are sorted by key for deterministic output.

For example:

```text
Older window:  20 accesses / 5 seconds = 4 per second; weight 1
Newer window:  40 accesses / 5 seconds = 8 per second; weight 2
Current:      50 accesses / 5 seconds = 10 per second

Historical rate = (1 × 4 + 2 × 8) / 3 = 6.6667
Reuse           = 0.5 × 10 + 0.5 × 6.6667 = 8.3333 per second
```

`Reuse` is a rate estimate, not a probability. It can exceed 1. There are no network layers, trained weights, saved model files or recurrent hidden states in this implementation.

The source comment calls the historical weights “exponential,” but the executable code uses linear weights `i + 1`. This guide describes the code's actual calculation.

## 6. How MockRL chooses TTL

Implementation: [internal/system/workflow.go:46](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/workflow.go:46>).

The rule is:

1. Start with the configured default TTL.
2. If there are at least two historical windows, calculate:
   `minimum TTL + integer(15 × ln(1 + reuse))`.
3. In that same history-ready case, if an observed update interval exists, cap TTL at `integer(update interval / 2)`.
4. Clamp the result to the configured minimum and maximum.
5. Return a decision for the key.

The first two analysis windows use the default because they contain zero and one prior windows. The third can use the formula. This history requirement belongs to the endpoint; each key does not need two prior nonzero windows of its own.

With default configuration, minimum/default/maximum TTL are 1/60/3,600 seconds. For an easy example where reuse is 10 per second:

```text
TTL = 1 + integer(15 × ln(11))
    = 1 + 35
    = 36 seconds
```

If the observed update interval is 8 seconds:

```text
update cap = integer(8 / 2) = 4 seconds
final TTL  = min(36, 4) = 4 seconds
```

If reuse is zero and history is ready, the formula produces the minimum TTL. If history is insufficient, even the update-interval cap is not used; the default TTL is retained and bounded.

This is a hand-written rule. No reward, exploration, optimizer or policy-training step exists.

An illustrative response is:

```json
{
  "schemaVersion": 1,
  "jobId": "GET:/products/:id:3",
  "decisions": [
    {"cacheKey": "product:1", "ttlSeconds": 36}
  ]
}
```

There is no location or priority field. The response travels over HTTP; it is not automatically saved to a JSON file.

## 7. Where data is actually stored

| Data | Runtime location | Source controlling it | Persistence |
|---|---|---|---|
| Authoritative product | PostgreSQL `products` table | `database.go`, `migrations/001_products.sql`, data/update utilities | Stored in Compose's `pgdata` volume. |
| Shared cached product | Redis key such as `entry:product:1` | `redis.go` and `Cache.Fill` | Redis RAM. RDB/AOF persistence is disabled in this Compose setup. |
| Local cached product | `Cache.local` LRU in each sidecar | `cache.go`, `lru.go` | RAM only; lost on sidecar restart. |
| Per-key TTL recommendation | `Cache.policies` LRU in each sidecar | `Cache.Apply`, `policyLocked` | RAM only; not saved in PostgreSQL, Redis or a policy file. |
| Current aggregate and previous windows | `Pipeline.buffers[endpoint]` | `pipeline.go` | RAM only; lost on restart. |
| Recent fill metadata | Endpoint buffer's `fills` LRU | `Pipeline.Fill` | RAM only, bounded capacity. |
| Pending analysis jobs | `Pipeline.queue`, a buffered Go channel | `NewPipeline`, `flushLocked`, `worker` | RAM only; not a Redis queue or durable broker. |
| Latest accepted analysis sequence | `Pipeline.applied` map | `Pipeline.apply` | RAM only, local to a sidecar. |
| Mock prediction/response | Temporary Go values during processing | `workflow.go`, `pipeline.go` | Not retained as a decision archive. |
| Experiment summaries and samples | Files under `results/`; selected records under `evidence/` | Load/validation utilities and saved verification artifacts | Files on disk; not the live policy store. |
| Metrics | Process registries, then Prometheus time-series storage | `metrics.go`, `prometheus.yml` | Separate monitoring data; Compose does not explicitly configure a named Prometheus data volume. |

PostgreSQL's volume is mounted at `/var/lib/postgresql/data` inside its container. Docker manages its physical location, so it is not a product JSON file under the project directory. The logical volume name is `pgdata`; Compose normally prefixes it with the project name.

A Redis entry serializes the `Entry` type from [internal/system/types.go:17](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/internal/system/types.go:17>):

```json
{
  "value": {
    "id": 1,
    "name": "Product 1",
    "payload": "example",
    "version": 7,
    "updatedAt": "2026-10-18T06:00:00Z"
  },
  "sourceVersion": 7,
  "fetchedAt": "2026-10-18T06:00:02Z",
  "expiresAt": "2026-10-18T06:00:38Z"
}
```

This is illustrative data, not a captured live response. Redis also has its own expiry timestamp, set through `PXAT`. The local copy stores the same entry fields.

The separate policy type is:

```go
type Policy struct {
    TTLSeconds int
    UpdatedAt  time.Time
    ExpiresAt  time.Time
}
```

**Redis contains an entry's chosen expiry, but not the sidecar's separate policy record or policy history.** Inspecting Redis therefore reveals what is cached and when it expires, not every decision that led there.

## 8. When a decision takes effect

First, `validateDecisions` checks matching job identity, schema, nonempty decisions, known keys, duplicates and TTL bounds. JSON integer decoding rejects fractional TTLs. Then `Pipeline.apply` rejects older/already-accepted endpoint sequences.

For an accepted key, `Cache.Apply`:

1. Reads Redis if the value exists.
2. Attempts to change that exact value's expiry using compare-and-swap.
3. Stores the new local policy, with a default policy lifetime of ten minutes.
4. Recalculates an existing local entry's expiry, removing it if already too old.
5. Increments policy-application metrics.

The expiry formula is:

```text
entry expiry = original fetchedAt + min(chosen TTL, maximum freshness age)
```

If fetched at 12:00:00 and assigned TTL 36 at 12:00:10, the entry expires at 12:00:36. It does not get another 36 seconds starting at decision time. If assigned TTL 4 at 12:00:10, its allowed lifetime is already over.

Applying a policy does not read PostgreSQL or recreate a missing Redis value. The next database fill uses the stored policy. If that policy is missing, expired or evicted, the fill uses the default TTL.

A ten-minute policy lifetime means “this recommendation remains valid for ten minutes,” not “cache the product for ten minutes.” Policy expiry does not retroactively recompute an entry's previously assigned expiry.

Redis's atomic scripts protect newer fills and avoid rewriting a value that changed after a worker read it. A compare-and-swap mismatch leaves that newer Redis entry untouched, while the policy can still be stored. Multi-key application is not transactional: an error on a later key can leave earlier changes applied.

## 9. Failure and restart behavior

- If workflow is unavailable, workers use their retry/deadline limits. Valid existing policies remain usable; keys without valid policies use defaults.
- If the queue is full, the batch is dropped; the current product request does not wait for inference queue space.
- If sidecar lookup fails, the app falls back to PostgreSQL. If cache insertion fails after a successful database fetch, the product response can still succeed.
- A sidecar restart loses local entries, policies, histories and queued work. Existing Redis entries may still be usable with their stored expiry.
- A Redis restart loses its in-memory data in this configuration. PostgreSQL remains the source for refills.
- Separate sidecars share Redis values but not policies, histories or accepted job sequences. There is no global policy coordination.
- Database updates do not automatically invalidate cached values. TTL bounds age since fetch; it does not guarantee equality with the latest database version at every instant.

The workflow also supports `AI_LATENCY` and `AI_FAILURE` for demonstrations. `unavailable` returns an error; `malformed` returns a deliberately invalid response. These are fault-injection settings, separate from the normal deterministic mock algorithms.

## 10. Inspect the running system without changing its data

Run these from the component folder containing `compose.yaml`, with the services already running. These are inspection examples; creating this document does not execute them.

See the authoritative row:

```powershell
docker compose exec -T postgres psql -U cache -d cache -c "SELECT id, version, updated_at FROM products WHERE id = 1;"
```

Read the Redis entry and remaining TTL:

```powershell
docker compose exec -T redis redis-cli GET entry:product:1
docker compose exec -T redis redis-cli TTL entry:product:1
```

A missing Redis key can be normal after expiry/eviction. Redis TTL reports remaining seconds, `-2` for a missing key and `-1` for a key without an expiry. The cached JSON's `expiresAt` is an absolute time.

Find the Docker-managed PostgreSQL volume mount:

```powershell
docker inspect --format '{{json .Mounts}}' (docker compose ps -q postgres)
```

Review recent processing logs:

```powershell
docker compose logs --tail 100 sidecar workflow
```

Successful sidecar application logs include a job ID and number of keys, not the complete per-key TTL decisions. The `policy_update` metric counts applications, including unchanged TTL values. Neither the current log nor Grafana is a full decision audit trail.

There is currently no HTTP endpoint to list the in-memory policy map or historical analysis payloads. Inspect those with a debugger at `Cache.Apply` or `Pipeline.process`. The sample [examples/analyze.json](<E:/SLIIT/Y4 S1/IT4010 - Research/AI Adaptive Caching/AI-Driven-Adaptive-Caching-for-Microservices-J26-SE-302/distributed adaptive cache management framework/examples/analyze.json>) illustrates a request contract; it is not a live job archive.

## 11. What will change when real models are connected?

The current interfaces are already in place:

```go
type Predictor interface {
    Predict(context.Context, AnalysisRequest) ([]Prediction, error)
}
type PolicyAgent interface {
    Decide(context.Context, []Prediction, AnalysisRequest) ([]Decision, error)
}
```

A real implementation would replace the concrete objects selected in `cmd/workflow/main.go`, either running inference there or calling a separate model-serving service through adapters. The models would need agreed feature preparation, output semantics, training/evaluation and model persistence.

If the real predictor returns a probability rather than this mock's accesses-per-second estimate, the agent contract or conversion must explicitly handle that change. The current log-rate formula must not silently interpret a probability as a request rate.

The request path, queue, response validation and expiry safeguards can remain, provided the external contract is preserved. Adaptive cache placement would require additional changes because the current `Decision` supports only TTL.

## 12. Short answers to the main questions

| Question | Answer |
|---|---|
| Where are the mocks implemented? | `internal/system/workflow.go`. |
| Where are they selected? | `cmd/workflow/main.go`. |
| Who makes the HTTP call? | `Pipeline.process` in `internal/system/pipeline.go`. |
| Who calls the mock methods? | `Workflow.analyze` in `internal/system/workflow.go`. |
| What makes the TTL change? | Measured request rates/history, optional observed update interval, and configured bounds. |
| Where is the recommended TTL saved? | Sidecar RAM, in `Cache.policies`. |
| Where is cached product data saved? | Sidecar RAM and Redis; the authoritative row is in PostgreSQL. |
| Are observations saved as training files? | No. Current aggregates/history/fills are in RAM. Benchmark files are a separate measurement output. |
| Are model weights saved anywhere? | No trained models are loaded or produced by this implementation. |
| Does Grafana make decisions? | No. It displays metrics collected by Prometheus. |

