// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Plan Types — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Shared contracts for validated, versioned Cache-Prewarming Plans.
// Represents the consumable orchestration plan passed to downstream cache management.
// ─────────────────────────────────────────────────────────────────────────────

import type { EventPriority, EventType, ExpectedLoad } from "./event.types.js";

export type CacheParameterResolutionStatus =
  | "RESOLVED"
  | "REQUIRES_DOWNSTREAM_CONFIGURATION"
  | "NOT_APPLICABLE";

export type PrewarmPlanExecutionStatus =
  | "PENDING_TRIGGER"
  | "DISPATCHED"
  | "PENDING_DOWNSTREAM_INTEGRATION"
  | "FAILED"
  | "COMPLETED";

export interface PrewarmTargetEndpoint {
  endpointId: string;
  serviceName: string;
  path: string;
  httpMethod: string;
  relevance: "HIGH" | "MEDIUM" | "LOW";
  retrievalScore?: number | null;
  reason: string;
  evidence: string[];
  cacheKeyTemplate: string;
  parameterResolutionStatus: CacheParameterResolutionStatus;
  requiredParameters?: string[];
  validationWarnings?: string[];
}

export interface PrewarmPlan {
  schemaVersion: "1.0.0";
  planId: string;
  eventId: string;
  occurrenceId?: string;
  eventName: string;
  eventType: EventType;
  eventStartTime: string;
  configuredPrewarmWindowMinutes: number;
  triggerTime: string;
  generatedAt: string;
  affectedServices: string[];
  targetEndpoints: PrewarmTargetEndpoint[];
  priority: EventPriority;
  expectedLoad: ExpectedLoad;
  expectedLoadSource: "CALENDAR_IMPORT" | "USER_CONFIGURED" | "AUTOMATIC_ESTIMATE";
  featureVector?: Record<string, unknown> | null;
  processingStatus: "GENERATED" | "VALIDATION_FAILED";
  executionStatus: PrewarmPlanExecutionStatus;
  validationWarnings: string[];
  errorDetails?: string | null;
  missingInterface?: string | null;
  dispatchedAt?: string | null;
  responsePayload?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface PrewarmPlanListResponse {
  plans: PrewarmPlan[];
  total: number;
}
