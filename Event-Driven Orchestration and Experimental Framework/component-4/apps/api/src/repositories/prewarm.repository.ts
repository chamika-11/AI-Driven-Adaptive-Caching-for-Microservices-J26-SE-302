// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Repository — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Encapsulates MongoDB persistence, atomic claims, duplicate prevention,
// stale lock recovery, and reporting queries for event prewarming readiness.
// ─────────────────────────────────────────────────────────────────────────────

import crypto from "node:crypto";
import type { Model, FilterQuery } from "mongoose";
import {
  calculatePrewarmTriggerTime,
  ListPrewarmReportsQuerySchema,
  type EventPrewarmReport,
  type PrewarmEndpointItem,
  type PrewarmProcessingStatus,
  type PrewarmReportListResponse,
  type ListPrewarmReportsQuery,
  type ScheduledEvent,
} from "@component4/shared";
import {
  ScheduledEventModel,
  PrewarmReportModel,
  mapDocumentToEventPrewarmReport,
  type IScheduledEventDocument,
  type IPrewarmReportDocument,
} from "../models/index.js";
import {
  RepositoryError,
  RepositoryDatabaseError,
} from "./errors.js";

export interface IPrewarmRepository {
  findDueEvents(referenceTime?: Date): Promise<IScheduledEventDocument[]>;
  claimEventForPrewarm(
    event: IScheduledEventDocument | ScheduledEvent,
    workerId: string,
    options?: {
      now?: Date;
      staleTimeoutMs?: number;
      maxRetries?: number;
      force?: boolean;
    }
  ): Promise<{ claimed: boolean; report: EventPrewarmReport | null; reason?: string }>;
  saveSuccessReport(
    eventId: string,
    data: {
      affectedServices: string[];
      affectedEndpoints: PrewarmEndpointItem[];
      eventContext: Record<string, unknown>;
      featureVector: Record<string, unknown> | null;
      retrievalStrategy?: string;
      evidence?: string[];
      limitations?: string[];
    }
  ): Promise<EventPrewarmReport>;
  saveFailureReport(eventId: string, errorMessage: string): Promise<EventPrewarmReport>;
  findByEventId(eventId: string): Promise<EventPrewarmReport | null>;
  listReports(query?: ListPrewarmReportsQuery): Promise<PrewarmReportListResponse>;
}

export class PrewarmRepository implements IPrewarmRepository {
  private readonly eventModel: Model<IScheduledEventDocument>;
  private readonly reportModel: Model<IPrewarmReportDocument>;

  constructor(
    eventModel: Model<IScheduledEventDocument> = ScheduledEventModel,
    reportModel: Model<IPrewarmReportDocument> = PrewarmReportModel
  ) {
    this.eventModel = eventModel;
    this.reportModel = reportModel;
  }

  /**
   * Discovers eligible scheduled events whose calculated triggerTime <= referenceTime (UTC).
   *
   * triggerTime = startTime - (prewarmWindowMinutes * 60,000)
   *
   * Query uses MongoDB $expr to evaluate the dynamic prewarm window against startTime.
   * Excludes CANCELLED and COMPLETED events.
   */
  public async findDueEvents(referenceTime: Date = new Date()): Promise<IScheduledEventDocument[]> {
    try {
      const docs = await this.eventModel
        .find({
          status: "SCHEDULED",
          $expr: {
            $lte: [
              {
                $subtract: [
                  "$startTime",
                  { $multiply: ["$prewarmWindowMinutes", 60000] },
                ],
              },
              referenceTime,
            ],
          },
        })
        .sort({ startTime: 1 })
        .exec();

      return docs;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new RepositoryDatabaseError(`Failed to query due prewarm events: ${msg}`);
    }
  }

