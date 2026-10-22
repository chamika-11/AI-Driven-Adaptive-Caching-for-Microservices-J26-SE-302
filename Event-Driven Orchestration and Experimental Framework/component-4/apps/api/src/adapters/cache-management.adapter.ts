// ─────────────────────────────────────────────────────────────────────────────
// Cache Management Downstream Adapter — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Defines the explicit integration boundary to the downstream Cache Management
// Component (Component 3 / Distributed Cache Manager).
//
// Key Principles:
//   1. Explicit Interface Contract: PrewarmPlan is the versioned payload.
//   2. Transparent Integration State: If downstream is not configured or offline,
//      it explicitly reports PENDING_DOWNSTREAM_INTEGRATION or FAILED.
//   3. No Fake Success: Never claims cache has been preloaded without real evidence.
// ─────────────────────────────────────────────────────────────────────────────

import type { PrewarmPlan } from "@component4/shared";

export interface CachePrewarmDispatchResult {
  success: boolean;
  dispatchStatus: "DISPATCHED" | "PENDING_DOWNSTREAM_INTEGRATION" | "FAILED" | "COMPLETED";
  statusCode?: number;
  responsePayload?: unknown;
  errorDetails?: string | null;
  missingInterface?: string | null;
  dispatchedAt: string;
}

export interface ICacheManagementAdapter {
  dispatchPrewarmPlan(plan: PrewarmPlan): Promise<CachePrewarmDispatchResult>;
  isDownstreamConfigured(): boolean;
  getEndpointUrl(): string | null;
}

export interface CacheManagementAdapterOptions {
  cacheManagementApiUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
}

export class CacheManagementAdapter implements ICacheManagementAdapter {
  private readonly apiUrl: string | null;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: CacheManagementAdapterOptions = {}) {
    const rawUrl =
      options.cacheManagementApiUrl ??
      process.env.CACHE_MANAGEMENT_API_URL ??
      null;

    this.apiUrl = rawUrl ? rawUrl.trim().replace(/\/+$/, "") : null;
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 10000;
  }

  public isDownstreamConfigured(): boolean {
    return Boolean(this.apiUrl && this.apiUrl.length > 0);
  }

  public getEndpointUrl(): string | null {
    return this.apiUrl ? `${this.apiUrl}/api/v1/cache/prewarm` : null;
  }

  public async dispatchPrewarmPlan(plan: PrewarmPlan): Promise<CachePrewarmDispatchResult> {
    const nowIso = new Date().toISOString();

    // Case 1: Downstream Cache Management service is not yet integrated or configured
    if (!this.apiUrl) {
      return {
        success: false,
        dispatchStatus: "PENDING_DOWNSTREAM_INTEGRATION",
        missingInterface: "POST /api/v1/cache/prewarm (Component 3 / Distributed Cache Manager)",
        errorDetails:
          "Downstream Cache Management Service is pending integration. Component 4 has generated, validated, and persisted the Prewarm Plan. No cache preloading has been performed.",
        dispatchedAt: nowIso,
      };
    }

    // Case 2: Downstream service is configured, attempt real dispatch
    const targetUrl = `${this.apiUrl}/api/v1/cache/prewarm`;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

      const response = await this.fetchFn(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Plan-Id": plan.planId,
          "X-Event-Id": plan.eventId,
          "X-Schema-Version": plan.schemaVersion,
        },
        body: JSON.stringify(plan),
        signal: controller.signal,
      }).finally(() => {
        clearTimeout(timeoutId);
      });

      let responsePayload: unknown = null;
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        responsePayload = await response.json().catch(() => null);
      } else {
        responsePayload = await response.text().catch(() => null);
      }

      if (response.ok) {
        return {
          success: true,
          dispatchStatus: "DISPATCHED",
          statusCode: response.status,
          responsePayload,
          errorDetails: null,
          dispatchedAt: nowIso,
        };
      }

      return {
        success: false,
        dispatchStatus: "FAILED",
        statusCode: response.status,
        responsePayload,
        errorDetails: `Downstream Cache Management returned HTTP ${response.status}`,
        dispatchedAt: nowIso,
      };
    } catch (err: unknown) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      const errorMsg = isAbort
        ? `Downstream request timed out after ${this.timeoutMs}ms`
        : err instanceof Error
        ? err.message
        : String(err);

      return {
        success: false,
        dispatchStatus: "FAILED",
        errorDetails: `Failed to dispatch prewarm plan to ${targetUrl}: ${errorMsg}`,
        missingInterface: targetUrl,
        dispatchedAt: nowIso,
      };
    }
  }
}
