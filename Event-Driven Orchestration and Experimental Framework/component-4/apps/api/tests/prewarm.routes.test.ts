// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Readiness REST API Route Tests — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Tests Express endpoints under /api/prewarm and /api/events/:eventId/readiness
// using Supertest with injected mock services.
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import express from "express";
import { createPrewarmRouter } from "../src/routes/prewarm.routes.js";
import { createEventRouter } from "../src/routes/event.routes.js";
import { PrewarmController } from "../src/controllers/prewarm.controller.js";
import { EventController } from "../src/controllers/event.controller.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import { NotFoundError } from "../src/errors/index.js";
import type { EventPrewarmReport } from "@component4/shared";

describe("Prewarm Readiness REST API Routes", () => {
  let app: express.Express;
  let mockPrewarmService: any;
  let mockEventService: any;

  const sampleReport: EventPrewarmReport = {
    reportId: "rep_test_001",
    eventId: "evt_exam_2026",
    eventName: "Final Examination",
    eventType: "RESULT_RELEASE",
    eventStartTime: "2026-11-20T09:00:00.000Z",
    eventEndTime: "2026-11-20T17:00:00.000Z",
    prewarmWindowMinutes: 30,
    triggerTime: "2026-11-20T08:30:00.000Z",
    triggeredAt: "2026-11-20T08:30:00.000Z",
    processingStatus: "READY",
    readinessStatus: "READY_FOR_DOWNSTREAM_CONSUMPTION",
    affectedServices: ["academic-portal", "grade-service"],
    affectedEndpoints: [
      {
        endpointId: "ep_1",
        serviceName: "grade-service",
        path: "/api/v1/students/grades",
        httpMethod: "GET",
        relevance: "HIGH",
        reason: "Heavy read requests during release",
        evidence: ["grades", "exam"],
        retrievalScore: 0.88,
      },
    ],
    featureVector: {
      featureId: "feat_001",
      eventFeatures: { temporalStatus: "UPCOMING" },
    },
    retrievalStrategy: "transparent-keyword-weighted",
    evidence: ["1 endpoint assessed"],
    limitations: [],
    retryCount: 0,
    createdAt: "2026-11-20T08:30:01.000Z",
    updatedAt: "2026-11-20T08:30:01.000Z",
  };

  beforeEach(() => {
    mockPrewarmService = {
      getReportByEventId: vi.fn().mockImplementation((id: string) => {
        if (id === "evt_exam_2026") return Promise.resolve(sampleReport);
        throw new NotFoundError(`Prewarm report for event '${id}' not found`);
      }),
      getPrewarmStatus: vi.fn().mockResolvedValue({
        eventId: "evt_exam_2026",
        eventName: "Final Examination",
        isDue: true,
        triggerTime: "2026-11-20T08:30:00.000Z",
        prewarmWindowMinutes: 30,
        processingStatus: "READY",
        readinessStatus: "READY_FOR_DOWNSTREAM_CONSUMPTION",
        report: sampleReport,
      }),
      listReports: vi.fn().mockResolvedValue({
        reports: [sampleReport],
        pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
      }),
      triggerManualPrewarm: vi.fn().mockResolvedValue(sampleReport),
    };

    mockEventService = {
      getEventById: vi.fn().mockResolvedValue({ eventId: "evt_exam_2026" }),
    };

    const prewarmController = new PrewarmController(mockPrewarmService);
    const eventController = new EventController(mockEventService);

    app = express();
    app.use(express.json());
    app.use("/api/prewarm", createPrewarmRouter(prewarmController));
    app.use("/api/events", createEventRouter(eventController, prewarmController));
    app.use(errorHandler);
  });

  describe("GET /api/events/:eventId/readiness", () => {
    it("should return 200 with readiness report for existing event", async () => {
      const res = await request(app).get("/api/events/evt_exam_2026/readiness");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.report.reportId).toBe("rep_test_001");
      expect(res.body.report.processingStatus).toBe("READY");
      expect(res.body.report.readinessStatus).toBe("READY_FOR_DOWNSTREAM_CONSUMPTION");
      expect(res.body.report.affectedEndpoints.length).toBe(1);
    });

    it("should return 404 when report does not exist for event", async () => {
      const res = await request(app).get("/api/events/evt_non_existent/readiness");

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Not Found");
      expect(res.body.statusCode).toBe(404);
      expect(res.body.message).toContain("not found");
    });
  });

  describe("GET /api/events/:eventId/prewarm-status", () => {
    it("should return trigger calculations and current readiness status", async () => {
      const res = await request(app).get("/api/events/evt_exam_2026/prewarm-status");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.isDue).toBe(true);
      expect(res.body.triggerTime).toBe("2026-11-20T08:30:00.000Z");
      expect(res.body.processingStatus).toBe("READY");
    });
  });

  describe("POST /api/events/:eventId/trigger-prewarm", () => {
    it("should manually trigger prewarm pipeline and return completed report", async () => {
      const res = await request(app).post("/api/events/evt_exam_2026/trigger-prewarm");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.report.reportId).toBe("rep_test_001");
      expect(mockPrewarmService.triggerManualPrewarm).toHaveBeenCalledWith("evt_exam_2026");
    });
  });

  describe("GET /api/prewarm/reports", () => {
    it("should return paginated list of readiness reports", async () => {
      const res = await request(app).get("/api/prewarm/reports?page=1&limit=10");

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.reports).toHaveLength(1);
      expect(res.body.pagination.total).toBe(1);
    });
  });
});
