import assert from "node:assert/strict";
import cluster from "node:cluster";
import { describe, it } from "node:test";
import { Pocket } from "../template/arika/pockets/pocket.ts";
import { ArikaRing } from "../template/arika/pockets/ring.ts";
import { pocketRuntime } from "../template/arika/pockets/runtime.ts";
import type { ClusterStatsReport } from "../template/arika/pockets/type.ts";
import {
  computeLatencyStats,
  runLoadBenchmark,
} from "../template/arika/tools/bench.ts";
import {
  bindPrimaryRouter,
  ClusterBridge,
} from "../template/arika/tools/bridge.ts";

if (cluster.isWorker) {
  const departmentId = process.env.ARIKA_DEPARTMENT_ID || "1";
  const ring = new ArikaRing(["1", "2"]);
  const bridge = new ClusterBridge({
    ring,
    departmentId,
    workerCount: 2,
    rpcTimeoutMs: 3000,
    runtime: pocketRuntime,
  });
  bridge.bindWorkerListener();
  pocketRuntime.bindTransport(bridge);

  const pocket = new Pocket<{ hits: number }, { delta: number }>(
    {
      name: "stats_test_pocket",
      reduce: (cur, input) => ({ hits: (cur?.hits ?? 0) + input.delta }),
    },
    pocketRuntime,
  );

  process.on("message", async (raw: unknown) => {
    if (typeof raw !== "object" || raw === null || !("type" in raw)) return;
    const msg = raw as {
      type: string;
      cmdId: string;
      key?: string;
      delta?: number;
    };

    if (msg.type === "CMD_MUTATE") {
      await pocket.mutate(msg.key!, { delta: msg.delta ?? 1 });
      process.send?.({ type: "CMD_DONE", cmdId: msg.cmdId });
    } else if (msg.type === "CMD_GET") {
      await pocket.get(msg.key!);
      process.send?.({ type: "CMD_DONE", cmdId: msg.cmdId });
    } else if (msg.type === "CMD_STATS") {
      const report = await pocketRuntime.collectClusterStats();
      process.send?.({ type: "CMD_STATS_DONE", cmdId: msg.cmdId, report });
    }
  });

  process.send?.({ type: "WORKER_READY", departmentId });
} else {
  describe("Observability & Benchmarking (Milestone 3)", () => {
    it("computes accurate latency percentiles and runs concurrent load benchmarks", async () => {
      const summary = computeLatencyStats(
        "synthetic",
        [10, 20, 30, 40, 100],
        1,
        1000,
      );
      assert.equal(summary.totalRequests, 6);
      assert.equal(summary.failedRequests, 1);
      assert.equal(summary.avgMs, 40);
      assert.equal(summary.p50Ms, 30);
      assert.equal(summary.p95Ms, 100);
      assert.equal(summary.maxMs, 100);
      assert.equal(summary.rps, 6);

      let executions = 0;
      const bench = await runLoadBenchmark({
        name: "in-memory-mock",
        concurrency: 4,
        durationMs: 40,
        executeRequest: async (iter) => {
          executions++;
          if (iter % 10 === 0) throw new Error("simulated failure");
          await new Promise((r) => setTimeout(r, 2));
        },
      });
      assert.ok(executions >= 4);
      assert.equal(bench.totalRequests, executions);
      assert.ok(bench.failedRequests >= 1);
      assert.ok(bench.rps > 0);
    });

    it("aggregates pocket metrics across all cluster departments via ClusterBridge fan-out", async () => {
      const departmentWorkers = new Map<string, cluster.Worker>();

      cluster.setupPrimary({
        exec: import.meta.filename,
        serialization: "advanced",
      });

      bindPrimaryRouter(departmentWorkers);

      const readyPromises: Promise<void>[] = [];
      for (const deptId of ["1", "2"]) {
        const worker = cluster.fork({ ARIKA_DEPARTMENT_ID: deptId });
        departmentWorkers.set(deptId, worker);
        readyPromises.push(
          new Promise((resolve) => {
            const onMsg = (msg: unknown) => {
              if (
                typeof msg === "object" &&
                msg !== null &&
                (msg as { type?: string }).type === "WORKER_READY"
              ) {
                worker.off("message", onMsg);
                resolve();
              }
            };
            worker.on("message", onMsg);
          }),
        );
      }

      const sendCmd = <T = unknown>(
        deptId: string,
        cmd: Record<string, unknown>,
      ) =>
        new Promise<T>((resolve) => {
          const worker = departmentWorkers.get(deptId)!;
          const onMsg = (msg: unknown) => {
            if (
              typeof msg === "object" &&
              msg !== null &&
              (msg as { cmdId?: string }).cmdId === cmd.cmdId
            ) {
              worker.off("message", onMsg);
              resolve(msg as T);
            }
          };
          worker.on("message", onMsg);
          worker.send(cmd);
        });

      try {
        await Promise.all(readyPromises);

        // Spread 8 keys across both departments
        for (let i = 0; i < 8; i++) {
          await sendCmd("1", {
            type: "CMD_MUTATE",
            cmdId: `m-${i}`,
            key: `user-${i}`,
            delta: 1,
          });
          await sendCmd("2", {
            type: "CMD_GET",
            cmdId: `g-${i}`,
            key: `user-${i}`,
          });
        }

        const { report } = await sendCmd<{ report: ClusterStatsReport }>("1", {
          type: "CMD_STATS",
          cmdId: "stats-1",
        });

        assert.equal(report.workerCount, 2);
        assert.equal(report.respondingDepartments, 2);
        assert.equal(report.departments.length, 2);
        assert.equal(report.totals.entries, 8);
        assert.equal(report.totals.dirty, 8);
        assert.equal(report.totals.mutations, 8);
        assert.equal(report.totals.misses, 8);
        assert.equal(report.totals.hits, 8);
        assert.equal(report.totals.hitRate, 0.5);
      } finally {
        for (const worker of departmentWorkers.values()) {
          worker.kill("SIGKILL");
        }
      }
    });
  });
}
