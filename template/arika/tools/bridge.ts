import cluster from "node:cluster";
import crypto from "node:crypto";
import process from "node:process";
import type { ArikaRing } from "../pockets/ring";
import { pocketRuntime, type PocketRuntime } from "../pockets/runtime";
import type {
  ArikaIpcMessage,
  PocketMutateEntry,
  PocketTransport,
} from "../pockets/type";

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Encapsulates worker-to-worker RPC over Node cluster IPC.
 * Calls targeting the current worker execute directly in RAM without IPC overhead.
 */
export class ClusterBridge implements PocketTransport {
  private readonly ring: ArikaRing;
  private readonly departmentId: string;
  private readonly workerCount: number;
  private readonly rpcTimeoutMs: number;
  private readonly runtime: PocketRuntime;
  private readonly pending = new Map<string, PendingRpc>();
  private bound = false;

  constructor(options: {
    ring: ArikaRing;
    departmentId: string;
    workerCount: number;
    rpcTimeoutMs?: number;
    runtime?: PocketRuntime;
  }) {
    this.ring = options.ring;
    this.departmentId = options.departmentId;
    this.workerCount = options.workerCount;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 5000;
    this.runtime = options.runtime ?? pocketRuntime;
  }

  public resolveOwner(key: string): string {
    return this.ring.getNodeKey(key) || this.departmentId;
  }

  public isLocalOwner(key: string): boolean {
    return this.resolveOwner(key) === this.departmentId;
  }

  public getLocalDepartmentId(): string {
    return this.departmentId;
  }

  public getWorkerCount(): number {
    return this.workerCount;
  }

  public bindWorkerListener(): void {
    if (this.bound) return;
    this.bound = true;

    process.on("message", (raw: unknown) => {
      if (!isArikaIpcMessage(raw)) return;
      void this.handleWorkerMessage(raw);
    });
  }

  private async handleWorkerMessage(msg: ArikaIpcMessage): Promise<void> {
    if (msg.type === "ARIKA_RPC_RESPONSE") {
      const pending = this.pending.get(msg.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg.requestId);

      if (msg.ok) {
        pending.resolve(msg.data);
      } else {
        pending.reject(new Error(msg.error || "Remote pocket RPC failed"));
      }
      return;
    }

    const reply = (ok: boolean, data?: unknown, error?: string) => {
      sendIpcToPrimary({
        type: "ARIKA_RPC_RESPONSE",
        requestId: msg.requestId,
        targetDepartment: msg.sourceDepartment,
        ok,
        data,
        error,
      });
    };

    try {
      if (msg.type === "ARIKA_RPC_MUTATE") {
        reply(
          true,
          await this.runtime.handleRemoteMutate(
            msg.pocketName,
            msg.key,
            msg.input,
          ),
        );
      } else if (msg.type === "ARIKA_RPC_GET") {
        reply(
          true,
          await this.runtime.handleRemoteGet(msg.pocketName, msg.key),
        );
      } else if (msg.type === "ARIKA_RPC_DELETE") {
        reply(
          true,
          await this.runtime.handleRemoteDelete(msg.pocketName, msg.key),
        );
      } else if (msg.type === "ARIKA_RPC_MUTATE_MANY") {
        reply(
          true,
          await this.runtime.handleRemoteMutateMany(
            msg.pocketName,
            msg.entries,
          ),
        );
      } else if (msg.type === "ARIKA_RPC_GET_MANY") {
        reply(
          true,
          await this.runtime.handleRemoteGetMany(msg.pocketName, msg.keys),
        );
      }
    } catch (err) {
      reply(false, undefined, err instanceof Error ? err.message : String(err));
    }
  }

  public mutateRemote<TState, TInput>(
    pocketName: string,
    key: string,
    input: TInput,
  ): Promise<TState> {
    return this.sendRpc<TState>({
      type: "ARIKA_RPC_MUTATE",
      requestId: crypto.randomUUID(),
      sourceDepartment: this.departmentId,
      targetDepartment: this.resolveOwner(key),
      pocketName,
      key,
      input,
    });
  }

