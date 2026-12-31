// ─────────────────────────────────────────────────────────────────────────────
// Calendar Parser & Ingestion Service — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Securely parses iCalendar (.ics) files, handles RFC 5545 semantics (timezones,
// all-day events, recurrences), performs domain classification heuristics,
// detects duplicates idempotently against MongoDB, and imports scheduled events.
// ─────────────────────────────────────────────────────────────────────────────

import ical, { type VEvent } from "node-ical";
import {
  EVENT_TYPE_DEFAULT_LOAD,
  type CalendarParsedEvent,
  type CalendarParseError,
  type CalendarPreviewResponse,
  type CalendarImportRequest,
  type CalendarImportResponse,
  type CalendarImportSummaryItem,
  type EventType,
  type ExpectedLoad,
  type EventPriority,
  type ScheduledEvent,
} from "@component4/shared";
import { EventRepository, type IEventRepository } from "../repositories/index.js";
import { ScheduledEventModel } from "../models/event.model.js";

export interface CalendarParserOptions {
  eventRepository?: IEventRepository;
  maxUploadSizeBytes?: number;
  maxRecurrenceOccurrences?: number;
  recurrenceHorizonDays?: number;
}

export class CalendarParserService {
  private readonly eventRepository: IEventRepository;
  private readonly maxUploadSizeBytes: number;
  private readonly maxRecurrenceOccurrences: number;
  private readonly recurrenceHorizonDays: number;

  constructor(options: CalendarParserOptions = {}) {
    this.eventRepository = options.eventRepository || new EventRepository();
    this.maxUploadSizeBytes = options.maxUploadSizeBytes ?? 5 * 1024 * 1024; // 5 MB
    this.maxRecurrenceOccurrences = options.maxRecurrenceOccurrences ?? 15;
    this.recurrenceHorizonDays = options.recurrenceHorizonDays ?? 90;
  }

