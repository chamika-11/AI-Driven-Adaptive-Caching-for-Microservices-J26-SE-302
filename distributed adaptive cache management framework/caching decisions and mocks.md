# Caching decisions, mocks and storage

## Request decisions

App.handler in src/services.ts validates GET /products/:id and calls POST /cache/lookup on the sidecar. Cache.lookup in src/cache.ts checks the local LRU then Redis. A Redis hit is promoted to local memory. Valid hits return X-Cache-Tier local or redis.

On a miss or lookup failure/timeout, the API reads PostgreSQL via src/storage.ts. Singleflight in src/primitives.ts shares concurrent reads of the same key. The API attempts a bounded insertion and returns X-Cache-Tier database even if insertion fails.

Insertion writes an envelope containing value, sourceVersion, fetchedAt and expiresAt to Redis, then local memory. It uses the current per-key policy, otherwise DEFAULT_TTL_SECONDS. Expiry equals fetchedAt plus the smaller of policy TTL and MAX_FRESHNESS_SECONDS.

## Exact mock call locations

src/pipeline.ts aggregates sidecar accesses by endpoint. BATCH_SIZE or FLUSH_INTERVAL produces a snapshot with current statistics, bounded historical batches, observations, resources and TTL bounds. Its in-memory queue feeds workers.

Workers use src/http.ts to POST analysis to AI_URL/analyze, which is http://workflow:8082 in Compose. src/main.ts starts the workflow role. Workflow in src/workflow.ts defaults to new MockLSTM and new MockRL.

Workflow.handler validates input, waits AI_LATENCY, calls predictor.predict(input), then agent.decide(predictions, input). It returns schemaVersion, matching jobId and per-key TTL decisions. These are local function calls inside the workflow container, not external AI calls. No trained weights or learning process exist.

MockLSTM calculates current per-key accesses per second. With history, prediction is half the current rate plus half a weighted historical average; newer history gets greater integer weight. Without history it uses current rate.

MockRL uses default TTL until there are at least two historical batches. Then it proposes:

```text
minimum TTL + truncate(log(1 + predicted reuse rate) × 15)
```

An observed product update interval caps this proposal at half that interval. The result is clamped to minimum/maximum TTL. Update intervals are inferred from successive refetches and version changes, not live database monitoring.

src/pipeline.ts checks schema, job ID, known/unique keys, integer TTLs, bounds and response order. Cache.apply updates Redis expiry with compare-and-set and updates local expiry. Both remain anchored to original fetchedAt, so policy updates do not turn an old fetch into fresh data.

## Storage

| Data | Location | Persistence |
|---|---|---|
| Authoritative products/versions | PostgreSQL products table, migrations/001_products.sql | pgdata named volume |
| Shared product envelopes | Redis keys | Memory; persistence disabled |
| Local envelopes | Cache.local LRU in sidecar | Lost on restart |
| TTL policies | Cache.policies LRU | Lost on restart |
| Aggregates/history/observations | Pipeline buffers | Bounded sidecar memory |
| Waiting jobs/active workers | Pipeline queue/promises | Memory, no durable replay |
| Metric history | Prometheus | prometheusdata volume |
| Dashboard definitions | observability/grafana files | Mounted source files |
| Grafana application data | Grafana | grafanadata volume |
| Load reports | results/ host mount | Host files |

Queue capacity excludes active workers. Full queues drop and count background batches. Inference retries do not block the foreground request. This is a single-sidecar prototype.

## Replace the mocks

Implement Predictor.predict and PolicyAgent.decide in src/workflow.ts and inject them into Workflow. Preserve src/contracts.ts schemas and sidecar freshness/validation rules. Training, features, rewards and model storage require separate implementation.

The first database-to-local transition comes from insertion, not learned policy. Background analysis adjusts how long the cached value can remain usable.
