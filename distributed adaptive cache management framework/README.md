# Adaptive caching — Node.js prototype

Run from this folder with Docker Desktop's Linux engine running:

```powershell
docker compose up
```

Compose builds the services, starts PostgreSQL and Redis, seeds missing products, waits for dependencies, and starts the API, sidecar, mock workflow, Prometheus and Grafana.

Open [the live demo](http://localhost:18080/demo). Reset product 1, GET it once to see `database`, then repeat after 3–5 seconds to see `local`. Send the 500-request burst and watch [the live dashboard](http://localhost:13000/d/cache-demo).

The workflow uses deterministic mock prediction and TTL rules, not trained models. Its default 500 ms delay makes background queues visible; this is not a performance claim.

See [demo guide](demo%20guide.md), [code explanation](code%20explanation.md), [decisions and mocks](caching%20decisions%20and%20mocks.md), and [development guide](NODEJS%20GUIDE.md).

```powershell
docker compose ps
docker compose logs -f app sidecar workflow
docker compose --profile test run --build --rm verify
docker compose down
```

PostgreSQL and Redis are private to Docker. Published localhost ports: API 18080, sidecar 8081, workflow 8082, Prometheus 9090, Grafana 13000. Use `up -d` for background operation. Stopping preserves named database, Grafana and Prometheus volumes. Redis persistence is disabled. Do not use `down -v` unless you intend to erase persisted demo data. Demo endpoints and anonymous Grafana access are for local presentation.
