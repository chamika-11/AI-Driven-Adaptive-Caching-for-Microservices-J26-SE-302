// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Readiness Routes — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Mount path: /api/prewarm
// ─────────────────────────────────────────────────────────────────────────────

import { Router } from "express";
import { asyncHandler } from "../middleware/index.js";
import { PrewarmController } from "../controllers/index.js";

export function createPrewarmRouter(
  controller: PrewarmController = new PrewarmController()
): Router {
  const router = Router();

  router.get("/reports", asyncHandler(controller.listReports));
  router.get("/reports/:eventId", asyncHandler(controller.getReportByEventId));
  router.get("/status/:eventId", asyncHandler(controller.getStatusByEventId));
  router.post("/trigger/:eventId", asyncHandler(controller.triggerManualPrewarm));
  router.get("/plans/:planId", asyncHandler(controller.getPlanById));
  router.get("/plans/by-event/:eventId", asyncHandler(controller.getPlanByEventId));

  return router;
}

export const prewarmRouter = createPrewarmRouter();
