// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Plan Mongoose Model — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Defines the MongoDB persistence schema for validated, versioned Prewarm Plans.
// Represents the consumable orchestration plan passed to downstream cache management.
// ─────────────────────────────────────────────────────────────────────────────

import mongoose, { Schema, model, type Document, type Model } from "mongoose";
import {
  EVENT_TYPES,
  EXPECTED_LOADS,
  EVENT_PRIORITIES,
  type PrewarmPlan,
  type PrewarmTargetEndpoint,
  type EventType,
  type ExpectedLoad,
  type EventPriority,
  type PrewarmPlanExecutionStatus,
} from "@component4/shared";

export interface IPrewarmPlan {
  planId: string;
  eventId: string;
  occurrenceId?: string;
  eventName: string;
  eventType: EventType;
  eventStartTime: Date;
  configuredPrewarmWindowMinutes: number;
  triggerTime: Date;
  generatedAt: Date;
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
  dispatchedAt?: Date | null;
  responsePayload?: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface IPrewarmPlanDocument extends IPrewarmPlan, Document {
  toPrewarmPlan(): PrewarmPlan;
}

const targetEndpointSchema = new Schema<PrewarmTargetEndpoint>(
  {
    endpointId: { type: String, required: true },
    serviceName: { type: String, required: true },
    path: { type: String, required: true },
    httpMethod: { type: String, required: true },
    relevance: { type: String, enum: ["HIGH", "MEDIUM", "LOW"], required: true },
    retrievalScore: { type: Number, default: null },
    reason: { type: String, default: "" },
    evidence: { type: [String], default: [] },
    cacheKeyTemplate: { type: String, required: true },
    parameterResolutionStatus: {
      type: String,
      enum: ["RESOLVED", "REQUIRES_DOWNSTREAM_CONFIGURATION", "NOT_APPLICABLE"],
      required: true,
    },
    requiredParameters: { type: [String], default: [] },
    validationWarnings: { type: [String], default: [] },
  },
  { _id: false }
);

export const prewarmPlanSchema = new Schema<IPrewarmPlanDocument>(
  {
    planId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    eventId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    occurrenceId: {
      type: String,
      trim: true,
    },
    eventName: {
      type: String,
      required: true,
      trim: true,
    },
    eventType: {
      type: String,
      required: true,
      enum: EVENT_TYPES,
    },
    eventStartTime: {
      type: Date,
      required: true,
    },
    configuredPrewarmWindowMinutes: {
      type: Number,
      required: true,
      min: 0,
    },
    triggerTime: {
      type: Date,
      required: true,
      index: true,
    },
    generatedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    affectedServices: {
      type: [String],
      default: [],
    },
    targetEndpoints: {
      type: [targetEndpointSchema],
      default: [],
    },
    priority: {
      type: String,
      enum: EVENT_PRIORITIES,
      default: "MEDIUM",
    },
    expectedLoad: {
      type: String,
      enum: EXPECTED_LOADS,
      default: "MEDIUM",
    },
    expectedLoadSource: {
      type: String,
      enum: ["CALENDAR_IMPORT", "USER_CONFIGURED", "AUTOMATIC_ESTIMATE"],
      default: "AUTOMATIC_ESTIMATE",
    },
    featureVector: {
      type: Schema.Types.Mixed,
      default: null,
    },
    processingStatus: {
      type: String,
      enum: ["GENERATED", "VALIDATION_FAILED"],
      default: "GENERATED",
    },
    executionStatus: {
      type: String,
      enum: [
        "PENDING_TRIGGER",
        "DISPATCHED",
        "PENDING_DOWNSTREAM_INTEGRATION",
        "FAILED",
        "COMPLETED",
      ],
      default: "PENDING_DOWNSTREAM_INTEGRATION",
      index: true,
    },
    validationWarnings: {
      type: [String],
      default: [],
    },
    errorDetails: {
      type: String,
      default: null,
    },
    missingInterface: {
      type: String,
      default: null,
    },
    dispatchedAt: {
      type: Date,
      default: null,
    },
    responsePayload: {
      type: Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
    strict: true,
    collection: "prewarm_plans",
  }
);

prewarmPlanSchema.index({ eventId: 1, createdAt: -1 });

export function mapDocumentToPrewarmPlan(
  doc: Partial<IPrewarmPlan> & { _id?: unknown; __v?: unknown }
): PrewarmPlan {
  return {
    schemaVersion: "1.0.0",
    planId: doc.planId!,
    eventId: doc.eventId!,
    occurrenceId: doc.occurrenceId,
    eventName: doc.eventName!,
    eventType: doc.eventType!,
    eventStartTime:
      doc.eventStartTime instanceof Date
        ? doc.eventStartTime.toISOString()
        : String(doc.eventStartTime),
    configuredPrewarmWindowMinutes: doc.configuredPrewarmWindowMinutes!,
    triggerTime:
      doc.triggerTime instanceof Date
        ? doc.triggerTime.toISOString()
        : String(doc.triggerTime),
    generatedAt:
      doc.generatedAt instanceof Date
        ? doc.generatedAt.toISOString()
        : String(doc.generatedAt),
    affectedServices: doc.affectedServices || [],
    targetEndpoints: (doc.targetEndpoints || []).map((ep) => ({
      endpointId: ep.endpointId,
      serviceName: ep.serviceName,
      path: ep.path,
      httpMethod: ep.httpMethod,
      relevance: ep.relevance,
      retrievalScore: ep.retrievalScore ?? null,
      reason: ep.reason,
      evidence: ep.evidence || [],
      cacheKeyTemplate: ep.cacheKeyTemplate,
      parameterResolutionStatus: ep.parameterResolutionStatus,
      requiredParameters: ep.requiredParameters || [],
      validationWarnings: ep.validationWarnings || [],
    })),
    priority: doc.priority || "MEDIUM",
    expectedLoad: doc.expectedLoad || "MEDIUM",
    expectedLoadSource: doc.expectedLoadSource || "AUTOMATIC_ESTIMATE",
    featureVector: doc.featureVector,
    processingStatus: doc.processingStatus || "GENERATED",
    executionStatus: doc.executionStatus || "PENDING_DOWNSTREAM_INTEGRATION",
    validationWarnings: doc.validationWarnings || [],
    errorDetails: doc.errorDetails || null,
    missingInterface: doc.missingInterface || null,
    dispatchedAt:
      doc.dispatchedAt instanceof Date
        ? doc.dispatchedAt.toISOString()
        : doc.dispatchedAt ? String(doc.dispatchedAt) : null,
    responsePayload: doc.responsePayload,
    createdAt:
      doc.createdAt instanceof Date
        ? doc.createdAt.toISOString()
        : String(doc.createdAt),
    updatedAt:
      doc.updatedAt instanceof Date
        ? doc.updatedAt.toISOString()
        : String(doc.updatedAt),
  };
}

prewarmPlanSchema.methods.toPrewarmPlan = function (
  this: IPrewarmPlanDocument
): PrewarmPlan {
  return mapDocumentToPrewarmPlan(this);
};

export const PrewarmPlanModel: Model<IPrewarmPlanDocument> =
  (mongoose.models["PrewarmPlan"] as Model<IPrewarmPlanDocument>) ||
  model<IPrewarmPlanDocument>("PrewarmPlan", prewarmPlanSchema);
