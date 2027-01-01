import { boundsSchema, ENDPOINT, type Bounds } from "./contracts.js";
export interface Config {
  demoEnabled: boolean;
  mode: "none" | "fixed" | "adaptive";
  port: number;
  databaseURL: string;
  redisAddr: string;
  sidecarURL: string;
  aiURL: string;
  bounds: Bounds;
  localCapacity: number;
  policyCapacity: number;
  batchSize: number;
  queueCapacity: number;
  workers: number;
  historySize: number;
  bodyLimit: number;
  retries: number;
  flushMs: number;
  policyMs: number;
  cacheMs: number;
  dbMs: number;
  aiMs: number;
  aiLatencyMs: number;
  shutdownMs: number;
  aiFailure: string;
  endpoints: string[];
}
export function duration(s: string): number {
  // Parse a duration such as 500ms or 2s into milliseconds.
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(s);
  if (!m) throw new Error("duration requires ms, s, m or h: " + s);
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]!]!;
}
export function config(
  port = 8080,
  env: NodeJS.ProcessEnv = process.env,
): Config {
  // Read, validate and normalize environment variables into runtime settings.
  const n = (name: string, fallback: number) => {
    const value = env[name] === undefined ? fallback : Number(env[name]);
    if (!Number.isSafeInteger(value)) throw Error("invalid " + name);
    return value;
  };
  const d = (name: string, fallback: string) => duration(env[name] ?? fallback);
  const mode = env.MODE ?? "adaptive";
  if (!["none", "fixed", "adaptive"].includes(mode))
    throw Error("invalid MODE");
  const c: Config = {
    demoEnabled: env.ENABLE_DEMO === "true",
    mode: mode as Config["mode"],
    port: env.ADDR ? Number(env.ADDR.split(":").at(-1)) : port,
    databaseURL:
      env.DATABASE_URL ??
      "postgres://cache:cache@127.0.0.1:15432/cache?sslmode=disable",
    redisAddr: env.REDIS_ADDR ?? "localhost:6379",
    sidecarURL: env.SIDECAR_URL ?? "http://localhost:8081",
    aiURL: env.AI_URL ?? "http://localhost:8082",
    bounds: boundsSchema.parse({
      minTTLSeconds: n("MIN_TTL_SECONDS", 1),
      maxTTLSeconds: n("MAX_TTL_SECONDS", 3600),
      defaultTTLSeconds: n("DEFAULT_TTL_SECONDS", 60),
      maxFreshnessSeconds: n("MAX_FRESHNESS_SECONDS", 3600),
    }),
    localCapacity: n("LOCAL_CAPACITY", 1000),
    policyCapacity: n("POLICY_CAPACITY", 10000),
    batchSize: n("BATCH_SIZE", 100),
    queueCapacity: n("QUEUE_CAPACITY", 64),
    workers: n("WORKERS", 2),
    historySize: n("HISTORY_SIZE", 8),
    bodyLimit: n("BODY_LIMIT", 1048576),
    retries: n("AI_RETRIES", 2),
    flushMs: d("FLUSH_INTERVAL", "5s"),
    policyMs: d("POLICY_LIFETIME", "10m"),
    cacheMs: d("CACHE_TIMEOUT", "100ms"),
    dbMs: d("DB_TIMEOUT", "2s"),
    aiMs: d("AI_TIMEOUT", "2s"),
    aiLatencyMs: d("AI_LATENCY", "0s"),
    shutdownMs: d("SHUTDOWN_TIMEOUT", "10s"),
    aiFailure: env.AI_FAILURE ?? "",
    endpoints: (env.ENDPOINTS ?? ENDPOINT).split(","),
  };
  for (const v of [
    c.localCapacity,
    c.policyCapacity,
    c.batchSize,
    c.queueCapacity,
    c.workers,
    c.historySize,
    c.bodyLimit,
    c.flushMs,
    c.policyMs,
    c.cacheMs,
    c.dbMs,
    c.aiMs,
    c.shutdownMs,
  ])
    if (v <= 0) throw Error("capacities and deadlines must be positive");
  if (
    c.retries < 0 ||
    c.retries > 10 ||
    c.endpoints.length > 32 ||
    c.endpoints.some((e) => !e) ||
    !Number.isInteger(c.port) ||
    c.port < 0 ||
    c.port > 65535
  )
    throw Error("invalid configuration");
  return c;
}
