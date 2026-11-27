import cluster from "node:cluster";
import os from "node:os";
import process from "node:process";
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { ArikaRing } from "../pockets/ring";
import { pocketRuntime, type PocketInstance } from "../pockets/runtime";
import type { ArikaSyncDelegate } from "../pockets/type";
import { bindGracefulShutdown } from "../sleeves/instruction";
import { SyncScheduler } from "../sleeves/worker";
import { bindPrimaryRouter, ClusterBridge } from "./bridge";
import type { ArikaContext, ArikaWhisper } from "./router";

export interface ArikaOptions {
  workers?: number;
  syncIntervalMs?: number;
  syncJitterMs?: number;
  rpcTimeoutMs?: number;
  walDir?: string;
  host?: string;
  keepAliveTimeout?: number;
  logger?: boolean;
}

export type ArikaConfigureHook = (app: FastifyInstance) => Promise<void> | void;
export type ArikaRequestHook = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<void> | void;
export type ArikaErrorHook = (
  error: Error,
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<unknown> | unknown;

export class Arika {
  private whisperList: ArikaWhisper[] = [];
  private serviceRoutines: Array<() => Promise<void> | void> = [];
  private shutdownHooks: Array<() => Promise<void> | void> = [];
  private configureHooks: ArikaConfigureHook[] = [];
  private requestHooks: ArikaRequestHook[] = [];
  private errorHook?: ArikaErrorHook;
  private registeredPockets: PocketInstance[] = [];
  private syncDelegate?: ArikaSyncDelegate;

  private readonly workerCount: number;
  private readonly syncIntervalMs: number;
  private readonly syncJitterMs: number;
  private readonly rpcTimeoutMs: number;
  private readonly walDir?: string;
  private readonly host: string;
  private readonly keepAliveTimeout: number;
  private readonly logger: boolean;

  constructor(options: ArikaOptions = {}) {
    this.workerCount = Math.max(1, options.workers ?? os.cpus().length);
    this.syncIntervalMs = options.syncIntervalMs ?? 10_000;
    this.syncJitterMs = options.syncJitterMs ?? 500;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 5_000;
    this.walDir = options.walDir;
    this.host = options.host ?? "0.0.0.0";
    this.keepAliveTimeout = options.keepAliveTimeout ?? 60_000;
    this.logger = options.logger ?? false;
  }

  public pockets(pockets: PocketInstance[]): this {
    for (const pocket of pockets) {
      if (!this.registeredPockets.includes(pocket)) {
        this.registeredPockets.push(pocket);
        pocketRuntime.register(pocket);
      }
    }
    return this;
  }

  public onSync(delegate: ArikaSyncDelegate): this {
    this.syncDelegate = delegate;
    return this;
  }

  public whispers(routes: ArikaWhisper[]): this {
    this.whisperList = routes;
    return this;
  }

  public dream(services: Array<() => Promise<void> | void>): this {
    this.serviceRoutines = services;
    return this;
  }

  public configure(hook: ArikaConfigureHook): this {
    this.configureHooks.push(hook);
    return this;
  }

  public onRequest(hook: ArikaRequestHook): this {
    this.requestHooks.push(hook);
    return this;
  }

  public onError(handler: ArikaErrorHook): this {
    this.errorHook = handler;
    return this;
  }

  public onShutdown(hook: () => Promise<void> | void): this {
    this.shutdownHooks.push(hook);
    return this;
  }

  /**
   * Wires configured Fastify hooks, error handlers, and whispers onto a Fastify instance.
   */
  public async mountOnApp(
    app: FastifyInstance,
    contextInfo: {
      departmentId: string;
      workerCount: number;
      ownerOf: (key: string) => string;
    },
  ): Promise<void> {
    for (const configureHook of this.configureHooks) {
      await configureHook(app);
    }

    for (const requestHook of this.requestHooks) {
      app.addHook("onRequest", requestHook);
    }

    if (this.errorHook) {
      const handler = this.errorHook;
      app.setErrorHandler((error, request, reply) =>
        handler(error, request, reply),
      );
    }

    for (const whisper of this.whisperList) {
      app.route({
        method: whisper.method,
        url: whisper.url,
        ...whisper.options,
        handler: async (request: FastifyRequest, reply: FastifyReply) => {
          const context: ArikaContext = {
            departmentId: contextInfo.departmentId,
            workerCount: contextInfo.workerCount,
            ownerOf: contextInfo.ownerOf,
          };
          return whisper.handler(request, reply, context);
        },
      });
    }
  }

  public wake(port: number): void {
    const departmentIds = Array.from({ length: this.workerCount }, (_, i) =>
      String(i + 1),
    );
    const ring = new ArikaRing(departmentIds);

    if (cluster.isPrimary) {
      this.startPrimary(departmentIds);
    } else {
      void this.startWorker(port, ring);
    }
  }

  private startPrimary(departmentIds: string[]): void {
    cluster.setupPrimary({ serialization: "advanced" });

    console.log(
      `Arika is waking. Spawning ${this.workerCount} departments...`,
    );

    const departmentWorkers = new Map<string, cluster.Worker>();
    const workerToDepartment = new Map<number, string>();
    let isShuttingDown = false;

    const forkDepartment = (departmentId: string) => {
      const worker = cluster.fork({ ARIKA_DEPARTMENT_ID: departmentId });
      departmentWorkers.set(departmentId, worker);
      workerToDepartment.set(worker.id, departmentId);
    };

    for (const departmentId of departmentIds) {
      forkDepartment(departmentId);
    }

    bindPrimaryRouter(departmentWorkers);

    cluster.on("exit", (worker: cluster.Worker) => {
      const departmentId = workerToDepartment.get(worker.id);
      workerToDepartment.delete(worker.id);

      if (departmentId && departmentWorkers.get(departmentId) === worker) {
        departmentWorkers.delete(departmentId);
      }

      if (isShuttingDown) {
        if (departmentWorkers.size === 0) {
          process.exit(0);
        }
        return;
      }

      if (departmentId) {
        console.log(
          `Department ${departmentId} (pid ${worker.process.pid ?? "Unknown"}) died. Respawning into slot ${departmentId}...`,
        );
        forkDepartment(departmentId);
      }
    });

    const initiatePrimaryShutdown = (signal: string) => {
      if (isShuttingDown) return;
      isShuttingDown = true;
      console.log(
        `\n[${signal}] Primary waiting for ${departmentWorkers.size} departments to flush and sleep...`,
      );

      for (const worker of departmentWorkers.values()) {
        if (worker.isConnected()) {
          worker.kill(signal);
        }
      }

      const forceTimer = setTimeout(() => {
        console.error(`Primary shutdown timed out. Forcing exit.`);
        process.exit(1);
      }, 15_000);
      forceTimer.unref();
    };

    process.on("SIGINT", () => initiatePrimaryShutdown("SIGINT"));
    process.on("SIGTERM", () => initiatePrimaryShutdown("SIGTERM"));
  }

  private async startWorker(port: number, ring: ArikaRing): Promise<void> {
    const departmentId =
      process.env.ARIKA_DEPARTMENT_ID || cluster.worker?.id.toString() || "1";

    const bridge = new ClusterBridge({
      ring,
      departmentId,
      workerCount: this.workerCount,
      rpcTimeoutMs: this.rpcTimeoutMs,
      runtime: pocketRuntime,
    });
    bridge.bindWorkerListener();
    pocketRuntime.bindTransport(bridge);

    if (this.walDir) {
      pocketRuntime.configureWal(this.walDir);
      const recovered = pocketRuntime.recoverAll();
      if (recovered > 0) {
        console.log(
          `[Department ${departmentId}] Recovered ${recovered} dirty pocket entries from WAL.`,
        );
      }
    }

    const { default: Fastify } = await import("fastify");
    const app = Fastify({
      logger: this.logger,
      keepAliveTimeout: this.keepAliveTimeout,
    });

    const scheduler = new SyncScheduler({
      intervalMs: this.syncIntervalMs,
      jitterMs: this.syncJitterMs,
      runtime: pocketRuntime,
      fallbackDelegate: this.syncDelegate,
    });

    bindGracefulShutdown({
      close: () => app.close(),
      scheduler,
      onShutdownHooks: this.shutdownHooks,
    });

    await Promise.all(this.serviceRoutines.map((service) => service()));

    await this.mountOnApp(app, {
      departmentId,
      workerCount: this.workerCount,
      ownerOf: (key: string) => bridge.resolveOwner(key),
    });

    scheduler.start();
    await app.listen({ port, host: this.host });
    console.log(`[Department ${departmentId}] Dreaming on port ${port}`);
  }
}
