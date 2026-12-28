// ─────────────────────────────────────────────────────────────────────────────
// Expected Load Model — Component 4
//
// Defines how an event's expected traffic load level is DERIVED (not guessed):
//
//   estimatedPeakRps = expectedUsers × (peakParticipationPercent / 100)
//                      × requestsPerUser ÷ (peakArrivalWindowMinutes × 60)
//   loadMultiplier   = estimatedPeakRps ÷ baselineRequestsPerSecond
//
// The multiplier is mapped to LOW / MEDIUM / HIGH / VERY_HIGH using the fixed
// thresholds below. Thresholds are design assumptions (model version 1.0) and
// should be calibrated against experiment data from the testbed.
//
// Pure functions only: no Express, React, or MongoDB dependencies.
// ─────────────────────────────────────────────────────────────────────────────

import type { EventType, ExpectedLoad } from "../types/event.types.js";

export const LOAD_MODEL_VERSION = "1.0" as const;

/** Lower bounds (inclusive) of each level, as a multiple of baseline traffic. */
export const LOAD_MULTIPLIER_THRESHOLDS = {
  MEDIUM: 1.5,
  HIGH: 3,
  VERY_HIGH: 6,
} as const;

export const DEFAULT_BASELINE_RPS = 20 as const;
export const DEFAULT_REQUESTS_PER_USER = 8 as const;

/** Fallback level when traffic numbers are unknown, by event type. */
export const EVENT_TYPE_DEFAULT_LOAD: Readonly<Record<EventType, ExpectedLoad>> = {
  RESULT_RELEASE: "HIGH",
  REGISTRATION: "HIGH",
  TICKET_RELEASE: "HIGH",
  FLASH_SALE: "VERY_HIGH",
  PROMOTIONAL_CAMPAIGN: "MEDIUM",
  PAYMENT_DEADLINE: "MEDIUM",
  OTHER: "UNKNOWN",
};

export interface LoadEstimationInput {
  /** Number of users expected to be eligible/interested in the event. */
  expectedUsers: number;
  /** Percentage (1-100) of those users active within the peak window. */
  peakParticipationPercent: number;
  /** Length in minutes of the peak arrival window. */
  peakArrivalWindowMinutes: number;
  /** Average API requests issued per participating user. */
  requestsPerUser: number;
  /** Normal (non-event) traffic in requests per second. */
  baselineRequestsPerSecond: number;
}

export interface LoadProfile extends LoadEstimationInput {
  estimatedPeakRps: number;
  loadMultiplier: number;
  derivedLevel: ExpectedLoad;
  method: "TRAFFIC_MULTIPLIER";
  modelVersion: string;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Maps a load multiplier (peak ÷ baseline) to a load level. */
export function classifyLoadMultiplier(multiplier: number): ExpectedLoad {
  if (!Number.isFinite(multiplier) || multiplier < 0) return "UNKNOWN";
  if (multiplier >= LOAD_MULTIPLIER_THRESHOLDS.VERY_HIGH) return "VERY_HIGH";
  if (multiplier >= LOAD_MULTIPLIER_THRESHOLDS.HIGH) return "HIGH";
  if (multiplier >= LOAD_MULTIPLIER_THRESHOLDS.MEDIUM) return "MEDIUM";
  return "LOW";
}

/** Computes peak req/s, multiplier and derived level from traffic inputs. */
export function computeLoadProfile(input: LoadEstimationInput): LoadProfile {
  const peakRps =
    (input.expectedUsers * (input.peakParticipationPercent / 100) * input.requestsPerUser) /
    (input.peakArrivalWindowMinutes * 60);
  const multiplier = peakRps / input.baselineRequestsPerSecond;
  return {
    ...input,
    estimatedPeakRps: round2(peakRps),
    loadMultiplier: round2(multiplier),
    // Classify the unrounded value so boundaries are exact.
    derivedLevel: classifyLoadMultiplier(multiplier),
    method: "TRAFFIC_MULTIPLIER",
    modelVersion: LOAD_MODEL_VERSION,
  };
}

/** Heuristic fallback used when no traffic inputs are provided. */
export function estimateLoadFromEventType(eventType: EventType | undefined): ExpectedLoad {
  return eventType ? EVENT_TYPE_DEFAULT_LOAD[eventType] ?? "UNKNOWN" : "UNKNOWN";
}
