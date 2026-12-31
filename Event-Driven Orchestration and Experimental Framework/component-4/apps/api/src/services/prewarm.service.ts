// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Orchestration Service — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Orchestrates the automated prewarm workflow:
//   1. Claims due event atomically with duplicate prevention.
//   2. Calls internal Ingestion Service for Part 4.4 RAG Event Intelligence.
//   3. Calls Part 4.5 Feature Engineering to generate validated EventFeatureVector.
//   4. Persists and returns consumable EventPrewarmReport.
// Note: DOES NOT interact with Component 3 or preload Redis cache.
// ─────────────────────────────────────────────────────────────────────────────

import {
  calculatePrewarmTriggerTime,
  isPrewarmDue,
  type EventPrewarmReport,
  type PrewarmStatusResponse,
  type PrewarmReportListResponse,
  type ListPrewarmReportsQuery,
  type ScheduledEvent,
  type PrewarmEndpointItem,
  type PrewarmPlan,
  type PrewarmTargetEndpoint,
  type CacheParameterResolutionStatus,
} from "@component4/shared";
import mongoose from "mongoose";
import {
  PrewarmRepository,
  type IPrewarmRepository,
  EventRepository,
  type IEventRepository,
} from "../repositories/index.js";
import { PrewarmPlanModel } from "../models/prewarm-plan.model.js";
import {
  CacheManagementAdapter,
  type ICacheManagementAdapter,
} from "../adapters/cache-management.adapter.js";
import { NotFoundError } from "../errors/index.js";

export interface IPrewarmService {
  processEvent(
    event: ScheduledEvent,
    options?: { workerId?: string; force?: boolean }
  ): Promise<{ processed: boolean; report: EventPrewarmReport; plan?: PrewarmPlan; reason?: string }>;
  getReportByEventId(eventId: string): Promise<EventPrewarmReport>;
  getPrewarmStatus(eventId: string): Promise<PrewarmStatusResponse>;
  listReports(query?: ListPrewarmReportsQuery): Promise<PrewarmReportListResponse>;
  triggerManualPrewarm(eventId: string): Promise<EventPrewarmReport>;
  getPlanByEventId(eventId: string): Promise<PrewarmPlan | null>;
  getPlanById(planId: string): Promise<PrewarmPlan | null>;
}

export interface IngestionClientOptions {
  ingestionBaseUrl?: string;
  fetchFn?: typeof fetch;
  staleTimeoutMs?: number;
  maxRetries?: number;
  cacheManagementAdapter?: ICacheManagementAdapter;
}

export class PrewarmService implements IPrewarmService {
  private readonly prewarmRepository: IPrewarmRepository;
  private readonly eventRepository: IEventRepository;
  private readonly cacheManagementAdapter: ICacheManagementAdapter;
  private readonly ingestionBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly staleTimeoutMs: number;
  private readonly maxRetries: number;

  constructor(
    prewarmRepository: IPrewarmRepository = new PrewarmRepository(),
    eventRepository: IEventRepository = new EventRepository(),
    options: IngestionClientOptions = {}
  ) {
    this.prewarmRepository = prewarmRepository;
    this.eventRepository = eventRepository;
    this.cacheManagementAdapter =
      options.cacheManagementAdapter || new CacheManagementAdapter();
    this.ingestionBaseUrl = (
      options.ingestionBaseUrl ||
      process.env.INGESTION_SERVICE_URL ||
      "http://127.0.0.1:8001"
    ).replace(/\/+$/, "");
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.staleTimeoutMs = options.staleTimeoutMs ?? 120000;
    this.maxRetries = options.maxRetries ?? 3;
  }

