# Demo guide

## Start

Run `docker compose up` in this folder. Wait for the services to become healthy. Bootstrap exiting successfully is normal: it creates the products table and inserts missing seed rows without overwriting existing products.

Open [demo](http://localhost:18080/demo), [live dashboard](http://localhost:13000/d/cache-demo), [request dashboard](http://localhost:13000/d/cache-request-path), [background dashboard](http://localhost:13000/d/cache-background) and [Prometheus targets](http://localhost:9090/targets).

## Database then local

1. Click Reset product 1. This clears only its local and Redis entries, not its database row, other products or policy metadata.
2. Click GET product 1. Expect the real header X-Cache-Tier: database and product JSON.
3. Wait 3–5 seconds and GET again. Expect local and the same version.

The highlighted route is inferred from the real header, not a distributed trace. Local means sidecar memory, not browser caching. Caching does not wait for AI: the initial fetch fills caches using the existing/default TTL. Background analysis subsequently adjusts TTL.

Initial TTL is 60 seconds and minimum adaptive TTL is 30 seconds, anchored to the original fetch. Waiting beyond expiry legitimately returns database. Run the cold demonstration before any burst; concurrent requests can refill a reset key.

```powershell
curl.exe -X POST http://localhost:18080/demo/reset
curl.exe -i http://localhost:18080/products/1
Start-Sleep -Seconds 3
curl.exe -i http://localhost:18080/products/1
```

## Visualize traffic and background work

Click the 500-request burst. The browser schedules requests over roughly five seconds with a concurrency cap; actual throughput depends on your machine.

On the live dashboard watch product requests rise, batches generate, workflow calls increase, waiting jobs build, and two active workers drain them. Peak waiting jobs stays visible until sidecar restart. Workflow calls count batches, not individual product requests.

Batches flush at 10 accesses or every two seconds. Workflow calls deliberately wait 500 ms to make the queue observable. This is simulated inference time, not a measured model result. The queue holds at most 64 waiting jobs, excluding active workers. Excess background batches are dropped and counted while serving continues.

Prometheus scrapes every second; Grafana refreshes every five seconds. Rate panels use 15-second windows, so spikes are smoothed and briefly delayed. One request produces a tiny signal: use the burst. Zero waiting jobs after completion is correct; the graph and peak panel preserve the explanation.

## Explain the architecture

Request: client → API → sidecar → local cache → Redis; on a miss the API reads PostgreSQL and inserts the result into both caches.

Background: access aggregates → in-memory queue → workers → workflow /analyze → mock prediction and policy → sidecar validation → expiry updates.

The queue is inside the sidecar, not Redis. PostgreSQL owns product data; Redis holds shared cached envelopes. Prometheus stores metrics; Grafana displays them.

## Troubleshooting

Check `docker compose ps` and `docker compose logs app sidecar workflow bootstrap`. Reset before demonstrating a cold request. Repeated database responses suggest expired entries, unavailable cache services or MODE=none. Empty charts require healthy Prometheus targets and a little traffic.

Smoke overrides use short TTLs. Run ordinary `docker compose up` afterward to restore demo settings. PostgreSQL uses Docker hostname postgres internally, avoiding the Windows PostgreSQL port/password conflict. `docker compose down` stops the system without erasing volumes.
