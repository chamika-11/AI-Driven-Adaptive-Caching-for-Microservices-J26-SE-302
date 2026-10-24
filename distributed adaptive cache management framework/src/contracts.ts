import { z } from "zod";

export const ENDPOINT = "GET:/products/:id";
const integer = z.number().int().safe();
const time = z.string().datetime({ offset: true });
const nonnegative = z.number().finite().nonnegative();
export const productSchema = z
  .object({
    id: integer.positive(),
    name: z.string(),
    payload: z.string(),
    version: integer.positive(),
    updatedAt: time,
  })
  .strict();
export const entrySchema = z
  .object({
    value: z.unknown(),
    sourceVersion: integer.nonnegative(),
    fetchedAt: time,
    expiresAt: time,
  })
  .strict()
  .refine((v) => Object.hasOwn(v, "value"), "value required");
export const lookupSchema = z
  .object({
    cacheKey: z
      .string()
      .min(1)
      .refine((v) => Buffer.byteLength(v) <= 256 && !/[\r\n\x00]/.test(v)),
    endpoint: z.string(),
  })
  .strict();
export const fillSchema = lookupSchema
  .extend({
    value: z.unknown(),
    sourceVersion: integer.nonnegative(),
    fetchedAt: time,
    dbFetchSeconds: nonnegative,
  })
  .strict()
  .refine(
    (v) =>
      Object.hasOwn(v, "value") && Date.parse(v.fetchedAt) <= Date.now() + 1000,
    "invalid fill",
  );
export const policySchema = z
  .object({
    ttlSeconds: integer.positive(),
    updatedAt: z.string(),
    expiresAt: z.string(),
  })
  .strict();
export const boundsSchema = z
  .object({
    minTTLSeconds: integer.positive(),
    maxTTLSeconds: integer.positive(),
    defaultTTLSeconds: integer.positive(),
    maxFreshnessSeconds: integer.positive(),
  })
  .strict()
  .refine(
    (b) =>
      b.minTTLSeconds <= b.defaultTTLSeconds &&
      b.defaultTTLSeconds <= b.maxTTLSeconds &&
      b.maxTTLSeconds <= b.maxFreshnessSeconds,
  );
const keySchema = z
  .object({
    accesses: integer.nonnegative(),
    hits: integer.nonnegative(),
    misses: integer.nonnegative(),
    lookupSeconds: nonnegative,
    localHits: integer.nonnegative(),
    redisHits: integer.nonnegative(),
  })
  .strict();
export const aggregateSchema = z
  .object({
    start: time,
    end: time,
    totalRequests: integer.nonnegative(),
    hits: integer.nonnegative(),
    misses: integer.nonnegative(),
    requestsPerSecond: nonnegative,
    keys: z.record(z.string(), keySchema),
  })
  .strict()
  .refine((a) => Date.parse(a.end) > Date.parse(a.start));
const observationSchema = z
  .object({
    sourceVersion: integer.nonnegative(),
    fetchedAt: time,
    dbFetchSeconds: nonnegative,
    payloadBytes: integer.nonnegative(),
    outcome: z.string(),
    observedUpdateIntervalSeconds: nonnegative.nullable(),
  })
  .strict();
export const analysisSchema = z
  .object({
    schemaVersion: z.literal(1),
    jobId: z.string().min(1),
    sequence: integer.positive(),
    endpoint: z.string().min(1),
    history: z.array(aggregateSchema),
    current: aggregateSchema,
    currentPolicies: z.record(z.string(), policySchema),
    observations: z.record(z.string(), observationSchema),
    resources: z
      .object({
        localEntries: integer.nonnegative(),
        localCapacity: integer.positive(),
        queueDepth: integer.nonnegative(),
        heapBytes: nonnegative,
        redisMemoryBytes: nonnegative.nullable(),
        cpuUtilization: nonnegative.nullable(),
      })
      .strict(),
    bounds: boundsSchema,
  })
  .strict()
  .refine((a) => Object.keys(a.current.keys).length > 0);
export const responseSchema = z
  .object({
    schemaVersion: z.literal(1),
    jobId: z.string(),
    decisions: z
      .array(
        z
          .object({ cacheKey: z.string(), ttlSeconds: integer.positive() })
          .strict(),
      )
      .min(1),
  })
  .strict();
export const lookupResponseSchema = z
  .object({
    hit: z.boolean(),
    tier: z.enum(["local", "redis", "miss"]),
    value: z.unknown().optional(),
    sourceVersion: integer.nonnegative().optional(),
    fetchedAt: time.optional(),
    expiresAt: time.optional(),
  })
  .strict()
  .refine(
    (v) =>
      !v.hit ||
      (Object.hasOwn(v, "value") &&
        v.sourceVersion !== undefined &&
        v.fetchedAt !== undefined &&
        v.expiresAt !== undefined),
  );
export type Product = z.infer<typeof productSchema>;
export type Entry = z.infer<typeof entrySchema>;
export type Fill = z.infer<typeof fillSchema>;
export type Policy = z.infer<typeof policySchema>;
export type Bounds = z.infer<typeof boundsSchema>;
export type Aggregate = z.infer<typeof aggregateSchema>;
export type Observation = z.infer<typeof observationSchema>;
export type Analysis = z.infer<typeof analysisSchema>;
export type Response = z.infer<typeof responseSchema>;
export type Decision = Response["decisions"][number];
export type Lookup = z.infer<typeof lookupResponseSchema>;
export const iso = (ms = Date.now()): string => new Date(ms).toISOString();
