import test from "node:test";
test("demo reset invalidates only product 1; demo can be disabled", async () => {
  const c = { ...config(0, {}), demoEnabled: true, cacheMs: 1000 };
  const m = new Metrics(),
    cache = new Cache(c, new Memory(), m),
    pipeline = new Pipeline(c, cache, m);
  const sidecar = await listen(new Sidecar(c, cache, pipeline, m).handler);
  c.sidecarURL = sidecar.url;
  let reads = 0;
  const app = new App(c, {
    product: async (id) => {
      reads++;
      return { id, name: "P", payload: "x", version: 1, updatedAt: iso() };
    },
    ping: async () => {},
    close: async () => {},
  });
  const api = await listen(app.handler);
  try {
    const page = await fetch(api.url + "/demo");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /X-Cache-Tier/i);
    await cache.fill(fill("product:1"));
    await cache.fill(fill("product:2"));
    const reset = await fetch(api.url + "/demo/reset", { method: "POST" });
    assert.equal(reset.status, 200);
    await reset.text();
    assert.equal((await cache.lookup("product:1")).hit, false);
    assert.equal((await cache.lookup("product:2")).hit, true);
    assert.equal(reads, 0);
    const first = await fetch(api.url + "/products/1");
    assert.equal(first.headers.get("x-cache-tier"), "database");
    assert.equal(first.headers.get("cache-control"), "no-store");
    await first.text();
    const second = await fetch(api.url + "/products/1");
    assert.equal(second.headers.get("x-cache-tier"), "local");
    await second.text();
    c.demoEnabled = false;
    assert.equal((await fetch(api.url + "/demo")).status, 404);
    assert.equal(
      (await fetch(api.url + "/demo/reset", { method: "POST" })).status,
      404,
    );
  } finally {
    await api.close();
    await app.close();
    await sidecar.close();
    await pipeline.close();
  }
});
// Tests exercise HTTP boundaries as well as the pure cache/policy logic.
import assert from "node:assert/strict";
import { once } from "node:events";
import { config } from "../src/config.js";
import {
  ENDPOINT,
  iso,
  analysisSchema,
  fillSchema,
  responseSchema,
  type Entry,
  type Analysis,
  type Fill,
  type Product,
} from "../src/contracts.js";
import { Cache } from "../src/cache.js";
import { Metrics } from "../src/metrics.js";
import { Pipeline } from "../src/pipeline.js";
import { MockLSTM, MockRL, Workflow } from "../src/workflow.js";
import { App, Sidecar } from "../src/services.js";
import { server, type Handler } from "../src/http.js";
import {
  RedisStore,
  Postgres,
  type SharedCache,
  type Database,
} from "../src/storage.js";
import { sleep, Singleflight } from "../src/primitives.js";
import { validate, key, rng, type Sample } from "../src/bench.js";

