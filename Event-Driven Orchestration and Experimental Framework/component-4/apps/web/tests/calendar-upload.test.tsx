import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CalendarUploadModal } from "../src/components/dashboard/CalendarUploadModal.js";
import { previewCalendar, importCalendar } from "../src/services/events.service.js";

vi.mock("../src/services/events.service.js", () => ({
  previewCalendar: vi.fn(),
  importCalendar: vi.fn(),
}));

describe("CalendarUploadModal", () => {
  const mockOnClose = vi.fn();
  const mockOnImportSuccess = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders upload modal in upload step when open", () => {
    render(
      <CalendarUploadModal
        isOpen={true}
        onClose={mockOnClose}
        onImportSuccess={mockOnImportSuccess}
      />
    );

    expect(screen.getByRole("heading", { level: 2, name: /import icalendar \(\.ics\)/i })).toBeInTheDocument();
    expect(screen.getByText(/upload scheduled business events/i)).toBeInTheDocument();
  });

  it("does not render when isOpen is false", () => {
    render(
      <CalendarUploadModal
        isOpen={false}
        onClose={mockOnClose}
        onImportSuccess={mockOnImportSuccess}
      />
    );

    expect(screen.queryByText(/import icalendar/i)).not.toBeInTheDocument();
  });

  it("handles file selection and previews extracted events", async () => {
    const mockPreviewData = {
      totalFound: 1,
      validCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      events: [
        {
          externalId: "exam-2026-001@university.edu",
          occurrenceId: "exam-2026-001@university.edu_2026-11-15T09:00:00.000Z",
          eventName: "Semester 1 Examination Results Release",
          description: "Final exam grading release for all faculties.",
          eventType: "RESULT_RELEASE",
          startTime: "2026-11-15T09:00:00.000Z",
          endTime: "2026-11-15T17:00:00.000Z",
          timezone: "UTC",
          location: "Student Information Portal",
          isAllDay: false,
          isRecurring: false,
          classificationConfidence: "HIGH" as const,
          classificationSource: "AUTOMATIC_HEURISTIC" as const,
          isValid: true,
          validationErrors: [],
          isDuplicate: false,
          prewarmWindowMinutes: 30,
        },
      ],
      parseErrors: [],
    };

    vi.mocked(previewCalendar).mockResolvedValueOnce(mockPreviewData as any);

    render(
      <CalendarUploadModal
        isOpen={true}
        onClose={mockOnClose}
        onImportSuccess={mockOnImportSuccess}
      />
    );

    const file = new File(
      ["BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nSUMMARY:Exam Results\nEND:VEVENT\nEND:VCALENDAR"],
      "calendar.ics",
      { type: "text/calendar" }
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(previewCalendar).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/semester 1 examination results release/i)).toBeInTheDocument();
    });

    const confirmBtn = screen.getByRole("button", { name: /confirm & import \(1\)/i });
    expect(confirmBtn).toBeInTheDocument();
  });

  it("submits confirmed import and displays summary", async () => {
    const mockPreviewData = {
      totalFound: 1,
      validCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      events: [
        {
          externalId: "reg-2026-002",
          occurrenceId: "reg-2026-002_2026-11-20T08:00:00.000Z",
          eventName: "Module Registration",
          description: "Online course registration portal open.",
          eventType: "REGISTRATION",
          startTime: "2026-11-20T08:00:00.000Z",
          endTime: "2026-11-20T16:00:00.000Z",
          isAllDay: false,
          isRecurring: false,
          classificationConfidence: "HIGH" as const,
          classificationSource: "AUTOMATIC_HEURISTIC" as const,
          isValid: true,
          validationErrors: [],
          isDuplicate: false,
          prewarmWindowMinutes: 30,
        },
      ],
      parseErrors: [],
    };

    const mockImportResponse = {
      totalProcessed: 1,
      imported: 1,
      skipped: 0,
      updated: 0,
      rejected: 0,
      importedEvents: [],
      summaryDetails: [
        {
          eventName: "Module Registration",
          externalId: "reg-2026-002",
          status: "IMPORTED" as const,
          eventId: "mongo-event-id-123",
        },
      ],
    };

    vi.mocked(previewCalendar).mockResolvedValueOnce(mockPreviewData as any);
    vi.mocked(importCalendar).mockResolvedValueOnce(mockImportResponse as any);

    render(
      <CalendarUploadModal
        isOpen={true}
        onClose={mockOnClose}
        onImportSuccess={mockOnImportSuccess}
      />
    );

    const file = new File(["test ics content"], "test.ics", { type: "text/calendar" });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText(/module registration/i)).toBeInTheDocument();
    });

    const confirmBtn = screen.getByRole("button", { name: /confirm & import \(1\)/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(importCalendar).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/calendar import completed/i)).toBeInTheDocument();
      expect(screen.getByText(/imported:/i)).toBeInTheDocument();
    });

    const finishBtn = screen.getByRole("button", { name: /done & view dashboard/i });
    fireEvent.click(finishBtn);
    expect(mockOnImportSuccess).toHaveBeenCalledTimes(1);
    expect(mockOnClose).toHaveBeenCalledTimes(1);
  });
});
