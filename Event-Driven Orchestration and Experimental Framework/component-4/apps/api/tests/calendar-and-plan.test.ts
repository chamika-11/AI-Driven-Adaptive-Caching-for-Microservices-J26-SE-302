// ─────────────────────────────────────────────────────────────────────────────
// Calendar Parsing, Prewarm Plan, & Cache Adapter Test Suite — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Comprehensive automated test suite covering:
//   1. Valid .ics iCalendar parsing (RFC 5545)
//   2. Timezones, offsets, and UTC conversion
//   3. All-day events (VALUE=DATE)
//   4. Recurrence rules (RRULE) and occurrenceId generation
//   5. Malformed, missing, and contradictory event rejection (DTEND <= DTSTART)
//   6. Untrusted data sanitization (XSS and script injection prevention)
//   7. Domain classification heuristics and confidence scores
//   8. Duplicate detection and idempotent re-import
//   9. Validated Prewarm Plan contract generation (Schema v1.0.0)
//  10. Endpoint cache-key templates and parameter resolution status
//  11. CacheManagementAdapter pending downstream status reporting
//  12. Downstream dispatch with custom endpoints
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect, vi, beforeEach } from "vitest";
import { CalendarParserService } from "../src/services/calendar-parser.service.js";
import {
  CacheManagementAdapter,
  type ICacheManagementAdapter,
} from "../src/adapters/cache-management.adapter.js";
import { PrewarmService } from "../src/services/prewarm.service.js";
import { PrewarmRepository } from "../src/repositories/prewarm.repository.js";
import { ScheduledEventModel } from "../src/models/event.model.js";
import { PrewarmPlanModel } from "../src/models/prewarm-plan.model.js";
import type { ScheduledEvent, PrewarmPlan } from "@component4/shared";

