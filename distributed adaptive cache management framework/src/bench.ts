import type { Database } from "./storage.js";
import { productSchema } from "./contracts.js";
import { limitedText } from "./http.js";
export interface Sample {
  id: number;
  version: number;
  started: string;
  finished: string;
  latencyMs: number;
  status: number;
  tier: string;
  error?: string;
}
export async function request(url: string, id: number): Promise<Sample> {
  const start = performance.now();
  const s: Sample = {
    id,
    version: 0,
    started: new Date().toISOString(),
    finished: "",
    latencyMs: 0,
    status: 0,
    tier: "",
  };
  try {
    const r = await fetch(url + "/products/" + id, {
      signal: AbortSignal.timeout(5000),
    });
    s.status = r.status;
    s.tier = r.headers.get("x-cache-tier") ?? "";
    const text = await limitedText(r);
    s.finished = new Date().toISOString();
    s.latencyMs = performance.now() - start;
    if (r.status === 200)
      s.version = productSchema.parse(JSON.parse(text)).version;
  } catch (e) {
    s.error = String(e);
  } finally {
    if (!s.finished) {
      s.finished = new Date().toISOString();
      s.latencyMs = performance.now() - start;
    }
  }
  return s;
}
export function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
export function key(
  random: () => number,
  scenario: string,
  i: number,
  keys: number,
  phase: number,
) {
  if (scenario === "unique") return i + 1;
  const hot = Math.max(1, Math.floor(keys / 100));
  if (
    ["hot", "updates", "burst", "changing"].includes(scenario) &&
    random() < 0.9
  ) {
    const offset =
      scenario === "changing"
        ? Math.floor(phase * 4) * Math.max(1, Math.floor(keys / 4))
        : 0;
    return ((offset + Math.floor(random() * hot)) % keys) + 1;
  }
  return Math.floor(random() * keys) + 1;
}
export const percentile = (values: number[], p: number) =>
  values.length
    ? [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * p)]!
    : 0;
export async function metrics(url: string): Promise<Record<string, number>> {
  const r = await fetch(url + "/metrics", {
    signal: AbortSignal.timeout(2000),
  });
  if (!r.ok) throw Error("metrics HTTP " + r.status);
  const map: Record<string, number> = {};
  for (const line of (await r.text()).split("\n")) {
    if (line.startsWith("#")) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length === 2 && Number.isFinite(Number(parts[1])))
      map[parts[0]!] = Number(parts[1]);
  }
  return map;
}
export function delta(
  before: Record<string, number> | null,
  after: Record<string, number> | null,
  name: string,
) {
  if (!before || !after) return null;
  const n = (after[name] ?? 0) - (before[name] ?? 0);
  return n < 0 ? null : n;
}
export async function validate(db: Database, samples: Sample[]) {
  const out = {
    checked: 0,
    fresh: 0,
    stale: 0,
    indeterminate: 0,
    errors: 0,
    validationDatabaseReads: 0,
    staleRate: null as number | null,
  };
  for (const s of samples) {
    if (s.status !== 200 || s.error) continue;
    out.checked++;
    out.validationDatabaseReads++;
    try {
      const p = await db.product(s.id);
      if (!p) throw Error("missing");
      if (p.version === s.version) out.fresh++;
      else if (
        p.version > s.version &&
        Date.parse(p.updatedAt) <= Date.parse(s.started)
      )
        out.stale++;
      else out.indeterminate++;
    } catch {
      out.errors++;
    }
  }
  if (out.fresh + out.stale)
    out.staleRate = out.stale / (out.fresh + out.stale);
  return out;
}
