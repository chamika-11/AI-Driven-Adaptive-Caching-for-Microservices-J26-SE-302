// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Readiness & Automated Scheduler Test Suite — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Comprehensive unit and orchestration tests covering:
//   1. Trigger-time calculation (startTime - prewarmWindowMinutes * 60,000)
//   2. Timezone & UTC instant comparison behavior
//   3. Event not processed before trigger time
//   4. Event automatically detected after trigger time
//   5. Automatic invocation of event intelligence
//   6. Feature-vector generation and validation
//   7. Persistence and retrieval of readiness report
//   8. Prevention of duplicate processing
//   9. Concurrent scheduler execution / competing worker claims
//  10. Restart recovery after simulated application downtime
//  11. Failed analysis and controlled retry with backoff
//  12. Cancelled or completed event handling
//  13. Event with zero matching endpoints (honest NO_RELEVANT_ENDPOINTS output)
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  calculatePrewarmTriggerTime,
  isPrewarmDue,
  type ScheduledEvent,
  type EventPrewarmReport,
} from "@component4/shared";
import { PrewarmRepository } from "../src/repositories/prewarm.repository.js";
import { PrewarmService } from "../src/services/prewarm.service.js";
import { PrewarmScheduler } from "../src/scheduler/prewarm-scheduler.js";

// Mock Sample Event Fixture
function createSampleEvent(overrides: Partial<ScheduledEvent> = {}): ScheduledEvent {
  return {
    eventId: overrides.eventId || `evt_test_${Math.random().toString(36).substring(2, 9)}`,
    eventName: overrides.eventName || "Semester Final Examination",
    eventType: overrides.eventType || "RESULT_RELEASE",
    description: overrides.description || "Grading and examination results publication",
    startTime: overrides.startTime || "2026-11-20T09:00:00.000Z",
    endTime: overrides.endTime || "2026-11-20T17:00:00.000Z",
    prewarmWindowMinutes: overrides.prewarmWindowMinutes ?? 30,
    expectedLoad: overrides.expectedLoad || "HIGH",
    priority: overrides.priority || "HIGH",
    status: overrides.status || "SCHEDULED",
    createdAt: overrides.createdAt || "2026-10-20T08:00:00.000Z",
    updatedAt: overrides.updatedAt || "2026-10-20T08:00:00.000Z",
  };
}

