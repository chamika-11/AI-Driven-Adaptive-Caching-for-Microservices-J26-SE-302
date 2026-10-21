// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Readiness Report Mongoose Model — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Defines the MongoDB persistence schema for automated prewarm readiness reports.
// Records readiness state for downstream consumption by Component 3.
// ─────────────────────────────────────────────────────────────────────────────

import mongoose, { Schema, model, type Document, type Model } from "mongoose";
import {
  PREWARM_PROCESSING_STATUSES,
  PREWARM_READINESS_STATUSES,
  EVENT_TYPES,
  type PrewarmProcessingStatus,
  type PrewarmReadinessStatus,
  type EventType,
  type EventPrewarmReport,
  type PrewarmEndpointItem,
} from "@component4/shared";

export interface IPrewarmReport {
  reportId: string;
  eventId: string;
  eventName: string;
  eventType: EventType;
  eventStartTime: Date;
  eventEndTime: Date;
  prewarmWindowMinutes: number;
  triggerTime: Date;
  triggeredAt?: Date | null;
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
  lastAttemptAt?: Date | null;
  claimedBy?: string | null;
  claimedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IPrewarmReportDocument extends IPrewarmReport, Document {
  toEventPrewarmReport(): EventPrewarmReport;
}

const prewarmEndpointItemSchema = new Schema<PrewarmEndpointItem>(
  {
    endpointId: { type: String, required: true },
    documentId: { type: String },
    serviceName: { type: String, required: true },
    path: { type: String, required: true },
    httpMethod: { type: String, required: true },
    relevance: { type: String, enum: ["HIGH", "MEDIUM", "LOW"], required: true },
    reason: { type: String, default: "" },
    evidence: { type: [String], default: [] },
    retrievalScore: { type: Number, default: null },
  },
  { _id: false }
);

export const prewarmReportSchema = new Schema<IPrewarmReportDocument>(
  {
    reportId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    eventId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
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
    eventEndTime: {
      type: Date,
      required: true,
    },
    prewarmWindowMinutes: {
      type: Number,
      required: true,
      min: 0,
    },
    triggerTime: {
      type: Date,
      required: true,
      index: true,
    },
    triggeredAt: {
      type: Date,
      default: null,
    },
    processingStatus: {
      type: String,
      required: true,
      enum: PREWARM_PROCESSING_STATUSES,
      default: "IDLE",
      index: true,
    },
    readinessStatus: {
      type: String,
      required: true,
      enum: PREWARM_READINESS_STATUSES,
      default: "NOT_TRIGGERED",
    },
    affectedServices: {
      type: [String],
      default: [],
    },
    affectedEndpoints: {
      type: [prewarmEndpointItemSchema],
      default: [],
    },
    eventContext: {
      type: Schema.Types.Mixed,
      default: {},
    },
    featureVector: {
      type: Schema.Types.Mixed,
      default: null,
    },
    retrievalStrategy: {
      type: String,
      default: "transparent-keyword-weighted",
    },
    evidence: {
      type: [String],
      default: [],
    },
    limitations: {
      type: [String],
      default: [],
    },
    errorMessage: {
      type: String,
      default: null,
    },
    retryCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    claimedBy: {
      type: String,
      default: null,
    },
    claimedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    strict: true,
    collection: "prewarm_readiness_reports",
  }
);

// Compound index for querying due/stale events
prewarmReportSchema.index({ processingStatus: 1, triggerTime: 1 });
prewarmReportSchema.index({ processingStatus: 1, claimedAt: 1 });

export function mapDocumentToEventPrewarmReport(
  doc: Partial<IPrewarmReport> & { _id?: unknown; __v?: unknown }
): EventPrewarmReport {
  return {
    reportId: doc.reportId!,
    eventId: doc.eventId!,
    eventName: doc.eventName!,
    eventType: doc.eventType!,
    eventStartTime:
      doc.eventStartTime instanceof Date
        ? doc.eventStartTime.toISOString()
        : String(doc.eventStartTime),
    eventEndTime:
      doc.eventEndTime instanceof Date
        ? doc.eventEndTime.toISOString()
        : String(doc.eventEndTime),
    prewarmWindowMinutes: doc.prewarmWindowMinutes!,
    triggerTime:
      doc.triggerTime instanceof Date
        ? doc.triggerTime.toISOString()
        : String(doc.triggerTime),
    triggeredAt:
      doc.triggeredAt instanceof Date
        ? doc.triggeredAt.toISOString()
        : doc.triggeredAt ? String(doc.triggeredAt) : null,
    processingStatus: doc.processingStatus!,
    readinessStatus: doc.readinessStatus!,
    affectedServices: doc.affectedServices || [],
    affectedEndpoints: (doc.affectedEndpoints || []).map((ep) => ({
      endpointId: ep.endpointId,
      documentId: ep.documentId,
      serviceName: ep.serviceName,
      path: ep.path,
      httpMethod: ep.httpMethod,
      relevance: ep.relevance,
      reason: ep.reason,
      evidence: ep.evidence || [],
      retrievalScore: ep.retrievalScore ?? null,
    })),
    eventContext: doc.eventContext,
    featureVector: doc.featureVector,
    retrievalStrategy: doc.retrievalStrategy,
    evidence: doc.evidence || [],
    limitations: doc.limitations || [],
    errorMessage: doc.errorMessage || null,
    retryCount: doc.retryCount || 0,
    lastAttemptAt:
      doc.lastAttemptAt instanceof Date
        ? doc.lastAttemptAt.toISOString()
        : doc.lastAttemptAt ? String(doc.lastAttemptAt) : null,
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

prewarmReportSchema.methods.toEventPrewarmReport = function (
  this: IPrewarmReportDocument
): EventPrewarmReport {
  return mapDocumentToEventPrewarmReport(this);
};

export const PrewarmReportModel: Model<IPrewarmReportDocument> =
  (mongoose.models["PrewarmReadinessReport"] as Model<IPrewarmReportDocument>) ||
  model<IPrewarmReportDocument>("PrewarmReadinessReport", prewarmReportSchema);
