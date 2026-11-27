import {
  pocketRuntime,
  type PocketInstance,
  type PocketRuntime,
} from "./runtime";
import { PocketStore } from "./store";
import type {
  ArikaSyncDelegate,
  PocketBatchItem,
  PocketConfig,
} from "./type";
import { PocketWal } from "./wal";

const DEFAULT_MAX_RETRIES = 3;
const ISOLATION_CIRCUIT_BREAKER_LIMIT = 5;

/**
 * Encapsulated write-behind memory partition with optional WAL durability,
 * poison-pill isolation, and threshold-triggered flushing.
 */
export class Pocket<TState, TInput = Partial<TState>> implements PocketInstance {
  public readonly name: string;
  private readonly config: PocketConfig<TState, TInput>;
  private readonly store: PocketStore<TState>;
  private readonly runtime: PocketRuntime;
  private readonly inflightLoads = new Map<
    string,
    Promise<TState | undefined>
  >();
  private wal?: PocketWal<TState>;
  private isFlushing = false;

  constructor(
    config: PocketConfig<TState, TInput>,
    runtime: PocketRuntime = pocketRuntime,
  ) {
    this.name = config.name;
    this.config = config;
    this.runtime = runtime;
    this.store = new PocketStore<TState>({
      ttlMs: config.ttlMs,
      maxEntries: config.maxEntries,
    });

    if (config.walDir) {
      this.configureWal(
        config.walDir,
        this.runtime.getTransport().getLocalDepartmentId(),
      );
    }

    this.runtime.register(this);
  }

  public configureWal(walDir: string, departmentId: string): void {
    const effectiveDir = this.config.walDir ?? walDir;
    this.wal = new PocketWal<TState>(effectiveDir, this.name, departmentId);
  }

  public recoverFromWal(): number {
    if (!this.wal) return 0;
    const records = this.wal.replay();
    if (records.length === 0) return 0;

    let restored = 0;
    for (const record of records) {
      this.store.set(record.key, record.data, true);
      restored++;
    }
    return restored;
  }

  public async mutate(key: string, input: TInput): Promise<TState> {
    const transport = this.runtime.getTransport();
    if (transport.isLocalOwner(key)) {
      return this.applyLocalMutate(key, input);
    }
    return transport.mutateRemote<TState, TInput>(this.name, key, input);
  }

  public async get(key: string): Promise<TState | undefined> {
    const transport = this.runtime.getTransport();
    if (transport.isLocalOwner(key)) {
      return this.applyLocalGet(key);
    }
    return transport.getRemote<TState>(this.name, key);
  }

  public async applyLocalMutate(key: string, input: TInput): Promise<TState> {
    await this.ensureLoaded(key);
    // Re-read synchronously after awaiting load so concurrent cold-start mutations serialize cleanly.
    const latest = this.store.get(key);
    const nextState = this.config.reduce(latest, input, key);
    this.wal?.appendSet(key, nextState);
    this.store.set(key, nextState, true);

    if (
      this.config.maxDirtyKeys !== undefined &&
      this.config.maxDirtyKeys > 0 &&
      this.store.stats().dirty >= this.config.maxDirtyKeys
    ) {
      this.runtime.notifyDirtyThreshold(this.name);
    }

    return nextState;
  }

  public async applyLocalGet(key: string): Promise<TState | undefined> {
    return this.ensureLoaded(key);
  }

  private async ensureLoaded(key: string): Promise<TState | undefined> {
    if (this.store.has(key)) {
      return this.store.get(key);
    }

    if (!this.config.load) {
      return undefined;
    }

    let pendingLoad = this.inflightLoads.get(key);
    if (!pendingLoad) {
      pendingLoad = this.config
        .load(key)
        .then((loaded) => {
          if (loaded !== undefined && !this.store.has(key)) {
            this.store.set(key, loaded, false);
          }
          return this.store.peek(key) ?? loaded;
        })
        .finally(() => {
          this.inflightLoads.delete(key);
        });
      this.inflightLoads.set(key, pendingLoad);
    }

    return pendingLoad;
  }