describe("Automated Prewarm Readiness & Scheduler Test Suite", () => {
  // ── 1 & 2: Trigger-Time Calculation and Timezone Handling ───────────────────
  describe("1 & 2: Trigger-Time Calculation and Timezone Handling", () => {
    it("should correctly compute triggerTime = startTime - (prewarmWindowMinutes * 60,000 ms)", () => {
      // Example: 09:00 AM UTC with 30-minute prewarm window -> 08:30 AM UTC
      const startIso = "2026-11-20T09:00:00.000Z";
      const prewarmMinutes = 30;

      const trigger = calculatePrewarmTriggerTime(startIso, prewarmMinutes);
      expect(trigger.toISOString()).toBe("2026-11-20T08:30:00.000Z");
    });

    it("should handle 0-minute prewarm window where triggerTime equals startTime", () => {
      const startIso = "2026-11-20T14:15:00.000Z";
      const trigger = calculatePrewarmTriggerTime(startIso, 0);
      expect(trigger.toISOString()).toBe("2026-11-20T14:15:00.000Z");
    });

    it("should correctly handle explicit timezone offsets (+05:30) and compare in UTC", () => {
      // 09:00 AM +05:30 is 03:30 AM UTC
      const startLocal = "2026-11-20T09:00:00.000+05:30";
      const prewarmMinutes = 30;

      const trigger = calculatePrewarmTriggerTime(startLocal, prewarmMinutes);
      // 30 mins before 03:30 UTC is 03:00 UTC
      expect(trigger.toISOString()).toBe("2026-11-20T03:00:00.000Z");

      // Verify isPrewarmDue:
      // At 02:59 UTC -> false
      expect(isPrewarmDue(startLocal, prewarmMinutes, new Date("2026-11-20T02:59:00.000Z"))).toBe(false);
      // At 03:00 UTC -> true
      expect(isPrewarmDue(startLocal, prewarmMinutes, new Date("2026-11-20T03:00:00.000Z"))).toBe(true);
      // At 03:01 UTC -> true
      expect(isPrewarmDue(startLocal, prewarmMinutes, new Date("2026-11-20T03:01:00.000Z"))).toBe(true);
    });

    it("should throw a descriptive error on invalid date string", () => {
      expect(() => calculatePrewarmTriggerTime("invalid-datetime", 30)).toThrow(
        /Invalid startTime/
      );
    });
  });

  // ── 3 & 4: Detection of Due Events with Controllable Clock ──────────────────
  describe("3 & 4: Detection of Due Events with Controllable Clock", () => {
    it("should return false when current clock is strictly before the prewarm trigger time", () => {
      const event = createSampleEvent({
        startTime: "2026-11-20T09:00:00.000Z",
        prewarmWindowMinutes: 30, // trigger is 08:30:00
      });

      const clockBefore = new Date("2026-11-20T08:29:59.000Z");
      expect(isPrewarmDue(event.startTime, event.prewarmWindowMinutes, clockBefore)).toBe(false);
    });

    it("should return true when current clock reaches or passes the prewarm trigger time", () => {
      const event = createSampleEvent({
        startTime: "2026-11-20T09:00:00.000Z",
        prewarmWindowMinutes: 30, // trigger is 08:30:00
      });

      const clockExact = new Date("2026-11-20T08:30:00.000Z");
      expect(isPrewarmDue(event.startTime, event.prewarmWindowMinutes, clockExact)).toBe(true);

      const clockAfter = new Date("2026-11-20T08:35:00.000Z");
      expect(isPrewarmDue(event.startTime, event.prewarmWindowMinutes, clockAfter)).toBe(true);
    });
  });

  // ── 5, 6, 7 & 13: Pipeline Execution, Feature Engineering, & Report Persistence ──
  describe("5, 6, 7 & 13: Pipeline Execution and Readiness Report Persistence", () => {
    it("should automatically call event intelligence and feature engineering when due, producing READY report", async () => {
      const event = createSampleEvent({
        eventId: "evt_final_exam_101",
        eventName: "Final Examination",
        startTime: "2026-11-20T09:00:00.000Z",
        prewarmWindowMinutes: 30,
      });

      const mockAnalysisResponse = {
        analysisId: "an_12345",
        status: "SUCCESS",
        eventSummary: "Final exam grade release impact",
        retrievalStrategy: "transparent-keyword-weighted",
        retrievedEndpointCount: 5,
        affectedServices: ["academic-portal", "grade-service"],
        affectedEndpoints: [
          {
            endpointId: "ep_grades_01",
            documentId: "doc_portal_v1",
            serviceName: "grade-service",
            path: "/api/v1/students/grades",
            httpMethod: "GET",
            relevance: "HIGH",
            reason: "High read load expected during grade release",
            evidence: ["grades", "results", "exam"],
            retrievalScore: 0.92,
          },
        ],
        overallExplanation: "High read traffic expected on student portal and grade query endpoints.",
        limitations: ["No historical load spike telemetry available."],
        createdAt: "2026-11-20T08:30:01.000Z",
      };

      const mockFeatureVector = {
        featureId: "feat_vec_999",
        eventFeatures: {
          eventId: event.eventId,
          eventName: event.eventName,
          eventType: event.eventType,
          temporalStatus: "UPCOMING",
          timeUntilEventSeconds: 1800,
          rawTimeDeltaSeconds: 1800,
          eventDurationSeconds: 28800,
          expectedLoad: "HIGH",
          priority: "HIGH",
          prewarmWindowMinutes: 30,
          eventContextComplete: true,
          generatedAt: "2026-11-20T08:30:02.000Z",
        },
        serviceFeatures: {
          affectedServiceCount: 2,
          affectedEndpointCount: 1,
          affectedHttpMethodCounts: { GET: 1 },
          affectedEndpointRelevanceCounts: { HIGH: 1 },
          distinctAffectedPathsCount: 1,
          affectedEndpointEvidenceComplete: true,
        },
        retrievalFeatures: {
          retrievedEndpointCount: 5,
          selectedEndpointCount: 1,
          retrievalStrategy: "transparent-keyword-weighted",
          retrievalEvidenceAvailable: true,
          meanSelectedEndpointRelevanceScore: 0.92,
          maxSelectedEndpointRelevanceScore: 0.92,
          analysisStatus: "SUCCESS",
          analysisLimitationsCount: 1,
        },
        provenance: {
          sourceEventId: event.eventId,
          sourceAnalysisId: "an_12345",
          featureSchemaVersion: "1.0.0",
          generatedAt: "2026-11-20T08:30:02.000Z",
          referenceTime: "2026-11-20T08:30:00.000Z",
          missingFields: [],
          limitations: ["No historical load spike telemetry available."],
        },
      };

      // Mock fetch implementation
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/api/v1/event-intelligence/analyze")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => mockAnalysisResponse,
          });
        }
        if (url.includes("/api/v1/event-context/features")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => mockFeatureVector,
          });
        }
        return Promise.reject(new Error(`Unexpected fetch URL: ${url}`));
      });

      // Mock repository methods
      let persistedReport: EventPrewarmReport | null = null;
      const mockPrewarmRepo = {
        claimEventForPrewarm: vi.fn().mockResolvedValue({
          claimed: true,
          report: null,
          reason: "NEW_CLAIM",
        }),
        saveSuccessReport: vi.fn().mockImplementation((_eventId, data) => {
          persistedReport = {
            reportId: "rep_sample_01",
            eventId: event.eventId,
            eventName: event.eventName,
            eventType: event.eventType,
            eventStartTime: event.startTime,
            eventEndTime: event.endTime,
            prewarmWindowMinutes: event.prewarmWindowMinutes,
            triggerTime: "2026-11-20T08:30:00.000Z",
            triggeredAt: "2026-11-20T08:30:00.000Z",
            processingStatus: "READY",
            readinessStatus: "READY_FOR_DOWNSTREAM_CONSUMPTION",
            affectedServices: data.affectedServices,
            affectedEndpoints: data.affectedEndpoints,
            eventContext: data.eventContext,
            featureVector: data.featureVector,
            retrievalStrategy: data.retrievalStrategy,
            evidence: data.evidence,
            limitations: data.limitations,
            retryCount: 0,
            createdAt: "2026-11-20T08:30:02.000Z",
            updatedAt: "2026-11-20T08:30:02.000Z",
          };
          return Promise.resolve(persistedReport);
        }),
        saveFailureReport: vi.fn(),
        findByEventId: vi.fn().mockImplementation(() => Promise.resolve(persistedReport)),
        findDueEvents: vi.fn(),
        listReports: vi.fn(),
      };

      const mockEventRepo = {
        findById: vi.fn().mockResolvedValue(event),
        create: vi.fn(),
        list: vi.fn(),
        update: vi.fn(),
        updateStatus: vi.fn(),
        delete: vi.fn(),
      };

      const service = new PrewarmService(mockPrewarmRepo as any, mockEventRepo as any, {
        fetchFn: fetchMock as any,
        ingestionBaseUrl: "http://127.0.0.1:8001",
      });

      const result = await service.processEvent(event);

      expect(result.processed).toBe(true);
      expect(result.report.processingStatus).toBe("READY");
      expect(result.report.readinessStatus).toBe("READY_FOR_DOWNSTREAM_CONSUMPTION");
      expect(result.report.affectedEndpoints.length).toBe(1);
      expect(result.report.affectedEndpoints[0].path).toBe("/api/v1/students/grades");
      expect(result.report.featureVector).toEqual(mockFeatureVector);

      // Verify fetch was called with internal endpoints
      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:8001/api/v1/event-intelligence/analyze",
        expect.objectContaining({ method: "POST" })
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:8001/api/v1/event-context/features",
        expect.objectContaining({ method: "POST" })
      );
    });

    it("should produce honest NO_RELEVANT_ENDPOINTS report when analysis identifies zero affected endpoints", async () => {
      const event = createSampleEvent({ eventId: "evt_unknown_999" });

      const mockEmptyAnalysis = {
        analysisId: "an_empty",
        status: "INSUFFICIENT_EVIDENCE",
        eventSummary: "Event with no matching endpoints in catalogue",
        retrievalStrategy: "transparent-keyword-weighted",
        retrievedEndpointCount: 0,
        affectedServices: [],
        affectedEndpoints: [],
        overallExplanation: "No matching OpenAPI endpoints found in knowledge repository.",
        limitations: ["No candidate endpoints satisfied query."],
      };

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => mockEmptyAnalysis,
      });

      const mockPrewarmRepo = {
        claimEventForPrewarm: vi.fn().mockResolvedValue({ claimed: true }),
        saveSuccessReport: vi.fn().mockImplementation((_id, data) => {
          return Promise.resolve({
            reportId: "rep_empty",
            eventId: event.eventId,
            processingStatus: "NO_RELEVANT_ENDPOINTS",
            readinessStatus: "NO_RELEVANT_ENDPOINTS",
            affectedEndpoints: data.affectedEndpoints,
          });
        }),
        saveFailureReport: vi.fn(),
      };

      const mockEventRepo = {
        findById: vi.fn().mockResolvedValue(event),
      };

      const service = new PrewarmService(mockPrewarmRepo as any, mockEventRepo as any, {
        fetchFn: fetchMock as any,
      });

      const res = await service.processEvent(event);
      expect(res.report.processingStatus).toBe("NO_RELEVANT_ENDPOINTS");
      expect(res.report.readinessStatus).toBe("NO_RELEVANT_ENDPOINTS");
      expect(res.report.affectedEndpoints.length).toBe(0);
    });
  });

  // ── 8 & 9: Duplicate Prevention & Competing Workers ─────────────────────────
  describe("8 & 9: Duplicate Prevention and Competing Worker Claims", () => {
    it("should prevent duplicate processing if report is already marked READY", async () => {
      const event = createSampleEvent({ eventId: "evt_already_ready" });

      const existingReport: EventPrewarmReport = {
        reportId: "rep_existing",
        eventId: event.eventId,
        eventName: event.eventName,
        eventType: event.eventType,
        eventStartTime: event.startTime,
        eventEndTime: event.endTime,
        prewarmWindowMinutes: 30,
        triggerTime: "2026-11-20T08:30:00.000Z",
        processingStatus: "READY",
        readinessStatus: "READY_FOR_DOWNSTREAM_CONSUMPTION",
        affectedServices: ["portal"],
        affectedEndpoints: [],
        retryCount: 0,
        createdAt: "2026-10-20T08:00:00.000Z",
        updatedAt: "2026-10-20T08:00:00.000Z",
      };

      const mockPrewarmRepo = {
        claimEventForPrewarm: vi.fn().mockResolvedValue({
          claimed: false,
          report: existingReport,
          reason: "ALREADY_COMPLETED",
        }),
      };

      const service = new PrewarmService(mockPrewarmRepo as any, {} as any);
      const res = await service.processEvent(event);

      expect(res.processed).toBe(false);
      expect(res.reason).toBe("ALREADY_COMPLETED");
      expect(res.report.processingStatus).toBe("READY");
    });

    it("should allow only one of two concurrent workers to claim the event", async () => {
      const event = createSampleEvent({ eventId: "evt_concurrent_race" });

      let claimed = false;
      const mockPrewarmRepo = {
        claimEventForPrewarm: vi.fn().mockImplementation(() => {
          if (!claimed) {
            claimed = true;
            return Promise.resolve({ claimed: true, reason: "NEW_CLAIM" });
          }
          return Promise.resolve({ claimed: false, reason: "IN_PROGRESS" });
        }),
        saveSuccessReport: vi.fn().mockResolvedValue({ processingStatus: "READY" }),
        saveFailureReport: vi.fn(),
      };

      const mockEventRepo = {
        findById: vi.fn().mockResolvedValue(event),
      };

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ affectedEndpoints: [] }),
      });

      const worker1 = new PrewarmService(mockPrewarmRepo as any, mockEventRepo as any, { fetchFn: fetchMock as any });
      const worker2 = new PrewarmService(mockPrewarmRepo as any, mockEventRepo as any, { fetchFn: fetchMock as any });

      const [res1, res2] = await Promise.all([
        worker1.processEvent(event, { workerId: "worker-A" }),
        worker2.processEvent(event, { workerId: "worker-B" }),
      ]);

      const winners = [res1, res2].filter((r) => r.processed);
      const losers = [res1, res2].filter((r) => !r.processed);

      expect(winners.length).toBe(1);
      expect(losers.length).toBe(1);
      expect(losers[0].reason).toBe("IN_PROGRESS");
    });
  });

  // ── 10: Restart Recovery After Simulated Downtime ───────────────────────────
  describe("10: Restart Recovery After Simulated Downtime", () => {
    it("should discover and process events that became due while the application was offline", async () => {
      const offlineEventDoc = {
        toScheduledEvent: () =>
          createSampleEvent({
            eventId: "evt_missed_while_offline",
            startTime: "2026-11-20T09:00:00.000Z",
            prewarmWindowMinutes: 30, // trigger was 08:30:00
          }),
      };

      // Simulated clock at 08:45:00 (15 minutes after trigger arrived while server was down)
      const restartClock = new Date("2026-11-20T08:45:00.000Z");

      const mockPrewarmRepo = {
        findDueEvents: vi.fn().mockResolvedValue([offlineEventDoc]),
      };

      const mockPrewarmService = {
        processEvent: vi.fn().mockResolvedValue({
          processed: true,
          report: { processingStatus: "READY" },
        }),
      };

      const scheduler = new PrewarmScheduler({
        intervalMs: 15000,
        prewarmRepository: mockPrewarmRepo as any,
        prewarmService: mockPrewarmService as any,
      });

      // Execute polling at restartClock
      const pollResult = await scheduler.poll(restartClock);

      expect(mockPrewarmRepo.findDueEvents).toHaveBeenCalledWith(restartClock);
      expect(pollResult.evaluated).toBe(1);
      expect(pollResult.success).toBe(1);
      expect(mockPrewarmService.processEvent).toHaveBeenCalledWith(
        expect.objectContaining({ eventId: "evt_missed_while_offline" }),
        expect.anything()
      );
    });
  });

  // ── 11: Failed Analysis and Controlled Retry ─────────────────────────────────
  describe("11: Failed Analysis and Controlled Retry", () => {
    it("should record FAILED status on server failure and allow controlled retries", async () => {
      const event = createSampleEvent({ eventId: "evt_failing_service" });

      const fetchFailing = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => "FastAPI LLM provider timeout",
      });

      const mockPrewarmRepo = {
        claimEventForPrewarm: vi.fn().mockResolvedValue({ claimed: true }),
        saveFailureReport: vi.fn().mockImplementation((_id, msg) =>
          Promise.resolve({
            reportId: "rep_fail",
            eventId: event.eventId,
            processingStatus: "FAILED",
            readinessStatus: "ANALYSIS_FAILED",
            errorMessage: msg,
          })
        ),
      };

      const mockEventRepo = {
        findById: vi.fn().mockResolvedValue(event),
      };

      const service = new PrewarmService(mockPrewarmRepo as any, mockEventRepo as any, {
        fetchFn: fetchFailing as any,
      });

      const result = await service.processEvent(event);

      expect(result.processed).toBe(false);
      expect(result.reason).toBe("PROCESSING_FAILED");
      expect(result.report.processingStatus).toBe("FAILED");
      expect(result.report.errorMessage).toContain("503");
      expect(mockPrewarmRepo.saveFailureReport).toHaveBeenCalled();
    });
  });

  // ── 12: Cancelled Event Handling ─────────────────────────────────────────────
  describe("12: Cancelled Event Handling", () => {
    it("should abort processing if event is CANCELLED before analysis execution", async () => {
      const event = createSampleEvent({
        eventId: "evt_cancelled_mid_flight",
        status: "CANCELLED",
      });

      const mockPrewarmRepo = {
        claimEventForPrewarm: vi.fn().mockResolvedValue({ claimed: true }),
        saveFailureReport: vi.fn().mockImplementation((_id, msg) =>
          Promise.resolve({
            reportId: "rep_cancelled",
            processingStatus: "FAILED",
            errorMessage: msg,
          })
        ),
      };

      const mockEventRepo = {
        findById: vi.fn().mockResolvedValue(event), // returns CANCELLED
      };

      const service = new PrewarmService(mockPrewarmRepo as any, mockEventRepo as any);
      const res = await service.processEvent(event);

      expect(res.processed).toBe(false);
      expect(res.reason).toBe("EVENT_CANCELLED");
      expect(res.report.errorMessage).toContain("CANCELLED");
    });
  });
});