  /**
   * Executes the full Component 4 analysis and feature engineering pipeline for an event.
   */
  public async processEvent(
    event: ScheduledEvent,
    options: { workerId?: string; force?: boolean } = {}
  ): Promise<{ processed: boolean; report: EventPrewarmReport; plan?: PrewarmPlan; reason?: string }> {
    const workerId = options.workerId || `worker-${process.pid}`;
    const force = options.force ?? false;

    // Step 1: Concurrency-safe atomic claim
    const claimResult = await this.prewarmRepository.claimEventForPrewarm(
      event,
      workerId,
      {
        staleTimeoutMs: this.staleTimeoutMs,
        maxRetries: this.maxRetries,
        force,
      }
    );

    if (!claimResult.claimed) {
      return {
        processed: false,
        report: claimResult.report!,
        reason: claimResult.reason,
      };
    }

    try {
      // Step 2: Validate event lifecycle state
      const freshEvent = await this.eventRepository.findById(event.eventId);
      if (freshEvent && freshEvent.status === "CANCELLED") {
        const failureReport = await this.prewarmRepository.saveFailureReport(
          event.eventId,
          "Event was CANCELLED prior to prewarm execution."
        );
        return {
          processed: false,
          report: failureReport,
          reason: "EVENT_CANCELLED",
        };
      }

      // Step 3: Call Part 4.4 RAG Event Intelligence
      const eventAnalysisPayload = {
        eventId: event.eventId,
        eventName: event.eventName,
        eventType: event.eventType,
        description: event.description || "",
        expectedLoad: event.expectedLoad || "HIGH",
        startTime: event.startTime,
        endTime: event.endTime,
        prewarmWindowMinutes: event.prewarmWindowMinutes,
        affectedServices: [],
        keywords: [event.eventType.toLowerCase().replace(/_/g, " "), "portal", "api"],
        limit: 15,
      };

      const analyzeUrl = `${this.ingestionBaseUrl}/api/v1/event-intelligence/analyze`;
      const analyzeResponse = await this.fetchFn(analyzeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(eventAnalysisPayload),
      });

      if (!analyzeResponse.ok) {
        const errText = await analyzeResponse.text().catch(() => "");
        throw new Error(
          `Part 4.4 Event Intelligence failed with HTTP ${analyzeResponse.status}: ${errText.slice(0, 300)}`
        );
      }

      const analysisData: any = await analyzeResponse.json();

      // Step 4: Call Part 4.5 Feature Engineering Service
      const featurePayload = {
        event: eventAnalysisPayload,
        analysis: analysisData,
        referenceTime: new Date().toISOString(),
      };

      const featuresUrl = `${this.ingestionBaseUrl}/api/v1/event-context/features`;
      const featuresResponse = await this.fetchFn(featuresUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(featurePayload),
      });

      let featureVector: Record<string, unknown> | null = null;
      if (featuresResponse.ok) {
        featureVector = (await featuresResponse.json()) as Record<string, unknown>;
      } else {
        console.warn(
          `[PrewarmService] Feature vector generation returned HTTP ${featuresResponse.status}. Proceeding with analysis results.`
        );
      }

      // Step 5: Format and persist success report
      const affectedEndpoints: PrewarmEndpointItem[] = (
        analysisData.affectedEndpoints || []
      ).map((ep: any) => ({
        endpointId: ep.endpointId || ep.endpoint_id,
        documentId: ep.documentId || ep.document_id,
        serviceName: ep.serviceName || ep.service_name || "unknown-service",
        path: ep.path || "",
        httpMethod: ep.httpMethod || ep.http_method || ep.method || "GET",
        relevance: ep.relevance || "MEDIUM",
        reason: ep.reason || "",
        evidence: ep.evidence || [],
        retrievalScore: ep.retrievalScore ?? ep.retrieval_score ?? null,
      }));

