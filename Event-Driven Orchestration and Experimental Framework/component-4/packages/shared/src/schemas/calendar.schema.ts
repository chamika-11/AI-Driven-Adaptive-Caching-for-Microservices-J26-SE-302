// ─────────────────────────────────────────────────────────────────────────────
// Calendar Validation Schemas — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
// ─────────────────────────────────────────────────────────────────────────────

import { z } from "zod";
import {
  EventTypeSchema,
  ExpectedLoadSchema,
  EventPrioritySchema,
  IsoDatetimeStringSchema,
  PREWARM_WINDOW_MIN_MINUTES,
  PREWARM_WINDOW_MAX_MINUTES,
} from "./event.schema.js";

export const CalendarPreviewRequestSchema = z
  .object({
    icsContent: z.string({
      required_error: "icsContent is required",
      invalid_type_error: "icsContent must be a string",
    }).min(1, "icsContent cannot be empty"),
    filename: z.string().optional(),
    defaultEventType: EventTypeSchema.optional(),
    defaultExpectedLoad: ExpectedLoadSchema.optional(),
    defaultPrewarmWindowMinutes: z
      .number()
      .int()
      .min(PREWARM_WINDOW_MIN_MINUTES)
      .max(PREWARM_WINDOW_MAX_MINUTES)
      .optional(),
  })
  .strict();

export const CalendarImportItemInputSchema = z
  .object({
    externalId: z.string().min(1, "externalId is required"),
    occurrenceId: z.string().optional(),
    eventName: z.string().min(1, "eventName is required").max(100),
    eventType: EventTypeSchema,
    description: z.string().max(1000).optional(),
    startTime: IsoDatetimeStringSchema,
    endTime: IsoDatetimeStringSchema,
    timezone: z.string().optional(),
    location: z.string().max(500).optional(),
    recurrenceRule: z.string().optional(),
    expectedLoad: ExpectedLoadSchema.optional(),
    priority: EventPrioritySchema.optional(),
    prewarmWindowMinutes: z
      .number()
      .int()
      .min(PREWARM_WINDOW_MIN_MINUTES)
      .max(PREWARM_WINDOW_MAX_MINUTES),
  })
  .refine(
    (item) => new Date(item.endTime).getTime() > new Date(item.startTime).getTime(),
    {
      message: "endTime must be later than startTime",
      path: ["endTime"],
    }
  );

export const CalendarImportRequestSchema = z
  .object({
    icsContent: z.string().optional(),
    filename: z.string().optional(),
    defaultEventType: EventTypeSchema.optional(),
    defaultExpectedLoad: ExpectedLoadSchema.optional(),
    defaultPrewarmWindowMinutes: z
      .number()
      .int()
      .min(PREWARM_WINDOW_MIN_MINUTES)
      .max(PREWARM_WINDOW_MAX_MINUTES)
      .optional(),
    skipDuplicates: z.boolean().default(true).optional(),
    events: z.array(CalendarImportItemInputSchema).optional(),
  })
  .strict()
  .refine(
    (data) => !!data.icsContent || (Array.isArray(data.events) && data.events.length > 0),
    {
      message: "Either icsContent or a non-empty events array must be provided",
      path: ["icsContent"],
    }
  );
