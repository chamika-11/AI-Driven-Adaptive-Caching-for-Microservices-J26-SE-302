import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { FeatureStoreView } from "../src/components/dashboard/FeatureStoreView.js";

describe("FeatureStoreView (Part 4.5)", () => {
  const mockOnBackToDashboard = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/events")) {
        return Promise.resolve(
          new Response(JSON.stringify({ events: [], total: 0 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
    });
  });

  it("renders feature store header, presets, and generate button", () => {
    render(<FeatureStoreView onBackToDashboard={mockOnBackToDashboard} />);

    expect(
      screen.getByRole("heading", { level: 2, name: /event feature store & vector generator/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/part 4.5 • context-aware feature engineering/i)).toBeInTheDocument();
    expect(screen.getByText(/contract v1.0.0/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /generate feature vector/i })).toBeInTheDocument();
  });

  it("calls onBackToDashboard when return button is clicked", () => {
    render(<FeatureStoreView onBackToDashboard={mockOnBackToDashboard} />);

    const backBtn = screen.getByRole("button", { name: /back to dashboard/i });
    fireEvent.click(backBtn);
    expect(mockOnBackToDashboard).toHaveBeenCalledTimes(1);
  });

  it("generates and displays feature vector when button is clicked", async () => {
    const mockFeatureVector = {
      featureId: "feat-test-12345",
      eventFeatures: {
        eventId: "evt-001",
        eventName: "Semester 1 Final Examination Results Release",
        eventType: "RESULT_RELEASE",
        temporalStatus: "UPCOMING",
        timeUntilEventSeconds: 3600.0,
        rawTimeDeltaSeconds: 3600.0,
        eventDurationSeconds: 28800.0,
        expectedLoad: "HIGH",
        priority: "HIGH",
        prewarmWindowMinutes: 30,
        eventContextComplete: true,
        generatedAt: "2026-11-20T08:00:00Z",
      },
      serviceFeatures: {
        affectedServiceCount: 1,
        affectedEndpointCount: 2,
        affectedHttpMethodCounts: { GET: 2, POST: 0 },
        affectedEndpointRelevanceCounts: { HIGH: 2, MEDIUM: 0 },
        distinctAffectedPathsCount: 2,
        affectedEndpointEvidenceComplete: true,
      },
      retrievalFeatures: {
        retrievedEndpointCount: 3,
        selectedEndpointCount: 2,
        retrievalStrategy: "keyword_weighted_baseline_v1",
        retrievalEvidenceAvailable: true,
        meanSelectedEndpointRelevanceScore: 68.12,
        maxSelectedEndpointRelevanceScore: 77.58,
        analysisStatus: "SUCCESS",
        analysisLimitationsCount: 0,
      },
      provenance: {
        sourceEventId: "evt-001",
        sourceAnalysisId: "anlz-001",
        featureSchemaVersion: "1.0.0",
        generatedAt: "2026-10-20T12:00:00Z",
        referenceTime: "2026-11-20T08:00:00Z",
        missingFields: [],
        limitations: [],
      },
    };

    globalThis.fetch = vi.fn().mockImplementation((url: string | URL) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/docs/event-context/features") || urlStr.includes("/api/v1/event-context/features")) {
        return Promise.resolve(
          new Response(JSON.stringify(mockFeatureVector), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
    });

    render(<FeatureStoreView onBackToDashboard={mockOnBackToDashboard} />);

    const generateBtn = screen.getByRole("button", { name: /generate feature vector/i });
    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(screen.getByText("feat-test-12345")).toBeInTheDocument();
      expect(screen.getByText("UPCOMING")).toBeInTheDocument();
      expect(screen.getByText(/ready for component 3/i)).toBeInTheDocument();
    });
  });
});
