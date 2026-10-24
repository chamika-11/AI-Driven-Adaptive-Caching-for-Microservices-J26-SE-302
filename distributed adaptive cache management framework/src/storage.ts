import { Pool } from "pg";
import { Redis as Client } from "ioredis";
import {
  entrySchema,
  productSchema,
  type Entry,
  type Product,
} from "./contracts.js";
import type { Config } from "./config.js";
export interface Database {
  product(id: number): Promise<Product | null>;
  ping(): Promise<void>;
  close(): Promise<void>;
}
export class Postgres implements Database {
  readonly pool: Pool;
  constructor(c: Config) {
    this.pool = new Pool({
      connectionString: c.databaseURL,
      max: 16,
      connectionTimeoutMillis: c.dbMs,
      query_timeout: c.dbMs + 100,
      statement_timeout: c.dbMs,
    });
    this.pool.on("error", (e) =>
      console.error("postgres idle client", e.message),
    );
  }
  async product(id: number): Promise<Product | null> {
    // Read one authoritative product row from PostgreSQL.
    const r = await this.pool.query(
      "SELECT id,name,payload,version,updated_at FROM products WHERE id=$1",
      [id],
    );
    if (!r.rows.length) return null;
    const v = r.rows[0];
    return productSchema.parse({
      id: Number(v.id),
      name: v.name,
      payload: v.payload,
      version: Number(v.version),
      updatedAt: v.updated_at.toISOString(),
    });
  }
  async ping() {
    // Confirm that PostgreSQL is reachable before serving traffic.
    await this.pool.query("SELECT 1");
  }
  async close() {
    await this.pool.end();
  }
}
export interface SharedCache {
  get(key: string): Promise<{ entry: Entry; raw: string } | null>;
  put(key: string, entry: Entry): Promise<void>;
  compareExpiry(key: string, raw: string, expiry: string): Promise<void>;
  delete(key: string): Promise<void>;
  ping(): Promise<void>;
  close(): Promise<void>;
}
const putLua = `local old=redis.call('GET',KEYS[1])
if old then local a=cjson.decode(old);local b=cjson.decode(ARGV[1]);if a.sourceVersion>b.sourceVersion then return 0 end end
local now=redis.call('TIME');local ms=now[1]*1000+math.floor(now[2]/1000)
if tonumber(ARGV[2])<=ms then return 0 end
redis.call('SET',KEYS[1],ARGV[1],'PXAT',ARGV[2]);return 1`;
const expiryLua = `if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
local now=redis.call('TIME');local ms=now[1]*1000+math.floor(now[2]/1000)
if tonumber(ARGV[3])<=ms then redis.call('DEL',KEYS[1]);return 1 end
redis.call('SET',KEYS[1],ARGV[2],'PXAT',ARGV[3]);return 1`;
export class RedisStore implements SharedCache {
  readonly client: Client;
  constructor(c: Config) {
    const url = c.redisAddr.includes("://")
      ? c.redisAddr
      : "redis://" + c.redisAddr;
    this.client = new Client(url, {
      commandTimeout: c.cacheMs,
      connectTimeout: 1000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => 500,
    });
    this.client.on("error", () => {});
  }
  async ready() {
    if (this.client.status === "ready") return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(Error("Redis startup timeout"));
      }, 3000);
      const done = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.client.off("ready", done);
      };
      this.client.once("ready", done);
    });
  }
  async get(key: string) {
    // Read and validate one cached envelope from Redis.
    const raw = await this.client.get("entry:" + key);
    return raw === null
      ? null
      : { raw, entry: entrySchema.parse(JSON.parse(raw)) };
  }
  async put(key: string, e: Entry) {
    // Store an envelope with Redis expiry while protecting source versions.
    if (
      (await this.client.eval(
        putLua,
        1,
        "entry:" + key,
        JSON.stringify(e),
        Date.parse(e.expiresAt),
      )) !== 1
    )
      throw Error("stale fill rejected");
  }
  async compareExpiry(key: string, raw: string, expiry: string) {
    // Change expiry only if Redis still contains the expected envelope.
    const e = entrySchema.parse(JSON.parse(raw));
    e.expiresAt = expiry;
    await this.client.eval(
      expiryLua,
      1,
      "entry:" + key,
      raw,
      JSON.stringify(e),
      Date.parse(expiry),
    );
  }
  async delete(key: string) {
    await this.client.del("entry:" + key);
  }
  async ping() {
    await this.client.ping();
  }
  async close() {
    this.client.disconnect();
  }
}
