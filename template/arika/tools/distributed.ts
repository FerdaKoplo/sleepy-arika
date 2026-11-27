import { ArikaRing } from "../pockets/ring";
import { pocketRuntime, type PocketRuntime } from "../pockets/runtime";
import type { PocketMutateEntry, PocketTransport } from "../pockets/type";
import { defineWhisper, type ArikaWhisper } from "./router";

export interface DistributedTransportOptions {
  /** Logical node identifier (must exist in `peers`). */
  nodeId: string;
  /** Map of nodeId -> base HTTP URL (e.g. `{ "node-1": "http://10.0.0.1:3005" }`). */
  peers: Record<string, string>;
  /** Shared bearer/header token for internal node-to-node RPC calls. */
  authToken?: string;
  /** Request timeout in ms (default: 5000). */
  timeoutMs?: number;
  /** PocketRuntime to handle inbound peer RPC calls. */
  runtime?: PocketRuntime;
  /** Optional custom fetch implementation (useful for testing). */
  fetchFn?: typeof fetch;
}

export type DistributedRpcAction =
  | "mutate"
  | "get"
  | "delete"
  | "mutate-many"
  | "get-many";

export interface DistributedRpcBody {
  pocketName: string;
  key?: string;
  input?: unknown;
  keys?: string[];
  entries?: PocketMutateEntry<unknown>[];
}

/**
 * HTTP/JSON PocketTransport for scaling Arika horizontally across multiple containers or servers.
 * Pair with `createDistributedWhispers(transport)` to expose the peer RPC endpoint on each node.
 */
export class DistributedTransport implements PocketTransport {
  private readonly nodeId: string;
  private readonly peers: Record<string, string>;
  private readonly ring: ArikaRing;
  private readonly authToken?: string;
  private readonly timeoutMs: number;
  private readonly runtime: PocketRuntime;
  private readonly fetchFn: typeof fetch;

  constructor(options: DistributedTransportOptions) {
    const peerIds = Object.keys(options.peers);
    if (!options.peers[options.nodeId]) {
      throw new Error(
        `DistributedTransport nodeId "${options.nodeId}" must be present in peers.`,
      );
    }

    this.nodeId = options.nodeId;
    this.peers = { ...options.peers };
    this.ring = new ArikaRing(peerIds);
    this.authToken = options.authToken;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.runtime = options.runtime ?? pocketRuntime;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  public resolveOwner(key: string): string {
    return this.ring.getNodeKey(key) || this.nodeId;
  }

  public isLocalOwner(key: string): boolean {
    return this.resolveOwner(key) === this.nodeId;
  }

  public getLocalDepartmentId(): string {
    return this.nodeId;
  }

  public getWorkerCount(): number {
    return Object.keys(this.peers).length;
  }

  public mutateRemote<TState, TInput>(
    pocketName: string,
    key: string,
    input: TInput,
  ): Promise<TState> {
    return this.callPeer<TState>(this.resolveOwner(key), "mutate", {
      pocketName,
      key,
      input,
    });
  }

  public getRemote<TState>(
    pocketName: string,
    key: string,
  ): Promise<TState | undefined> {
    return this.callPeer<TState | undefined>(this.resolveOwner(key), "get", {
      pocketName,
      key,
    });
  }

  public deleteRemote(pocketName: string, key: string): Promise<boolean> {
    return this.callPeer<boolean>(this.resolveOwner(key), "delete", {
      pocketName,
      key,
    });
  }

  public mutateManyRemote<TState, TInput>(
    targetDepartment: string,
    pocketName: string,
    entries: PocketMutateEntry<TInput>[],
  ): Promise<Array<{ key: string; data: TState }>> {
    return this.callPeer<Array<{ key: string; data: TState }>>(
      targetDepartment,
      "mutate-many",
      {
        pocketName,
        entries,
      },
    );
  }

  public getManyRemote<TState>(
    targetDepartment: string,
    pocketName: string,
    keys: string[],
  ): Promise<Array<{ key: string; data: TState | undefined }>> {
    return this.callPeer<Array<{ key: string; data: TState | undefined }>>(
      targetDepartment,
      "get-many",
      {
        pocketName,
        keys,
      },
    );
  }

  private async callPeer<TResult>(
    targetNodeId: string,
    action: DistributedRpcAction,
    body: DistributedRpcBody,
  ): Promise<TResult> {
    const baseUrl = this.peers[targetNodeId];
    if (!baseUrl) {
      throw new Error(`Unknown peer node "${targetNodeId}".`);
    }

    const url = `${baseUrl.replace(/\/$/, "")}/_arika/rpc/${action}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (this.authToken) {
        headers["x-arika-token"] = this.authToken;
      }

      const response = await this.fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const payload = (await response.json()) as {
        ok: boolean;
        data?: TResult;
        error?: string;
      };

      if (!response.ok || !payload.ok) {
        throw new Error(
          payload.error || `Peer RPC "${action}" failed with HTTP ${response.status}`,
        );
      }

      return payload.data as TResult;
    } finally {
      clearTimeout(timer);
    }
  }

  public async handleRpcRequest(
    action: DistributedRpcAction,
    body: DistributedRpcBody,
    token?: string,
  ): Promise<{ status: number; payload: { ok: boolean; data?: unknown; error?: string } }> {
    if (this.authToken && token !== this.authToken) {
      return {
        status: 401,
        payload: { ok: false, error: "Unauthorized internal Arika RPC" },
      };
    }

    try {
      if (action === "mutate") {
        const data = await this.runtime.handleRemoteMutate(
          body.pocketName,
          body.key!,
          body.input,
        );
        return { status: 200, payload: { ok: true, data } };
      }

      if (action === "get") {
        const data = await this.runtime.handleRemoteGet(
          body.pocketName,
          body.key!,
        );
        return { status: 200, payload: { ok: true, data } };
      }

      if (action === "delete") {
        const data = await this.runtime.handleRemoteDelete(
          body.pocketName,
          body.key!,
        );
        return { status: 200, payload: { ok: true, data } };
      }

      if (action === "mutate-many") {
        const data = await this.runtime.handleRemoteMutateMany(
          body.pocketName,
          body.entries ?? [],
        );
        return { status: 200, payload: { ok: true, data } };
      }

      if (action === "get-many") {
        const data = await this.runtime.handleRemoteGetMany(
          body.pocketName,
          body.keys ?? [],
        );
        return { status: 200, payload: { ok: true, data } };
      }

      return {
        status: 404,
        payload: { ok: false, error: `Unknown RPC action "${action}"` },
      };
    } catch (error) {
      return {
        status: 500,
        payload: {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }
}

export function createDistributedWhispers(
  transport: DistributedTransport,
): ArikaWhisper[] {
  return [
    defineWhisper<{
      Params: { action: DistributedRpcAction };
      Body: DistributedRpcBody;
    }>({
      method: "POST",
      url: "/_arika/rpc/:action",
      handler: async (request, reply) => {
        const rawToken = request.headers["x-arika-token"];
        const token = Array.isArray(rawToken) ? rawToken[0] : rawToken;
        const result = await transport.handleRpcRequest(
          request.params.action,
          request.body,
          token,
        );
        return reply.code(result.status).send(result.payload);
      },
    }),
  ];
}
