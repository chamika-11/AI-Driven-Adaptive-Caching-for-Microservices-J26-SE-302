// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Controller — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// HTTP controllers exposing prewarm readiness reports and processing status.
// ─────────────────────────────────────────────────────────────────────────────

import type { Request, Response } from "express";
import {
  PrewarmService,
  type IPrewarmService,
} from "../services/index.js";
import { BadRequestError } from "../errors/index.js";

export class PrewarmController {
  private readonly prewarmService: IPrewarmService;

  constructor(prewarmService: IPrewarmService = new PrewarmService()) {
    this.prewarmService = prewarmService;
  }

  /**
   * GET /api/events/:eventId/readiness or /api/prewarm/reports/:eventId
   * Retrieves the detailed prewarm readiness report for an event.
   */
  public getReportByEventId = async (req: Request, res: Response): Promise<void> => {
    const eventId = this.validateEventId(req.params.eventId);
    const report = await this.prewarmService.getReportByEventId(eventId);
    res.status(200).json({
      success: true,
      report,
    });
  };

  /**
   * GET /api/prewarm/status/:eventId
   * Retrieves prewarm trigger status and report summary for a scheduled event.
   */
  public getStatusByEventId = async (req: Request, res: Response): Promise<void> => {
    const eventId = this.validateEventId(req.params.eventId);
    const status = await this.prewarmService.getPrewarmStatus(eventId);
    res.status(200).json({
      success: true,
      ...status,
    });
  };

  /**
   * GET /api/prewarm/reports
   * Lists recent readiness reports with pagination and filtering.
   */
  public listReports = async (req: Request, res: Response): Promise<void> => {
    const query = {
      page: req.query.page ? Number(req.query.page) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
      status: req.query.status as any,
      eventId: req.query.eventId as string,
    };

    const response = await this.prewarmService.listReports(query);
    res.status(200).json({
      success: true,
      ...response,
    });
  };

  /**
   * POST /api/events/:eventId/trigger-prewarm or /api/prewarm/trigger/:eventId
   * Manually triggers analysis for demonstration or troubleshooting, reusing the same pipeline.
   */
  public triggerManualPrewarm = async (req: Request, res: Response): Promise<void> => {
    const eventId = this.validateEventId(req.params.eventId);
    const report = await this.prewarmService.triggerManualPrewarm(eventId);
    res.status(200).json({
      success: true,
      message: `Prewarm readiness analysis completed for event '${eventId}'.`,
      report,
    });
  };

  /**
   * GET /api/events/:eventId/plan or /api/prewarm/plans/by-event/:eventId
   * Retrieves the generated Prewarm Plan for an event.
   */
  public getPlanByEventId = async (req: Request, res: Response): Promise<void> => {
    const eventId = this.validateEventId(req.params.eventId);
    const plan = await this.prewarmService.getPlanByEventId(eventId);
    if (!plan) {
      res.status(404).json({
        success: false,
        message: `No prewarm plan found for event '${eventId}'. Prewarm trigger may not have occurred yet.`,
      });
      return;
    }
    res.status(200).json({
      success: true,
      plan,
    });
  };

  /**
   * GET /api/prewarm/plans/:planId
   * Retrieves a specific prewarm plan by planId.
   */
  public getPlanById = async (req: Request, res: Response): Promise<void> => {
    const rawPlanId = req.params.planId;
    const planId = (Array.isArray(rawPlanId) ? rawPlanId[0] : rawPlanId || "").trim();
    if (!planId) {
      throw new BadRequestError("Invalid or missing planId parameter");
    }
    const plan = await this.prewarmService.getPlanById(planId);
    if (!plan) {
      res.status(404).json({
        success: false,
        message: `Prewarm plan '${planId}' was not found.`,
      });
      return;
    }
    res.status(200).json({
      success: true,
      plan,
    });
  };

  private validateEventId(id: unknown): string {
    if (!id || typeof id !== "string" || id.trim() === "") {
      throw new BadRequestError("Invalid or missing eventId parameter");
    }
    return id.trim();
  }
}