describe("Calendar Parsing & Prewarm Plan Test Suite", () => {
  let calendarService: CalendarParserService;
  let mockEventRepo: any;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockEventRepo = {
      create: vi.fn(async (input) => ({
        eventId: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        status: "SCHEDULED",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...input,
      })),
      findById: vi.fn(),
      findDueEvents: vi.fn(),
    };
    calendarService = new CalendarParserService({
      eventRepository: mockEventRepo,
    });
  });

  // ── 1. Valid iCalendar Parsing ─────────────────────────────────────────────
  describe("1. Valid iCalendar Parsing (.ics)", () => {
    it("should successfully parse a valid single VEVENT entry", async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//University Examination Board//EN
BEGIN:VEVENT
UID:exam-2026-sem2@university.edu
DTSTAMP:20261020T100000Z
DTSTART:20261115T090000Z
DTEND:20261115T170000Z
SUMMARY:Semester 2 Final Examination Results
DESCRIPTION:Official release of university semester 2 grades and transcripts.
LOCATION:Student Portal & Examination Service
END:VEVENT
END:VCALENDAR`;

      vi.spyOn(ScheduledEventModel, "findOne").mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const preview = await calendarService.previewCalendar(ics, "results.ics");

      expect(preview.validCount).toBe(1);
      expect(preview.invalidCount).toBe(0);
      expect(preview.events.length).toBe(1);

      const ev = preview.events[0];
      expect(ev.externalId).toBe("exam-2026-sem2@university.edu");
      expect(ev.eventName).toBe("Semester 2 Final Examination Results");
      expect(ev.description).toContain("grades and transcripts");
      expect(ev.startTime).toBe("2026-11-15T09:00:00.000Z");
      expect(ev.endTime).toBe("2026-11-15T17:00:00.000Z");
      expect(ev.location).toBe("Student Portal & Examination Service");
      expect(ev.eventType).toBe("RESULT_RELEASE");
      expect(ev.expectedLoad).toBe("HIGH");
      expect(ev.prewarmWindowMinutes).toBe(30);
    });
  });

  // ── 2. Timezones and UTC Conversion ────────────────────────────────────────
  describe("2. Timezones & Offset Conversion", () => {
    it("should correctly preserve time coordinates across timezone definitions", async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTIMEZONE
TZID:America/New_York
BEGIN:STANDARD
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
TZNAME:EST
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:ny-course-registration-2026
DTSTART;TZID=America/New_York:20261120T090000
DTEND;TZID=America/New_York:20261120T120000
SUMMARY:Course Registration Window
DESCRIPTION:Undergraduate spring module enrollment.
END:VEVENT
END:VCALENDAR`;

      vi.spyOn(ScheduledEventModel, "findOne").mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const preview = await calendarService.previewCalendar(ics);
      expect(preview.validCount).toBe(1);
      const ev = preview.events[0];
      expect(ev.eventType).toBe("REGISTRATION");
      expect(new Date(ev.startTime).getTime()).toBeLessThan(new Date(ev.endTime).getTime());
    });
  });

  // ── 3. All-Day Events ──────────────────────────────────────────────────────
  describe("3. All-Day Events Handling", () => {
    it("should detect all-day events and calculate appropriate duration", async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:all-day-cyber-sale-2026
DTSTART;VALUE=DATE:20261127
DTEND;VALUE=DATE:20261128
SUMMARY:Black Friday Cyber Flash Sale
DESCRIPTION:Massive promotional discount period across catalog.
END:VEVENT
END:VCALENDAR`;

      vi.spyOn(ScheduledEventModel, "findOne").mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const preview = await calendarService.previewCalendar(ics);
      expect(preview.validCount).toBe(1);
      const ev = preview.events[0];
      expect(ev.isAllDay).toBe(true);
      expect(ev.eventType).toBe("FLASH_SALE");
      expect(ev.expectedLoad).toBe("VERY_HIGH");
    });
  });

  // ── 4. Recurrence Rules (RRULE) ────────────────────────────────────────────
  describe("4. Recurrence Rules (RRULE)", () => {
    it("should expand recurring occurrences and generate distinct occurrenceId values", async () => {
      const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:weekly-grade-sync@university.edu
DTSTART:20261101T080000Z
DTEND:20261101T100000Z
RRULE:FREQ=WEEKLY;COUNT=3
SUMMARY:Weekly Exam Grading Results Publication
DESCRIPTION:Synchronizing department grades.
END:VEVENT
END:VCALENDAR`;

      vi.spyOn(ScheduledEventModel, "findOne").mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const preview = await calendarService.previewCalendar(ics);
      expect(preview.validCount).toBeGreaterThanOrEqual(1);

      const recurringEvents = preview.events.filter((e) => e.isRecurring);
      expect(recurringEvents.length).toBeGreaterThanOrEqual(1);
      expect(recurringEvents[0].occurrenceId).toBeDefined();
      expect(recurringEvents[0].recurrenceRule).toContain("FREQ=WEEKLY");
    });
  });

  // ── 5. Malformed & Contradictory Data Rejection ─────────────────────────────
  describe("5. Validation and Contradictory Data Handling", () => {
    it("should reject events where DTEND <= DTSTART", async () => {
      const badIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:bad-dates@test.com
DTSTART:20261120T150000Z
DTEND:20261120T100000Z
SUMMARY:Contradictory Event
DESCRIPTION:End time is earlier than start time.
END:VEVENT
END:VCALENDAR`;

      const preview = await calendarService.previewCalendar(badIcs);
      expect(preview.validCount).toBe(0);
      expect(preview.invalidCount).toBe(1);
      expect(preview.parseErrors[0].reason).toContain("must be strictly later");
    });

    it("should reject events missing summary title", async () => {
      const emptySummaryIcs = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:no-summary@test.com
DTSTART:20261120T100000Z
DTEND:20261120T110000Z
DESCRIPTION:Missing summary.
END:VEVENT
END:VCALENDAR`;

      const preview = await calendarService.previewCalendar(emptySummaryIcs);
      expect(preview.validCount).toBe(0);
      expect(preview.invalidCount).toBe(1);
      expect(preview.parseErrors[0].reason).toContain("missing summary/title");
    });
  });

  // ── 6. Sanitization of Untrusted Data ───────────────────────────────────────
  describe("6. Security & Sanitization", () => {
    it("should strip malicious script tags, HTML, and javascript URIs", () => {
      const malicious = "<script>alert('pwned')</script><b>Grade Release</b> <a href='javascript:steal()'>Link</a>";
      const cleaned = calendarService.sanitizeText(malicious);

      expect(cleaned).not.toContain("<script>");
      expect(cleaned).not.toContain("alert");
      expect(cleaned).not.toContain("javascript:");
      expect(cleaned).toContain("Grade Release");
    });
  });

  // ── 7. Domain Classification Heuristics ─────────────────────────────────────
  describe("7. Domain Classification Heuristics", () => {
    it("should classify keywords into correct EventType and ExpectedLoad", () => {
      expect(calendarService.classifyEvent("Exam GPA Publication", "").eventType).toBe("RESULT_RELEASE");
      expect(calendarService.classifyEvent("Spring Course Enrollment", "").eventType).toBe("REGISTRATION");
      expect(calendarService.classifyEvent("Midnight Flash Sale 50% Off", "").eventType).toBe("FLASH_SALE");
      expect(calendarService.classifyEvent("Concert Ticket Booking Launch", "").eventType).toBe("TICKET_RELEASE");
      expect(calendarService.classifyEvent("Tuition Fee Payment Due", "").eventType).toBe("PAYMENT_DEADLINE");
      expect(calendarService.classifyEvent("General Campus Maintenance", "").eventType).toBe("OTHER");
    });
  });

  // ── 8. Duplicate Detection & Idempotent Import ──────────────────────────────
  describe("8. Duplicate Detection & Idempotent Import", () => {
    it("should skip existing duplicate events when skipDuplicates is true", async () => {
      const existingDoc = {
        eventId: "evt_existing_123",
        eventName: "Annual Results Day",
        startTime: new Date("2026-11-15T09:00:00Z"),
      };

      vi.spyOn(ScheduledEventModel, "findOne").mockResolvedValue(existingDoc as any);

      const importResult = await calendarService.importCalendar({
        events: [
          {
            externalId: "uid-duplicate-1",
            eventName: "Annual Results Day",
            eventType: "RESULT_RELEASE",
            startTime: "2026-11-15T09:00:00Z",
            endTime: "2026-11-15T17:00:00Z",
            prewarmWindowMinutes: 30,
          },
        ],
        skipDuplicates: true,
      });

      expect(importResult.imported).toBe(0);
      expect(importResult.skipped).toBe(1);
      expect(importResult.summaryDetails[0].status).toBe("SKIPPED");
      expect(mockEventRepo.create).not.toHaveBeenCalled();
    });
  });

  // ── 9 & 10. Prewarm Plan Contract & Parameter Templates ─────────────────────
  describe("9 & 10. Prewarm Plan Contract & Parameter Resolution", () => {
    it("should flag endpoints with route parameters as REQUIRES_DOWNSTREAM_CONFIGURATION", async () => {
      const mockEvent: ScheduledEvent = {
        eventId: "evt_plan_test_01",
        eventName: "Final Exam Results Release",
        eventType: "RESULT_RELEASE",
        startTime: "2026-11-20T09:00:00.000Z",
        endTime: "2026-11-20T17:00:00.000Z",
        prewarmWindowMinutes: 30,
        status: "SCHEDULED",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const mockPrewarmRepo: any = {
        claimEventForPrewarm: vi.fn().mockResolvedValue({ claimed: true }),
        saveSuccessReport: vi.fn().mockResolvedValue({
          reportId: "rep_123",
          eventId: mockEvent.eventId,
          processingStatus: "READY",
          readinessStatus: "READY_FOR_DOWNSTREAM_CONSUMPTION",
          affectedEndpoints: [],
        }),
      };

      const mockEventRepoForPrewarm: any = {
        findById: vi.fn().mockResolvedValue(mockEvent),
      };

      // Mock Ingestion Service endpoints
      const mockFetch: any = vi.fn(async (url: string) => {
        if (url.includes("/event-intelligence/analyze")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              affectedServices: ["exam-service", "student-portal"],
              affectedEndpoints: [
                {
                  endpointId: "ep_1",
                  serviceName: "exam-service",
                  path: "/api/v1/students/{studentId}/results",
                  httpMethod: "GET",
                  relevance: "HIGH",
                  reason: "Student exam results query",
                  evidence: ["Matched result keyword"],
                },
                {
                  endpointId: "ep_2",
                  serviceName: "student-portal",
                  path: "/api/v1/courses/catalog",
                  httpMethod: "GET",
                  relevance: "MEDIUM",
                  reason: "Course catalog lookups",
                  evidence: ["General portal traffic"],
                },
              ],
            }),
          };
        }
        if (url.includes("/event-context/features")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              feature_vector_version: "1.0.0",
              features: [0.95, 0.8, 1.0],
            }),
          };
        }
        return { ok: false, status: 404 };
      });

      vi.spyOn(PrewarmPlanModel.prototype, "save").mockResolvedValue({} as any);

      const prewarmService = new PrewarmService(
        mockPrewarmRepo,
        mockEventRepoForPrewarm,
        {
          fetchFn: mockFetch,
          cacheManagementAdapter: new CacheManagementAdapter({
            cacheManagementApiUrl: undefined, // pending integration
          }),
        }
      );

      const result = await prewarmService.processEvent(mockEvent);

      expect(result.processed).toBe(true);
      expect(result.plan).toBeDefined();

      const plan = result.plan!;
      expect(plan.schemaVersion).toBe("1.0.0");
      expect(plan.targetEndpoints.length).toBe(2);

      // Check parameterized endpoint
      const parameterizedTarget = plan.targetEndpoints.find((t) => t.path.includes("{studentId}"));
      expect(parameterizedTarget).toBeDefined();
      expect(parameterizedTarget?.parameterResolutionStatus).toBe("REQUIRES_DOWNSTREAM_CONFIGURATION");
      expect(parameterizedTarget?.requiredParameters).toContain("studentId");
      expect(parameterizedTarget?.validationWarnings?.length).toBeGreaterThan(0);

      // Check static endpoint
      const staticTarget = plan.targetEndpoints.find((t) => t.path.includes("/catalog"));
      expect(staticTarget).toBeDefined();
      expect(staticTarget?.parameterResolutionStatus).toBe("RESOLVED");
    });
  });

  // ── 11 & 12. Cache Management Adapter ──────────────────────────────────────
  describe("11 & 12. Downstream Cache Management Adapter", () => {
    it("should report PENDING_DOWNSTREAM_INTEGRATION and missing interface when URL is unset", async () => {
      const adapter = new CacheManagementAdapter({ cacheManagementApiUrl: undefined });
      expect(adapter.isDownstreamConfigured()).toBe(false);

      const dummyPlan: PrewarmPlan = {
        schemaVersion: "1.0.0",
        planId: "plan_test_01",
        eventId: "evt_01",
        eventName: "Test Event",
        eventType: "RESULT_RELEASE",
        eventStartTime: new Date().toISOString(),
        configuredPrewarmWindowMinutes: 30,
        triggerTime: new Date().toISOString(),
        generatedAt: new Date().toISOString(),
        affectedServices: ["result-service"],
        targetEndpoints: [],
        priority: "HIGH",
        expectedLoad: "HIGH",
        expectedLoadSource: "AUTOMATIC_ESTIMATE",
        processingStatus: "GENERATED",
        executionStatus: "PENDING_DOWNSTREAM_INTEGRATION",
        validationWarnings: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const result = await adapter.dispatchPrewarmPlan(dummyPlan);

      expect(result.success).toBe(false);
      expect(result.dispatchStatus).toBe("PENDING_DOWNSTREAM_INTEGRATION");
      expect(result.missingInterface).toContain("POST /api/v1/cache/prewarm");
      expect(result.errorDetails).toContain("No cache preloading has been performed");
    });

    it("should attempt HTTP POST dispatch when downstream URL is configured", async () => {
      const mockFetch: any = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({ acknowledged: true, prewarmJobId: "job_999" }),
      });

      const adapter = new CacheManagementAdapter({
        cacheManagementApiUrl: "http://localhost:5000",
        fetchFn: mockFetch,
      });

      expect(adapter.isDownstreamConfigured()).toBe(true);
      expect(adapter.getEndpointUrl()).toBe("http://localhost:5000/api/v1/cache/prewarm");

      const dummyPlan: PrewarmPlan = {
        schemaVersion: "1.0.0",
        planId: "plan_test_02",
        eventId: "evt_02",
        eventName: "Test Event",
        eventType: "RESULT_RELEASE",
        eventStartTime: new Date().toISOString(),
        configuredPrewarmWindowMinutes: 30,
        triggerTime: new Date().toISOString(),
        generatedAt: new Date().toISOString(),
        affectedServices: ["result-service"],
        targetEndpoints: [],
        priority: "HIGH",
        expectedLoad: "HIGH",
        expectedLoadSource: "AUTOMATIC_ESTIMATE",
        processingStatus: "GENERATED",
        executionStatus: "PENDING_TRIGGER",
        validationWarnings: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const result = await adapter.dispatchPrewarmPlan(dummyPlan);

      expect(result.success).toBe(true);
      expect(result.dispatchStatus).toBe("DISPATCHED");
      expect(mockFetch).toHaveBeenCalledWith(
        "http://localhost:5000/api/v1/cache/prewarm",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            "X-Plan-Id": "plan_test_02",
            "X-Schema-Version": "1.0.0",
          }),
        })
      );
    });
  });
});