  public getRemote<TState>(
    pocketName: string,
    key: string,
  ): Promise<TState | undefined> {
    return this.sendRpc<TState | undefined>({
      type: "ARIKA_RPC_GET",
      requestId: crypto.randomUUID(),
      sourceDepartment: this.departmentId,
      targetDepartment: this.resolveOwner(key),
      pocketName,
      key,
    });
  }

  public deleteRemote(pocketName: string, key: string): Promise<boolean> {
    return this.sendRpc<boolean>({
      type: "ARIKA_RPC_DELETE",
      requestId: crypto.randomUUID(),
      sourceDepartment: this.departmentId,
      targetDepartment: this.resolveOwner(key),
      pocketName,
      key,
    });
  }

  public mutateManyRemote<TState, TInput>(
    targetDepartment: string,
    pocketName: string,
    entries: PocketMutateEntry<TInput>[],
  ): Promise<Array<{ key: string; data: TState }>> {
    return this.sendRpc<Array<{ key: string; data: TState }>>({
      type: "ARIKA_RPC_MUTATE_MANY",
      requestId: crypto.randomUUID(),
      sourceDepartment: this.departmentId,
      targetDepartment,
      pocketName,
      entries,
    });
  }

  public getManyRemote<TState>(
    targetDepartment: string,
    pocketName: string,
    keys: string[],
  ): Promise<Array<{ key: string; data: TState | undefined }>> {
    return this.sendRpc<Array<{ key: string; data: TState | undefined }>>({
      type: "ARIKA_RPC_GET_MANY",
      requestId: crypto.randomUUID(),
      sourceDepartment: this.departmentId,
      targetDepartment,
      pocketName,
      keys,
    });
  }

  private sendRpc<TResult>(
    message: Exclude<ArikaIpcMessage, { type: "ARIKA_RPC_RESPONSE" }>,
  ): Promise<TResult> {
    if (!process.send) {
      return Promise.reject(
        new Error("ClusterBridge cannot send IPC outside a worker process."),
      );
    }

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(message.requestId);
        reject(
          new Error(
            `Pocket RPC "${message.pocketName}" to department ${message.targetDepartment} timed out after ${this.rpcTimeoutMs}ms`,
          ),
        );
      }, this.rpcTimeoutMs);
      timer.unref?.();

      this.pending.set(message.requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      sendIpcToPrimary(message);
    });
  }
}

export function sendIpcToPrimary(message: ArikaIpcMessage): void {
  if (process.send) {
    process.send(message);
  }
}

export function bindPrimaryRouter(
  departmentWorkers: Map<string, cluster.Worker>,
): void {
  cluster.on("message", (sourceWorker: cluster.Worker, raw: unknown) => {
    if (!isArikaIpcMessage(raw)) return;

    const targetWorker = departmentWorkers.get(raw.targetDepartment);
    if (targetWorker && targetWorker.isConnected()) {
      targetWorker.send(raw);
      return;
    }

    if (raw.type !== "ARIKA_RPC_RESPONSE" && sourceWorker.isConnected()) {
      sourceWorker.send({
        type: "ARIKA_RPC_RESPONSE",
        requestId: raw.requestId,
        targetDepartment: raw.sourceDepartment,
        ok: false,
        error: `Target department ${raw.targetDepartment} is unavailable`,
      } satisfies ArikaIpcMessage);
    }
  });
}

export function isArikaIpcMessage(value: unknown): value is ArikaIpcMessage {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  const type = (value as { type: unknown }).type;
  return (
    type === "ARIKA_RPC_MUTATE" ||
    type === "ARIKA_RPC_GET" ||
    type === "ARIKA_RPC_DELETE" ||
    type === "ARIKA_RPC_MUTATE_MANY" ||
    type === "ARIKA_RPC_GET_MANY" ||
    type === "ARIKA_RPC_RESPONSE"
  );
}
