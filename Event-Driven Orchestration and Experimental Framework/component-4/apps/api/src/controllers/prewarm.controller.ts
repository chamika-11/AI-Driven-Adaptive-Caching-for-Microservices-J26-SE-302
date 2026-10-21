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

  private validateEventId(id: unknown): string {
    if (!id || typeof id !== "string" || id.trim() === "") {
      throw new BadRequestError("Invalid or missing eventId parameter");
    }
    return id.trim();
  }
}
