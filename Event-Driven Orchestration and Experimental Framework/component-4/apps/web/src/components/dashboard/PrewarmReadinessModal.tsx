// ─────────────────────────────────────────────────────────────────────────────
// Prewarm Readiness Detail Modal — Component 4 Web
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Displays comprehensive Event Prewarm Readiness Report with affected endpoints,
// evidence citations, temporal calculations, and validated feature vector.
// ─────────────────────────────────────────────────────────────────────────────

import React, { useState, useEffect } from "react";
import type { EventPrewarmReport, PrewarmPlan } from "@component4/shared";
import { formatDateTime, formatDurationMinutes } from "../../utils/date.js";
import {
  getEventPrewarmReport,
  getEventPrewarmPlan,
  triggerEventPrewarm,
} from "../../services/events.service.js";

interface PrewarmReadinessModalProps {
  isOpen: boolean;
  eventId: string | null;
  onClose: () => void;
  onRefresh?: () => void;
}

export const PrewarmReadinessModal: React.FC<PrewarmReadinessModalProps> = ({
  isOpen,
  eventId,
  onClose,
  onRefresh,
}) => {
  const [report, setReport] = useState<EventPrewarmReport | null>(null);
  const [plan, setPlan] = useState<PrewarmPlan | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isTriggering, setIsTriggering] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [viewJson, setViewJson] = useState(false);

  useEffect(() => {
    if (!isOpen || !eventId) {
      setReport(null);
      setPlan(null);
      setErrorMsg(null);
      return;
    }

    let active = true;
    setIsLoading(true);
    setErrorMsg(null);

    Promise.all([
      getEventPrewarmReport(eventId).catch((err) => {
        if (active) setErrorMsg(err.message || "Failed to load prewarm readiness report.");
        return null;
      }),
      getEventPrewarmPlan(eventId).catch(() => null),
    ])
      .then(([rep, pl]) => {
        if (active) {
          if (rep) setReport(rep);
          if (pl) setPlan(pl);
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen, eventId]);

  if (!isOpen || !eventId) return null;

  const handleManualTrigger = async () => {
    setIsTriggering(true);
    setErrorMsg(null);
    try {
      const res = await triggerEventPrewarm(eventId);
      setReport(res.report);
      const updatedPlan = await getEventPrewarmPlan(eventId).catch(() => null);
      if (updatedPlan) setPlan(updatedPlan);
      if (onRefresh) onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(`Manual analysis execution failed: ${msg}`);
    } finally {
      setIsTriggering(false);
    }
  };

  const handleCopyJson = () => {
    if (!report) return;
    navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getStatusBadgeStyle = (status: string) => {
    switch (status) {
      case "READY":
        return { background: "rgba(16, 185, 129, 0.15)", color: "#059669", border: "1px solid #10b981" };
      case "PROCESSING":
        return { background: "rgba(37, 99, 235, 0.15)", color: "#2563eb", border: "1px solid #3b82f6" };
      case "NO_RELEVANT_ENDPOINTS":
        return { background: "rgba(245, 158, 11, 0.15)", color: "#d97706", border: "1px solid #f59e0b" };
      case "FAILED":
        return { background: "rgba(239, 68, 68, 0.15)", color: "#dc2626", border: "1px solid #ef4444" };
      default:
        return { background: "rgba(100, 116, 139, 0.15)", color: "#64748b", border: "1px solid #94a3b8" };
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} aria-modal="true" role="dialog">
      <div
        className="modal-container"
        style={{ maxWidth: "860px", width: "95%", maxHeight: "90vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="modal-header" style={{ padding: "1.25rem 1.5rem", borderBottom: "1px solid var(--border-subtle)" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.25rem" }}>
              <span
                style={{
                  background: "rgba(99, 102, 241, 0.15)",
                  color: "#6366f1",
                  fontSize: "11px",
                  fontWeight: 700,
                  padding: "2px 8px",
                  borderRadius: "9999px",
                }}
              >
                AUTOMATIC PREWARM READINESS REPORT
              </span>
              {report && (
                <span
                  style={{
                    fontSize: "11px",
                    fontWeight: 700,
                    padding: "2px 8px",
                    borderRadius: "9999px",
                    ...getStatusBadgeStyle(report.processingStatus),
                  }}
                >
                  {report.processingStatus}
                </span>
              )}
            </div>
            <h3 style={{ margin: 0, fontSize: "1.25rem", fontWeight: 700, color: "var(--text-main)" }}>
              {report ? report.eventName : "Event Prewarm Readiness"}
            </h3>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
              Event ID: <code>{eventId}</code>
            </span>
          </div>

          <button
            type="button"
            className="btn-toast-dismiss"
            onClick={onClose}
            aria-label="Close modal"
            style={{ fontSize: "1.5rem" }}
          >
            ×
          </button>
        </div>

        {/* Modal Body */}
        <div style={{ padding: "1.25rem 1.5rem", overflowY: "auto", flex: 1 }}>
          {isLoading && (
            <div style={{ textAlign: "center", padding: "3rem 1rem", color: "var(--text-muted)" }}>
              <div className="spinner" style={{ width: "32px", height: "32px", margin: "0 auto 1rem" }} />
              <p>Loading Prewarm Readiness Report from MongoDB...</p>
            </div>
          )}

          {errorMsg && !isLoading && (
            <div
              style={{
                padding: "1rem",
                background: "#fef2f2",
                border: "1px solid #f87171",
                borderRadius: "6px",
                color: "#991b1b",
                marginBottom: "1rem",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>{errorMsg}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={handleManualTrigger}
                  disabled={isTriggering}
                >
                  {isTriggering ? "Running Analysis..." : "⚡ Trigger Analysis Now"}
                </button>
              </div>
            </div>
          )}

          {report && !isLoading && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
              {/* Readiness Banner */}
              <div
                style={{
                  background:
                    report.processingStatus === "READY"
                      ? "rgba(16, 185, 129, 0.1)"
                      : report.processingStatus === "NO_RELEVANT_ENDPOINTS"
                      ? "rgba(245, 158, 11, 0.1)"
                      : "rgba(239, 68, 68, 0.1)",
                  border: `1px solid ${
                    report.processingStatus === "READY"
                      ? "#10b981"
                      : report.processingStatus === "NO_RELEVANT_ENDPOINTS"
                      ? "#f59e0b"
                      : "#ef4444"
                  }`,
                  borderRadius: "8px",
                  padding: "0.85rem 1.15rem",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "1rem",
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: "0.95rem", color: "var(--text-main)" }}>
                    {report.processingStatus === "READY"
                      ? "✓ READY FOR DOWNSTREAM CONSUMPTION"
                      : report.processingStatus === "NO_RELEVANT_ENDPOINTS"
                      ? "ℹ ANALYSIS COMPLETED (NO RELEVANT ENDPOINTS)"
                      : "⚠ ANALYSIS FAILED OR IN PROGRESS"}
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "0.2rem" }}>
                    Component 4 has prepared and verified all context-aware features. Downstream Component 3 (RL Adaptive Caching Decision Engine) may consume this report to execute cache prewarming. (Cache has not been preloaded).
                  </div>
                </div>

                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleCopyJson}
                    style={{ whiteSpace: "nowrap" }}
                  >
                    {copied ? "✓ Copied" : "📋 Copy Report"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setViewJson(!viewJson)}
                    style={{ whiteSpace: "nowrap" }}
                  >
                    {viewJson ? "Structured View" : "View Raw JSON"}
                  </button>
                </div>
              </div>

              {viewJson ? (
                <pre
                  style={{
                    background: "#0f172a",
                    color: "#f8fafc",
                    padding: "1rem",
                    borderRadius: "6px",
                    fontSize: "12px",
                    maxHeight: "420px",
                    overflow: "auto",
                  }}
                >
                  {JSON.stringify(report, null, 2)}
                </pre>
              ) : (
                <>
                  {/* Temporal Timing Grid */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(4, 1fr)",
                      gap: "0.75rem",
                      background: "var(--bg-app)",
                      padding: "0.85rem",
                      borderRadius: "6px",
                      border: "1px solid var(--border-subtle)",
                      textAlign: "center",
                    }}
                  >
                    <div>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>
                        START TIME (LOCAL)
                      </span>
                      <strong style={{ fontSize: "0.85rem" }}>
                        {formatDateTime(report.eventStartTime)}
                      </strong>
                    </div>

                    <div>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>
                        PREWARM WINDOW
                      </span>
                      <strong style={{ fontSize: "0.85rem", color: "#6366f1" }}>
                        {formatDurationMinutes(report.prewarmWindowMinutes)}
                      </strong>
                    </div>

                    <div>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>
                        CALCULATED TRIGGER TIME
                      </span>
                      <strong style={{ fontSize: "0.85rem", color: "#059669" }}>
                        {formatDateTime(report.triggerTime)}
                      </strong>
                    </div>

                    <div>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>
                        DETECTION / TRIGGERED AT
                      </span>
                      <strong style={{ fontSize: "0.85rem" }}>
                        {report.triggeredAt ? formatDateTime(report.triggeredAt) : "Auto-Scheduled"}
                      </strong>
                    </div>
                  </div>

                  {/* Microservice & Endpoint Impact Table */}
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
                      <h4 style={{ margin: 0, fontSize: "0.95rem", fontWeight: 700 }}>
                        Impacted Endpoints & Grounding Evidence ({report.affectedEndpoints.length})
                      </h4>
                      <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                        Services: <strong>{report.affectedServices.join(", ") || "None"}</strong>
                      </span>
                    </div>

                    {report.affectedEndpoints.length === 0 ? (
                      <div
                        style={{
                          padding: "1.5rem",
                          textAlign: "center",
                          background: "var(--bg-app)",
                          borderRadius: "6px",
                          color: "var(--text-muted)",
                          fontSize: "0.85rem",
                        }}
                      >
                        No endpoints in the API Knowledge Repository matched this event type or keyword threshold.
                      </div>
                    ) : (
                      <div style={{ overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: "6px" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                          <thead>
                            <tr style={{ background: "var(--bg-app)", borderBottom: "1px solid var(--border-subtle)", textAlign: "left" }}>
                              <th style={{ padding: "8px 12px" }}>Method</th>
                              <th style={{ padding: "8px 12px" }}>Path</th>
                              <th style={{ padding: "8px 12px" }}>Service</th>
                              <th style={{ padding: "8px 12px" }}>Relevance</th>
                              <th style={{ padding: "8px 12px" }}>Reason & Grounding</th>
                            </tr>
                          </thead>
                          <tbody>
                            {report.affectedEndpoints.map((ep, idx) => (
                              <tr
                                key={idx}
                                style={{
                                  borderBottom: "1px solid var(--border-subtle)",
                                  background: idx % 2 === 0 ? "transparent" : "rgba(255,255,255,0.02)",
                                }}
                              >
                                <td style={{ padding: "8px 12px" }}>
                                  <span
                                    style={{
                                      padding: "1px 6px",
                                      borderRadius: "3px",
                                      fontWeight: 700,
                                      background: ep.httpMethod === "GET" ? "#eff6ff" : "#fef3c7",
                                      color: ep.httpMethod === "GET" ? "#1d4ed8" : "#b45309",
                                    }}
                                  >
                                    {ep.httpMethod}
                                  </span>
                                </td>
                                <td style={{ padding: "8px 12px", fontFamily: "monospace", fontWeight: 600 }}>
                                  {ep.path}
                                </td>
                                <td style={{ padding: "8px 12px" }}>{ep.serviceName}</td>
                                <td style={{ padding: "8px 12px" }}>
                                  <span
                                    style={{
                                      padding: "1px 6px",
                                      borderRadius: "9999px",
                                      fontSize: "11px",
                                      fontWeight: 600,
                                      background:
                                        ep.relevance === "HIGH"
                                          ? "rgba(239, 68, 68, 0.15)"
                                          : ep.relevance === "MEDIUM"
                                          ? "rgba(245, 158, 11, 0.15)"
                                          : "rgba(16, 185, 129, 0.15)",
                                      color:
                                        ep.relevance === "HIGH"
                                          ? "#b91c1c"
                                          : ep.relevance === "MEDIUM"
                                          ? "#b45309"
                                          : "#047857",
                                    }}
                                  >
                                    {ep.relevance}
                                    {ep.retrievalScore !== null && ` (${ep.retrievalScore?.toFixed(2)})`}
                                  </span>
                                </td>
                                <td style={{ padding: "8px 12px", maxWidth: "300px" }}>
                                  <div>{ep.reason}</div>
                                  {ep.evidence && ep.evidence.length > 0 && (
                                    <div style={{ fontSize: "10px", color: "var(--text-muted)", marginTop: "2px" }}>
                                      Evidence: {ep.evidence.join(", ")}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Generated Cache-Prewarming Plan */}
                  {plan && (
                    <div
                      style={{
                        padding: "1rem",
                        border: "1px solid rgba(79, 70, 229, 0.3)",
                        borderRadius: "8px",
                        background: "rgba(79, 70, 229, 0.04)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          marginBottom: "0.75rem",
                        }}
                      >
                        <div>
                          <h4 style={{ margin: 0, fontSize: "14px", fontWeight: 700, color: "#6366f1" }}>
                            🚀 Cache-Prewarming Plan (Schema v{plan.schemaVersion})
                          </h4>
                          <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                            Plan ID: <code>{plan.planId}</code> • Trigger: {formatDateTime(plan.triggerTime)}
                          </span>
                        </div>
                        <span
                          style={{
                            padding: "3px 8px",
                            borderRadius: "9999px",
                            fontSize: "11px",
                            fontWeight: 700,
                            background:
                              plan.executionStatus === "DISPATCHED" || plan.executionStatus === "COMPLETED"
                                ? "rgba(16, 185, 129, 0.15)"
                                : plan.executionStatus === "PENDING_DOWNSTREAM_INTEGRATION"
                                ? "rgba(59, 130, 246, 0.15)"
                                : "rgba(239, 68, 68, 0.15)",
                            color:
                              plan.executionStatus === "DISPATCHED" || plan.executionStatus === "COMPLETED"
                                ? "#059669"
                                : plan.executionStatus === "PENDING_DOWNSTREAM_INTEGRATION"
                                ? "#2563eb"
                                : "#dc2626",
                            border: "1px solid currentColor",
                          }}
                        >
                          {plan.executionStatus === "PENDING_DOWNSTREAM_INTEGRATION"
                            ? "PENDING DOWNSTREAM INTEGRATION"
                            : plan.executionStatus}
                        </span>
                      </div>

                      {plan.missingInterface && (
                        <div
                          style={{
                            padding: "0.5rem 0.75rem",
                            borderRadius: "6px",
                            background: "rgba(59, 130, 246, 0.08)",
                            border: "1px solid rgba(59, 130, 246, 0.2)",
                            fontSize: "12px",
                            marginBottom: "0.75rem",
                            color: "var(--text-muted)",
                          }}
                        >
                          <strong>Awaiting Interface:</strong> <code>{plan.missingInterface}</code>
                          <div style={{ marginTop: "2px", fontSize: "11px" }}>
                            Component 4 has prepared the structured prewarming payload. Downstream cache preloading will activate once Component 3 prewarm endpoint is live.
                          </div>
                        </div>
                      )}

                      {/* Cache Key Templates Table */}
                      <div style={{ fontSize: "12px", marginBottom: "0.5rem", fontWeight: 600 }}>
                        Target Endpoints & Cache Key Templates ({plan.targetEndpoints.length}):
                      </div>
                      <div
                        style={{
                          maxHeight: "180px",
                          overflowY: "auto",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: "6px",
                          background: "var(--surface)",
                        }}
                      >
                        <table style={{ width: "100%", fontSize: "11px", borderCollapse: "collapse" }}>
                          <thead>
                            <tr style={{ background: "rgba(255,255,255,0.03)", textAlign: "left" }}>
                              <th style={{ padding: "6px 10px" }}>Method</th>
                              <th style={{ padding: "6px 10px" }}>Cache Key Template</th>
                              <th style={{ padding: "6px 10px" }}>Resolution Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {plan.targetEndpoints.map((target, idx) => (
                              <tr
                                key={idx}
                                style={{
                                  borderBottom: "1px solid var(--border-subtle)",
                                  background: idx % 2 === 0 ? "transparent" : "rgba(255,255,255,0.015)",
                                }}
                              >
                                <td style={{ padding: "6px 10px", fontWeight: 700 }}>{target.httpMethod}</td>
                                <td style={{ padding: "6px 10px", fontFamily: "monospace" }}>
                                  {target.cacheKeyTemplate}
                                </td>
                                <td style={{ padding: "6px 10px" }}>
                                  <span
                                    style={{
                                      padding: "1px 6px",
                                      borderRadius: "3px",
                                      fontSize: "10px",
                                      fontWeight: 600,
                                      background:
                                        target.parameterResolutionStatus === "RESOLVED"
                                          ? "rgba(16, 185, 129, 0.15)"
                                          : "rgba(245, 158, 11, 0.15)",
                                      color:
                                        target.parameterResolutionStatus === "RESOLVED" ? "#059669" : "#d97706",
                                    }}
                                  >
                                    {target.parameterResolutionStatus === "RESOLVED"
                                      ? "RESOLVED"
                                      : "CONFIG REQUIRED"}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {plan.validationWarnings && plan.validationWarnings.length > 0 && (
                        <div style={{ marginTop: "0.5rem", fontSize: "11px", color: "#f59e0b" }}>
                          ⚠️ {plan.validationWarnings.join(" • ")}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Limitations or Caveats */}
                  {report.limitations && report.limitations.length > 0 && (
                    <div
                      style={{
                        padding: "0.75rem",
                        background: "rgba(245, 158, 11, 0.08)",
                        border: "1px solid rgba(245, 158, 11, 0.2)",
                        borderRadius: "6px",
                        fontSize: "12px",
                      }}
                    >
                      <strong style={{ color: "#d97706" }}>Known Limitations & Caveats:</strong>
                      <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                        {report.limitations.map((lim, idx) => (
                          <li key={idx} style={{ color: "var(--text-muted)" }}>
                            {lim}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div
          className="modal-footer"
          style={{
            padding: "1rem 1.5rem",
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleManualTrigger}
            disabled={isTriggering}
          >
            {isTriggering ? "Running..." : "⚡ Re-Run Analysis"}
          </button>

          <button type="button" className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
