// ─────────────────────────────────────────────────────────────────────────────
// Calendar Upload & Import Modal — Component 4 Web
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Allows users to drag-and-drop or select an iCalendar (.ics) file, previews
// extracted events with heuristic domain classification and duplicate detection,
// lets users review/adjust classifications, and confirms import into MongoDB.
// ─────────────────────────────────────────────────────────────────────────────

import React, { useState, useRef } from "react";
import {
  EVENT_TYPES,
  EXPECTED_LOADS,
  type CalendarParsedEvent,
  type CalendarPreviewResponse,
  type CalendarImportResponse,
  type EventType,
  type ExpectedLoad,
} from "@component4/shared";
import { previewCalendar, importCalendar } from "../../services/events.service.js";

interface CalendarUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportSuccess: () => void;
}

export const CalendarUploadModal: React.FC<CalendarUploadModalProps> = ({
  isOpen,
  onClose,
  onImportSuccess,
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [fileContent, setFileContent] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Preview state
  const [previewData, setPreviewData] = useState<CalendarPreviewResponse | null>(null);
  const [editableEvents, setEditableEvents] = useState<CalendarParsedEvent[]>([]);
  const [skipDuplicates, setSkipDuplicates] = useState<boolean>(true);

  // Import result state
  const [importResult, setImportResult] = useState<CalendarImportResponse | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const resetState = () => {
    setFile(null);
    setFileContent("");
    setError(null);
    setPreviewData(null);
    setEditableEvents([]);
    setImportResult(null);
    setIsLoading(false);
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;
    processSelectedFile(selected);
  };

  const processSelectedFile = (selected: File) => {
    setError(null);
    setImportResult(null);
    setPreviewData(null);

    if (!selected.name.toLowerCase().endsWith(".ics")) {
      setError("Please select a valid iCalendar file (.ics).");
      return;
    }

    if (selected.size > 5 * 1024 * 1024) {
      setError("File size exceeds maximum allowed limit of 5MB.");
      return;
    }

    setFile(selected);
    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result as string;
      setFileContent(text);
      await runPreview(text, selected.name);
    };
    reader.onerror = () => {
      setError("Failed to read the selected file.");
    };
    reader.readAsText(selected);
  };

  const runPreview = async (content: string, filename: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const preview = await previewCalendar(content, filename);
      setPreviewData(preview);
      setEditableEvents(preview.events);
    } catch (err: any) {
      setError(err?.message || "Failed to parse calendar file");
    } finally {
      setIsLoading(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile) {
      processSelectedFile(droppedFile);
    }
  };

  const handleEventTypeChange = (index: number, newType: EventType) => {
    setEditableEvents((prev) => {
      const updated = [...prev];
      updated[index] = { ...updated[index], eventType: newType };
      return updated;
    });
  };

  const handlePrewarmMinutesChange = (index: number, minutes: number) => {
    setEditableEvents((prev) => {
      const updated = [...prev];
      updated[index] = {
        ...updated[index],
        prewarmWindowMinutes: Math.max(0, Math.min(10080, minutes)),
      };
      return updated;
    });
  };

  const handleConfirmImport = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const importPayload = {
        skipDuplicates,
        filename: file?.name || "calendar.ics",
        events: editableEvents.map((ev) => ({
          externalId: ev.externalId,
          occurrenceId: ev.occurrenceId,
          eventName: ev.eventName,
          eventType: ev.eventType,
          description: ev.description,
          startTime: ev.startTime,
          endTime: ev.endTime,
          timezone: ev.timezone,
          location: ev.location,
          recurrenceRule: ev.recurrenceRule || undefined,
          expectedLoad: ev.expectedLoad,
          priority: ev.priority,
          prewarmWindowMinutes: ev.prewarmWindowMinutes,
        })),
      };

      const result = await importCalendar(importPayload);
      setImportResult(result);
      onImportSuccess();
    } catch (err: any) {
      setError(err?.message || "Failed to import calendar events");
    } finally {
      setIsLoading(false);
    }
  };

  const formatDateTime = (isoString: string) => {
    try {
      const d = new Date(isoString);
      return d.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      });
    } catch {
      return isoString;
    }
  };

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="modal-container calendar-modal"
        style={{ maxWidth: "880px", width: "95%" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h2 className="modal-title">📅 Import iCalendar (.ics)</h2>
            <p className="modal-subtitle">
              Upload scheduled business events for automatic endpoint intelligence and cache prewarming.
            </p>
          </div>
          <button className="modal-close-btn" onClick={handleClose}>
            ✕
          </button>
        </div>

        <div className="modal-body" style={{ maxHeight: "75vh", overflowY: "auto" }}>
          {error && (
            <div className="alert alert-error" style={{ marginBottom: "1rem" }}>
              <span>⚠️ {error}</span>
            </div>
          )}

          {/* Import Result Screen */}
          {importResult ? (
            <div className="import-success-view">
              <div
                className="status-banner"
                style={{
                  background: "rgba(16, 185, 129, 0.1)",
                  border: "1px solid rgba(16, 185, 129, 0.3)",
                  borderRadius: "8px",
                  padding: "1rem",
                  marginBottom: "1.5rem",
                  color: "#10b981",
                }}
              >
                <h3 style={{ margin: "0 0 0.5rem 0", fontSize: "1.1rem" }}>
                  🎉 Calendar Import Completed
                </h3>
                <div style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap", fontSize: "0.9rem" }}>
                  <span>
                    <strong>Processed:</strong> {importResult.totalProcessed}
                  </span>
                  <span>
                    <strong>Imported:</strong> {importResult.imported}
                  </span>
                  <span>
                    <strong>Skipped (Duplicates):</strong> {importResult.skipped}
                  </span>
                  {importResult.updated > 0 && (
                    <span>
                      <strong>Updated:</strong> {importResult.updated}
                    </span>
                  )}
                  {importResult.rejected > 0 && (
                    <span style={{ color: "#ef4444" }}>
                      <strong>Rejected:</strong> {importResult.rejected}
                    </span>
                  )}
                </div>
              </div>

              <h4 style={{ margin: "1rem 0 0.5rem 0", fontSize: "0.95rem" }}>
                Imported Event Details:
              </h4>
              <div
                style={{
                  maxHeight: "260px",
                  overflowY: "auto",
                  border: "1px solid var(--color-border, #333)",
                  borderRadius: "6px",
                }}
              >
                <table className="table" style={{ width: "100%", fontSize: "0.85rem" }}>
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Event Name</th>
                      <th>Event ID</th>
                      <th>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importResult.summaryDetails.map((item, idx) => (
                      <tr key={idx}>
                        <td>
                          <span
                            className={`badge badge-${
                              item.status === "IMPORTED"
                                ? "success"
                                : item.status === "SKIPPED"
                                ? "warning"
                                : item.status === "UPDATED"
                                ? "info"
                                : "error"
                            }`}
                          >
                            {item.status}
                          </span>
                        </td>
                        <td>{item.eventName}</td>
                        <td>
                          <code style={{ fontSize: "0.75rem" }}>{item.eventId || "—"}</code>
                        </td>
                        <td style={{ color: "var(--color-text-muted, #888)", fontSize: "0.8rem" }}>
                          {item.reason || "Successfully added to schedule"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "1.5rem" }}>
                <button className="btn btn-primary" onClick={handleClose}>
                  Done & View Dashboard
                </button>
              </div>
            </div>
          ) : !previewData ? (
            /* Upload Dropzone Screen */
            <div className="upload-dropzone-section">
              <div
                className="dropzone-box"
                onDragOver={handleDragOver}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  border: "2px dashed var(--color-border-hover, #4f46e5)",
                  borderRadius: "12px",
                  padding: "3rem 2rem",
                  textAlign: "center",
                  cursor: "pointer",
                  background: "rgba(79, 70, 229, 0.03)",
                  transition: "all 0.2s ease",
                }}
              >
                <input
                  type="file"
                  ref={fileInputRef}
                  style={{ display: "none" }}
                  accept=".ics,text/calendar"
                  onChange={handleFileChange}
                />
                <div style={{ fontSize: "2.5rem", marginBottom: "0.75rem" }}>📂</div>
                <h3 style={{ margin: "0 0 0.5rem 0", fontSize: "1.1rem" }}>
                  {file ? file.name : "Drag & drop an .ics file here, or click to browse"}
                </h3>
                <p style={{ margin: 0, color: "var(--color-text-muted, #888)", fontSize: "0.85rem" }}>
                  Supports standard iCalendar (.ics, RFC 5545) with timezones, recurrences, and all-day events.
                </p>
                <div style={{ marginTop: "1rem" }}>
                  <span className="badge badge-neutral" style={{ fontSize: "0.75rem" }}>
                    Max 5MB
                  </span>
                </div>
              </div>

              {isLoading && (
                <div style={{ textAlign: "center", padding: "2rem" }}>
                  <div className="spinner" style={{ margin: "0 auto 1rem auto" }}></div>
                  <p>Analyzing and extracting calendar events...</p>
                </div>
              )}
            </div>
          ) : (
            /* Preview & Review Screen */
            <div className="preview-review-section">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: "1rem",
                  padding: "0.75rem 1rem",
                  background: "var(--color-surface-elevated, rgba(255, 255, 255, 0.03))",
                  borderRadius: "8px",
                }}
              >
                <div>
                  <span style={{ fontWeight: 600 }}>{file?.name}</span>
                  <span
                    style={{
                      marginLeft: "0.75rem",
                      fontSize: "0.8rem",
                      color: "var(--color-text-muted, #888)",
                    }}
                  >
                    Found {previewData.totalFound} events ({previewData.validCount} valid,{" "}
                    {previewData.duplicateCount} duplicates)
                  </span>
                </div>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setPreviewData(null);
                    setFile(null);
                  }}
                >
                  Choose Different File
                </button>
              </div>

              {/* Parsing Warnings / Errors */}
              {previewData.parseErrors.length > 0 && (
                <div
                  className="alert alert-warning"
                  style={{ marginBottom: "1rem", fontSize: "0.85rem" }}
                >
                  <strong>Notice:</strong> {previewData.parseErrors.length} event(s) could not be
                  parsed due to missing or invalid dates.
                </div>
              )}

              {/* Extracted Events Table */}
              <div
                style={{
                  maxHeight: "360px",
                  overflowY: "auto",
                  border: "1px solid var(--color-border, #333)",
                  borderRadius: "8px",
                  marginBottom: "1.5rem",
                }}
              >
                <table className="table" style={{ width: "100%", fontSize: "0.85rem" }}>
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Category & Confidence</th>
                      <th>Start & End Window</th>
                      <th>Prewarm Window</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {editableEvents.map((ev, idx) => (
                      <tr
                        key={idx}
                        style={{
                          opacity: ev.isDuplicate && skipDuplicates ? 0.6 : 1,
                        }}
                      >
                        <td style={{ maxWidth: "220px" }}>
                          <div style={{ fontWeight: 600 }}>{ev.eventName}</div>
                          {ev.isRecurring && (
                            <span
                              className="badge badge-info"
                              style={{ fontSize: "0.7rem", marginTop: "0.25rem" }}
                            >
                              🔁 Recurring
                            </span>
                          )}
                          {ev.isAllDay && (
                            <span
                              className="badge badge-neutral"
                              style={{ fontSize: "0.7rem", marginTop: "0.25rem", marginLeft: "0.25rem" }}
                            >
                              All Day
                            </span>
                          )}
                          {ev.location && (
                            <div
                              style={{
                                fontSize: "0.75rem",
                                color: "var(--color-text-muted, #888)",
                                marginTop: "0.2rem",
                              }}
                            >
                              📍 {ev.location}
                            </div>
                          )}
                        </td>

                        <td>
                          <select
                            className="input-select"
                            value={ev.eventType}
                            onChange={(e) =>
                              handleEventTypeChange(idx, e.target.value as EventType)
                            }
                            style={{ padding: "0.25rem 0.5rem", fontSize: "0.8rem" }}
                          >
                            {EVENT_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <div style={{ marginTop: "0.25rem", fontSize: "0.7rem" }}>
                            <span
                              style={{
                                color:
                                  ev.classificationConfidence === "HIGH"
                                    ? "#10b981"
                                    : ev.classificationConfidence === "MEDIUM"
                                    ? "#f59e0b"
                                    : "#888",
                              }}
                            >
                              {ev.classificationSource === "AUTOMATIC_HEURISTIC"
                                ? `✨ ${ev.classificationConfidence} Confidence`
                                : "🔍 Review Needed"}
                            </span>
                          </div>
                        </td>

                        <td>
                          <div style={{ whiteSpace: "nowrap" }}>
                            <strong>Start:</strong> {formatDateTime(ev.startTime)}
                          </div>
                          <div
                            style={{
                              whiteSpace: "nowrap",
                              color: "var(--color-text-muted, #888)",
                              fontSize: "0.78rem",
                            }}
                          >
                            <strong>End:</strong> {formatDateTime(ev.endTime)}
                          </div>
                          {ev.timezone && (
                            <span style={{ fontSize: "0.7rem", color: "#888" }}>
                              Zone: {ev.timezone}
                            </span>
                          )}
                        </td>

                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
                            <input
                              type="number"
                              className="input-text"
                              min={0}
                              max={10080}
                              value={ev.prewarmWindowMinutes}
                              onChange={(e) =>
                                handlePrewarmMinutesChange(idx, parseInt(e.target.value, 10) || 0)
                              }
                              style={{
                                width: "65px",
                                padding: "0.2rem 0.4rem",
                                fontSize: "0.8rem",
                              }}
                            />
                            <span style={{ fontSize: "0.75rem" }}>min</span>
                          </div>
                        </td>

                        <td>
                          {ev.isDuplicate ? (
                            <span className="badge badge-warning" title={`Duplicate of ${ev.duplicateEventId}`}>
                              ⚠️ Duplicate
                            </span>
                          ) : (
                            <span className="badge badge-success">✓ Ready</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Import Options & Action Bar */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  borderTop: "1px solid var(--color-border, #333)",
                  paddingTop: "1rem",
                }}
              >
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    cursor: "pointer",
                    fontSize: "0.85rem",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={skipDuplicates}
                    onChange={(e) => setSkipDuplicates(e.target.checked)}
                  />
                  <span>Skip already imported duplicate events</span>
                </label>

                <div style={{ display: "flex", gap: "0.75rem" }}>
                  <button className="btn btn-secondary" onClick={handleClose}>
                    Cancel
                  </button>
                  <button
                    className="btn btn-primary"
                    disabled={isLoading || editableEvents.length === 0}
                    onClick={handleConfirmImport}
                  >
                    {isLoading ? "Importing..." : `Confirm & Import (${editableEvents.length})`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
