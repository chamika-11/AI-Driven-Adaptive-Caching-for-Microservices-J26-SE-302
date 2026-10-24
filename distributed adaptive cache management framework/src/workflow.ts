import type { Analysis, Response } from "./contracts.js";
import { analysisSchema } from "./contracts.js";
import type { Config } from "./config.js";
import { body, common, json, requestSignal, type Handler } from "./http.js";
import { Metrics } from "./metrics.js";
import { sleep } from "./primitives.js";
export interface Prediction {
  key: string;
  reuse: number;
}
export interface Predictor {
  predict(input: Analysis): Promise<Prediction[]>;
}
export interface PolicyAgent {
  decide(
    predictions: Prediction[],
    input: Analysis,
  ): Promise<Response["decisions"]>;
}
export class MockLSTM implements Predictor {
  // Estimate key reuse from the current and historical access rates.
  async predict(r: Analysis): Promise<Prediction[]> {
    return Object.keys(r.current.keys)
      .sort()
      .map((key) => {
        const rate =
          r.current.keys[key]!.accesses /
          Math.max(
            (Date.parse(r.current.end) - Date.parse(r.current.start)) / 1000,
            0.001,
          );
        let weight = 0,
          sum = 0;
        r.history.forEach((h, i) => {
          const w = i + 1;
          sum +=
            (w * (h.keys[key]?.accesses ?? 0)) /
            Math.max((Date.parse(h.end) - Date.parse(h.start)) / 1000, 0.001);
          weight += w;
        });
        return {
          key,
          reuse: weight ? 0.5 * rate + (0.5 * sum) / weight : rate,
        };
      });
  }
}
export class MockRL implements PolicyAgent {
  // Convert reuse estimates and update observations into bounded TTLs.
  async decide(predictions: Prediction[], r: Analysis) {
    return predictions.map((p) => {
      let ttl = r.bounds.defaultTTLSeconds;
      if (r.history.length >= 2) {
        ttl = r.bounds.minTTLSeconds + Math.trunc(Math.log1p(p.reuse) * 15);
        const interval = r.observations[p.key]?.observedUpdateIntervalSeconds;
        if (interval != null) ttl = Math.min(ttl, Math.trunc(interval / 2));
      }
      return {
        cacheKey: p.key,
        ttlSeconds: Math.max(
          r.bounds.minTTLSeconds,
          Math.min(r.bounds.maxTTLSeconds, ttl),
        ),
      };
    });
  }
}
export class Workflow {
  constructor(
    readonly c: Config,
    readonly metrics = new Metrics(),
    readonly predictor: Predictor = new MockLSTM(),
    readonly agent: PolicyAgent = new MockRL(),
  ) {}
  handler: Handler = async (req, res) => {
    // Validate an analysis request, run the predictor/policy, and return decisions.
    if (await common(req, res, this.metrics, async () => {})) return;
    if (req.method !== "POST" || req.url !== "/analyze") {
      json(res, 404, { error: "not found" });
      return;
    }
    let input: Analysis;
    try {
      input = await body(req, this.c.bodyLimit, analysisSchema);
    } catch {
      json(res, 400, { error: "invalid analysis" });
      return;
    }
    this.metrics.inc("workflow_call");
    try {
      await sleep(this.c.aiLatencyMs, requestSignal(req, res, 14000));
      if (this.c.aiFailure === "unavailable") {
        json(res, 503, { error: "simulated unavailable" });
        return;
      }
      const predictions = await this.predictor.predict(input);
      const decisions = await this.agent.decide(predictions, input);
      if (this.c.aiFailure === "malformed") {
        json(res, 200, {
          schemaVersion: 1,
          jobId: "wrong",
          decisions: [{ cacheKey: "unknown", ttlSeconds: 1.5 }],
        });
        return;
      }
      json(res, 200, { schemaVersion: 1, jobId: input.jobId, decisions });
    } catch {
      json(res, 500, { error: "workflow failed" });
    }
  };
}