class Memory implements SharedCache {
  values = new Map<string, Entry>();
  fail = false;
  beforeCAS?: () => void;
  async get(k: string) {
    if (this.fail) throw Error("offline");
    const e = this.values.get(k);
    if (!e || Date.parse(e.expiresAt) <= Date.now()) return null;
    return { entry: structuredClone(e), raw: JSON.stringify(e) };
  }
  async put(k: string, e: Entry) {
    if (this.fail) throw Error("offline");
    if ((this.values.get(k)?.sourceVersion ?? 0) > e.sourceVersion)
      throw Error("older");
    this.values.set(k, structuredClone(e));
  }
  async compareExpiry(k: string, raw: string, expiresAt: string) {
    this.beforeCAS?.();
    if (JSON.stringify(this.values.get(k)) === raw) {
      if (Date.parse(expiresAt) <= Date.now()) this.values.delete(k);
      else this.values.set(k, { ...JSON.parse(raw), expiresAt });
    }
  }
  async delete(k: string) {
    this.values.delete(k);
  }
  async ping() {
    if (this.fail) throw Error("offline");
  }
  async close() {}
}
const fill = (key = "product:1", version = 1, age = 0): Fill => ({
  cacheKey: key,
  endpoint: ENDPOINT,
  value: null,
  sourceVersion: version,
  fetchedAt: iso(Date.now() - age),
  dbFetchSeconds: 0.01,
});
function analysis(sequence = 1): Analysis {
  const c = config(0, {});
  const a = {
    start: iso(Date.now() - 5000),
    end: iso(),
    totalRequests: 50,
    hits: 40,
    misses: 10,
    requestsPerSecond: 10,
    keys: {
      "product:1": {
        accesses: 50,
        hits: 40,
        misses: 10,
        lookupSeconds: 0.1,
        localHits: 40,
        redisHits: 0,
      },
    },
  };
  return {
    schemaVersion: 1,
    jobId: "job-" + sequence,
    sequence,
    endpoint: ENDPOINT,
    current: a,
    history: [],
    observations: {},
    currentPolicies: {},
    resources: {
      localEntries: 0,
      localCapacity: 1000,
      queueDepth: 0,
      heapBytes: 1,
      redisMemoryBytes: null,
      cpuUtilization: null,
    },
    bounds: c.bounds,
  };
}
const event = (key = "product:1") => ({
  key,
  endpoint: ENDPOINT,
  tier: "miss",
  hit: false,
  duration: 0.01,
  timestamp: Date.now(),
});
async function listen(handler: Handler) {
  const s = server(handler);
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const address = s.address();
  if (!address || typeof address === "string") throw Error("address");
  return {
    url: "http://127.0.0.1:" + address.port,
    close: async () => {
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    },
  };
}
async function count(m: Metrics, kind: string) {
  return (
    (await m.events.get()).values.find((v) => v.labels.kind === kind)?.value ??
    0
  );
}
async function until(fn: () => Promise<boolean>) {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(10);
  }
  throw Error("timed out");
}