  /**
   * Sanitizes untrusted string content:
   * Strips HTML tags, script blocks, dangerous URIs, and control characters.
   */
  public sanitizeText(input?: string | null): string {
    if (!input) return "";
    return input
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
      .replace(/<[^>]+>/g, "")
      .replace(/javascript:/gi, "")
      .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F]/g, "")
      .trim();
  }

  /**
   * Domain classification heuristics mapping event summary/description to shared EventType.
   */
  public classifyEvent(
    summary: string,
    description: string
  ): {
    eventType: EventType;
    expectedLoad: ExpectedLoad;
    priority: EventPriority;
    confidence: "HIGH" | "MEDIUM" | "LOW";
    source: "AUTOMATIC_HEURISTIC" | "DEFAULT_FALLBACK";
  } {
    const text = `${summary} ${description}`.toLowerCase();

    if (/\b(result|exam|examination|grade|grades|gpa|marks|transcript)\b/.test(text)) {
      return {
        eventType: "RESULT_RELEASE",
        expectedLoad: EVENT_TYPE_DEFAULT_LOAD.RESULT_RELEASE,
        priority: "HIGH",
        confidence: "HIGH",
        source: "AUTOMATIC_HEURISTIC",
      };
    }

    if (/\b(registration|register|enroll|enrollment|course add|course drop|module selection)\b/.test(text)) {
      return {
        eventType: "REGISTRATION",
        expectedLoad: EVENT_TYPE_DEFAULT_LOAD.REGISTRATION,
        priority: "HIGH",
        confidence: "HIGH",
        source: "AUTOMATIC_HEURISTIC",
      };
    }

    if (/\b(flash sale|black friday|cyber monday|mega sale|discount|clearance)\b/.test(text)) {
      return {
        eventType: "FLASH_SALE",
        expectedLoad: EVENT_TYPE_DEFAULT_LOAD.FLASH_SALE,
        priority: "CRITICAL",
        confidence: "HIGH",
        source: "AUTOMATIC_HEURISTIC",
      };
    }

    if (/\b(ticket|booking|reservation|cinema|concert|seat)\b/.test(text)) {
      return {
        eventType: "TICKET_RELEASE",
        expectedLoad: EVENT_TYPE_DEFAULT_LOAD.TICKET_RELEASE,
        priority: "HIGH",
        confidence: "HIGH",
        source: "AUTOMATIC_HEURISTIC",
      };
    }

    if (/\b(promo|campaign|promotion|voucher|special offer|launch)\b/.test(text)) {
      return {
        eventType: "PROMOTIONAL_CAMPAIGN",
        expectedLoad: EVENT_TYPE_DEFAULT_LOAD.PROMOTIONAL_CAMPAIGN,
        priority: "MEDIUM",
        confidence: "MEDIUM",
        source: "AUTOMATIC_HEURISTIC",
      };
    }

    if (/\b(payment|tuition|fee|fees|invoice|bill|penalty|deadline)\b/.test(text)) {
      return {
        eventType: "PAYMENT_DEADLINE",
        expectedLoad: EVENT_TYPE_DEFAULT_LOAD.PAYMENT_DEADLINE,
        priority: "MEDIUM",
        confidence: "MEDIUM",
        source: "AUTOMATIC_HEURISTIC",
      };
    }

    return {
      eventType: "OTHER",
      expectedLoad: EVENT_TYPE_DEFAULT_LOAD.OTHER,
      priority: "LOW",
      confidence: "LOW",
      source: "DEFAULT_FALLBACK",
    };
  }

  /**
   * Parses an iCalendar (.ics) string and checks against database for duplicates.
   */
  public async previewCalendar(
    icsContent: string,
    filename = "calendar.ics"
  ): Promise<CalendarPreviewResponse> {
    if (!icsContent || icsContent.trim().length === 0) {
      throw new Error("Calendar content is empty");
    }

    const byteLength = Buffer.byteLength(icsContent, "utf8");
    if (byteLength > this.maxUploadSizeBytes) {
      throw new Error(
        `Calendar file exceeds size limit of ${this.maxUploadSizeBytes / (1024 * 1024)}MB (was ${(
          byteLength /
          (1024 * 1024)
        ).toFixed(2)}MB)`
      );
    }

    let parsedData: Record<string, any>;
    try {
      parsedData = ical.sync.parseICS(icsContent) as Record<string, any>;
    } catch (parseErr: unknown) {
      const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
      throw new Error(`Failed to parse iCalendar format: ${msg}`);
    }

    const events: CalendarParsedEvent[] = [];
    const parseErrors: CalendarParseError[] = [];

    const now = new Date();
    const horizonEnd = new Date(now.getTime() + this.recurrenceHorizonDays * 24 * 60 * 60 * 1000);

    for (const [, item] of Object.entries(parsedData)) {
      const itemAny = item as any;
      if (!itemAny || itemAny.type !== "VEVENT") {
        continue;
      }

      const vevent = itemAny;
      const rawSummary = vevent.summary ? String(vevent.summary) : "";
      const summary = this.sanitizeText(rawSummary);
      const description = this.sanitizeText(vevent.description ? String(vevent.description) : "");
      const location = this.sanitizeText(vevent.location ? String(vevent.location) : "");
      const uid = (vevent.uid ? String(vevent.uid).trim() : `gen_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`);

      if (!summary) {
        parseErrors.push({
          externalId: uid,
          summary: "Untitled Event",
          reason: "Event is missing summary/title (SUMMARY property).",
        });
        continue;
      }

      const rawStart = vevent.start;
      const rawEnd = vevent.end;

      if (!rawStart || !(rawStart instanceof Date) || isNaN(rawStart.getTime())) {
        parseErrors.push({
          externalId: uid,
          summary,
          reason: "Event has missing or unparseable start time (DTSTART).",
        });
        continue;
      }

      // Check all-day event
      const isAllDay = Boolean(
        (vevent as any).datetype === "date" ||
        (rawStart.getHours() === 0 &&
          rawStart.getMinutes() === 0 &&
          rawStart.getSeconds() === 0 &&
          rawEnd &&
          rawEnd.getHours() === 0 &&
          rawEnd.getMinutes() === 0)
      );

      // Duration resolution
      let eventDurationMs = 60 * 60 * 1000; // default 1 hour
      if (rawEnd && rawEnd instanceof Date && !isNaN(rawEnd.getTime())) {
        eventDurationMs = rawEnd.getTime() - rawStart.getTime();
      } else if (isAllDay) {
        eventDurationMs = 24 * 60 * 60 * 1000;
      }

      if (eventDurationMs <= 0) {
        parseErrors.push({
          externalId: uid,
          summary,
          reason: "Event end time (DTEND) must be strictly later than start time (DTSTART).",
        });
        continue;
      }

      const classification = this.classifyEvent(summary, description);

      // Handle recurring events (RRULE)
      if (vevent.rrule) {
        try {
          const ruleOccurrences = vevent.rrule.between(now, horizonEnd, true);
          const occurrencesToProcess = ruleOccurrences.slice(0, this.maxRecurrenceOccurrences);

          if (occurrencesToProcess.length === 0) {
            // Include at least the base start if in future
            occurrencesToProcess.push(rawStart);
          }

          for (const occDate of occurrencesToProcess) {
            const occEnd = new Date(occDate.getTime() + eventDurationMs);
            const occurrenceId = `${uid}_${occDate.toISOString()}`;

            events.push({
              externalId: uid,
              occurrenceId,
              eventName: summary,
              eventType: classification.eventType,
              description: description || undefined,
              startTime: occDate.toISOString(),
              endTime: occEnd.toISOString(),
              timezone: (vevent as any).tzid || "UTC",
              location: location || undefined,
              isAllDay,
              isRecurring: true,
              recurrenceRule: vevent.rrule.toString(),
              expectedLoad: classification.expectedLoad,
              priority: classification.priority,
              prewarmWindowMinutes: 30,
              classificationConfidence: classification.confidence,
              classificationSource: classification.source,
              isValid: true,
              validationErrors: [],
              isDuplicate: false,
              duplicateEventId: null,
            });
          }
        } catch (rruleErr: unknown) {
          const rruleMsg = rruleErr instanceof Error ? rruleErr.message : String(rruleErr);
          parseErrors.push({
            externalId: uid,
            summary,
            reason: `Error expanding recurrence rule: ${rruleMsg}`,
          });
        }
      } else {
        // Single event
        const endTimeDate = rawEnd && !isNaN(rawEnd.getTime()) ? rawEnd : new Date(rawStart.getTime() + eventDurationMs);
        const occurrenceId = `${uid}_single`;

        events.push({
          externalId: uid,
          occurrenceId,
          eventName: summary,
          eventType: classification.eventType,
          description: description || undefined,
          startTime: rawStart.toISOString(),
          endTime: endTimeDate.toISOString(),
          timezone: (vevent as any).tzid || "UTC",
          location: location || undefined,
          isAllDay,
          isRecurring: false,
          recurrenceRule: null,
          expectedLoad: classification.expectedLoad,
          priority: classification.priority,
          prewarmWindowMinutes: 30,
          classificationConfidence: classification.confidence,
          classificationSource: classification.source,
          isValid: true,
          validationErrors: [],
          isDuplicate: false,
          duplicateEventId: null,
        });
      }
    }

    // Step 2: Check duplicates in MongoDB
    let duplicateCount = 0;
    for (const ev of events) {
      try {
        const query: any = {
          $or: [
            { externalId: ev.externalId, occurrenceId: ev.occurrenceId },
            { eventName: ev.eventName, startTime: new Date(ev.startTime) },
          ],
        };

        const existingDoc = await ScheduledEventModel.findOne(query).select("eventId status").lean();
        if (existingDoc) {
          ev.isDuplicate = true;
          ev.duplicateEventId = existingDoc.eventId;
          duplicateCount++;
        }
      } catch {
        // Graceful fallback if query fails
      }
    }

    return {
      filename,
      totalFound: events.length + parseErrors.length,
      validCount: events.length,
      invalidCount: parseErrors.length,
      duplicateCount,
      events,
      parseErrors,
    };
  }

  /**
   * Imports calendar events into MongoDB ScheduledEvent storage.
   */
  public async importCalendar(request: CalendarImportRequest): Promise<CalendarImportResponse> {
    let candidateEvents: CalendarParsedEvent[] = [];

    if (request.events && request.events.length > 0) {
      // User submitted pre-viewed/edited items
      candidateEvents = request.events.map((item) => ({
        externalId: item.externalId,
        occurrenceId: item.occurrenceId,
        eventName: this.sanitizeText(item.eventName),
        eventType: item.eventType || request.defaultEventType || "OTHER",
        description: this.sanitizeText(item.description),
        startTime: item.startTime,
        endTime: item.endTime,
        timezone: item.timezone || "UTC",
        location: this.sanitizeText(item.location),
        isAllDay: false,
        isRecurring: Boolean(item.recurrenceRule),
        recurrenceRule: item.recurrenceRule || null,
        expectedLoad: item.expectedLoad || request.defaultExpectedLoad || "MEDIUM",
        priority: item.priority || "MEDIUM",
        prewarmWindowMinutes:
          typeof item.prewarmWindowMinutes === "number"
            ? item.prewarmWindowMinutes
            : request.defaultPrewarmWindowMinutes ?? 30,
        classificationConfidence: "HIGH",
        classificationSource: "MANUAL_REVIEW",
        isValid: true,
        validationErrors: [],
        isDuplicate: false,
        duplicateEventId: null,
      }));
    } else if (request.icsContent) {
      const preview = await this.previewCalendar(request.icsContent, request.filename);
      candidateEvents = preview.events;
    } else {
      throw new Error("Either icsContent or events must be provided for calendar import");
    }

    const skipDuplicates = request.skipDuplicates ?? true;
    const summaryDetails: CalendarImportSummaryItem[] = [];
    const importedEvents: ScheduledEvent[] = [];
    let imported = 0;
    let skipped = 0;
    let updated = 0;
    let rejected = 0;

    for (const item of candidateEvents) {
      // Validate startTime < endTime
      const startMs = new Date(item.startTime).getTime();
      const endMs = new Date(item.endTime).getTime();
      if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
        rejected++;
        summaryDetails.push({
          externalId: item.externalId,
          occurrenceId: item.occurrenceId,
          eventName: item.eventName,
          status: "REJECTED",
          reason: "endTime must be strictly later than startTime",
        });
        continue;
      }

      // Check existing duplicate in MongoDB
      const existingDoc = await ScheduledEventModel.findOne({
        $or: [
          { externalId: item.externalId, occurrenceId: item.occurrenceId },
          { eventName: item.eventName, startTime: new Date(item.startTime) },
        ],
      });

      if (existingDoc) {
        if (skipDuplicates) {
          skipped++;
          summaryDetails.push({
            externalId: item.externalId,
            occurrenceId: item.occurrenceId,
            eventName: item.eventName,
            status: "SKIPPED",
            eventId: existingDoc.eventId,
            reason: `Duplicate event already exists in database (Event ID: ${existingDoc.eventId}).`,
          });
          continue;
        } else {
          // Update existing
          existingDoc.eventName = item.eventName;
          existingDoc.eventType = item.eventType;
          existingDoc.description = item.description;
          existingDoc.startTime = new Date(item.startTime);
          existingDoc.endTime = new Date(item.endTime);
          existingDoc.prewarmWindowMinutes = item.prewarmWindowMinutes;
          existingDoc.expectedLoad = item.expectedLoad;
          existingDoc.priority = item.priority;
          existingDoc.location = item.location;
          existingDoc.recurrenceRule = item.recurrenceRule || undefined;
          existingDoc.source = "CALENDAR_IMPORT";
          await existingDoc.save();

          updated++;
          const mapped = existingDoc.toScheduledEvent();
          importedEvents.push(mapped);
          summaryDetails.push({
            externalId: item.externalId,
            occurrenceId: item.occurrenceId,
            eventName: item.eventName,
            status: "UPDATED",
            eventId: existingDoc.eventId,
          });
          continue;
        }
      }

      // Create new event
      try {
        const created = await this.eventRepository.create({
          eventName: item.eventName,
          eventType: item.eventType,
          description: item.description,
          startTime: item.startTime,
          endTime: item.endTime,
          expectedLoad: item.expectedLoad,
          priority: item.priority,
          prewarmWindowMinutes: item.prewarmWindowMinutes,
          externalId: item.externalId,
          occurrenceId: item.occurrenceId,
          recurrenceRule: item.recurrenceRule || undefined,
          location: item.location,
          source: "CALENDAR_IMPORT",
        });

        imported++;
        importedEvents.push(created);
        summaryDetails.push({
          externalId: item.externalId,
          occurrenceId: item.occurrenceId,
          eventName: item.eventName,
          status: "IMPORTED",
          eventId: created.eventId,
        });
      } catch (saveErr: unknown) {
        rejected++;
        const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
        summaryDetails.push({
          externalId: item.externalId,
          occurrenceId: item.occurrenceId,
          eventName: item.eventName,
          status: "REJECTED",
          reason: msg,
        });
      }
    }

    return {
      totalProcessed: candidateEvents.length,
      imported,
      skipped,
      updated,
      rejected,
      importedEvents,
      summaryDetails,
    };
  }
}
