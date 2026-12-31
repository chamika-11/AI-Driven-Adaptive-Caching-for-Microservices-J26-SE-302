// ─────────────────────────────────────────────────────────────────────────────
// Event Prewarm Readiness Section — Component 4 Web
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Live monitoring table for scheduled events, calculated trigger times,
// automated prewarm detection, and consumable readiness reports for Component 3.
// ─────────────────────────────────────────────────────────────────────────────

import React, { useState, useEffect, useCallback } from "react";
import type { ScheduledEvent, EventPrewarmReport } from "@component4/shared";
import { formatDateTime, formatDurationMinutes } from "../../utils/date.js";
import {
  getEvents,
  getPrewarmReports,
  triggerEventPrewarm,
  createEvent,
} from "../../services/events.service.js";
import { PrewarmReadinessModal } from "./PrewarmReadinessModal.js";

interface PrewarmReadinessSectionProps {
  refreshTrigger?: number;
}

export const PrewarmReadinessSection: React.FC<PrewarmReadinessSectionProps> = ({
  refreshTrigger,
}) => {
  const [events, setEvents] = useState<ScheduledEvent[]>([]);
  const [reportsMap, setReportsMap] = useState<Record<string, EventPrewarmReport>>({});
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [actionEventId, setActionEventId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isCreatingDemoEvent, setIsCreatingDemoEvent] = useState(false);

  // Auto-dismiss toast
  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => setToastMessage(null), 6000);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  const loadData = useCallback(async () => {
    try {
      setIsLoading(true);
      const [eventsRes, reportsRes] = await Promise.all([
        getEvents({ limit: 50, sortBy: "startTime", sortOrder: "asc" }),
        getPrewarmReports({ limit: 100 }),
      ]);

      setEvents(eventsRes.events || []);

      const map: Record<string, EventPrewarmReport> = {};
      for (const rep of reportsRes.reports || []) {
        map[rep.eventId] = rep;
      }
      setReportsMap(map);
    } catch {
      // Fallback on network delay
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Poll every 10 seconds to show live automated scheduler updates
  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 10000);
    return () => clearInterval(interval);
  }, [loadData, refreshTrigger]);

  const handleOpenReport = (eventId: string) => {
    setSelectedEventId(eventId);
    setIsModalOpen(true);
  };

  const handleTriggerAnalysis = async (eventId: string, eventName: string) => {
    setActionEventId(eventId);
    try {
      const res = await triggerEventPrewarm(eventId);
      setReportsMap((prev) => ({ ...prev, [eventId]: res.report }));
      setToastMessage(`✓ Successfully executed prewarm analysis for "${eventName}". Report is READY.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setToastMessage(`Analysis failed for "${eventName}": ${msg}`);
    } finally {
      setActionEventId(null);
    }
  };

  /**
   * Helper for Viva Panel demonstration:
   * Creates a sample "Final Examination" event starting 5 minutes in future with 2-minute prewarm window.
   */
  const handleCreateVivaDemoEvent = async () => {
    setIsCreatingDemoEvent(true);
    try {
      const start = new Date(Date.now() + 5 * 60 * 1000); // 5 mins in future
      const end = new Date(Date.now() + 125 * 60 * 1000); // 2 hours duration

      const created = await createEvent({
        eventName: "Final Examination",
        eventType: "RESULT_RELEASE",
        description: "Semester final examination grades release across student and faculty portals.",
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        expectedLoad: "HIGH",
        priority: "CRITICAL",
        prewarmWindowMinutes: 2,
      });

      setToastMessage(
        `✓ Viva Demo Event "Final Examination" created! Starts at ${formatDateTime(
          created.startTime
        )}, trigger time in 3 minutes.`
      );
      loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setToastMessage(`Failed to create demo event: ${msg}`);
    } finally {
      setIsCreatingDemoEvent(false);
    }
  };

  /**
   * Calculates trigger time: startTime - (prewarmWindowMinutes * 60,000)
   */
  const getTriggerDetails = (event: ScheduledEvent) => {
    const startMs = new Date(event.startTime).getTime();
    const windowMs = (event.prewarmWindowMinutes || 0) * 60 * 1000;
    const triggerMs = startMs - windowMs;
    const triggerDate = new Date(triggerMs);
    const now = Date.now();
    const isDue = now >= triggerMs;
    const diffMins = Math.round((triggerMs - now) / 60000);

    return {
      triggerDate,
      isDue,
      diffMins,
    };
  };

  return (
    <div
      className="prewarm-readiness-panel"
      style={{
        background: "var(--bg-card)",
        border: "1px solid var(--border-card)",
        borderRadius: "8px",
        padding: "1.25rem",
        marginBottom: "1.5rem",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      {/* Panel Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          borderBottom: "1px solid var(--border-subtle)",
          paddingBottom: "1rem",
          marginBottom: "1rem",
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.25rem" }}>
            <span
              style={{
                background: "rgba(16, 185, 129, 0.15)",
                color: "#059669",
                fontSize: "11px",
                fontWeight: 700,
                padding: "2px 8px",
                borderRadius: "9999px",
              }}
            >
              AUTOMATED PREWARM READINESS WORKFLOW
            </span>
            <span
              style={{
                background: "rgba(99, 102, 241, 0.15)",
                color: "#6366f1",
                fontSize: "11px",
                fontWeight: 600,
                padding: "2px 8px",
                borderRadius: "9999px",
              }}
            >
              Scheduler: Active (15s polling)
            </span>
          </div>

          <h3 style={{ margin: 0, fontSize: "1.25rem", fontWeight: 700, color: "var(--text-main)" }}>
            Event Prewarm Readiness & Automated Scheduler
          </h3>
          <p style={{ margin: "0.25rem 0 0", color: "var(--text-muted)", fontSize: "0.85rem" }}>
            Automatically detects when <code>triggerTime = startTime - prewarmWindow</code> arrives, executes RAG Event Intelligence and Feature Engineering, and prepares outputs ready for Component 3.
          </p>
        </div>

        <div style={{ display: "flex", gap: "0.5rem" }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={loadData}
            title="Refresh table data"
          >
            ↻ Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleCreateVivaDemoEvent}
            disabled={isCreatingDemoEvent}
            style={{ fontWeight: 600 }}
          >
            {isCreatingDemoEvent ? "Creating Demo..." : "+ Quick Viva Demo Event (5m / 2m window)"}
          </button>
        </div>
      </div>

      {/* Toast Banner */}
      {toastMessage && (
        <div
          style={{
            padding: "0.75rem 1rem",
            background: "rgba(16, 185, 129, 0.1)",
            border: "1px solid #10b981",
            borderRadius: "6px",
            color: "var(--text-main)",
            fontSize: "0.85rem",
            marginBottom: "1rem",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            style={{ background: "none", border: "none", cursor: "pointer", fontSize: "1.2rem" }}
          >
            ×
          </button>
        </div>
      )}

      {/* Events Table */}
      {isLoading && events.length === 0 ? (
        <div style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)" }}>
          <div className="spinner" style={{ width: "24px", height: "24px", margin: "0 auto 0.5rem" }} />
          <span>Checking scheduled events and trigger windows...</span>
        </div>
      ) : events.length === 0 ? (
        <div style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)", fontSize: "0.9rem" }}>
          No upcoming events detected for prewarm. Click <strong>"+ Quick Viva Demo Event"</strong> above to schedule an example event.
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
            <thead>
              <tr
                style={{
                  background: "var(--bg-app)",
                  borderBottom: "1px solid var(--border-subtle)",
                  textAlign: "left",
                  color: "var(--text-muted)",
                }}
              >
                <th style={{ padding: "8px 12px", width: "22%" }}>Event Details</th>
                <th style={{ padding: "8px 12px", width: "16%" }}>Event Start Time</th>
                <th style={{ padding: "8px 12px", width: "8%" }}>Prewarm</th>
                <th style={{ padding: "8px 12px", width: "16%" }}>Calculated Trigger Time</th>
                <th style={{ padding: "8px 12px", width: "12%" }}>Trigger / Processing</th>
                <th style={{ padding: "8px 12px", width: "10%" }}>Impact Scope</th>
                <th style={{ padding: "8px 12px", width: "16%" }}>Readiness & Actions</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => {
                const trigger = getTriggerDetails(ev);
                const report = reportsMap[ev.eventId];
                const isActionActive = actionEventId === ev.eventId;

                let statusBadge = (
                  <span
                    style={{
                      background: "rgba(100, 116, 139, 0.15)",
                      color: "#64748b",
                      padding: "2px 8px",
                      borderRadius: "9999px",
                      fontWeight: 600,
                    }}
                  >
                    UPCOMING
                  </span>
                );

                if (report) {
                  if (report.processingStatus === "READY") {
                    statusBadge = (
                      <span
                        style={{
                          background: "rgba(16, 185, 129, 0.15)",
                          color: "#059669",
                          padding: "2px 8px",
                          borderRadius: "9999px",
                          fontWeight: 700,
                        }}
                      >
                        ✓ READY
                      </span>
                    );
                  } else if (report.processingStatus === "PROCESSING") {
                    statusBadge = (
                      <span
                        style={{
                          background: "rgba(37, 99, 235, 0.15)",
                          color: "#2563eb",
                          padding: "2px 8px",
                          borderRadius: "9999px",
                          fontWeight: 700,
                        }}
                      >
                        ⚡ PROCESSING
                      </span>
                    );
                  } else if (report.processingStatus === "NO_RELEVANT_ENDPOINTS") {
                    statusBadge = (
                      <span
                        style={{
                          background: "rgba(245, 158, 11, 0.15)",
                          color: "#d97706",
                          padding: "2px 8px",
                          borderRadius: "9999px",
                          fontWeight: 600,
                        }}
                      >
                        NO ENDPOINTS
                      </span>
                    );
                  } else if (report.processingStatus === "FAILED") {
                    statusBadge = (
                      <span
                        style={{
                          background: "rgba(239, 68, 68, 0.15)",
                          color: "#dc2626",
                          padding: "2px 8px",
                          borderRadius: "9999px",
                          fontWeight: 700,
                        }}
                      >
                        FAILED
                      </span>
                    );
                  }
                } else if (trigger.isDue) {
                  statusBadge = (
                    <span
                      style={{
                        background: "rgba(245, 158, 11, 0.15)",
                        color: "#b45309",
                        padding: "2px 8px",
                        borderRadius: "9999px",
                        fontWeight: 600,
                      }}
                    >
                      WINDOW REACHED
                    </span>
                  );
                }

                return (
                  <tr
                    key={ev.eventId}
                    style={{
                      borderBottom: "1px solid var(--border-subtle)",
                      background: trigger.isDue && !report ? "rgba(245, 158, 11, 0.03)" : "transparent",
                    }}
                  >
                    {/* Event Name */}
                    <td style={{ padding: "8px 12px" }}>
                      <div style={{ fontWeight: 600, color: "var(--text-main)" }}>{ev.eventName}</div>
                      <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                        {ev.eventType} • ID: {ev.eventId}
                      </div>
                    </td>

                    {/* Start Time */}
                    <td style={{ padding: "8px 12px" }}>
                      <div>{formatDateTime(ev.startTime)}</div>
                    </td>

                    {/* Prewarm Window */}
                    <td style={{ padding: "8px 12px" }}>
                      <span
                        style={{
                          background: "var(--bg-app)",
                          padding: "2px 6px",
                          borderRadius: "4px",
                          fontWeight: 600,
                        }}
                      >
                        {formatDurationMinutes(ev.prewarmWindowMinutes)}
                      </span>
                    </td>

                    {/* Calculated Trigger Time */}
                    <td style={{ padding: "8px 12px" }}>
                      <div style={{ fontWeight: 600, color: trigger.isDue ? "#059669" : "var(--text-main)" }}>
                        {formatDateTime(trigger.triggerDate.toISOString())}
                      </div>
                      <div style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                        {trigger.isDue ? "Trigger window started" : `Starts in ~${trigger.diffMins} min(s)`}
                      </div>
                    </td>

                    {/* Status Badge */}
                    <td style={{ padding: "8px 12px" }}>{statusBadge}</td>

                    {/* Impact Scope */}
                    <td style={{ padding: "8px 12px" }}>
                      {report ? (
                        <div>
                          <strong>{report.affectedEndpoints.length}</strong> endpoints
                          <div style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                            {report.affectedServices.length} service(s)
                          </div>
                        </div>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>Pending</span>
                      )}
                    </td>

                    {/* Actions */}
                    <td style={{ padding: "8px 12px" }}>
                      <div style={{ display: "flex", gap: "0.4rem" }}>
                        {report ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => handleOpenReport(ev.eventId)}
                            style={{ padding: "3px 8px", fontSize: "11px" }}
                          >
                            👁 View Report
                          </button>
                        ) : null}

                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          onClick={() => handleTriggerAnalysis(ev.eventId, ev.eventName)}
                          disabled={isActionActive}
                          title="Manually invoke RAG analysis & feature extraction for demonstration"
                          style={{ padding: "3px 8px", fontSize: "11px" }}
                        >
                          {isActionActive ? "Analyzing..." : "⚡ Run Prewarm"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Prewarm Readiness Report Modal */}
      <PrewarmReadinessModal
        isOpen={isModalOpen}
        eventId={selectedEventId}
        onClose={() => {
          setIsModalOpen(false);
          setSelectedEventId(null);
        }}
        onRefresh={loadData}
      />
    </div>
  );
};
