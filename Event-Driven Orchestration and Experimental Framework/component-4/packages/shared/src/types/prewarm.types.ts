// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Readiness Types — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Shared contracts for automated event prewarm detection and readiness reports.
// Note: Component 4 outputs indicate readiness for downstream consumption.
// It does NOT perform Redis warming, cache actuation, or eviction.
// ─────────────────────────────────────────────────────────────────────────────

import type { EventType, PaginationMeta } from "./event.types.js";

export type PrewarmProcessingStatus =
  | "IDLE"
  | "PROCESSING"
  | "READY"
  | "NO_RELEVANT_ENDPOINTS"
  | "FAILED";

export const PREWARM_PROCESSING_STATUSES: readonly PrewarmProcessingStatus[] = [
  "IDLE",
  "PROCESSING",
  "READY",
  "NO_RELEVANT_ENDPOINTS",
  "FAILED",
] as const;

export type PrewarmReadinessStatus =
  | "NOT_TRIGGERED"
  | "PENDING_ANALYSIS"
  | "READY_FOR_DOWNSTREAM_CONSUMPTION"
  | "NO_RELEVANT_ENDPOINTS"
  | "ANALYSIS_FAILED";

export const PREWARM_READINESS_STATUSES: readonly PrewarmReadinessStatus[] = [
  "NOT_TRIGGERED",
  "PENDING_ANALYSIS",
  "READY_FOR_DOWNSTREAM_CONSUMPTION",
  "NO_RELEVANT_ENDPOINTS",
  "ANALYSIS_FAILED",
] as const;

export interface PrewarmEndpointItem {
  endpointId: string;
  documentId?: string;
  serviceName: string;
  path: string;
  httpMethod: string;
  relevance: "HIGH" | "MEDIUM" | "LOW";
  reason: string;
  evidence: string[];
  retrievalScore?: number | null;
}

export interface EventPrewarmReport {
  reportId: string;
  eventId: string;
  eventName: string;
  eventType: EventType;
  eventStartTime: string;
  eventEndTime: string;
  prewarmWindowMinutes: number;
  triggerTime: string;
  triggeredAt?: string | null;
  processingStatus: PrewarmProcessingStatus;
  readinessStatus: PrewarmReadinessStatus;
  affectedServices: string[];
  affectedEndpoints: PrewarmEndpointItem[];
  eventContext?: Record<string, unknown>;
  featureVector?: Record<string, unknown> | null;
  retrievalStrategy?: string;
  evidence?: string[];
  limitations?: string[];
  errorMessage?: string | null;
  retryCount: number;
  lastAttemptAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PrewarmReportListResponse {
  reports: EventPrewarmReport[];
  pagination: PaginationMeta;
}

export interface PrewarmStatusResponse {
  eventId: string;
  eventName: string;
  isDue: boolean;
  triggerTime: string;
  prewarmWindowMinutes: number;
  processingStatus: PrewarmProcessingStatus;
  readinessStatus: PrewarmReadinessStatus;
  report: EventPrewarmReport | null;
}
