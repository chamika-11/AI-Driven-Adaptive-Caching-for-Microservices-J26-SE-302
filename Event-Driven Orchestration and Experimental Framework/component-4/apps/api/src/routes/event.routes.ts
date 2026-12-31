// ─────────────────────────────────────────────────────────────────────────────
// Event Management Routes — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Mount path: /api/events
// ─────────────────────────────────────────────────────────────────────────────

import { Router } from "express";
import { asyncHandler } from "../middleware/index.js";
import {
  EventController,
  PrewarmController,
  CalendarController,
} from "../controllers/index.js";

/**
 * Factory creating an Express router for Event Management endpoints.
 * Supports controller dependency injection for testing.
 */
export function createEventRouter(
  controller: EventController = new EventController(),
  prewarmController: PrewarmController = new PrewarmController(),
  calendarController: CalendarController = new CalendarController()
): Router {
  const router = Router();

  // Calendar upload, preview, and extraction endpoints (must be before /:eventId)
  router.post("/calendar/preview", asyncHandler(calendarController.preview));
  router.post("/calendar/import", asyncHandler(calendarController.import));

  // Event CRUD endpoints
  router.post("/", asyncHandler(controller.create));
  router.get("/", asyncHandler(controller.list));
  router.get("/:eventId", asyncHandler(controller.getById));
  router.patch("/:eventId", asyncHandler(controller.update));
  router.post("/:eventId/cancel", asyncHandler(controller.cancel));
  router.delete("/:eventId", asyncHandler(controller.delete));

  // Prewarm readiness and plan endpoints scoped to event
  router.get("/:eventId/readiness", asyncHandler(prewarmController.getReportByEventId));
  router.get("/:eventId/plan", asyncHandler(prewarmController.getPlanByEventId));
  router.get("/:eventId/prewarm-status", asyncHandler(prewarmController.getStatusByEventId));
  router.post("/:eventId/trigger-prewarm", asyncHandler(prewarmController.triggerManualPrewarm));

  return router;
}

export const eventRouter = createEventRouter();
