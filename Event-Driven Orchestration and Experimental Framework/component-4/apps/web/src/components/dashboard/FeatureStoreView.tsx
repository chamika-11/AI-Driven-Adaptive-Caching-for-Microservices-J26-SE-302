// ─────────────────────────────────────────────────────────────────────────────
// Feature Store & Context Engineering View — Component 4 Web
// "Event Intelligence & Context-Aware Feature Engineering" (Part 4.5)
//
// Interactive inspector for generating, validating, and auditing EventFeatureVector
// outputs intended for downstream Component 3 (RL Adaptive Caching Decision Engine).
// ─────────────────────────────────────────────────────────────────────────────

import React, { useState, useEffect } from "react";
import { getEvents } from "../../services/events.service.js";
import type { ScheduledEvent } from "@component4/shared";

export interface EventFeatureVector {
  featureId: string;
  eventFeatures: {
    eventId: string | null;
    eventName: string | null;
    eventType: string;
    temporalStatus: "UPCOMING" | "ONGOING" | "COMPLETED" | "UNSPECIFIED";
    timeUntilEventSeconds: number | null;
    rawTimeDeltaSeconds: number | null;
    eventDurationSeconds: number | null;
    expectedLoad: string | null;
    priority: string | null;
    prewarmWindowMinutes: number | null;
    eventContextComplete: boolean;
    generatedAt: string;
  };
  serviceFeatures: {
    affectedServiceCount: number;
    affectedEndpointCount: number;
    affectedHttpMethodCounts: Record<string, number>;
    affectedEndpointRelevanceCounts: Record<string, number>;
    distinctAffectedPathsCount: number;
    affectedEndpointEvidenceComplete: boolean;
  };
  retrievalFeatures: {
    retrievedEndpointCount: number;
    selectedEndpointCount: number;
    retrievalStrategy: string;
    retrievalEvidenceAvailable: boolean;
    meanSelectedEndpointRelevanceScore: number | null;
    maxSelectedEndpointRelevanceScore: number | null;
    analysisStatus: string;
    analysisLimitationsCount: number;
  };
  provenance: {
    sourceEventId: string | null;
    sourceAnalysisId: string | null;
    featureSchemaVersion: string;
    generatedAt: string;
    referenceTime: string;
    missingFields: string[];
    limitations: string[];
  };
}

interface FeatureStoreViewProps {
  onBackToDashboard: () => void;
}