  /**
   * Concurrency-safe atomic claim mechanism:
   *   1. Checks if a report already exists for eventId.
   *   2. If completed (READY or NO_RELEVANT_ENDPOINTS) and not forced, prevents duplicate execution.
   *   3. If PROCESSING, recovers stale claim if elapsed > staleTimeoutMs.
   *   4. If FAILED, allows controlled retry if retryCount < maxRetries.
   *   5. If missing, atomically creates the report with PROCESSING status.
   */
  public async claimEventForPrewarm(
    event: IScheduledEventDocument | ScheduledEvent,
    workerId: string,
    options: {
      now?: Date;
      staleTimeoutMs?: number;
      maxRetries?: number;
      force?: boolean;
    } = {}
  ): Promise<{ claimed: boolean; report: EventPrewarmReport | null; reason?: string }> {
    const now = options.now ?? new Date();
    const staleTimeoutMs = options.staleTimeoutMs ?? 120000; // 2 min default
    const maxRetries = options.maxRetries ?? 3;
    const force = options.force ?? false;

    const eventId = event.eventId;
    const startTime = event.startTime instanceof Date ? event.startTime : new Date(event.startTime);
    const endTime = event.endTime instanceof Date ? event.endTime : new Date(event.endTime);
    const triggerTime = calculatePrewarmTriggerTime(startTime, event.prewarmWindowMinutes);

    try {
      const existing = await this.reportModel.findOne({ eventId }).exec();

      if (existing) {
        // Case A: Already successfully analyzed
        if (
          !force &&
          (existing.processingStatus === "READY" ||
            existing.processingStatus === "NO_RELEVANT_ENDPOINTS")
        ) {
          return {
            claimed: false,
            report: mapDocumentToEventPrewarmReport(existing),
            reason: "ALREADY_COMPLETED",
          };
        }

        // Case B: Currently in-flight
        if (existing.processingStatus === "PROCESSING") {
          const claimAgeMs = existing.claimedAt
            ? now.getTime() - existing.claimedAt.getTime()
            : Infinity;

          if (claimAgeMs < staleTimeoutMs && !force) {
            return {
              claimed: false,
              report: mapDocumentToEventPrewarmReport(existing),
              reason: "IN_PROGRESS",
            };
          }

          // Stale claim recovery: reclaim document atomically
          const reclaimed = await this.reportModel
            .findOneAndUpdate(
              {
                eventId,
                processingStatus: "PROCESSING",
                claimedAt: existing.claimedAt,
              },
              {
                $set: {
                  claimedBy: workerId,
                  claimedAt: now,
                  triggeredAt: now,
                  triggerTime,
                  eventName: event.eventName,
                  eventType: event.eventType,
                  eventStartTime: startTime,
                  eventEndTime: endTime,
                  prewarmWindowMinutes: event.prewarmWindowMinutes,
                },
              },
              { new: true }
            )
            .exec();

          if (reclaimed) {
            return {
              claimed: true,
              report: mapDocumentToEventPrewarmReport(reclaimed),
              reason: "STALE_CLAIM_RECOVERED",
            };
          }

          // Race condition occurred; another worker reclaimed
          const fresh = await this.reportModel.findOne({ eventId }).exec();
          return {
            claimed: false,
            report: fresh ? mapDocumentToEventPrewarmReport(fresh) : null,
            reason: "LOST_RACE",
          };
        }

        // Case C: Failed previously - check retry budget or forced trigger
        if (existing.processingStatus === "FAILED" || force) {
          if (!force && existing.retryCount >= maxRetries) {
            return {
              claimed: false,
              report: mapDocumentToEventPrewarmReport(existing),
              reason: "MAX_RETRIES_EXCEEDED",
            };
          }

          const claimedRetry = await this.reportModel
            .findOneAndUpdate(
              { eventId },
              {
                $set: {
                  processingStatus: "PROCESSING",
                  readinessStatus: "PENDING_ANALYSIS",
                  claimedBy: workerId,
                  claimedAt: now,
                  triggeredAt: now,
                  triggerTime,
                  lastAttemptAt: now,
                  errorMessage: null,
                },
                $inc: { retryCount: force ? 0 : 1 },
              },
              { new: true }
            )
            .exec();

          if (claimedRetry) {
            return {
              claimed: true,
              report: mapDocumentToEventPrewarmReport(claimedRetry),
              reason: force ? "MANUAL_TRIGGER" : "RETRY_CLAIMED",
            };
          }
        }
      }

      // Case D: New prewarm claim (no prior report exists)
      const reportId = `rep_${crypto.randomUUID()}`;
      const newDoc = new this.reportModel({
        reportId,
        eventId,
        eventName: event.eventName,
        eventType: event.eventType,
        eventStartTime: startTime,
        eventEndTime: endTime,
        prewarmWindowMinutes: event.prewarmWindowMinutes,
        triggerTime,
        triggeredAt: now,
        processingStatus: "PROCESSING",
        readinessStatus: "PENDING_ANALYSIS",
        claimedBy: workerId,
        claimedAt: now,
        lastAttemptAt: now,
        retryCount: 0,
      });

      try {
        const saved = await newDoc.save();
        return {
          claimed: true,
          report: mapDocumentToEventPrewarmReport(saved),
          reason: "NEW_CLAIM",
        };
      } catch (err: unknown) {
        // Concurrency duplicate key handling (another worker inserted first)
        if (err && typeof err === "object" && (err as Record<string, unknown>).code === 11000) {
          const winner = await this.reportModel.findOne({ eventId }).exec();
          return {
            claimed: false,
            report: winner ? mapDocumentToEventPrewarmReport(winner) : null,
            reason: "LOST_RACE",
          };
        }
        throw err;
      }
    } catch (error: unknown) {
      if (error instanceof RepositoryError) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      throw new RepositoryDatabaseError(`Failed to claim event '${eventId}': ${msg}`);
    }
  }

