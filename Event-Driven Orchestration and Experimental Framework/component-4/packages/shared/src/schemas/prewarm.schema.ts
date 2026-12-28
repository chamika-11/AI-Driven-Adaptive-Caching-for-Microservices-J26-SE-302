// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Readiness Validation Schemas & Utilities — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Shared Zod schemas and timezone-aware calculations for prewarm trigger detection.
// ─────────────────────────────────────────────────────────────────────────────

import { z } from "zod";
import { EVENT_TYPES } from "../types/event.types.js";
import {
  PREWARM_PROCESSING_STATUSES,
  PREWARM_READINESS_STATUSES,
  type PrewarmProcessingStatus,
} from "../types/prewarm.types.js";

/**
 * Calculates the exact UTC instant when an event's prewarm window begins.
 * triggerTime = startTime - (prewarmWindowMinutes * 60,000 milliseconds)
 *
 * @param startTime ISO 8601 string or Date object
 * @param prewarmWindowMinutes Integer minutes (>= 0)
 * @returns Date object in UTC
 */
export function calculatePrewarmTriggerTime(
  startTime: string | Date,
  prewarmWindowMinutes: number
): Date {
  const start = startTime instanceof Date ? startTime : new Date(startTime);
  if (isNaN(start.getTime())) {
    throw new Error(`Invalid startTime provided to calculatePrewarmTriggerTime: ${startTime}`);
  }
  const windowMinutes = Math.max(0, Math.floor(prewarmWindowMinutes || 0));
  const triggerMs = start.getTime() - windowMinutes * 60 * 1000;
  return new Date(triggerMs);
}

/**
 * Determines whether the event's prewarm window has arrived or passed.
 * Returns true if triggerTime <= referenceTime (defaults to UTC now).
 */
export function isPrewarmDue(
  startTime: string | Date,
  prewarmWindowMinutes: number,
  referenceTime: Date = new Date()
): boolean {
  const trigger = calculatePrewarmTriggerTime(startTime, prewarmWindowMinutes);
  return referenceTime.getTime() >= trigger.getTime();
}

export const PrewarmProcessingStatusSchema = z.enum(
  PREWARM_PROCESSING_STATUSES as [string, ...string[]]
);

export const PrewarmReadinessStatusSchema = z.enum(
  PREWARM_READINESS_STATUSES as [string, ...string[]]
);

export const PrewarmEndpointItemSchema = z.object({
  endpointId: z.string().min(1),
  documentId: z.string().optional(),
  serviceName: z.string().min(1),
  path: z.string().min(1),
  httpMethod: z.string().min(1),
  relevance: z.enum(["HIGH", "MEDIUM", "LOW"]),
  reason: z.string(),
  evidence: z.array(z.string()).default([]),
  retrievalScore: z.number().nullable().optional(),
});

export const EventPrewarmReportSchema = z.object({
  reportId: z.string().min(1),
  eventId: z.string().min(1),
  eventName: z.string().min(1),
  eventType: z.enum(EVENT_TYPES as [string, ...string[]]),
  eventStartTime: z.string().datetime({ offset: true }),
  eventEndTime: z.string().datetime({ offset: true }),
  prewarmWindowMinutes: z.number().int().nonnegative(),
  triggerTime: z.string().datetime({ offset: true }),
  triggeredAt: z.string().datetime({ offset: true }).nullable().optional(),
  processingStatus: PrewarmProcessingStatusSchema,
  readinessStatus: PrewarmReadinessStatusSchema,
  affectedServices: z.array(z.string()).default([]),
  affectedEndpoints: z.array(PrewarmEndpointItemSchema).default([]),
  eventContext: z.record(z.unknown()).optional(),
  featureVector: z.record(z.unknown()).nullable().optional(),
  retrievalStrategy: z.string().optional(),
  evidence: z.array(z.string()).optional(),
  limitations: z.array(z.string()).optional(),
  errorMessage: z.string().nullable().optional(),
  retryCount: z.number().int().nonnegative().default(0),
  lastAttemptAt: z.string().datetime({ offset: true }).nullable().optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});

export const ListPrewarmReportsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  status: PrewarmProcessingStatusSchema.optional(),
  eventId: z.string().optional(),
});

export interface ListPrewarmReportsQuery {
  page?: number;
  limit?: number;
  status?: PrewarmProcessingStatus;
  eventId?: string;
}