test("configuration and strict JSON reject invalid TTL, fractional version and unknown fields", () => {
  assert.throws(() => config(0, { MIN_TTL_SECONDS: "61" }));
  assert.throws(() => config(0, { WORKERS: "0" }));
  assert.throws(() => fillSchema.parse({ ...fill(), sourceVersion: 1.5 }));
  assert.throws(() => fillSchema.parse({ ...fill(), extra: true }));
  assert.throws(() =>
    fillSchema.parse({ ...fill(), sourceVersion: Number.MAX_SAFE_INTEGER + 1 }),
  );
  assert.throws(() =>
    responseSchema.parse({
      schemaVersion: 1,
      jobId: "j",
      decisions: [{ cacheKey: "k", ttlSeconds: 1.5 }],
    }),
  );
  assert.equal(fillSchema.parse(fill()).value, null);
  assert.throws(() =>
    fillSchema.parse({
      cacheKey: "x",
      endpoint: ENDPOINT,
      sourceVersion: 1,
      fetchedAt: iso(),
      dbFetchSeconds: 0,
    }),
  );
});
test("local, Redis promotion and expiry preserve original fetch timestamp", async () => {
  const c = config(0, {}),
    shared = new Memory(),
    cache = new Cache(c, shared, new Metrics());
  const f = fill();
  await cache.fill(f);
  assert.equal((await cache.lookup(f.cacheKey)).tier, "local");
  cache.local.remove(f.cacheKey);
  const redis = await cache.lookup(f.cacheKey);
  assert.equal(redis.tier, "redis");
  assert.equal(redis.fetchedAt, f.fetchedAt);
  await cache.fill(fill("product:2", 1, 2000));
  await cache.apply({ cacheKey: "product:2", ttlSeconds: 1 });
  assert.equal((await cache.lookup("product:2")).hit, false);
  await cache.apply({ cacheKey: "product:missing", ttlSeconds: 10 });
  assert.equal(shared.values.has("product:missing"), false);
});
test("LRU capacity and policy expiry fall back to default", async () => {
  const c = { ...config(0, {}), localCapacity: 1, policyMs: 5 };
  const shared = new Memory(),
    cache = new Cache(c, shared, new Metrics());
  await cache.fill(fill("product:1"));
  await cache.fill(fill("product:2"));
  assert.equal(cache.local.items.size, 1);
  await cache.apply({ cacheKey: "product:2", ttlSeconds: 3 });
  await sleep(10);
  assert.equal(
    (await cache.snapshot(["product:2"]))["product:2"]?.ttlSeconds,
    60,
  );
});
test("older fills and stale CAS cannot replace newer data", async () => {
  const shared = new Memory(),
    cache = new Cache(config(0, {}), shared, new Metrics());
  await cache.fill(fill("product:1", 2));
  await assert.rejects(cache.fill(fill("product:1", 1)));
  shared.beforeCAS = () =>
    shared.values.set("product:1", {
      ...shared.values.get("product:1")!,
      sourceVersion: 3,
    });
  await cache.apply({ cacheKey: "product:1", ttlSeconds: 10 });
  assert.equal(shared.values.get("product:1")?.sourceVersion, 3);
});
test("singleflight shares overlapping work and clears failed operations", async () => {
  const group = new Singleflight<number>();
  let calls = 0;
  const fetch = async () => {
    calls++;
    await sleep(30);
    return 7;
  };
  assert.deepEqual(
    await Promise.all(Array.from({ length: 20 }, () => group.do("a", fetch))),
    Array(20).fill(7),
  );
  assert.equal(calls, 1);
  await assert.rejects(
    group.do("bad", async () => {
      throw Error("fail");
    }),
  );
  assert.equal(await group.do("bad", async () => 9), 9);
});
test("mock calculations use defaults, linear history and update cap", async () => {
  const a = analysis();
  const predictor = new MockLSTM(),
    agent = new MockRL();
  assert.equal(
    (await agent.decide(await predictor.predict(a), a))[0]?.ttlSeconds,
    60,
  );
  a.history = [structuredClone(a.current), structuredClone(a.current)];
  assert.equal(
    (await agent.decide(await predictor.predict(a), a))[0]?.ttlSeconds,
    36,
  );
  a.observations["product:1"] = {
    sourceVersion: 2,
    fetchedAt: iso(),
    dbFetchSeconds: 0.1,
    payloadBytes: 1,
    outcome: "ok",
    observedUpdateIntervalSeconds: 8,
  };
  assert.equal(
    (await agent.decide(await predictor.predict(a), a))[0]?.ttlSeconds,
    4,
  );
  a.history[0]!.keys["product:1"]!.accesses = 20;
  a.history[1]!.keys["product:1"]!.accesses = 40;
  assert.ok(Math.abs((await predictor.predict(a))[0]!.reuse - 8.333333) < 0.01);
});
test("count/timer batches retain bounded prior history and fills are not accesses", async () => {
  const c = {
    ...config(0, {}),
    batchSize: 2,
    flushMs: 30,
    historySize: 2,
    aiMs: 20,
    retries: 0,
    aiURL: "http://127.0.0.1:1",
  };
  const m = new Metrics(),
    p = new Pipeline(c, new Cache(c, new Memory(), m), m);
  try {
    p.fill(fill(), "ok");
    assert.equal(await count(m, "access"), 0);
    p.record(event());
    p.record(event());
    assert.equal(await count(m, "batch_created"), 1);
    p.record(event());
    await until(async () => (await count(m, "batch_created")) >= 2);
    p.record(event());
    p.record(event());
    assert.equal(p.buffers.get(ENDPOINT)?.history.length, 2);
  } finally {
    await p.close();
  }
});
test("saturated queue drops batches and closes within deadline", async () => {
  const wf = await listen(async (_req, res) => {
    await sleep(200);
    res.end("{}");
  });
  const c = {
    ...config(0, {}),
    batchSize: 1,
    workers: 1,
    queueCapacity: 1,
    aiMs: 100,
    retries: 0,
    shutdownMs: 50,
    aiURL: wf.url,
  };
  const m = new Metrics(),
    p = new Pipeline(c, new Cache(c, new Memory(), m), m);
  try {
    for (let i = 0; i < 10; i++) p.record(event());
    assert.ok((await count(m, "batch_dropped")) >= 8);
    const start = Date.now();
    await p.close();
    assert.ok(Date.now() - start < 1000);
  } finally {
    await p.close();
    await wf.close();
  }
});
test("invalid response rejects whole list; older sequences cannot overwrite", async () => {
  const c = config(0, {}),
    m = new Metrics(),
    cache = new Cache(c, new Memory(), m),
    p = new Pipeline(c, cache, m);
  try {
    const a = analysis(2);
    await p.apply(a, {
      schemaVersion: 1,
      jobId: a.jobId,
      decisions: [{ cacheKey: "product:1", ttlSeconds: 10 }],
    });
    await assert.rejects(
      p.apply(analysis(1), {
        schemaVersion: 1,
        jobId: "job-1",
        decisions: [{ cacheKey: "product:1", ttlSeconds: 1 }],
      }),
    );
    const b = analysis(3);
    await assert.rejects(
      p.apply(b, {
        schemaVersion: 1,
        jobId: b.jobId,
        decisions: [
          { cacheKey: "product:1", ttlSeconds: 20 },
          { cacheKey: "unknown", ttlSeconds: 2 },
        ],
      }),
    );
    assert.equal(
      (await cache.snapshot(["product:1"]))["product:1"]?.ttlSeconds,
      10,
    );
  } finally {
    await p.close();
  }
});
test("HTTP app sidecar workflow end-to-end; slow inference stays off request path", async () => {
  const c = {
    ...config(0, {}),
    cacheMs: 1000,
    aiLatencyMs: 400,
    aiMs: 1000,
    batchSize: 1,
  };
  const wf = await listen(new Workflow(c).handler);
  c.aiURL = wf.url;
  const m = new Metrics(),
    cache = new Cache(c, new Memory(), m),
    p = new Pipeline(c, cache, m);
  const sidecar = await listen(new Sidecar(c, cache, p, m).handler);
  c.sidecarURL = sidecar.url;
  let reads = 0;
  const db: Database = {
    product: async (id) => {
      reads++;
      await sleep(10);
      return { id, name: "P", payload: "x", version: 1, updatedAt: iso() };
    },
    ping: async () => {},
    close: async () => {},
  };
  const app = new App(c, db),
    api = await listen(app.handler);
  try {
    const start = Date.now();
    const first = await fetch(api.url + "/products/1");
    assert.equal(first.headers.get("x-cache-tier"), "database");
    assert.equal(first.status, 200);
    await first.text();
    assert.ok(Date.now() - start < 350);
    const second = await fetch(api.url + "/products/1");
    assert.equal(second.headers.get("x-cache-tier"), "local");
    await second.text();
    assert.equal(reads, 1);
    await until(async () => (await count(m, "policy_update")) > 0);
    const bad = await fetch(sidecar.url + "/cache/insert", {
      method: "POST",
      body: JSON.stringify({ ...fill(), sourceVersion: 1.1 }),
    });
    assert.equal(bad.status, 400);
    await bad.text();
  } finally {
    await api.close();
    await app.close();
    await sidecar.close();
    await p.close();
    await wf.close();
  }
});
test("app falls back to DB during sidecar outage and coalesces misses", async () => {
  let reads = 0;
  const c = { ...config(0, {}), sidecarURL: "http://127.0.0.1:1" };
  const db: Database = {
    product: async (id) => {
      reads++;
      await sleep(80);
      return { id, name: "P", payload: "x", version: 1, updatedAt: iso() };
    },
    ping: async () => {},
    close: async () => {},
  };
  const a = new App(c, db),
    api = await listen(a.handler);
  try {
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        fetch(api.url + "/products/1").then(async (r) => {
          await r.text();
          return r.status;
        }),
      ),
    );
    assert.deepEqual(results, Array(8).fill(200));
    assert.equal(reads, 1);
  } finally {
    await api.close();
    await a.close();
  }
});
test("workflow failure modes and malformed JSON return errors", async () => {
  for (const failure of ["unavailable", "malformed"]) {
    const wf = await listen(
      new Workflow({ ...config(0, {}), aiFailure: failure }).handler,
    );
    try {
      const r = await fetch(wf.url + "/analyze", {
        method: "POST",
        body: JSON.stringify(analysis()),
      });
      if (failure === "unavailable") {
        assert.equal(r.status, 503);
        await r.text();
      } else assert.throws(() => responseSchema.parse(JSON.parse("{}")));
      if (failure === "malformed")
        assert.equal(responseSchema.safeParse(await r.json()).success, false);
    } finally {
      await wf.close();
    }
  }
  assert.throws(() => analysisSchema.parse({ ...analysis(), extra: true }));
});
test("freshness excludes later updates and seeded scenarios are reproducible", async () => {
  const started = iso(),
    sample: Sample = {
      id: 1,
      version: 1,
      status: 200,
      started,
      finished: started,
      latencyMs: 1,
      tier: "local",
    };
  let updatedAt = iso(Date.now() + 1000);
  const db: Database = {
    product: async () => ({
      id: 1,
      name: "p",
      payload: "",
      version: 2,
      updatedAt,
    }),
    ping: async () => {},
    close: async () => {},
  };
  assert.equal((await validate(db, [sample])).indeterminate, 1);
  updatedAt = iso(Date.now() - 1000);
  assert.equal((await validate(db, [sample])).stale, 1);
  for (const scenario of [
    "hot",
    "uniform",
    "unique",
    "changing",
    "updates",
    "burst",
  ]) {
    const a = rng(42),
      b = rng(42);
    for (let i = 0; i < 100; i++)
      assert.equal(
        key(a, scenario, i, 1000, i / 100),
        key(b, scenario, i, 1000, i / 100),
      );
  }
});
test(
  "real Redis version/CAS and PostgreSQL adapter",
  { skip: !process.env.TEST_REDIS_ADDR || !process.env.TEST_DATABASE_URL },
  async () => {
    const c = config(0, {
      REDIS_ADDR: process.env.TEST_REDIS_ADDR,
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      CACHE_TIMEOUT: "2s",
    });
    const redis = new RedisStore(c),
      db = new Postgres(c);
    const name = "node-test:" + crypto.randomUUID();
    try {
      await redis.ready();
      await db.ping();
      const product = await db.product(1);
      assert.ok(product);
      const e: Entry = {
        value: product,
        sourceVersion: 2,
        fetchedAt: iso(),
        expiresAt: iso(Date.now() + 10000),
      };
      await redis.put(name, e);
      await assert.rejects(redis.put(name, { ...e, sourceVersion: 1 }));
      const old = (await redis.get(name))!;
      await redis.put(name, { ...e, sourceVersion: 3 });
      await redis.compareExpiry(name, old.raw, iso(Date.now() - 1));
      assert.equal((await redis.get(name))?.entry.sourceVersion, 3);
      const latest = (await redis.get(name))!;
      await redis.compareExpiry(name, latest.raw, iso(Date.now() - 1));
      assert.equal(await redis.get(name), null);
    } finally {
      await redis.delete(name).catch(() => {});
      await redis.close();
      await db.close();
    }
  },
);