  /**
   * Persists analysis and feature engineering results, setting readiness status.
   */
  public async saveSuccessReport(
    eventId: string,
    data: {
      affectedServices: string[];
      affectedEndpoints: PrewarmEndpointItem[];
      eventContext: Record<string, unknown>;
      featureVector: Record<string, unknown> | null;
      retrievalStrategy?: string;
      evidence?: string[];
      limitations?: string[];
    }
  ): Promise<EventPrewarmReport> {
    const hasEndpoints = data.affectedEndpoints && data.affectedEndpoints.length > 0;
    const processingStatus: PrewarmProcessingStatus = hasEndpoints
      ? "READY"
      : "NO_RELEVANT_ENDPOINTS";
    const readinessStatus = hasEndpoints
      ? "READY_FOR_DOWNSTREAM_CONSUMPTION"
      : "NO_RELEVANT_ENDPOINTS";

    try {
      const doc = await this.reportModel
        .findOneAndUpdate(
          { eventId },
          {
            $set: {
              processingStatus,
              readinessStatus,
              affectedServices: data.affectedServices || [],
              affectedEndpoints: data.affectedEndpoints || [],
              eventContext: data.eventContext || {},
              featureVector: data.featureVector || null,
              retrievalStrategy: data.retrievalStrategy || "transparent-keyword-weighted",
              evidence: data.evidence || [],
              limitations: data.limitations || [],
              errorMessage: null,
              claimedBy: null,
              claimedAt: null,
            },
          },
          { new: true }
        )
        .exec();

      if (!doc) {
        throw new RepositoryDatabaseError(`Prewarm report for event '${eventId}' was not found during save`);
      }

      return mapDocumentToEventPrewarmReport(doc);
    } catch (error: unknown) {
      if (error instanceof RepositoryError) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      throw new RepositoryDatabaseError(`Failed to save prewarm success report for '${eventId}': ${msg}`);
    }
  }

  /**
   * Records processing failure with error diagnostic message.
   */
  public async saveFailureReport(eventId: string, errorMessage: string): Promise<EventPrewarmReport> {
    try {
      const doc = await this.reportModel
        .findOneAndUpdate(
          { eventId },
          {
            $set: {
              processingStatus: "FAILED",
              readinessStatus: "ANALYSIS_FAILED",
              errorMessage,
              lastAttemptAt: new Date(),
              claimedBy: null,
              claimedAt: null,
            },
          },
          { new: true }
        )
        .exec();

      if (!doc) {
        throw new RepositoryDatabaseError(`Prewarm report for event '${eventId}' was not found during failure record`);
      }

      return mapDocumentToEventPrewarmReport(doc);
    } catch (error: unknown) {
      if (error instanceof RepositoryError) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      throw new RepositoryDatabaseError(`Failed to record failure for event '${eventId}': ${msg}`);
    }
  }

  /**
   * Retrieves single prewarm report by eventId.
   */
  public async findByEventId(eventId: string): Promise<EventPrewarmReport | null> {
    if (!eventId || typeof eventId !== "string" || eventId.trim() === "") {
      return null;
    }

    try {
      const doc = await this.reportModel.findOne({ eventId: eventId.trim() }).exec();
      return doc ? mapDocumentToEventPrewarmReport(doc) : null;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new RepositoryDatabaseError(`Failed to find prewarm report for '${eventId}': ${msg}`);
    }
  }

  /**
   * Lists readiness reports with pagination and status filtering.
   */
  public async listReports(query: ListPrewarmReportsQuery = {}): Promise<PrewarmReportListResponse> {
    const validated = ListPrewarmReportsQuerySchema.parse(query);
    const page = validated.page ?? 1;
    const limit = validated.limit ?? 20;

    const filter: FilterQuery<IPrewarmReportDocument> = {};
    if (validated.status) {
      filter.processingStatus = validated.status;
    }
    if (validated.eventId) {
      filter.eventId = validated.eventId;
    }

    const skip = (page - 1) * limit;

    try {
      const [docs, total] = await Promise.all([
        this.reportModel
          .find(filter)
          .sort({ triggerTime: -1, createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .exec(),
        this.reportModel.countDocuments(filter).exec(),
      ]);

      const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

      return {
        reports: docs.map(mapDocumentToEventPrewarmReport),
        pagination: {
          total,
          page,
          limit,
          totalPages,
        },
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new RepositoryDatabaseError(`Failed to list prewarm reports: ${msg}`);
    }
  }
}
