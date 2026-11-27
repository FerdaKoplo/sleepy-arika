export interface ClusterPocket<T = unknown> {
  data: T;
  lastAccessed: number;
}

export interface PocketBatchItem<T = unknown> {
  key: string;
  data: T;
}

export interface PocketMutateEntry<TInput = unknown> {
  key: string;
  input: TInput;
}

export interface PocketMetricsSnapshot {
  name: string;
  size: number;
  dirty: number;
  tombstones: number;
  hits: number;
  misses: number;
  mutations: number;
  deletes: number;
  flushes: number;
  flushErrors: number;
  evictions: number;
  lastFlushDurationMs: number | null;
  lastFlushAt: string | null;
}

export interface DepartmentStatsSnapshot {
  departmentId: string;
  uptimeSec: number;
  memoryRssMb: number;
  pockets: PocketMetricsSnapshot[];
}

export interface ClusterStatsReport {
  workerCount: number;
  respondingDepartments: number;
  totals: {
    entries: number;
    dirty: number;
    tombstones: number;
    hits: number;
    misses: number;
    hitRate: number;
    mutations: number;
    deletes: number;
    flushes: number;
    flushErrors: number;
    evictions: number;
  };
  departments: DepartmentStatsSnapshot[];
}

export interface PocketConfig<TState, TInput> {
  /** Unique namespace for this pocket across all workers. */
  name: string;
  /** Pure state transition executed on the worker core that owns `key`. */
  reduce: (current: TState | undefined, input: TInput, key: string) => TState;
  /** Optional read-through loader invoked on a cache miss on the owning core. */
  load?: (key: string) => Promise<TState | undefined>;
  /** Optional persistence delegate invoked when dirty keys are flushed. */
  onSync?: (batch: PocketBatchItem<TState>[]) => Promise<void>;
  /** Optional persistence delegate invoked when deleted keys (tombstones) are flushed. */
  onDelete?: (keys: string[]) => Promise<void>;
  /** Evict clean (non-dirty) entries older than this duration in ms. */
  ttlMs?: number;
  /** Maximum clean+dirty entries before oldest clean entries are evicted. */
  maxEntries?: number;
  /** Trigger an early background flush when dirty/tombstoned keys reach this count. */
  maxDirtyKeys?: number;
  /** Maximum flush attempts per dirty key before routing to `onDeadLetter`. Default: 3. */
  maxRetries?: number;
  /** Invoked when a dirty key exceeds `maxRetries` during flush isolation. */
  onDeadLetter?: (
    item: PocketBatchItem<TState>,
    error: unknown,
  ) => Promise<void> | void;
  /** Optional override directory for this pocket's Write-Ahead Log. */
  walDir?: string;
}

export interface PocketTransport {
  resolveOwner(key: string): string;
  isLocalOwner(key: string): boolean;
  getLocalDepartmentId(): string;
  getWorkerCount(): number;
  mutateRemote<TState, TInput>(
    pocketName: string,
    key: string,
    input: TInput,
  ): Promise<TState>;
  getRemote<TState>(
    pocketName: string,
    key: string,
  ): Promise<TState | undefined>;
  deleteRemote(pocketName: string, key: string): Promise<boolean>;
  mutateManyRemote<TState, TInput>(
    targetDepartment: string,
    pocketName: string,
    entries: PocketMutateEntry<TInput>[],
  ): Promise<Array<{ key: string; data: TState }>>;
  getManyRemote<TState>(
    targetDepartment: string,
    pocketName: string,
    keys: string[],
  ): Promise<Array<{ key: string; data: TState | undefined }>>;
  collectAllStats?(): Promise<DepartmentStatsSnapshot[]>;
}

export type ArikaSyncDelegate = (
  keysToSync: string[],
  memory: Map<string, ClusterPocket<unknown>>,
) => Promise<void>;

export interface CacheMutatePayload<T = unknown> {
  key: string;
  data: T;
}

export type ArikaIpcMessage =
  | {
      type: "ARIKA_RPC_MUTATE";
      requestId: string;
      sourceDepartment: string;
      targetDepartment: string;
      pocketName: string;
      key: string;
      input: unknown;
    }
  | {
      type: "ARIKA_RPC_GET";
      requestId: string;
      sourceDepartment: string;
      targetDepartment: string;
      pocketName: string;
      key: string;
    }
  | {
      type: "ARIKA_RPC_DELETE";
      requestId: string;
      sourceDepartment: string;
      targetDepartment: string;
      pocketName: string;
      key: string;
    }
  | {
      type: "ARIKA_RPC_MUTATE_MANY";
      requestId: string;
      sourceDepartment: string;
      targetDepartment: string;
      pocketName: string;
      entries: PocketMutateEntry<unknown>[];
    }
  | {
      type: "ARIKA_RPC_GET_MANY";
      requestId: string;
      sourceDepartment: string;
      targetDepartment: string;
      pocketName: string;
      keys: string[];
    }
  | {
      type: "ARIKA_RPC_STATS_FANOUT";
      requestId: string;
      sourceDepartment: string;
    }
  | {
      type: "ARIKA_RPC_STATS_REQ";
      requestId: string;
      sourceDepartment: string;
    }
  | {
      type: "ARIKA_RPC_STATS_RES";
      requestId: string;
      departmentId: string;
      stats: DepartmentStatsSnapshot;
    }
  | {
      type: "ARIKA_RPC_RESPONSE";
      requestId: string;
      targetDepartment: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    };

export interface PaginationParams {
  page?: string | number;
  limit?: string | number;
  search?: string;
}

export interface PaginatedResult<T> {
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  data: T[];
}

export interface PrismaDelegate<TModel, TWhereInput, TOrderByInput> {
  count(args?: { where?: TWhereInput }): Promise<number>;
  findMany(args?: {
    where?: TWhereInput;
    skip?: number;
    take?: number;
    orderBy?: TOrderByInput | TOrderByInput[];
  }): Promise<TModel[]>;
}
