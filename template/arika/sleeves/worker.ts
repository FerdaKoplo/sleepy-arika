import { pocketRuntime, type PocketRuntime } from "../pockets/runtime";
import type { ArikaSyncDelegate } from "../pockets/type";

export interface SyncSchedulerOptions {
  intervalMs: number;
  jitterMs?: number;
  runtime?: PocketRuntime;
  fallbackDelegate?: ArikaSyncDelegate;
  onError?: (error: unknown) => void;
}

/**
 * Encapsulates background write-behind flushing and clean-entry eviction.
 * Supports both interval-based and dirty-threshold-triggered flushes with re-entrancy protection.
 */
export class SyncScheduler {
  private readonly intervalMs: number;
  private readonly jitterMs: number;
  private readonly runtime: PocketRuntime;
  private readonly fallbackDelegate?: ArikaSyncDelegate;
  private readonly onError: (error: unknown) => void;

  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private isFlushing = false;
  private readonly pendingThresholdPockets = new Set<string>();
  private drainingThresholds = false;

  constructor(options: SyncSchedulerOptions) {
    this.intervalMs = options.intervalMs;
    this.jitterMs = options.jitterMs ?? 0;
    this.runtime = options.runtime ?? pocketRuntime;
    this.fallbackDelegate = options.fallbackDelegate;
    this.onError =
      options.onError ??
      ((err) => {
        console.error("Sync failed! Arika will retry next cycle:", err);
      });
  }

  public start(): void {
    if (this.timer || this.stopped) return;
    this.runtime.setThresholdListener((pocketName) => {
      this.triggerThresholdFlush(pocketName);
    });
    this.scheduleNext();
  }

  public stop(): void {
    this.stopped = true;
    this.runtime.setThresholdListener(undefined);
    this.pendingThresholdPockets.clear();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private triggerThresholdFlush(pocketName: string): void {
    if (this.stopped) return;
    this.pendingThresholdPockets.add(pocketName);
    if (this.drainingThresholds) return;
    this.drainingThresholds = true;

    queueMicrotask(async () => {
      try {
        while (!this.stopped && this.pendingThresholdPockets.size > 0) {
          const nextName = this.pendingThresholdPockets.values().next().value;
          if (!nextName) break;
          this.pendingThresholdPockets.delete(nextName);
          try {
            await this.runtime.flushPocket(nextName, this.fallbackDelegate);
            this.runtime.evictAll();
          } catch (err) {
            this.onError(err);
          }
        }
      } finally {
        this.drainingThresholds = false;
      }
    });
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    const jitter =
      this.jitterMs > 0 ? Math.floor(Math.random() * this.jitterMs) : 0;
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      try {
        await this.flushNow();
      } catch (err) {
        this.onError(err);
      } finally {
        this.scheduleNext();
      }
    }, this.intervalMs + jitter);
    this.timer.unref?.();
  }

  public async flushNow(): Promise<number> {
    if (this.isFlushing) return 0;
    this.isFlushing = true;
    try {
      const flushed = await this.runtime.flushAll(this.fallbackDelegate);
      this.runtime.evictAll();
      return flushed;
    } finally {
      this.isFlushing = false;
    }
  }
}

export async function flushPendingSyncs(
  delegate?: ArikaSyncDelegate,
  runtime: PocketRuntime = pocketRuntime,
): Promise<number> {
  return runtime.flushAll(delegate);
}
