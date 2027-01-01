import type { Config } from "./config.js";
import {
  iso,
  responseSchema,
  type Aggregate,
  type Analysis,
  type Fill,
  type Observation,
  type Response,
} from "./contracts.js";
import { Cache } from "./cache.js";
import { Metrics } from "./metrics.js";
import { LRU, Mutex, deadline, sleep } from "./primitives.js";
import { post } from "./http.js";
interface BufferState {
  current: Aggregate;
  history: Aggregate[];
  fills: LRU<Observation>;
  sequence: number;
}
interface Job {
  request: Analysis;
  queued: number;
}
export interface Access {
  key: string;
  endpoint: string;
  tier: string;
  hit: boolean;
  duration: number;
  timestamp: number;
}
const aggregate = (now: number): Aggregate => ({
  start: iso(now),
  end: iso(now + 1),
  totalRequests: 0,
  hits: 0,
  misses: 0,
  requestsPerSecond: 0,
  keys: Object.create(null),
});
export function validateDecisions(req: Analysis, res: Response) {
  // Reject responses that could apply an unknown, unsafe, or stale policy.
  responseSchema.parse(res);
  if (res.jobId !== req.jobId) throw Error("wrong job");
  const seen = new Set<string>();
  for (const d of res.decisions) {
    if (
      !Object.hasOwn(req.current.keys, d.cacheKey) ||
      seen.has(d.cacheKey) ||
      d.ttlSeconds < req.bounds.minTTLSeconds ||
      d.ttlSeconds > req.bounds.maxTTLSeconds
    )
      throw Error("invalid decision");
    seen.add(d.cacheKey);
  }
}
export class Pipeline {
  readonly buffers = new Map<string, BufferState>();
  readonly queue: Job[] = [];
  readonly applied = new Map<string, number>();
  private active = new Set<Promise<void>>();
  private peakQueueDepth = 0;
  private applyMutex = new Mutex();
  private controller = new AbortController();
  private flushTimer: ReturnType<typeof setInterval>;
  private maintenance: ReturnType<typeof setInterval>;
  private closed = false;
  private closing?: Promise<void>;
  private maintaining = false;
  constructor(
    readonly c: Config,
    readonly cache: Cache,
    readonly metrics: Metrics,
  ) {
    for (const ep of c.endpoints)
      this.buffers.set(ep, {
        current: aggregate(Date.now()),
        history: [],
        fills: new LRU(c.policyCapacity),
        sequence: 0,
      });
    this.flushTimer = setInterval(() => this.flush(), c.flushMs);
    this.maintenance = setInterval(() => {
      this.queueMetrics();
      if (!this.maintaining) {
        this.maintaining = true;
        void cache.maintain().finally(() => (this.maintaining = false));
      }
    }, 1000);
  }
  record(e: Access) {
    // Add one cache lookup to the current endpoint aggregate.
    this.metrics.inc("access");
    this.metrics.lookup.observe({ outcome: e.tier }, e.duration);
    if (this.closed || this.c.mode !== "adaptive") return;
    const b = this.buffers.get(e.endpoint);
    if (!b) return;
    const a = b.current.keys[e.key] ?? {
      accesses: 0,
      hits: 0,
      misses: 0,
      lookupSeconds: 0,
      localHits: 0,
      redisHits: 0,
    };
    a.accesses++;
    a.lookupSeconds += e.duration;
    b.current.totalRequests++;
    if (e.hit) {
      a.hits++;
      b.current.hits++;
      if (e.tier === "local") a.localHits++;
      else if (e.tier === "redis") a.redisHits++;
    } else {
      a.misses++;
      b.current.misses++;
    }
    b.current.keys[e.key] = a;
    if (b.current.totalRequests >= this.c.batchSize)
      this.flushBuffer(e.endpoint, b, e.timestamp);
  }
  fill(f: Fill, outcome: string) {
    // Remember the fetched version and timing for future policy analysis.
    this.metrics.inc("fill_" + outcome);
    if (this.closed || this.c.mode !== "adaptive") return;
    const b = this.buffers.get(f.endpoint);
    if (!b) return;
    const old = b.fills.get(f.cacheKey);
    let interval: number | null = null;
    if (old && f.sourceVersion > old.sourceVersion) {
      const v =
        (Date.parse(f.fetchedAt) - Date.parse(old.fetchedAt)) /
        1000 /
        (f.sourceVersion - old.sourceVersion);
      if (v > 0) interval = v;
    }
    b.fills.put(f.cacheKey, {
      sourceVersion: f.sourceVersion,
      fetchedAt: f.fetchedAt,
      dbFetchSeconds: f.dbFetchSeconds,
      payloadBytes: Buffer.byteLength(JSON.stringify(f.value)),
      outcome,
      observedUpdateIntervalSeconds: interval,
    });
  }
  flush() {
    // Flush every non-empty endpoint aggregate into the analysis queue.
    if (this.closed) return;
    for (const [ep, b] of this.buffers) this.flushBuffer(ep, b, Date.now());
  }
  private flushBuffer(ep: string, b: BufferState, now: number) {
    if (!b.current.totalRequests) return;
    const a = b.current;
    a.end = iso(Math.max(now, Date.parse(a.start) + 1));
    a.requestsPerSecond =
      a.totalRequests /
      Math.max((Date.parse(a.end) - Date.parse(a.start)) / 1000, 0.001);
    const observations: Record<string, Observation> = Object.create(null);
    for (const k of Object.keys(a.keys)) {
      const o = b.fills.get(k);
      if (o) observations[k] = o;
    }
    const request: Analysis = {
      schemaVersion: 1,
      jobId: ep + ":" + ++b.sequence,
      sequence: b.sequence,
      endpoint: ep,
      current: a,
      history: [...b.history],
      observations,
      currentPolicies: {},
      resources: {
        localEntries: 0,
        localCapacity: this.c.localCapacity,
        queueDepth: 0,
        heapBytes: 0,
        redisMemoryBytes: null,
        cpuUtilization: null,
      },
      bounds: this.c.bounds,
    };
    b.history.push(a);
    if (b.history.length > this.c.historySize) b.history.shift();
    b.current = aggregate(now);
    if (this.queue.length >= this.c.queueCapacity)
      this.metrics.inc("batch_dropped");
    else {
      this.queue.push({ request, queued: Date.now() });
      this.metrics.inc("batch_created");
      this.pump();
    }
    this.queueMetrics();
  }
  private queueMetrics() {
    this.peakQueueDepth = Math.max(this.peakQueueDepth, this.queue.length);
    this.metrics.gauge("queue_peak_depth", this.peakQueueDepth);
    this.metrics.gauge("active_workers", this.active.size);
    this.metrics.gauge("queue_capacity", this.c.queueCapacity);
    this.metrics.gauge("queue_depth", this.queue.length);
    this.metrics.gauge(
      "oldest_queued_job_age_seconds",
      this.queue.length ? (Date.now() - this.queue[0]!.queued) / 1000 : 0,
    );
  }
  private pump() {
    // Start queued jobs while worker capacity is available.
    while (this.active.size < this.c.workers && this.queue.length) {
      const j = this.queue.shift()!;
      this.queueMetrics();
      if (this.controller.signal.aborted) continue;
      const task = this.process(j).catch((e) =>
        console.error("worker failure", String(e)),
      );
      this.active.add(task);
      this.queueMetrics();
      void task.finally(() => {
        this.active.delete(task);
        this.pump();
        this.queueMetrics();
      });
    }
  }
  private async process(j: Job) {
    // Send one analysis job to the workflow, retry it, and apply its result.
    const start = performance.now();
    let outcome = "ok";
    try {
      const req = j.request;
      req.currentPolicies = await this.cache.snapshot(
        Object.keys(req.current.keys),
      );
      req.resources = {
        localEntries: this.cache.local.items.size,
        localCapacity: this.c.localCapacity,
        queueDepth: this.queue.length,
        heapBytes: process.memoryUsage().heapUsed,
        redisMemoryBytes: null,
        cpuUtilization: null,
      };
      let response: Response | undefined;
      let last: unknown;
      for (let attempt = 0; attempt <= this.c.retries; attempt++) {
        try {
          response = await post(
            this.c.aiURL + "/analyze",
            req,
            deadline(this.c.aiMs, this.controller.signal),
            responseSchema,
          );
          break;
        } catch (e) {
          last = e;
          if (attempt < this.c.retries)
            await sleep(50 * 2 ** attempt, this.controller.signal);
        }
      }
      if (!response) throw last;
      await this.apply(req, response);
    } catch (e) {
      outcome = "error";
      this.metrics.inc("ai_failure");
      console.warn("analysis failed", j.request.jobId, String(e));
    } finally {
      this.metrics.ai.observe({ outcome }, (performance.now() - start) / 1000);
    }
  }
  async apply(req: Analysis, res: Response) {
    // Validate ordering and update cache policies for a workflow response.
    try {
      validateDecisions(req, res);
    } catch (e) {
      this.metrics.inc("policy_rejected");
      throw e;
    }
    await this.applyMutex.run(async () => {
      if (req.sequence <= (this.applied.get(req.endpoint) ?? 0)) {
        this.metrics.inc("policy_out_of_order");
        throw Error("out of order");
      }
      this.applied.set(req.endpoint, req.sequence);
      for (const d of res.decisions) {
        try {
          await this.cache.apply(
            d,
            deadline(this.c.cacheMs, this.controller.signal),
          );
        } catch (e) {
          this.metrics.inc("policy_application_failure");
          throw e;
        }
      }
      console.info("policy applied", req.jobId, "keys", res.decisions.length);
    }, this.controller.signal);
  }
  close(): Promise<void> {
    // Stop timers and drain or cancel background work during shutdown.
    return (this.closing ??= (async () => {
      clearInterval(this.flushTimer);
      clearInterval(this.maintenance);
      this.flush();
      this.closed = true;
      const timer = setTimeout(() => {
        this.controller.abort();
        this.queue.length = 0;
        this.queueMetrics();
      }, this.c.shutdownMs);
      try {
        while (this.active.size || this.queue.length) {
          this.pump();
          await Promise.allSettled([...this.active]);
        }
        await this.cache.maintain();
      } finally {
        clearTimeout(timer);
        this.controller.abort();
      }
    })());
  }
}
