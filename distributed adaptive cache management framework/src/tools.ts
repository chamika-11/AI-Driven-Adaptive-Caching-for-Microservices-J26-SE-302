import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { config, duration } from "./config.js";
import { Postgres } from "./storage.js";
import { ENDPOINT } from "./contracts.js";
import { sleep } from "./primitives.js";
import * as bench from "./bench.js";
type Flags = Record<string, string>;
function flags(args: string[]): Flags {
  const out: Flags = {};
  for (let i = 0; i < args.length; i++) {
    const s = args[i]!;
    if (!s.startsWith("-")) throw Error("unexpected argument " + s);
    const [k, v] = s.replace(/^-+/, "").split("=", 2);
    if (v !== undefined) out[k!] = v;
    else if (args[i + 1] && !args[i + 1]!.startsWith("-")) out[k!] = args[++i]!;
    else out[k!] = "true";
  }
  return out;
}
function number(f: Flags, k: string, d: number, min = 1, max = 100000) {
  const n = Number(f[k] ?? d);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw Error("invalid " + k);
  return n;
}
function millis(f: Flags, k: string, d: string) {
  const n = duration(f[k] ?? d);
  if (n <= 0) throw Error("invalid " + k);
  return n;
}
async function save(path: string, value: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
}
export async function tool(name: string, args: string[]) {
  const f = flags(args);
  if (name === "data") {
    const db = new Postgres(config());
    const keys = number(f, "keys", 1000),
      size = number(f, "payload", 1024, 0, 8 * 1024 * 1024),
      rate = number(f, "rate", 10);
    try {
      if ((f.mode ?? "seed") === "seed") {
        await db.pool.query(
          "INSERT INTO products(id,name,payload,version,updated_at) SELECT i,'Product '||i,$2,1,clock_timestamp() FROM generate_series(1,$1::bigint) i ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,version=products.version+1,updated_at=clock_timestamp()",
          [keys, "x".repeat(size)],
        );
        console.log("seeded", keys);
        return;
      }
      if (f.mode !== "update") throw Error("mode must be seed or update");
      const end = Date.now() + millis(f, "duration", "1m");
      const random = bench.rng(number(f, "seed", 42, 0));
      let count = 0;
      while (Date.now() < end) {
        await sleep(1000 / rate);
        await db.pool.query(
          "UPDATE products SET version=version+1,updated_at=clock_timestamp() WHERE id=$1",
          [1 + Math.floor(random() * keys)],
        );
        count++;
      }
      console.log({ updates: count, invalidationEnabled: false });
    } finally {
      await db.close();
    }
    return;
  }
  if (name === "validate") {
    const samples = (
      await readFile(f.samples ?? "results/samples.jsonl", "utf8")
    )
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as bench.Sample);
    const db = new Postgres(config());
    try {
      console.log(JSON.stringify(await bench.validate(db, samples), null, 2));
    } finally {
      await db.close();
    }
    return;
  }
  if (name === "smoke") {
    await smoke(f);
    return;
  }
  if (name !== "load") throw Error("unknown command " + name);
  const url = f.url ?? "http://localhost:8080",
    sidecar = f.sidecar ?? "http://localhost:8081",
    scenario = f.scenario ?? "hot";
  if (
    !["hot", "uniform", "changing", "unique", "burst", "updates"].includes(
      scenario,
    )
  )
    throw Error("invalid scenario");
  const rate = number(f, "rate", 100),
    ms = millis(f, "duration", "10s"),
    keys = number(f, "keys", 1000),
    workers = number(f, "workers", 32),
    seed = number(f, "seed", 42, 0),
    updateRate = number(f, "update-rate", 10);
  const shouldValidate = f.validate === "true",
    db =
      shouldValidate || scenario === "updates"
        ? new Postgres(config())
        : undefined;
  const snapshot = async () => ({
    app: await bench.metrics(url).catch(() => null),
    sidecar: await bench.metrics(sidecar).catch(() => null),
  });
  const before = await snapshot();
  let stop = false,
    updates = 0,
    updateErrors = 0;
  const updateRandom = bench.rng(seed + 1);
  const updater =
    scenario === "updates"
      ? (async () => {
          while (!stop) {
            await sleep(1000 / updateRate);
            if (stop) break;
            try {
              await db!.pool.query(
                "UPDATE products SET version=version+1,updated_at=clock_timestamp() WHERE id=$1",
                [1 + Math.floor(updateRandom() * keys)],
              );
              updates++;
            } catch {
              updateErrors++;
            }
          }
        })()
      : Promise.resolve();
  const all: bench.Sample[] = [];
  const waiting: number[] = [];
  const active = new Set<Promise<void>>();
  const pump = () => {
    while (waiting.length && active.size < workers) {
      const id = waiting.shift()!;
      const p = bench.request(url, id).then((s) => {
        all.push(s);
      });
      active.add(p);
      void p.finally(() => {
        active.delete(p);
        pump();
      });
    }
  };
  let offered = 0,
    dropped = 0;
  const start = performance.now();
  let next = 0;
  const random = bench.rng(seed);
  try {
    while (next < ms) {
      const wait = start + next - performance.now();
      if (wait > 0) await sleep(wait);
      const phase = next / ms,
        id = bench.key(random, scenario, offered++, keys, phase);
      if (waiting.length >= workers) dropped++;
      else {
        waiting.push(id);
        pump();
      }
      next +=
        1000 /
        (scenario === "burst" && phase >= 1 / 3 && phase < 2 / 3
          ? rate * 3
          : rate);
    }
    while (active.size || waiting.length) {
      pump();
      await Promise.all([...active]);
    }
    const elapsed = (performance.now() - start) / 1000;
    stop = true;
    await updater;
    const after = await snapshot();
    const success = all.filter((s) => s.status === 200 && !s.error),
      hits = success.filter(
        (s) => s.tier === "local" || s.tier === "redis",
      ).length,
      latencies = all.map((s) => s.latencyMs);
    const result = {
      runtime: "nodejs",
      scenario,
      seed,
      keys,
      payloadBytes: number(f, "payload", 1024, 0, 8 * 1024 * 1024),
      workers,
      requestedBaseRPS: rate,
      offeredRequests: offered,
      sentRequests: all.length,
      generatorDropped: dropped,
      completedRequests: all.length,
      achievedRPS: all.length / elapsed,
      offeredDurationSeconds: ms / 1000,
      elapsedIncludingDrainSeconds: elapsed,
      errors: all.length - success.length,
      p50Ms: bench.percentile(latencies, 0.5),
      p95Ms: bench.percentile(latencies, 0.95),
      p99Ms: bench.percentile(latencies, 0.99),
      hitRate: hits / Math.max(1, success.length),
      updates,
      updateErrors,
      invalidationEnabled: false,
      metricsBefore: before,
      metricsAfter: after,
      freshness: shouldValidate ? await bench.validate(db!, all) : null,
      databaseReads: bench.delta(
        before.app,
        after.app,
        'cache_events_total{kind="database_read"}',
      ),
      droppedAnalysisBatches: bench.delta(
        before.sidecar,
        after.sidecar,
        'cache_events_total{kind="batch_dropped"}',
      ),
      aiFailures: bench.delta(
        before.sidecar,
        after.sidecar,
        'cache_events_total{kind="ai_failure"}',
      ),
      policyUpdates: bench.delta(
        before.sidecar,
        after.sidecar,
        'cache_events_total{kind="policy_update"}',
      ),
    };
    await save(
      f.samples ?? "results/samples.jsonl",
      all.map((s) => JSON.stringify(s)).join("\n") + "\n",
    );
    await save(f.out ?? "results/result.json", JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    stop = true;
    await updater;
    await db?.close();
  }
}
async function smoke(f: Flags) {
  const app = f.app ?? "http://localhost:8080",
    sidecar = f.sidecar ?? "http://localhost:8081",
    workflow = f.workflow ?? "http://localhost:8082";
  const check = (ok: boolean, message: string) => {
    if (!ok) throw Error(message);
    console.log("PASS:", message);
  };
  const poll = async (fn: () => Promise<boolean>) => {
    const end = Date.now() + 10000;
    while (Date.now() < end) {
      if (await fn()) return;
      await sleep(50);
    }
    throw Error("smoke poll timed out");
  };
  const before = await bench.metrics(sidecar),
    wfBefore = f["failure-only"] ? {} : await bench.metrics(workflow);
  if (f["failure-only"] === "true") {
    for (let i = 1; i <= 8; i++)
      check(
        (await bench.request(app, i)).status === 200,
        "request succeeds during AI outage",
      );
    await poll(
      async () =>
        ((await bench.metrics(sidecar))[
          'cache_events_total{kind="ai_failure"}'
        ] ?? 0) > (before['cache_events_total{kind="ai_failure"}'] ?? 0),
    );
    check(true, "AI failure observed");
    return;
  }
  const r = await fetch(sidecar + "/cache/invalidate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cacheKey: "product:1", endpoint: ENDPOINT }),
    signal: AbortSignal.timeout(2000),
  });
  check(r.ok, "invalidation");
  await r.text();
  let s = await bench.request(app, 1);
  check(s.status === 200 && s.tier === "database", "database fetch on miss");
  s = await bench.request(app, 1);
  check(s.status === 200 && ["local", "redis"].includes(s.tier), "cache hit");
  for (let i = 0; i < 8; i++)
    check(
      (await bench.request(app, 1)).status === 200,
      "batch-driving request",
    );
  await poll(
    async () =>
      ((await bench.metrics(sidecar))[
        'cache_events_total{kind="policy_update"}'
      ] ?? 0) > (before['cache_events_total{kind="policy_update"}'] ?? 0),
  );
  check(
    ((await bench.metrics(sidecar))[
      'cache_events_total{kind="batch_created"}'
    ] ?? 0) > (before['cache_events_total{kind="batch_created"}'] ?? 0),
    "batch created",
  );
  check(
    ((await bench.metrics(workflow))[
      'cache_events_total{kind="workflow_call"}'
    ] ?? 0) > (wfBefore['cache_events_total{kind="workflow_call"}'] ?? 0),
    "workflow invoked",
  );
  await sleep(millis(f, "expiry-wait", "4s"));
  s = await bench.request(app, 1);
  check(
    s.status === 200 && s.tier === "database",
    "expiry causes database miss",
  );
}