  public async flush(fallbackDelegate?: ArikaSyncDelegate): Promise<number> {
    if (this.isFlushing) return 0;

    const handler = this.config.onSync;
    if (!handler && !fallbackDelegate) return 0;

    const dirtyKeys = this.store.drainDirtyKeys();
    if (dirtyKeys.length === 0) return 0;

    this.isFlushing = true;
    try {
      if (handler) {
        const batch = this.store.extractBatch(dirtyKeys);
        if (batch.length === 0) return 0;

        try {
          await handler(batch);
          for (const item of batch) {
            this.store.clearRetry(item.key);
          }
          this.compactWal();
          return batch.length;
        } catch (batchError) {
          return await this.isolateFailedBatch(handler, batch, batchError);
        }
      }

      if (fallbackDelegate) {
        try {
          await fallbackDelegate(dirtyKeys, this.store.snapshotRaw());
          for (const key of dirtyKeys) {
            this.store.clearRetry(key);
          }
          this.compactWal();
          return dirtyKeys.length;
        } catch (error) {
          this.store.requeueKeys(dirtyKeys);
          throw error;
        }
      }

      return 0;
    } finally {
      this.isFlushing = false;
    }
  }

  private async isolateFailedBatch(
    handler: (batch: PocketBatchItem<TState>[]) => Promise<void>,
    batch: PocketBatchItem<TState>[],
    batchError: unknown,
  ): Promise<number> {
    const maxRetries = Math.max(1, this.config.maxRetries ?? DEFAULT_MAX_RETRIES);

    // Single-item batch failed: handle retry/dead-letter directly without redundant retry call.
    if (batch.length === 1) {
      await this.handleFailedItem(batch[0], batchError, maxRetries);
      this.compactWal();
      throw batchError;
    }

    let succeeded = 0;
    let consecutiveFailures = 0;
    let lastError: unknown = batchError;

    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      try {
        await handler([item]);
        this.store.clearRetry(item.key);
        succeeded++;
        consecutiveFailures = 0;
      } catch (itemError) {
        lastError = itemError;
        consecutiveFailures++;
        await this.handleFailedItem(item, itemError, maxRetries);

        // Protect DB pools during full outages by short-circuiting and re-queuing remaining items.
        if (consecutiveFailures >= ISOLATION_CIRCUIT_BREAKER_LIMIT) {
          const remainingKeys = batch.slice(i + 1).map((entry) => entry.key);
          this.store.requeueKeys(remainingKeys);
          break;
        }
      }
    }

    this.compactWal();

    if (succeeded === 0) {
      throw lastError;
    }

    return succeeded;
  }

  private async handleFailedItem(
    item: PocketBatchItem<TState>,
    error: unknown,
    maxRetries: number,
  ): Promise<void> {
    const attempts = this.store.incrementRetry(item.key);
    if (attempts >= maxRetries) {
      this.store.clearRetry(item.key);
      if (this.config.onDeadLetter) {
        await this.config.onDeadLetter(item, error);
      } else {
        console.error(
          `Pocket "${this.name}" dropped key "${item.key}" after ${attempts} failed sync attempts:`,
          error,
        );
      }
      return;
    }

    this.store.requeueKeys([item.key]);
  }

  private compactWal(): void {
    if (!this.wal) return;
    this.wal.compact(this.store.getDirtyEntries());
  }

  public evict(): number {
    return this.store.evictStale();
  }

  public stats(): { size: number; dirty: number } {
    return this.store.stats();
  }

  public clear(): void {
    this.inflightLoads.clear();
    this.store.clear();
  }
}

export function definePocket<TState, TInput = Partial<TState>>(
  config: PocketConfig<TState, TInput>,
  runtime: PocketRuntime = pocketRuntime,
): Pocket<TState, TInput> {
  return new Pocket(config, runtime);
}
