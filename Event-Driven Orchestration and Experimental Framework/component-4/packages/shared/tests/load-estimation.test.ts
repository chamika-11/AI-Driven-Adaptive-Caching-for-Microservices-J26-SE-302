import { describe, it, expect } from "vitest";
import {
  classifyLoadMultiplier,
  computeLoadProfile,
  estimateLoadFromEventType,
  LoadEstimationInputSchema,
  CreateScheduledEventInputSchema,
  EVENT_TYPES,
  type LoadEstimationInput,
} from "../src/index.js";

const base: LoadEstimationInput = {
  expectedUsers: 15000,
  peakParticipationPercent: 70,
  peakArrivalWindowMinutes: 15,
  requestsPerUser: 10,
  baselineRequestsPerSecond: 20,
};

describe("load estimation model", () => {
  it("computes peak req/s and multiplier (worked example)", () => {
    const p = computeLoadProfile(base);
    expect(p.estimatedPeakRps).toBe(116.67);
    expect(p.loadMultiplier).toBe(5.83);
    expect(p.derivedLevel).toBe("HIGH");
    expect(p.method).toBe("TRAFFIC_MULTIPLIER");
  });

  it.each([
    [0, "LOW"],
    [1.49, "LOW"],
    [1.5, "MEDIUM"],
    [2.99, "MEDIUM"],
    [3, "HIGH"],
    [5.99, "HIGH"],
    [6, "VERY_HIGH"],
    [50, "VERY_HIGH"],
  ])("classifies multiplier %s as %s", (m, level) => {
    expect(classifyLoadMultiplier(m)).toBe(level);
  });

  it("classifies the exact boundary through computeLoadProfile", () => {
    // 1800 x 100% x 1 / 60 s = 30 req/s; baseline 5 -> exactly 6x
    const p = computeLoadProfile({ expectedUsers: 1800, peakParticipationPercent: 100, peakArrivalWindowMinutes: 1, requestsPerUser: 1, baselineRequestsPerSecond: 5 });
    expect(p.loadMultiplier).toBe(6);
    expect(p.derivedLevel).toBe("VERY_HIGH");
  });

  it("falls back to event-type defaults", () => {
    expect(estimateLoadFromEventType("FLASH_SALE")).toBe("VERY_HIGH");
    expect(estimateLoadFromEventType("RESULT_RELEASE")).toBe("HIGH");
    expect(estimateLoadFromEventType("PAYMENT_DEADLINE")).toBe("MEDIUM");
    expect(estimateLoadFromEventType("OTHER")).toBe("UNKNOWN");
    expect(estimateLoadFromEventType(undefined)).toBe("UNKNOWN");
    for (const t of EVENT_TYPES) expect(estimateLoadFromEventType(t)).toBeDefined();
  });
});

describe("LoadEstimationInputSchema", () => {
  it("accepts valid input and rejects out-of-range or extra fields", () => {
    expect(LoadEstimationInputSchema.safeParse(base).success).toBe(true);
    expect(LoadEstimationInputSchema.safeParse({ ...base, expectedUsers: 0 }).success).toBe(false);
    expect(LoadEstimationInputSchema.safeParse({ ...base, peakParticipationPercent: 101 }).success).toBe(false);
    expect(LoadEstimationInputSchema.safeParse({ ...base, peakArrivalWindowMinutes: 0 }).success).toBe(false);
    expect(LoadEstimationInputSchema.safeParse({ ...base, baselineRequestsPerSecond: 0 }).success).toBe(false);
    expect(LoadEstimationInputSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });

  it("is accepted by the create-event schema", () => {
    const r = CreateScheduledEventInputSchema.safeParse({
      eventName: "Results",
      eventType: "RESULT_RELEASE",
      startTime: "2026-11-01T08:00:00+05:30",
      endTime: "2026-11-01T18:00:00+05:30",
      prewarmWindowMinutes: 30,
      loadEstimation: base,
    });
    expect(r.success).toBe(true);
  });
});
