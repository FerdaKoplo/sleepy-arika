import type { ClusterPocket, PocketBatchItem } from "./type";

export interface PocketStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
}

/**
 * Encapsulates an isolated per-pocket in-memory key/value store and dirty-key tracker.
 * Dirty keys are never evicted before being flushed to persistent storage.
 */
export class PocketStore<TState> {
  private readonly entries = new Map<string, ClusterPocket<TState>>();
  private readonly dirtyKeys = new Set<string>();
  private readonly retryCounts = new Map<string, number>();
  private readonly ttlMs?: number;
  private readonly maxEntries?: number;

  constructor(options: PocketStoreOptions = {}) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries;
  }

  public has(key: string): boolean {
    return this.entries.has(key);
  }

  public get(key: string): TState | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    entry.lastAccessed = Date.now();
    return entry.data;
  }

  public peek(key: string): TState | undefined {
    return this.entries.get(key)?.data;
  }

  public set(key: string, data: TState, markDirty = true): void {
    this.entries.set(key, {
      data,
      lastAccessed: Date.now(),
    });
    if (markDirty) {
      this.dirtyKeys.add(key);
    }
  }

  public drainDirtyKeys(): string[] {
    if (this.dirtyKeys.size === 0) return [];
    const keys = Array.from(this.dirtyKeys);
    this.dirtyKeys.clear();
    return keys;
  }

  public requeueKeys(keys: string[]): void {
    for (const key of keys) {
      this.dirtyKeys.add(key);
    }
  }

  public getDirtyEntries(): PocketBatchItem<TState>[] {
    const items: PocketBatchItem<TState>[] = [];
    for (const key of this.dirtyKeys) {
      const entry = this.entries.get(key);
      if (entry) {
        items.push({ key, data: entry.data });
      }
    }
    return items;
  }

  public incrementRetry(key: string): number {
    const next = (this.retryCounts.get(key) ?? 0) + 1;
    this.retryCounts.set(key, next);
    return next;
  }

  public clearRetry(key: string): void {
    this.retryCounts.delete(key);
  }

  public getRetryCount(key: string): number {
    return this.retryCounts.get(key) ?? 0;
  }

  public extractBatch(keys: string[]): PocketBatchItem<TState>[] {
    const batch: PocketBatchItem<TState>[] = [];
    for (const key of keys) {
      const entry = this.entries.get(key);
      if (entry) {
        batch.push({ key, data: entry.data });
      }
    }
    return batch;
  }

  public snapshotRaw(): Map<string, ClusterPocket<unknown>> {
    return new Map(this.entries) as Map<string, ClusterPocket<unknown>>;
  }

  /**
   * Evicts expired or overflow entries that are clean (not pending DB sync).
   */
  public evictStale(now = Date.now()): number {
    let evicted = 0;

    if (this.ttlMs !== undefined && this.ttlMs > 0) {
      for (const [key, entry] of this.entries.entries()) {
        if (this.dirtyKeys.has(key)) continue;
        if (now - entry.lastAccessed >= this.ttlMs) {
          this.entries.delete(key);
          this.retryCounts.delete(key);
          evicted++;
        }
      }
    }

    if (this.maxEntries !== undefined && this.maxEntries > 0) {
      if (this.entries.size > this.maxEntries) {
        const cleanEntries = Array.from(this.entries.entries())
          .filter(([key]) => !this.dirtyKeys.has(key))
          .sort((a, b) => a[1].lastAccessed - b[1].lastAccessed);

        for (const [key] of cleanEntries) {
          if (this.entries.size <= this.maxEntries) break;
          this.entries.delete(key);
          this.retryCounts.delete(key);
          evicted++;
        }
      }
    }

    return evicted;
  }

  public stats(): { size: number; dirty: number } {
    return {
      size: this.entries.size,
      dirty: this.dirtyKeys.size,
    };
  }

  public clear(): void {
    this.entries.clear();
    this.dirtyKeys.clear();
    this.retryCounts.clear();
  }
}
