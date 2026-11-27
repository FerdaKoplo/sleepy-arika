import {
  pocketRuntime,
  type PocketInstance,
  type PocketRuntime,
} from "./runtime";
import { PocketStore } from "./store";
import type { ArikaSyncDelegate, PocketConfig } from "./type";

/**
 * Encapsulated write-behind memory partition.
 * Mutations and reads automatically execute on the core owning `key` in the hash ring.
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
    this.runtime.register(this);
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
    this.store.set(key, nextState, true);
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
        if (batch.length > 0) {
          await handler(batch);
        }
        return batch.length;
      }

      if (fallbackDelegate) {
        await fallbackDelegate(dirtyKeys, this.store.snapshotRaw());
        return dirtyKeys.length;
      }

      return 0;
    } catch (error) {
      this.store.requeueKeys(dirtyKeys);
      throw error;
    } finally {
      this.isFlushing = false;
    }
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
