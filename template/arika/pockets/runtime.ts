import { ArikaRing } from "./ring";
import type {
  ArikaSyncDelegate,
  PocketMutateEntry,
  PocketTransport,
} from "./type";

export interface PocketInstance {
  readonly name: string;
  applyLocalMutate(key: string, input: unknown): Promise<unknown>;
  applyLocalGet(key: string): Promise<unknown>;
  applyLocalDelete(key: string): Promise<boolean>;
  applyLocalMutateMany(
    entries: PocketMutateEntry<unknown>[],
  ): Promise<Array<{ key: string; data: unknown }>>;
  applyLocalGetMany(
    keys: string[],
  ): Promise<Array<{ key: string; data: unknown }>>;
  configureWal(walDir: string, departmentId: string): void;
  recoverFromWal(): number;
  flush(fallbackDelegate?: ArikaSyncDelegate): Promise<number>;
  evict(): number;
  stats(): { size: number; dirty: number; tombstones: number };
  clear(): void;
}

class LocalPocketTransport implements PocketTransport {
  private readonly ring = new ArikaRing(["1"]);

  public resolveOwner(key: string): string {
    return this.ring.getNodeKey(key) || "1";
  }

  public isLocalOwner(_key: string): boolean {
    return true;
  }

  public getLocalDepartmentId(): string {
    return "1";
  }

  public getWorkerCount(): number {
    return 1;
  }

  public async mutateRemote<TState, TInput>(): Promise<TState> {
    throw new Error("Remote IPC mutate called in local transport mode.");
  }

  public async getRemote<TState>(): Promise<TState | undefined> {
    throw new Error("Remote IPC get called in local transport mode.");
  }

  public async deleteRemote(): Promise<boolean> {
    throw new Error("Remote IPC delete called in local transport mode.");
  }

  public async mutateManyRemote<TState, TInput>(): Promise<
    Array<{ key: string; data: TState }>
  > {
    throw new Error("Remote IPC mutateMany called in local transport mode.");
  }

  public async getManyRemote<TState>(): Promise<
    Array<{ key: string; data: TState | undefined }>
  > {
    throw new Error("Remote IPC getMany called in local transport mode.");
  }
}

/**
 * Central coordinator encapsulating registered pockets, WAL recovery,
 * threshold notifications, and cluster/distributed transport binding.
 */
export class PocketRuntime {
  private readonly pockets = new Map<string, PocketInstance>();
  private transport: PocketTransport = new LocalPocketTransport();
  private walDir?: string;
  private thresholdListener?: (pocketName: string) => void;

  public register(pocket: PocketInstance): void {
    const existing = this.pockets.get(pocket.name);
    if (existing && existing !== pocket) {
      throw new Error(
        `Pocket "${pocket.name}" is already registered. Each pocket must have a unique name.`,
      );
    }
    this.pockets.set(pocket.name, pocket);
    if (this.walDir) {
      pocket.configureWal(this.walDir, this.transport.getLocalDepartmentId());
    }
  }

  public getPocket(name: string): PocketInstance | undefined {
    return this.pockets.get(name);
  }

  public listPockets(): PocketInstance[] {
    return Array.from(this.pockets.values());
  }

  public bindTransport(transport: PocketTransport): void {
    this.transport = transport;
    if (this.walDir) {
      this.configureWal(this.walDir);
    }
  }

  public getTransport(): PocketTransport {
    return this.transport;
  }

  public configureWal(walDir: string): void {
    this.walDir = walDir;
    const deptId = this.transport.getLocalDepartmentId();
    for (const pocket of this.pockets.values()) {
      pocket.configureWal(walDir, deptId);
    }
  }

  public recoverAll(): number {
    let recovered = 0;
    for (const pocket of this.pockets.values()) {
      recovered += pocket.recoverFromWal();
    }
    return recovered;
  }

  public setThresholdListener(listener?: (pocketName: string) => void): void {
    this.thresholdListener = listener;
  }

  public notifyDirtyThreshold(pocketName: string): void {
    this.thresholdListener?.(pocketName);
  }

  private requirePocket(pocketName: string): PocketInstance {
    const pocket = this.pockets.get(pocketName);
    if (!pocket) {
      throw new Error(`Unknown pocket "${pocketName}" on target worker.`);
    }
    return pocket;
  }

  public async handleRemoteMutate(
    pocketName: string,
    key: string,
    input: unknown,
  ): Promise<unknown> {
    return this.requirePocket(pocketName).applyLocalMutate(key, input);
  }

  public async handleRemoteGet(
    pocketName: string,
    key: string,
  ): Promise<unknown> {
    return this.requirePocket(pocketName).applyLocalGet(key);
  }

  public async handleRemoteDelete(
    pocketName: string,
    key: string,
  ): Promise<boolean> {
    return this.requirePocket(pocketName).applyLocalDelete(key);
  }

  public async handleRemoteMutateMany(
    pocketName: string,
    entries: PocketMutateEntry<unknown>[],
  ): Promise<Array<{ key: string; data: unknown }>> {
    return this.requirePocket(pocketName).applyLocalMutateMany(entries);
  }

  public async handleRemoteGetMany(
    pocketName: string,
    keys: string[],
  ): Promise<Array<{ key: string; data: unknown }>> {
    return this.requirePocket(pocketName).applyLocalGetMany(keys);
  }

  public async flushPocket(
    pocketName: string,
    fallbackDelegate?: ArikaSyncDelegate,
  ): Promise<number> {
    const pocket = this.pockets.get(pocketName);
    if (!pocket) return 0;
    return pocket.flush(fallbackDelegate);
  }

  public async flushAll(fallbackDelegate?: ArikaSyncDelegate): Promise<number> {
    let totalFlushed = 0;
    const errors: unknown[] = [];

    for (const pocket of this.pockets.values()) {
      try {
        totalFlushed += await pocket.flush(fallbackDelegate);
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw errors[0];
    }

    return totalFlushed;
  }

  public evictAll(): number {
    let totalEvicted = 0;
    for (const pocket of this.pockets.values()) {
      totalEvicted += pocket.evict();
    }
    return totalEvicted;
  }

  public reset(): void {
    for (const pocket of this.pockets.values()) {
      pocket.clear();
    }
    this.pockets.clear();
    this.walDir = undefined;
    this.thresholdListener = undefined;
    this.transport = new LocalPocketTransport();
  }
}

export const pocketRuntime = new PocketRuntime();
