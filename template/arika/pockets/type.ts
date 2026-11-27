export interface ClusterPocket<T = unknown> {
  data: T;
  lastAccessed: number;
}

export interface PocketBatchItem<T = unknown> {
  key: string;
  data: T;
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
  /** Evict clean (non-dirty) entries older than this duration in ms. */
  ttlMs?: number;
  /** Maximum clean+dirty entries before oldest clean entries are evicted. */
  maxEntries?: number;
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
