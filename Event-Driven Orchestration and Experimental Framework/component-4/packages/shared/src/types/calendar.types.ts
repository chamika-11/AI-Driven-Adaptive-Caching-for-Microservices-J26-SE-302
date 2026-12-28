// ─────────────────────────────────────────────────────────────────────────────
// Calendar Data Types — Component 4
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Shared contracts for iCalendar (.ics) parsing, previewing, and importing.
// ─────────────────────────────────────────────────────────────────────────────

import type { EventPriority, EventType, ExpectedLoad, ScheduledEvent } from "./event.types.js";

export type CalendarClassificationSource =
  | "AUTOMATIC_HEURISTIC"
  | "DEFAULT_FALLBACK"
  | "MANUAL_REVIEW";

export interface CalendarParsedEvent {
  externalId: string;
  occurrenceId?: string;
  eventName: string;
  eventType: EventType;
  description?: string;
  startTime: string; // ISO 8601
  endTime: string;   // ISO 8601
  timezone?: string;
  location?: string;
  isAllDay: boolean;
  isRecurring: boolean;
  recurrenceRule?: string | null;
  expectedLoad?: ExpectedLoad;
  priority?: EventPriority;
  prewarmWindowMinutes: number;
  classificationConfidence: "HIGH" | "MEDIUM" | "LOW";
  classificationSource: CalendarClassificationSource;
  isValid: boolean;
  validationErrors: string[];
  isDuplicate: boolean;
  duplicateEventId?: string | null;
}

export interface CalendarParseError {
  externalId?: string;
  summary?: string;
  reason: string;
  line?: number;
}

export interface CalendarPreviewResponse {
  filename?: string;
  totalFound: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  events: CalendarParsedEvent[];
  parseErrors: CalendarParseError[];
}

export interface CalendarImportItemInput {
  externalId: string;
  occurrenceId?: string;
  eventName: string;
  eventType: EventType;
  description?: string;
  startTime: string;
  endTime: string;
  timezone?: string;
  location?: string;
  recurrenceRule?: string;
  expectedLoad?: ExpectedLoad;
  priority?: EventPriority;
  prewarmWindowMinutes: number;
}

export interface CalendarImportRequest {
  icsContent?: string;
  filename?: string;
  defaultEventType?: EventType;
  defaultExpectedLoad?: ExpectedLoad;
  defaultPrewarmWindowMinutes?: number;
  skipDuplicates?: boolean;
  events?: CalendarImportItemInput[];
}

export interface CalendarImportSummaryItem {
  externalId: string;
  occurrenceId?: string;
  eventName: string;
  status: "IMPORTED" | "SKIPPED" | "UPDATED" | "REJECTED";
  eventId?: string;
  reason?: string;
}

export interface CalendarImportResponse {
  totalProcessed: number;
  imported: number;
  skipped: number;
  updated: number;
  rejected: number;
  importedEvents: ScheduledEvent[];
  summaryDetails: CalendarImportSummaryItem[];
}
