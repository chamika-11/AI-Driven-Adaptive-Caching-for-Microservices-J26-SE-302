// ─────────────────────────────────────────────────────────────────────────────
// Automatic Prewarm Scheduler — Component 4 API
// "Event Intelligence & Context-Aware Feature Engineering"
//
// Background recurring scheduler:
//   1. Polls for scheduled business events whose calculated trigger time has arrived:
//      triggerTime = startTime - (prewarmWindowMinutes * 60,000 ms) <= now (UTC)
//   2. Concurrency-safe atomic claim prevents duplicate execution.
//   3. Runs catch-up sweep on startup to recover offline events.
//   4. Stops cleanly during graceful shutdown without leaving dangling timers.
// ─────────────────────────────────────────────────────────────────────────────

import {
  PrewarmRepository,
  type IPrewarmRepository,
} from "../repositories/index.js";
import {
  PrewarmService,
  type IPrewarmService,
} from "../services/index.js";

export interface SchedulerOptions {
  intervalMs?: number;
  enabled?: boolean;
  prewarmRepository?: IPrewarmRepository;
  prewarmService?: IPrewarmService;
  logger?: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
    debug?: (msg: string) => void;
  };
}

export interface PollResult {
  evaluated: number;
  claimed: number;
  success: number;
  failed: number;
  skipped: number;
}

export class PrewarmScheduler {
  private readonly prewarmRepository: IPrewarmRepository;
  private readonly prewarmService: IPrewarmService;
  private readonly intervalMs: number;
  private readonly enabled: boolean;
  private readonly logger: Required<NonNullable<SchedulerOptions["logger"]>>;

  private timer: NodeJS.Timeout | null = null;
  private isPolling = false;
  private isRunning = false;

  constructor(options: SchedulerOptions = {}) {
    this.prewarmRepository = options.prewarmRepository || new PrewarmRepository();
    this.prewarmService = options.prewarmService || new PrewarmService(this.prewarmRepository);
    this.intervalMs = Math.max(500, options.intervalMs ?? 15000);
    this.enabled = options.enabled ?? true;

    const fallbackLogger = {
      info: (msg: string) => console.info(msg),
      warn: (msg: string) => console.warn(msg),
      error: (msg: string) => console.error(msg),
      debug: (msg: string) => console.debug(msg),
    };

    this.logger = {
      info: options.logger?.info || fallbackLogger.info,
      warn: options.logger?.warn || fallbackLogger.warn,
      error: options.logger?.error || fallbackLogger.error,
      debug: options.logger?.debug || fallbackLogger.debug,
    };
  }

  /**
   * Starts the recurring prewarm scheduler and runs an initial discovery sweep.
   */
  public start(): void {
    if (!this.enabled) {
      this.logger.info("[PrewarmScheduler] Prewarm scheduler disabled via configuration.");
      return;
    }

    if (this.isRunning) {
      this.logger.warn("[PrewarmScheduler] Scheduler already running. Ignoring duplicate start call.");
      return;
    }

    this.isRunning = true;
    this.logger.info(
      `[PrewarmScheduler] Started with polling interval ${this.intervalMs}ms. Initiating startup catch-up sweep...`
    );

    // Initial immediate catch-up sweep to recover events that became due while offline
    void this.poll().catch((err) => {
      this.logger.error(`[PrewarmScheduler] Error in startup catch-up sweep: ${err.message}`);
    });

    // Schedule recurring interval
    this.timer = setInterval(() => {
      void this.poll().catch((err) => {
        this.logger.error(`[PrewarmScheduler] Error during recurring polling cycle: ${err.message}`);
      });
    }, this.intervalMs);

    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  /**
   * Stops the scheduler and clears recurring timers cleanly.
   */
  public stop(): void {
    if (!this.isRunning) {
      return;
    }

    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.info("[PrewarmScheduler] Stopped cleanly.");
  }

  /**
   * Evaluates due scheduled events, claims them, and executes prewarm pipeline.
   * Safe to call on-demand or in tests with an injected reference clock.
   */
  public async poll(referenceTime?: Date): Promise<PollResult> {
    if (this.isPolling) {
      this.logger.debug("[PrewarmScheduler] Previous poll still in progress. Skipping overlapping cycle.");
      return { evaluated: 0, claimed: 0, success: 0, failed: 0, skipped: 0 };
    }

    this.isPolling = true;
    const now = referenceTime || new Date();

    const result: PollResult = {
      evaluated: 0,
      claimed: 0,
      success: 0,
      failed: 0,
      skipped: 0,
    };

    try {
      // Find all scheduled events where triggerTime <= now
      const dueDocs = await this.prewarmRepository.findDueEvents(now);
      result.evaluated = dueDocs.length;

      if (dueDocs.length === 0) {
        this.logger.debug(`[PrewarmScheduler] Polled at ${now.toISOString()}: No due events found.`);
        return result;
      }

      this.logger.info(
        `[PrewarmScheduler] Detected ${dueDocs.length} due event(s) for prewarm at ${now.toISOString()}.`
      );

      for (const doc of dueDocs) {
        const event = doc.toScheduledEvent();
        try {
          const processRes = await this.prewarmService.processEvent(event, {
            workerId: `scheduler-${process.pid}`,
          });

          if (processRes.processed) {
            result.claimed++;
            result.success++;
            this.logger.info(
              `[PrewarmScheduler] ✓ Prewarm readiness & Plan generated for "${event.eventName}" (ID: ${event.eventId}) [Plan: ${processRes.plan?.planId || "N/A"}, Downstream: ${processRes.plan?.executionStatus || "N/A"}].`
            );
          } else {
            if (processRes.reason === "ALREADY_COMPLETED") {
              result.skipped++;
              this.logger.debug(
                `[PrewarmScheduler] Skipped already completed event "${event.eventName}" (${event.eventId}).`
              );
            } else if (processRes.reason === "IN_PROGRESS") {
              result.skipped++;
              this.logger.debug(
                `[PrewarmScheduler] Event "${event.eventName}" (${event.eventId}) is currently processing by active worker.`
              );
            } else {
              result.failed++;
              this.logger.warn(
                `[PrewarmScheduler] Event "${event.eventName}" (${event.eventId}) was not processed: ${processRes.reason}.`
              );
            }
          }
        } catch (itemErr: unknown) {
          result.failed++;
          const msg = itemErr instanceof Error ? itemErr.message : String(itemErr);
          this.logger.error(
            `[PrewarmScheduler] Unexpected failure processing event '${event.eventId}': ${msg}`
          );
        }
      }

      return result;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(`[PrewarmScheduler] Polling cycle failed: ${msg}`);
      throw error;
    } finally {
      this.isPolling = false;
    }
  }

  public getStatus(): { isRunning: boolean; isPolling: boolean; intervalMs: number; enabled: boolean } {
    return {
      isRunning: this.isRunning,
      isPolling: this.isPolling,
      intervalMs: this.intervalMs,
      enabled: this.enabled,
    };
  }
}
