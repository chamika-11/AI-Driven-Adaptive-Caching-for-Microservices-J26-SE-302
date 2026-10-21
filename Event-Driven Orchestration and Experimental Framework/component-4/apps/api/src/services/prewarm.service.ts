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
} from "@component4/shared";
import {
  PrewarmRepository,
  type IPrewarmRepository,
  EventRepository,
  type IEventRepository,
} from "../repositories/index.js";
import { NotFoundError } from "../errors/index.js";

export interface IPrewarmService {
  processEvent(
    event: ScheduledEvent,
    options?: { workerId?: string; force?: boolean }
  ): Promise<{ processed: boolean; report: EventPrewarmReport; reason?: string }>;
  getReportByEventId(eventId: string): Promise<EventPrewarmReport>;
  getPrewarmStatus(eventId: string): Promise<PrewarmStatusResponse>;
  listReports(query?: ListPrewarmReportsQuery): Promise<PrewarmReportListResponse>;
  triggerManualPrewarm(eventId: string): Promise<EventPrewarmReport>;
}

export interface IngestionClientOptions {
  ingestionBaseUrl?: string;
  fetchFn?: typeof fetch;
  staleTimeoutMs?: number;
  maxRetries?: number;
}

export class PrewarmService implements IPrewarmService {
  private readonly prewarmRepository: IPrewarmRepository;
  private readonly eventRepository: IEventRepository;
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
  ): Promise<{ processed: boolean; report: EventPrewarmReport; reason?: string }> {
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

      const analysisData = await analyzeResponse.json();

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
        featureVector = await featuresResponse.json();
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
        },
        featureVector,
        retrievalStrategy: analysisData.retrievalStrategy || "transparent-keyword-weighted",
        evidence: [
          ...(analysisData.evidence || []),
          `${affectedEndpoints.length} affected endpoints assessed from API Knowledge Repository`,
        ],
        limitations: analysisData.limitations || [],
      });

      return {
        processed: true,
        report,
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
}
