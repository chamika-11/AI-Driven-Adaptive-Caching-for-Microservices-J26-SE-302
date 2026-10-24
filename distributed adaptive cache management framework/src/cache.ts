import type { Config } from "./config.js";
import {
  iso,
  type Entry,
  type Fill,
  type Policy,
  type Decision,
  type Lookup,
} from "./contracts.js";
import { LRU, Mutex } from "./primitives.js";
import { Metrics } from "./metrics.js";
import type { SharedCache } from "./storage.js";
export class Cache {
  readonly local: LRU<Entry>;
  readonly policies: LRU<Policy>;
  private mu = new Mutex();
  constructor(
    readonly c: Config,
    readonly shared: SharedCache,
    readonly metrics: Metrics,
  ) {
    this.local = new LRU(c.localCapacity);
    this.policies = new LRU(c.policyCapacity);
  }
  private policy(key: string): Policy {
    const p = this.policies.get(key);
    if (p && Date.parse(p.expiresAt) > Date.now()) return p;
    this.policies.remove(key);
    return {
      ttlSeconds: this.c.bounds.defaultTTLSeconds,
      updatedAt: "0001-01-01T00:00:00Z",
      expiresAt: "0001-01-01T00:00:00Z",
    };
  }
  snapshot(keys: string[]): Promise<Record<string, Policy>> {
    // Return the currently valid TTL policy for each key in an analysis batch.
    return this.mu.run(() =>
      Object.fromEntries(keys.map((k) => [k, this.policy(k)])),
    );
  }
  private expiry(fetched: string, ttl: number) {
    return iso(
      Date.parse(fetched) +
        Math.min(ttl, this.c.bounds.maxFreshnessSeconds) * 1000,
    );
  }
  private put(key: string, e: Entry) {
    if (this.local.put(key, e)) this.metrics.inc("local_eviction");
    this.metrics.gauge("local_entries", this.local.items.size);
  }
  lookup(key: string, signal?: AbortSignal): Promise<Lookup> {
    // Check local memory first, then Redis, and promote Redis hits locally.
    return this.mu.run(async () => {
      const local = this.local.get(key);
      if (local && Date.parse(local.expiresAt) > Date.now())
        return { hit: true, tier: "local", ...local };
      this.local.remove(key);
      const v = await this.shared.get(key);
      signal?.throwIfAborted();
      if (
        !v ||
        Date.parse(v.entry.expiresAt) <= Date.now() ||
        Date.parse(
          this.expiry(v.entry.fetchedAt, this.c.bounds.maxFreshnessSeconds),
        ) <= Date.now()
      )
        return { hit: false, tier: "miss" };
      this.put(key, v.entry);
      return { hit: true, tier: "redis", ...v.entry };
    }, signal);
  }
  fill(f: Fill, signal?: AbortSignal): Promise<void> {
    // Create an expiry envelope and store the fetched product in both tiers.
    return this.mu.run(async () => {
      const e: Entry = {
        value: f.value,
        sourceVersion: f.sourceVersion,
        fetchedAt: f.fetchedAt,
        expiresAt: this.expiry(f.fetchedAt, this.policy(f.cacheKey).ttlSeconds),
      };
      if (Date.parse(e.expiresAt) <= Date.now())
        throw Error("fill already expired");
      const old = this.local.get(f.cacheKey);
      if (old && old.sourceVersion > e.sourceVersion)
        throw Error("older source version");
      await this.shared.put(f.cacheKey, e);
      signal?.throwIfAborted();
      this.put(f.cacheKey, e);
    }, signal);
  }
  apply(d: Decision, signal?: AbortSignal): Promise<void> {
    // Apply a validated workflow TTL without changing the original fetch time.
    return this.mu.run(async () => {
      if (
        d.ttlSeconds < this.c.bounds.minTTLSeconds ||
        d.ttlSeconds > this.c.bounds.maxTTLSeconds ||
        !Number.isSafeInteger(d.ttlSeconds)
      )
        throw Error("TTL outside bounds");
      const v = await this.shared.get(d.cacheKey);
      if (v)
        await this.shared.compareExpiry(
          d.cacheKey,
          v.raw,
          this.expiry(v.entry.fetchedAt, d.ttlSeconds),
        );
      signal?.throwIfAborted();
      const now = Date.now();
      this.policies.put(d.cacheKey, {
        ttlSeconds: d.ttlSeconds,
        updatedAt: iso(now),
        expiresAt: iso(now + this.c.policyMs),
      });
      const local = this.local.get(d.cacheKey);
      if (local) {
        const e = {
          ...local,
          expiresAt: this.expiry(local.fetchedAt, d.ttlSeconds),
        };
        if (Date.parse(e.expiresAt) <= now) this.local.remove(d.cacheKey);
        else this.put(d.cacheKey, e);
      }
      this.metrics.inc("policy_update");
      this.metrics.gauge("policy_last_update_timestamp", now / 1000);
    }, signal);
  }
  invalidate(key: string, signal?: AbortSignal): Promise<void> {
    // Remove one key from local memory and the shared Redis cache.
    return this.mu.run(async () => {
      this.local.remove(key);
      await this.shared.delete(key);
    }, signal);
  }
  maintain(): Promise<void> {
    // Periodically remove expired local entries and expired policy records.
    return this.mu.run(() => {
      const now = Date.now();
      for (const [k, e] of this.local.items)
        if (Date.parse(e.expiresAt) <= now) {
          this.local.remove(k);
          this.metrics.inc("local_expiration");
        }
      for (const [k, p] of this.policies.items)
        if (Date.parse(p.expiresAt) <= now) this.policies.remove(k);
      this.metrics.gauge("local_entries", this.local.items.size);
      this.metrics.gauge("policy_entries", this.policies.items.size);
      this.metrics.gauge(
        "oldest_policy_age_seconds",
        Math.max(
          0,
          ...[...this.policies.items.values()].map(
            (p) => (now - Date.parse(p.updatedAt)) / 1000,
          ),
        ),
      );
    });
  }
}
