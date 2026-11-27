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
  PocketMetricsSnapshot,
  PocketMutateEntry,
} from "./type";
import { PocketWal } from "./wal";

const DEFAULT_MAX_RETRIES = 3;
const ISOLATION_CIRCUIT_BREAKER_LIMIT = 5;

/**
 * Encapsulated write-behind memory partition with WAL durability,
 * deletion tombstones, batch operations, poison-pill isolation, and runtime metrics.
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

  private hits = 0;
  private misses = 0;
  private mutations = 0;
  private deletes = 0;
  private flushes = 0;
  private flushErrors = 0;
  private evictions = 0;
  private lastFlushDurationMs: number | null = null;
  private lastFlushAt: string | null = null;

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
      if (record.op === "set") {
        this.store.set(record.key, record.data, true);
      } else {
        this.store.markDeleted(record.key);
      }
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

  public async delete(key: string): Promise<boolean> {
    const transport = this.runtime.getTransport();
    if (transport.isLocalOwner(key)) {
      return this.applyLocalDelete(key);
    }
    return transport.deleteRemote(this.name, key);
  }

  public async mutateMany(
    entries: PocketMutateEntry<TInput>[],
  ): Promise<Map<string, TState>> {
    const transport = this.runtime.getTransport();
    const results = new Map<string, TState>();
    const remoteGroups = new Map<string, PocketMutateEntry<TInput>[]>();

    for (const entry of entries) {
      if (transport.isLocalOwner(entry.key)) {
        results.set(
          entry.key,
          await this.applyLocalMutate(entry.key, entry.input),
        );
      } else {
        const owner = transport.resolveOwner(entry.key);
        const list = remoteGroups.get(owner) ?? [];
        list.push(entry);
        remoteGroups.set(owner, list);
      }
    }

    const remoteResponses = await Promise.all(
      Array.from(remoteGroups.entries()).map(([owner, group]) =>
        transport.mutateManyRemote<TState, TInput>(owner, this.name, group),
      ),
    );

    for (const groupResults of remoteResponses) {
      for (const item of groupResults) {
        results.set(item.key, item.data);
      }
    }

    const ordered = new Map<string, TState>();
    for (const entry of entries) {
      const value = results.get(entry.key);
      if (value !== undefined) {
        ordered.set(entry.key, value);
      }
    }
    return ordered;
  }

  public async getMany(
    keys: string[],
  ): Promise<Map<string, TState | undefined>> {
    const transport = this.runtime.getTransport();
    const results = new Map<string, TState | undefined>();
    const remoteGroups = new Map<string, string[]>();
    const seen = new Set<string>();

    for (const key of keys) {
      if (seen.has(key)) continue;
      seen.add(key);

      if (transport.isLocalOwner(key)) {
        results.set(key, await this.applyLocalGet(key));
      } else {
        const owner = transport.resolveOwner(key);
        const list = remoteGroups.get(owner) ?? [];
        list.push(key);
        remoteGroups.set(owner, list);
      }
    }

    const remoteResponses = await Promise.all(
      Array.from(remoteGroups.entries()).map(([owner, groupKeys]) =>
        transport.getManyRemote<TState>(owner, this.name, groupKeys),
      ),
    );

    for (const groupResults of remoteResponses) {
      for (const item of groupResults) {
        results.set(item.key, item.data);
      }
    }

    const ordered = new Map<string, TState | undefined>();
    for (const key of keys) {
      ordered.set(key, results.get(key));
    }
    return ordered;
  }

  public async applyLocalMutate(key: string, input: TInput): Promise<TState> {
    await this.ensureLoaded(key);
    const latest = this.store.get(key);
    const nextState = this.config.reduce(latest, input, key);
    this.wal?.appendSet(key, nextState);
    this.store.set(key, nextState, true);
    this.mutations++;

    this.checkThreshold();
    return nextState;
  }

  public async applyLocalGet(key: string): Promise<TState | undefined> {
    return this.ensureLoaded(key);
  }

  public async applyLocalDelete(key: string): Promise<boolean> {
    this.wal?.appendDelete(key);
    const existed = this.store.markDeleted(key);
    this.deletes++;
    this.checkThreshold();
    return existed;
  }

  public async applyLocalMutateMany(
    entries: PocketMutateEntry<unknown>[],
  ): Promise<Array<{ key: string; data: unknown }>> {
    const results: Array<{ key: string; data: unknown }> = [];
    for (const entry of entries) {
      const data = await this.applyLocalMutate(
        entry.key,
        entry.input as TInput,
      );
      results.push({ key: entry.key, data });
    }
    return results;
  }

  public async applyLocalGetMany(
    keys: string[],
  ): Promise<Array<{ key: string; data: unknown }>> {
    const results: Array<{ key: string; data: unknown }> = [];
    for (const key of keys) {
      const data = await this.applyLocalGet(key);
      results.push({ key, data });
    }
    return results;
  }

  private checkThreshold(): void {
    const stats = this.store.stats();
    if (
      this.config.maxDirtyKeys !== undefined &&
      this.config.maxDirtyKeys > 0 &&
      stats.dirty + stats.tombstones >= this.config.maxDirtyKeys
    ) {
      this.runtime.notifyDirtyThreshold(this.name);
    }
  }

  private async ensureLoaded(key: string): Promise<TState | undefined> {
    if (this.store.isTombstoned(key)) {
      this.hits++;
      return undefined;
    }

    if (this.store.has(key)) {
      this.hits++;
      return this.store.get(key);
    }

    this.misses++;

    if (!this.config.load) {
      return undefined;
    }

    let pendingLoad = this.inflightLoads.get(key);
    if (!pendingLoad) {
      pendingLoad = this.config
        .load(key)
        .then((loaded) => {
          if (
            loaded !== undefined &&
            !this.store.has(key) &&
            !this.store.isTombstoned(key)
          ) {
            this.store.set(key, loaded, false);
          }
          if (this.store.isTombstoned(key)) return undefined;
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
    const deleteHandler = this.config.onDelete;

    const dirtyKeys =
      handler || fallbackDelegate ? this.store.drainDirtyKeys() : [];
    const tombstoneKeys = deleteHandler ? this.store.drainTombstones() : [];

    if (dirtyKeys.length === 0 && tombstoneKeys.length === 0) return 0;

    this.isFlushing = true;
    const startedAt = Date.now();
    let totalProcessed = 0;

    try {
      if (dirtyKeys.length > 0) {
        if (handler) {
          const batch = this.store.extractBatch(dirtyKeys);
          if (batch.length > 0) {
            try {
              await handler(batch);
              for (const item of batch) {
                this.store.clearRetry(item.key);
              }
              totalProcessed += batch.length;
            } catch (batchError) {
              totalProcessed += await this.isolateFailedBatch(
                handler,
                batch,
                batchError,
              );
            }
          }
        } else if (fallbackDelegate) {
          try {
            await fallbackDelegate(dirtyKeys, this.store.snapshotRaw());
            for (const key of dirtyKeys) {
              this.store.clearRetry(key);
            }
            totalProcessed += dirtyKeys.length;
          } catch (error) {
            this.store.requeueKeys(dirtyKeys);
            if (tombstoneKeys.length > 0) {
              this.store.requeueTombstones(tombstoneKeys);
            }
            throw error;
          }
        }
      }

      if (tombstoneKeys.length > 0 && deleteHandler) {
        try {
          await deleteHandler(tombstoneKeys);
          totalProcessed += tombstoneKeys.length;
        } catch (deleteError) {
          this.store.requeueTombstones(tombstoneKeys);
          this.compactWal();
          throw deleteError;
        }
      }

      this.compactWal();
      this.flushes++;
      this.lastFlushDurationMs = Date.now() - startedAt;
      this.lastFlushAt = new Date().toISOString();
      return totalProcessed;
    } catch (error) {
      this.flushErrors++;
      throw error;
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
    this.wal.compact(this.store.getDirtyEntries(), this.store.getTombstones());
  }

  public evict(): number {
    const count = this.store.evictStale();
    this.evictions += count;
    return count;
  }

  public stats(): { size: number; dirty: number; tombstones: number } {
    return this.store.stats();
  }

  public metrics(): PocketMetricsSnapshot {
    const storeStats = this.store.stats();
    return {
      name: this.name,
      size: storeStats.size,
      dirty: storeStats.dirty,
      tombstones: storeStats.tombstones,
      hits: this.hits,
      misses: this.misses,
      mutations: this.mutations,
      deletes: this.deletes,
      flushes: this.flushes,
      flushErrors: this.flushErrors,
      evictions: this.evictions,
      lastFlushDurationMs: this.lastFlushDurationMs,
      lastFlushAt: this.lastFlushAt,
    };
  }

  public clear(): void {
    this.inflightLoads.clear();
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
    this.mutations = 0;
    this.deletes = 0;
    this.flushes = 0;
    this.flushErrors = 0;
    this.evictions = 0;
    this.lastFlushDurationMs = null;
    this.lastFlushAt = null;
  }
}

export function definePocket<TState, TInput = Partial<TState>>(
  config: PocketConfig<TState, TInput>,
  runtime: PocketRuntime = pocketRuntime,
): Pocket<TState, TInput> {
  return new Pocket(config, runtime);
}