test(
  "real dependencies: HTTP miss, Redis promotion, policy, expiry and AI outage",
  { skip: !process.env.TEST_REDIS_ADDR || !process.env.TEST_DATABASE_URL },
  async () => {
    const c = config(0, {
      REDIS_ADDR: process.env.TEST_REDIS_ADDR,
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      CACHE_TIMEOUT: "2s",
      DEFAULT_TTL_SECONDS: "1",
      MAX_TTL_SECONDS: "2",
      MAX_FRESHNESS_SECONDS: "2",
      BATCH_SIZE: "1",
      FLUSH_INTERVAL: "50ms",
      AI_TIMEOUT: "100ms",
      AI_RETRIES: "0",
    });
    const redis = new RedisStore(c),
      db = new Postgres(c);
    await redis.ready();
    const id = 8_000_000_000 + Math.floor(Math.random() * 1000000),
      cacheKey = "product:" + id;
    try {
      await db.pool.query(
        "INSERT INTO products(id,name,payload) VALUES($1,'Node integration','test')",
        [id],
      );
    } catch (error) {
      await redis.close();
      await db.close();
      throw error;
    }
    const workflow = await listen(new Workflow(c).handler);
    c.aiURL = workflow.url;
    const m = new Metrics(),
      cache = new Cache(c, redis, m),
      pipeline = new Pipeline(c, cache, m);
    const sidecar = await listen(new Sidecar(c, cache, pipeline, m).handler);
    c.sidecarURL = sidecar.url;
    const app = new App(c, db),
      api = await listen(app.handler);
    try {
      const read = async () => {
        const r = await fetch(api.url + "/products/" + id);
        const value = await r.json();
        assert.equal(r.status, 200);
        return { tier: r.headers.get("x-cache-tier"), value };
      };
      assert.equal((await read()).tier, "database");
      assert.equal((await read()).tier, "local");
      cache.local.remove(cacheKey);
      assert.equal((await read()).tier, "redis");
      await until(async () => (await count(m, "policy_update")) > 0);
      await sleep(2200);
      assert.equal((await read()).tier, "database");
      await workflow.close();
      c.aiURL = "http://127.0.0.1:1";
      assert.equal((await read()).tier, "local");
      await until(async () => (await count(m, "ai_failure")) > 0);
    } finally {
      await api.close();
      await sidecar.close();
      await pipeline.close();
      await workflow.close();
      await redis.delete(cacheKey);
      await db.pool.query("DELETE FROM products WHERE id=$1", [id]);
      await app.close();
      await redis.close();
    }
  },
);
test("worker retries failed HTTP calls then applies the valid response", async () => {
  let calls = 0;
  const workflow = await listen(async (req, res) => {
    const chunks = [];
    for await (const b of req) chunks.push(b);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    calls++;
    res.setHeader("content-type", "application/json");
    if (calls < 3) {
      res.statusCode = 503;
      res.end("{}");
    } else
      res.end(
        JSON.stringify({
          schemaVersion: 1,
          jobId: input.jobId,
          decisions: [{ cacheKey: "product:1", ttlSeconds: 5 }],
        }),
      );
  });
  const c = { ...config(0, {}), batchSize: 1, aiURL: workflow.url, aiMs: 500 },
    m = new Metrics(),
    p = new Pipeline(c, new Cache(c, new Memory(), m), m);
  try {
    p.record(event());
    await until(async () => (await count(m, "policy_update")) === 1);
    assert.equal(calls, 3);
  } finally {
    await p.close();
    await workflow.close();
  }
});
test("canceling first caller does not cancel a shared database fetch", async () => {
  let reads = 0;
  const c = { ...config(0, {}), mode: "none" as const };
  const db: Database = {
    product: async (id) => {
      reads++;
      await sleep(120);
      return { id, name: "p", payload: "", version: 1, updatedAt: iso() };
    },
    ping: async () => {},
    close: async () => {},
  };
  const app = new App(c, db),
    api = await listen(app.handler),
    abort = new AbortController();
  try {
    const first = fetch(api.url + "/products/1", {
      signal: abort.signal,
    }).catch(() => null);
    await until(async () => reads === 1);
    const second = fetch(api.url + "/products/1");
    await sleep(20);
    abort.abort();
    const result = await second;
    assert.equal(result.status, 200);
    await result.text();
    await first;
    assert.equal(reads, 1);
  } finally {
    await api.close();
    await app.close();
  }
});