export const FeatureStoreView: React.FC<FeatureStoreViewProps> = ({
  onBackToDashboard,
}) => {
  const [events, setEvents] = useState<ScheduledEvent[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>("scenario-a");
  const [customName, setCustomName] = useState("Semester 1 Final Examination Results Release");
  const [customType, setCustomType] = useState("RESULT_RELEASE");
  const [customLoad, setCustomLoad] = useState("HIGH");
  const [customStartTime, setCustomStartTime] = useState("2026-11-20T09:00");
  const [customEndTime, setCustomEndTime] = useState("2026-11-20T17:00");
  const [customPrewarm, setCustomPrewarm] = useState(30);
  const [customService, setCustomService] = useState("academic-portal");

  const [isLoading, setIsLoading] = useState(false);
  const [featureResult, setFeatureResult] = useState<EventFeatureVector | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showRawJson, setShowRawJson] = useState(false);

  // Load existing events from backend on mount
  useEffect(() => {
    let active = true;
    getEvents({ limit: 50 })
      .then((res) => {
        if (active && res.events) {
          setEvents(res.events);
        }
      })
      .catch(() => {
        // Fallback to presets if events API is offline
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSelectEvent = (id: string) => {
    setSelectedEventId(id);
    setErrorMsg(null);
    if (id === "scenario-a") {
      setCustomName("Semester 1 Final Examination Results Release");
      setCustomType("RESULT_RELEASE");
      setCustomLoad("HIGH");
      setCustomStartTime("2026-11-20T09:00");
      setCustomEndTime("2026-11-20T17:00");
      setCustomPrewarm(30);
      setCustomService("academic-portal");
    } else if (id === "scenario-b") {
      setCustomName("Semester 2 Course Enrollment & Registration");
      setCustomType("REGISTRATION");
      setCustomLoad("VERY_HIGH");
      setCustomStartTime("2026-12-01T08:00");
      setCustomEndTime("2026-12-05T23:59");
      setCustomPrewarm(45);
      setCustomService("academic-portal");
    } else {
      const found = events.find((e) => e.eventId === id);
      if (found) {
        setCustomName(found.eventName);
        setCustomType(found.eventType);
        setCustomLoad(found.expectedLoad || "HIGH");
        setCustomStartTime(found.startTime ? found.startTime.slice(0, 16) : "");
        setCustomEndTime(found.endTime ? found.endTime.slice(0, 16) : "");
        setCustomPrewarm(found.prewarmWindowMinutes || 30);
        setCustomService("");
      }
    }
  };

  const handleGenerateFeatures = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    setCopied(false);

    try {
      const payload = {
        event: {
          eventName: customName,
          eventType: customType,
          expectedLoad: customLoad,
          startTime: customStartTime ? new Date(customStartTime).toISOString() : undefined,
          endTime: customEndTime ? new Date(customEndTime).toISOString() : undefined,
          prewarmWindowMinutes: Number(customPrewarm) || 0,
          affectedServices: customService.trim() ? [customService.trim()] : undefined,
          keywords: ["exam", "results", "courses", "registration", "portal"],
          limit: 10,
        },
        referenceTime: new Date().toISOString(),
      };

      // Call API gateway proxy to Ingestion Service
      const res = await fetch("/api/docs/event-context/features", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        // Fallback to direct Python service port if gateway route unavailable
        const directRes = await fetch("http://localhost:8001/api/v1/event-context/features", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
        });

        if (!directRes.ok) {
          const errData = await directRes.json().catch(() => ({}));
          throw new Error(errData.detail || errData.message || `Feature generation failed with HTTP ${res.status}`);
        }
        const directData = await directRes.json();
        setFeatureResult(directData);
        return;
      }

      const data = await res.json();
      setFeatureResult(data);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(
        `Feature extraction failed: ${msg}. Make sure the Python FastAPI service is running on port 8001.`
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopyJson = () => {
    if (!featureResult) return;
    navigator.clipboard.writeText(JSON.stringify(featureResult, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const formatSeconds = (sec: number | null | undefined): string => {
    if (sec === null || sec === undefined) return "N/A";
    if (sec === 0) return "0s (In-Progress / Past)";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (h > 0) return `${h}h ${m}m (${Math.round(sec)}s)`;
    return `${m}m (${Math.round(sec)}s)`;
  };

  return (
    <div className="feature-store-container" style={{ padding: "1.5rem", maxWidth: "1200px", margin: "0 auto" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1.5rem" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.25rem" }}>
            <span
              style={{
                background: "rgba(16, 185, 129, 0.15)",
                color: "#10b981",
                padding: "2px 8px",
                borderRadius: "9999px",
                fontSize: "12px",
                fontWeight: 600,
              }}
            >
              Part 4.5 • Context-Aware Feature Engineering
            </span>
            <span
              style={{
                background: "rgba(37, 99, 235, 0.15)",
                color: "#2563eb",
                padding: "2px 8px",
                borderRadius: "9999px",
                fontSize: "12px",
                fontWeight: 600,
              }}
            >
              Contract v1.0.0
            </span>
          </div>
          <h2 style={{ fontSize: "1.5rem", fontWeight: 700, color: "var(--text-main)" }}>
            Event Feature Store & Vector Generator
          </h2>
          <p style={{ color: "var(--text-muted)", fontSize: "0.875rem", marginTop: "0.25rem" }}>
            Generates standardized, evidence-grounded feature vectors from scheduled business events for downstream RL decision engine consumption (Component 3).
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onBackToDashboard}
          style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
        >
          ← Back to Dashboard
        </button>
      </div>

      {/* Main Grid: Left Controls, Right Output */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1.6fr", gap: "1.5rem", alignItems: "start" }}>
        {/* Controls Card */}
        <div
          style={{
            background: "var(--bg-card)",
            border: "1px solid var(--border-card)",
            borderRadius: "8px",
            padding: "1.25rem",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <h3 style={{ fontSize: "1.1rem", fontWeight: 600, marginBottom: "1rem" }}>
            Event Input Context
          </h3>

          <div style={{ marginBottom: "1rem" }}>
            <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
              PRESET SCENARIO OR PERSISTED EVENT:
            </label>
            <select
              value={selectedEventId}
              onChange={(e) => handleSelectEvent(e.target.value)}
              style={{
                width: "100%",
                padding: "0.5rem 0.75rem",
                borderRadius: "6px",
                border: "1px solid var(--border-subtle)",
                background: "var(--bg-app)",
                fontSize: "0.875rem",
              }}
            >
              <option value="scenario-a">Scenario A: Examination Results Release (High Traffic)</option>
              <option value="scenario-b">Scenario B: Course Registration Period (Very High Load)</option>
              {events.map((ev) => (
                <option key={ev.eventId} value={ev.eventId}>
                  {ev.eventName} ({ev.eventType})
                </option>
              ))}
            </select>
          </div>

          <div style={{ marginBottom: "0.85rem" }}>
            <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
              EVENT NAME:
            </label>
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              style={{
                width: "100%",
                padding: "0.5rem 0.75rem",
                borderRadius: "6px",
                border: "1px solid var(--border-subtle)",
                fontSize: "0.875rem",
              }}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", marginBottom: "0.85rem" }}>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
                EVENT TYPE:
              </label>
              <select
                value={customType}
                onChange={(e) => setCustomType(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.5rem",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "0.85rem",
                }}
              >
                <option value="RESULT_RELEASE">RESULT_RELEASE</option>
                <option value="REGISTRATION">REGISTRATION</option>
                <option value="FLASH_SALE">FLASH_SALE</option>
                <option value="TICKET_RELEASE">TICKET_RELEASE</option>
                <option value="PAYMENT_DEADLINE">PAYMENT_DEADLINE</option>
                <option value="OTHER">OTHER</option>
              </select>
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
                EXPECTED LOAD:
              </label>
              <select
                value={customLoad}
                onChange={(e) => setCustomLoad(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.5rem",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "0.85rem",
                }}
              >
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
                <option value="VERY_HIGH">VERY_HIGH</option>
                <option value="UNKNOWN">UNKNOWN</option>
              </select>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", marginBottom: "0.85rem" }}>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
                START TIME:
              </label>
              <input
                type="datetime-local"
                value={customStartTime}
                onChange={(e) => setCustomStartTime(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.45rem",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "0.8rem",
                }}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
                END TIME:
              </label>
              <input
                type="datetime-local"
                value={customEndTime}
                onChange={(e) => setCustomEndTime(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.45rem",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "0.8rem",
                }}
              />
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", marginBottom: "1.25rem" }}>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
                PREWARM (MINUTES):
              </label>
              <input
                type="number"
                min="0"
                max="1440"
                value={customPrewarm}
                onChange={(e) => setCustomPrewarm(Number(e.target.value))}
                style={{
                  width: "100%",
                  padding: "0.45rem",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "0.85rem",
                }}
              />
            </div>
            <div>
              <label style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--text-muted)" }}>
                TARGET SERVICE:
              </label>
              <input
                type="text"
                placeholder="e.g. academic-portal"
                value={customService}
                onChange={(e) => setCustomService(e.target.value)}
                style={{
                  width: "100%",
                  padding: "0.45rem",
                  borderRadius: "6px",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "0.85rem",
                }}
              />
            </div>
          </div>

          <button
            type="button"
            className="btn btn-primary"
            onClick={handleGenerateFeatures}
            disabled={isLoading}
            style={{
              width: "100%",
              padding: "0.75rem",
              fontSize: "0.95rem",
              fontWeight: 600,
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            {isLoading ? (
              <>
                <span className="spinner" style={{ width: "16px", height: "16px" }} />
                Extracting Features (Part 4.5)...
              </>
            ) : (
              <>
                ⚡ Generate Feature Vector
              </>
            )}
          </button>

          {errorMsg && (
            <div
              style={{
                marginTop: "1rem",
                padding: "0.75rem",
                background: "#fee2e2",
                border: "1px solid #fca5a5",
                borderRadius: "6px",
                color: "#991b1b",
                fontSize: "0.85rem",
              }}
            >
              {errorMsg}
            </div>
          )}
        </div>

        {/* Feature Vector Output Display */}
        <div
          style={{
            background: "var(--bg-card)",
            border: "1px solid var(--border-card)",
            borderRadius: "8px",
            padding: "1.25rem",
            boxShadow: "var(--shadow-sm)",
            minHeight: "480px",
          }}
        >
          {!featureResult && !isLoading && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                height: "440px",
                color: "var(--text-muted)",
                textAlign: "center",
                padding: "2rem",
              }}
            >
              <div style={{ fontSize: "2.5rem", marginBottom: "1rem" }}>📊</div>
              <h4 style={{ fontSize: "1.1rem", fontWeight: 600, color: "var(--text-main)", marginBottom: "0.5rem" }}>
                Feature Vector Not Yet Extracted
              </h4>
              <p style={{ fontSize: "0.875rem", maxWidth: "400px" }}>
                Select an event scenario on the left and click <strong>"Generate Feature Vector"</strong> to trigger the Part 4.5 context extraction and normalization pipeline.
              </p>
            </div>
          )}

          {isLoading && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                height: "440px",
                gap: "1rem",
              }}
            >
              <div className="spinner" style={{ width: "32px", height: "32px", borderTopColor: "var(--primary)" }} />
              <p style={{ color: "var(--text-muted)", fontSize: "0.9rem" }}>
                Running Retrieval-Augmented Event Intelligence & Context Normalization...
              </p>
            </div>
          )}

          {featureResult && (
            <div>
              {/* Feature Vector Top Meta */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  borderBottom: "1px solid var(--border-subtle)",
                  paddingBottom: "0.75rem",
                  marginBottom: "1rem",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    <span style={{ fontFamily: "monospace", fontWeight: 700, fontSize: "0.95rem" }}>
                      {featureResult.featureId}
                    </span>
                    <span
                      style={{
                        background: "rgba(16, 185, 129, 0.15)",
                        color: "#059669",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        fontSize: "11px",
                        fontWeight: 600,
                      }}
                    >
                      v{featureResult.provenance.featureSchemaVersion}
                    </span>
                  </div>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Generated: {new Date(featureResult.provenance.generatedAt).toLocaleString()}
                  </span>
                </div>
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleCopyJson}
                    style={{ fontSize: "12px", padding: "4px 10px" }}
                  >
                    {copied ? "✓ Copied!" : "📋 Copy JSON"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setShowRawJson(!showRawJson)}
                    style={{ fontSize: "12px", padding: "4px 10px" }}
                  >
                    {showRawJson ? "Visual View" : "Raw JSON"}
                  </button>
                </div>
              </div>

              {showRawJson ? (
                <pre
                  style={{
                    background: "#0f172a",
                    color: "#f8fafc",
                    padding: "1rem",
                    borderRadius: "6px",
                    fontSize: "12px",
                    overflowX: "auto",
                    maxHeight: "480px",
                  }}
                >
                  {JSON.stringify(featureResult, null, 2)}
                </pre>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                  {/* Category 1: Temporal & Timing Metrics */}
                  <div
                    style={{
                      background: "var(--bg-app)",
                      borderRadius: "6px",
                      padding: "0.85rem",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
                      <span style={{ fontSize: "0.8rem", fontWeight: 700, textTransform: "uppercase", color: "var(--text-muted)" }}>
                        1. Temporal & Scheduling Features
                      </span>
                      <span
                        style={{
                          background:
                            featureResult.eventFeatures.temporalStatus === "UPCOMING"
                              ? "rgba(37, 99, 235, 0.15)"
                              : featureResult.eventFeatures.temporalStatus === "ONGOING"
                              ? "rgba(245, 158, 11, 0.15)"
                              : "rgba(16, 185, 129, 0.15)",
                          color:
                            featureResult.eventFeatures.temporalStatus === "UPCOMING"
                              ? "#1d4ed8"
                              : featureResult.eventFeatures.temporalStatus === "ONGOING"
                              ? "#b45309"
                              : "#047857",
                          padding: "2px 8px",
                          borderRadius: "9999px",
                          fontSize: "11px",
                          fontWeight: 700,
                        }}
                      >
                        {featureResult.eventFeatures.temporalStatus}
                      </span>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "0.75rem", textAlign: "center" }}>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>TIME UNTIL EVENT</span>
                        <strong style={{ fontSize: "0.95rem", color: "var(--primary)" }}>
                          {formatSeconds(featureResult.eventFeatures.timeUntilEventSeconds)}
                        </strong>
                      </div>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>EVENT DURATION</span>
                        <strong style={{ fontSize: "0.95rem" }}>
                          {formatSeconds(featureResult.eventFeatures.eventDurationSeconds)}
                        </strong>
                      </div>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>PREWARM WINDOW</span>
                        <strong style={{ fontSize: "0.95rem" }}>
                          {featureResult.eventFeatures.prewarmWindowMinutes ?? 0} mins
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* Category 2: Affected Services & Endpoints */}
                  <div
                    style={{
                      background: "var(--bg-app)",
                      borderRadius: "6px",
                      padding: "0.85rem",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <span style={{ fontSize: "0.8rem", fontWeight: 700, textTransform: "uppercase", color: "var(--text-muted)", display: "block", marginBottom: "0.5rem" }}>
                      2. Impacted Microservices & Operations
                    </span>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", marginBottom: "0.5rem" }}>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>IMPACTED SERVICES</span>
                        <strong style={{ fontSize: "1.1rem" }}>{featureResult.serviceFeatures.affectedServiceCount} Service(s)</strong>
                      </div>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>VERIFIED ENDPOINTS</span>
                        <strong style={{ fontSize: "1.1rem", color: "#10b981" }}>{featureResult.serviceFeatures.affectedEndpointCount} Endpoint(s)</strong>
                      </div>
                    </div>

                    {/* Method Breakdown Chips */}
                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>HTTP Operations:</span>
                      {Object.entries(featureResult.serviceFeatures.affectedHttpMethodCounts).map(([method, count]) => (
                        count > 0 && (
                          <span
                            key={method}
                            style={{
                              background: method === "GET" ? "#eff6ff" : "#fef3c7",
                              color: method === "GET" ? "#1e40af" : "#92400e",
                              border: `1px solid ${method === "GET" ? "#bfdbfe" : "#fde68a"}`,
                              padding: "1px 6px",
                              borderRadius: "4px",
                              fontSize: "11px",
                              fontWeight: 600,
                            }}
                          >
                            {method}: {count}
                          </span>
                        )
                      ))}
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", marginLeft: "auto" }}>
                        {featureResult.serviceFeatures.distinctAffectedPathsCount} distinct paths
                      </span>
                    </div>
                  </div>

                  {/* Category 3: Evidence & Retrieval Statistics */}
                  <div
                    style={{
                      background: "var(--bg-app)",
                      borderRadius: "6px",
                      padding: "0.85rem",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <span style={{ fontSize: "0.8rem", fontWeight: 700, textTransform: "uppercase", color: "var(--text-muted)", display: "block", marginBottom: "0.5rem" }}>
                      3. Evidence & Retrieval Grounding (Part 4.3 + Part 4.4)
                    </span>

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "0.75rem", textAlign: "center" }}>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>CANDIDATES VS SELECTED</span>
                        <strong style={{ fontSize: "0.95rem" }}>
                          {featureResult.retrievalFeatures.selectedEndpointCount} / {featureResult.retrievalFeatures.retrievedEndpointCount}
                        </strong>
                      </div>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>MEAN RELEVANCE SCORE</span>
                        <strong style={{ fontSize: "0.95rem" }}>
                          {featureResult.retrievalFeatures.meanSelectedEndpointRelevanceScore ?? "N/A"}
                        </strong>
                      </div>
                      <div style={{ background: "var(--bg-card)", padding: "0.5rem", borderRadius: "4px" }}>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>MAX RELEVANCE SCORE</span>
                        <strong style={{ fontSize: "0.95rem", color: "#2563eb" }}>
                          {featureResult.retrievalFeatures.maxSelectedEndpointRelevanceScore ?? "N/A"}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* Component 3 Downstream Status Banner */}
                  <div
                    style={{
                      background: "rgba(16, 185, 129, 0.1)",
                      border: "1px solid rgba(16, 185, 129, 0.3)",
                      borderRadius: "6px",
                      padding: "0.75rem 1rem",
                      display: "flex",
                      alignItems: "center",
                      gap: "0.75rem",
                    }}
                  >
                    <span style={{ fontSize: "1.25rem" }}>🎯</span>
                    <div style={{ fontSize: "0.825rem", color: "var(--text-main)" }}>
                      <strong>Ready for Component 3 (RL Adaptive Caching):</strong> Features are strictly normalized and versioned. Downstream agents can calculate cache prewarming thresholds and TTL scaling without data conversion.
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
