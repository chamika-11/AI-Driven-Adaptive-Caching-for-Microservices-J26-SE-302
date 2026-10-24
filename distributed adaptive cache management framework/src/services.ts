import { z } from "zod";
import { demoHTML } from "./demo.js";
import type { Config } from "./config.js";
import {
  ENDPOINT,
  iso,
  fillSchema,
  lookupSchema,
  lookupResponseSchema,
} from "./contracts.js";
import {
  body,
  common,
  json,
  post,
  requestSignal,
  type Handler,
} from "./http.js";
import { Metrics } from "./metrics.js";
import { Cache } from "./cache.js";
import { Pipeline } from "./pipeline.js";
import type { Database } from "./storage.js";
import { Singleflight, deadline } from "./primitives.js";
export class App {
  readonly controller = new AbortController();
  private flight = new Singleflight<unknown>();
  constructor(
    readonly c: Config,
    readonly db: Database,
    readonly metrics = new Metrics(),
  ) {}
  handler: Handler = async (req, res) => {
    // Serve products: use cache first, then fetch PostgreSQL and fill the cache.
    if (await common(req, res, this.metrics, () => this.db.ping())) return;
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (
      this.c.demoEnabled &&
      req.method === "GET" &&
      (path === "/" || path === "/demo")
    ) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(demoHTML);
      return;
    }
    if (this.c.demoEnabled && req.method === "POST" && path === "/demo/reset") {
      // Reset only the demonstration key, never the whole cache/database.
      try {
        await post(
          this.c.sidecarURL + "/cache/invalidate",
          { cacheKey: "product:1", endpoint: ENDPOINT },
          requestSignal(req, res, 2000),
          z.object({ invalidated: z.literal(true) }).strict(),
        );
        json(res, 200, { invalidated: true, key: "product:1" });
      } catch {
        json(res, 503, { error: "Could not reset product 1" });
      }
      return;
    }
    if (req.method !== "GET" || !path.startsWith("/products/")) {
      json(res, 404, { error: "not found" });
      return;
    }
    const start = performance.now();
    res.setHeader("Cache-Control", "no-store");
    let outcome = "ok";
    try {
      const text = path.slice("/products/".length);
      const id = Number(text);
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(id) || id < 1) {
        outcome = "error";
        json(res, 400, { error: "positive safe integer product ID required" });
        return;
      }
      const key = "product:" + id;
      if (this.c.mode !== "none") {
        try {
          const hit = await post(
            this.c.sidecarURL + "/cache/lookup",
            { cacheKey: key, endpoint: ENDPOINT },
            requestSignal(req, res, this.c.cacheMs),
            lookupResponseSchema,
          );
          if (hit.hit) {
            res.setHeader("X-Cache-Tier", hit.tier);
            json(res, 200, hit.value);
            return;
          }
        } catch {
          this.metrics.inc("sidecar_lookup_error");
        }
      }
      const value = await this.flight.do(key, async () => {
        this.controller.signal.throwIfAborted();
        const fetched = iso();
        const begin = performance.now();
        let dbOutcome = "ok";
        let dbFetchSeconds = 0;
        let product;
        try {
          product = await this.db.product(id);
          if (!product) throw Error("not found");
        } catch (e) {
          dbOutcome = "error";
          throw e;
        } finally {
          dbFetchSeconds = (performance.now() - begin) / 1000;
          this.metrics.db.observe({ outcome: dbOutcome }, dbFetchSeconds);
          this.metrics.inc("database_read");
        }
        if (!product) throw Error("not found");
        this.controller.signal.throwIfAborted();
        if (this.c.mode !== "none") {
          try {
            const ack = await post(
              this.c.sidecarURL + "/cache/insert",
              {
                cacheKey: key,
                endpoint: ENDPOINT,
                value: product,
                sourceVersion: product.version,
                fetchedAt: fetched,
                dbFetchSeconds,
              },
              deadline(this.c.cacheMs, this.controller.signal),
              z.object({ cached: z.literal(true) }).strict(),
            );
            void ack;
          } catch {
            this.metrics.inc("insertion_error");
          }
        }
        return product;
      });
      res.setHeader("X-Cache-Tier", "database");
      json(res, 200, value);
    } catch (e) {
      outcome = "error";
      json(res, e instanceof Error && e.message === "not found" ? 404 : 503, {
        error: "product unavailable",
      });
    } finally {
      this.metrics.requests.observe(
        { outcome },
        (performance.now() - start) / 1000,
      );
    }
  };
  async close() {
    // Abort outstanding app work and close the database pool.
    this.controller.abort();
    await this.db.close();
  }
}
export class Sidecar {
  constructor(
    readonly c: Config,
    readonly cache: Cache,
    readonly pipeline: Pipeline,
    readonly metrics: Metrics,
  ) {}
  handler: Handler = async (req, res) => {
    // Expose lookup, insertion, and invalidation operations to the app.
    if (await common(req, res, this.metrics, () => this.cache.shared.ping()))
      return;
    if (req.method !== "POST") {
      json(res, 404, { error: "not found" });
      return;
    }
    const start = performance.now();
    if (req.url === "/cache/lookup" || req.url === "/cache/invalidate") {
      let q;
      try {
        q = await body(req, this.c.bodyLimit, lookupSchema);
        if (!this.c.endpoints.includes(q.endpoint)) throw Error("endpoint");
      } catch {
        json(res, 400, { error: "invalid lookup" });
        return;
      }
      const signal = requestSignal(req, res, this.c.cacheMs);
      if (req.url === "/cache/invalidate") {
        try {
          await this.cache.invalidate(q.cacheKey, signal);
          json(res, 200, { invalidated: true });
        } catch {
          json(res, 503, { error: "invalidation failed" });
        }
        return;
      }
      let hit;
      let error;
      try {
        hit = await this.cache.lookup(q.cacheKey, signal);
      } catch (e) {
        error = e;
      }
      this.pipeline.record({
        key: q.cacheKey,
        endpoint: q.endpoint,
        tier: hit?.tier ?? "miss",
        hit: hit?.hit ?? false,
        timestamp: Date.now(),
        duration: (performance.now() - start) / 1000,
      });
      if (error) {
        this.metrics.inc("lookup_error");
        json(res, 503, { error: "cache unavailable" });
      } else json(res, 200, hit);
      return;
    }
    if (req.url === "/cache/insert") {
      let f;
      try {
        f = await body(req, this.c.bodyLimit, fillSchema);
        if (!this.c.endpoints.includes(f.endpoint)) throw Error("endpoint");
      } catch {
        json(res, 400, { error: "invalid insertion" });
        return;
      }
      let error;
      try {
        await this.cache.fill(f, requestSignal(req, res, this.c.cacheMs));
      } catch (e) {
        error = e;
      }
      this.pipeline.fill(f, error ? "error" : "ok");
      json(
        res,
        error ? 503 : 200,
        error ? { error: "insertion failed" } : { cached: true },
      );
      return;
    }
    json(res, 404, { error: "not found" });
  };
}
