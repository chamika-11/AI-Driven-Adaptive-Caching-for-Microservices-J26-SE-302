import {
  Registry,
  Histogram,
  Counter,
  Gauge,
  collectDefaultMetrics,
} from "prom-client";
export class Metrics {
  readonly registry = new Registry();
  readonly requests: Histogram<"outcome">;
  readonly db: Histogram<"outcome">;
  readonly lookup: Histogram<"outcome">;
  readonly ai: Histogram<"outcome">;
  readonly events: Counter<"kind">;
  readonly state: Gauge<"kind">;
  constructor() {
    const hist = (name: string) =>
      new Histogram({
        name,
        help: name,
        labelNames: ["outcome"],
        buckets: [
          0.0001, 0.0005, 0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2,
          5, 10,
        ],
        registers: [this.registry],
      });
    this.requests = hist("app_request_seconds");
    this.db = hist("database_read_seconds");
    this.lookup = hist("cache_lookup_seconds");
    this.ai = hist("ai_processing_seconds");
    this.events = new Counter({
      name: "cache_events_total",
      help: "Bounded event kinds",
      labelNames: ["kind"],
      registers: [this.registry],
    });
    this.state = new Gauge({
      name: "cache_state",
      help: "Cache and queue state",
      labelNames: ["kind"],
      registers: [this.registry],
    });
    collectDefaultMetrics({ register: this.registry });
  }
  inc(kind: string) {
    this.events.inc({ kind });
  }
  gauge(kind: string, value: number) {
    this.state.set({ kind }, value);
  }
}