      // Step 6: Generate explicit Cache-Prewarming Plan
      const planId = `plan_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const targetEndpoints: PrewarmTargetEndpoint[] = affectedEndpoints.map((ep) => {
        const pathParams = Array.from(ep.path.matchAll(/\{([^}]+)\}/g)).map((m) => m[1]);
        const colonParams = Array.from(ep.path.matchAll(/:([a-zA-Z0-9_]+)/g)).map((m) => m[1]);
        const requiredParams = [...pathParams, ...colonParams];

        const hasParams = requiredParams.length > 0;
        const parameterResolutionStatus: CacheParameterResolutionStatus = hasParams
          ? "REQUIRES_DOWNSTREAM_CONFIGURATION"
          : "RESOLVED";

        const warnings: string[] = hasParams
          ? [
              `Endpoint '${ep.httpMethod} ${ep.path}' has unresolved path parameter(s) [${requiredParams.join(
                ", "
              )}] requiring downstream key configuration.`,
            ]
          : [];

        return {
          endpointId: ep.endpointId,
          serviceName: ep.serviceName,
          path: ep.path,
          httpMethod: ep.httpMethod,
          relevance: ep.relevance,
          retrievalScore: ep.retrievalScore,
          reason: ep.reason,
          evidence: ep.evidence,
          cacheKeyTemplate: `${ep.httpMethod}:${ep.path}`,
          parameterResolutionStatus,
          requiredParameters: requiredParams,
          validationWarnings: warnings,
        };
      });

      const planWarnings: string[] = [];
      const unresolvedTargets = targetEndpoints.filter(
        (t) => t.parameterResolutionStatus === "REQUIRES_DOWNSTREAM_CONFIGURATION"
      );
      if (unresolvedTargets.length > 0) {
        planWarnings.push(
          `${unresolvedTargets.length} target endpoint(s) contain dynamic parameters requiring downstream configuration before preloading.`
        );
      }

      const prewarmPlanData: PrewarmPlan = {
        schemaVersion: "1.0.0",
        planId,
        eventId: event.eventId,
        occurrenceId: event.occurrenceId,
        eventName: event.eventName,
        eventType: event.eventType,
        eventStartTime: event.startTime,
        configuredPrewarmWindowMinutes: event.prewarmWindowMinutes,
        triggerTime: calculatePrewarmTriggerTime(event.startTime, event.prewarmWindowMinutes).toISOString(),
        generatedAt: new Date().toISOString(),
        affectedServices: analysisData.affectedServices || [],
        targetEndpoints,
        priority: event.priority || "MEDIUM",
        expectedLoad: event.expectedLoad || "MEDIUM",
        expectedLoadSource: event.source === "CALENDAR_IMPORT" ? "CALENDAR_IMPORT" : "AUTOMATIC_ESTIMATE",
        featureVector,
        processingStatus: "GENERATED",
        executionStatus: "PENDING_DOWNSTREAM_INTEGRATION",
        validationWarnings: planWarnings,
        errorDetails: null,
        missingInterface: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Dispatch to Cache Management Adapter
      const dispatchResult = await this.cacheManagementAdapter.dispatchPrewarmPlan(prewarmPlanData);
      prewarmPlanData.executionStatus = dispatchResult.dispatchStatus;
      prewarmPlanData.errorDetails = dispatchResult.errorDetails;
      prewarmPlanData.missingInterface = dispatchResult.missingInterface;
      prewarmPlanData.dispatchedAt = dispatchResult.dispatchedAt;
      prewarmPlanData.responsePayload = dispatchResult.responsePayload;

      // Persist plan in MongoDB if database is connected
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        try {
          const planDoc = new PrewarmPlanModel({
            ...prewarmPlanData,
            eventStartTime: new Date(prewarmPlanData.eventStartTime),
            triggerTime: new Date(prewarmPlanData.triggerTime),
            generatedAt: new Date(prewarmPlanData.generatedAt),
            dispatchedAt: prewarmPlanData.dispatchedAt ? new Date(prewarmPlanData.dispatchedAt) : null,
          });
          await planDoc.save();
        } catch (planSaveErr) {
          console.warn(`[PrewarmService] Could not persist PrewarmPlan: ${planSaveErr}`);
        }
      }

      // Step 7: Persist prewarm report
      const report = await this.prewarmRepository.saveSuccessReport(event.eventId, {
        affectedServices: analysisData.affectedServices || [],
        affectedEndpoints,
        eventContext: {
          eventId: event.eventId,
          eventName: event.eventName,
          eventType: event.eventType,
          startTime: event.startTime,
          endTime: event.endTime,
          prewarmWindowMinutes: event.prewarmWindowMinutes,
          planId,
          downstreamExecutionStatus: dispatchResult.dispatchStatus,
          downstreamConfigured: this.cacheManagementAdapter.isDownstreamConfigured(),
        },
        featureVector,
        retrievalStrategy: analysisData.retrievalStrategy || "transparent-keyword-weighted",
        evidence: [
          ...(analysisData.evidence || []),
          `${affectedEndpoints.length} affected endpoints assessed from API Knowledge Repository`,
          `Cache-Prewarming Plan generated (ID: ${planId}, Status: ${dispatchResult.dispatchStatus})`,
        ],
        limitations: [
          ...(analysisData.limitations || []),
          ...(dispatchResult.missingInterface ? [`Downstream prewarming interface pending: ${dispatchResult.missingInterface}`] : []),
        ],
      });

      return {
        processed: true,
        report,
        plan: prewarmPlanData,
        reason: "SUCCESS",
      };
    } catch (error: unknown) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.error(
        `[PrewarmService] Processing failure for event '${event.eventId}': ${errorMsg}`
      );
      const failureReport = await this.prewarmRepository.saveFailureReport(
        event.eventId,
        errorMsg
      );
      return {
        processed: false,
        report: failureReport,
        reason: "PROCESSING_FAILED",
      };
    }
  }

  /**
   * Retrieves readiness report for a specific event. Throws NotFoundError if missing.
   */
  public async getReportByEventId(eventId: string): Promise<EventPrewarmReport> {
    const report = await this.prewarmRepository.findByEventId(eventId);
    if (!report) {
      throw new NotFoundError(
        `Prewarm readiness report for event '${eventId}' was not found. Prewarm window may not have started yet.`
      );
    }
    return report;
  }

  /**
   * Retrieves processing status for a scheduled event.
   */
  public async getPrewarmStatus(eventId: string): Promise<PrewarmStatusResponse> {
    const event = await this.eventRepository.findById(eventId);
    if (!event) {
      throw new NotFoundError(`Scheduled event with ID '${eventId}' was not found`);
    }

    const triggerTime = calculatePrewarmTriggerTime(event.startTime, event.prewarmWindowMinutes);
    const isDue = isPrewarmDue(event.startTime, event.prewarmWindowMinutes);
    const report = await this.prewarmRepository.findByEventId(eventId);

    return {
      eventId: event.eventId,
      eventName: event.eventName,
      isDue,
      triggerTime: triggerTime.toISOString(),
      prewarmWindowMinutes: event.prewarmWindowMinutes,
      processingStatus: report ? report.processingStatus : "IDLE",
      readinessStatus: report ? report.readinessStatus : "NOT_TRIGGERED",
      report,
    };
  }

  /**
   * Lists recent readiness reports with pagination and filtering.
   */
  public async listReports(query?: ListPrewarmReportsQuery): Promise<PrewarmReportListResponse> {
    return this.prewarmRepository.listReports(query);
  }

  /**
   * Manually triggers analysis for demonstration or troubleshooting, reusing the same pipeline.
   */
  public async triggerManualPrewarm(eventId: string): Promise<EventPrewarmReport> {
    const event = await this.eventRepository.findById(eventId);
    if (!event) {
      throw new NotFoundError(`Scheduled event with ID '${eventId}' was not found`);
    }

    const result = await this.processEvent(event, { force: true });
    return result.report;
  }

  /**
   * Retrieves the most recent generated Prewarm Plan for an event.
   */
  public async getPlanByEventId(eventId: string): Promise<PrewarmPlan | null> {
    const planDoc = await PrewarmPlanModel.findOne({ eventId }).sort({ createdAt: -1 });
    if (!planDoc) {
      return null;
    }
    return planDoc.toPrewarmPlan();
  }

  /**
   * Retrieves a Prewarm Plan by planId.
   */
  public async getPlanById(planId: string): Promise<PrewarmPlan | null> {
    const planDoc = await PrewarmPlanModel.findOne({ planId });
    if (!planDoc) {
      return null;
    }
    return planDoc.toPrewarmPlan();
  }
}
