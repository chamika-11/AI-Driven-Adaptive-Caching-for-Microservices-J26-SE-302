// ─────────────────────────────────────────────────────────────────────────────
// Calendar Controller — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Exposes HTTP endpoints for iCalendar previewing and importing.
// ─────────────────────────────────────────────────────────────────────────────

import type { Request, Response } from "express";
import {
  CalendarParserService,
} from "../services/calendar-parser.service.js";
import { BadRequestError } from "../errors/index.js";

export class CalendarController {
  private readonly calendarParserService: CalendarParserService;

  constructor(calendarParserService: CalendarParserService = new CalendarParserService()) {
    this.calendarParserService = calendarParserService;
  }

  /**
   * POST /api/events/calendar/preview
   * Previews and validates calendar events without storing in database.
   */
  public preview = async (req: Request, res: Response): Promise<void> => {
    let icsContent = "";
    let filename = "calendar.ics";

    if (typeof req.body === "string") {
      icsContent = req.body;
    } else if (req.body && typeof req.body === "object") {
      icsContent = req.body.icsContent || req.body.content || "";
      filename = req.body.filename || filename;
    }

    if (!icsContent || icsContent.trim().length === 0) {
      throw new BadRequestError("Calendar content (icsContent) is required");
    }

    const preview = await this.calendarParserService.previewCalendar(icsContent, filename);
    res.status(200).json({
      success: true,
      ...preview,
    });
  };

  /**
   * POST /api/events/calendar/import
   * Imports valid calendar events into MongoDB.
   */
  public import = async (req: Request, res: Response): Promise<void> => {
    const body = req.body;
    if (!body || (typeof body !== "object" && typeof body !== "string")) {
      throw new BadRequestError("Invalid request body for calendar import");
    }

    const request = typeof body === "string" ? { icsContent: body } : body;
    const result = await this.calendarParserService.importCalendar(request);

    res.status(201).json({
      success: true,
      ...result,
    });
  };
}
