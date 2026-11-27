import assert from "node:assert/strict";
import cluster from "node:cluster";
import { describe, it } from "node:test";
import { Pocket } from "../template/arika/pockets/pocket.ts";
import { ArikaRing } from "../template/arika/pockets/ring.ts";
import { pocketRuntime } from "../template/arika/pockets/runtime.ts";
import {
  bindPrimaryRouter,
  ClusterBridge,
} from "../template/arika/tools/bridge.ts";

type TestWorkerCmd =
  | {
      type: "TEST_MUTATE";
      cmdId: string;
      key: string;
      username?: string;
      delta?: number;
    }
  | {
      type: "TEST_GET";
      cmdId: string;
      key: string;
    };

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

  const profilePocket = new Pocket<
    { id: string; username: string; count: number; updatedAt: Date },
    { username?: string; delta?: number }
  >(
    {
      name: "ipc_test_profile",
      reduce: (cur, input, key) => ({
        id: key,
        username: input.username ?? cur?.username ?? `user_${key}`,
        count: (cur?.count ?? 0) + (input.delta ?? 0),
        updatedAt: new Date(),
      }),
    },
    pocketRuntime,
  );

  process.on("message", async (raw: unknown) => {
    if (typeof raw !== "object" || raw === null || !("type" in raw)) return;
    const msg = raw as TestWorkerCmd;

    if (msg.type === "TEST_MUTATE") {
      const data = await profilePocket.mutate(msg.key, {
        username: msg.username,
        delta: msg.delta,
      });
      process.send?.({
        type: "TEST_RESULT",
        cmdId: msg.cmdId,
        handledBy: departmentId,
        owner: bridge.resolveOwner(msg.key),
        isDate: data.updatedAt instanceof Date,
        data,
      });
    } else if (msg.type === "TEST_GET") {
      const data = await profilePocket.get(msg.key);
      process.send?.({
        type: "TEST_RESULT",
        cmdId: msg.cmdId,
        handledBy: departmentId,
        owner: bridge.resolveOwner(msg.key),
        isDate: data ? data.updatedAt instanceof Date : false,
        data,
      });
    }
  });

  process.send?.({ type: "WORKER_READY", departmentId });
} else {
  describe("ClusterBridge multi-worker IPC", () => {
    it("routes cross-worker mutations to the owning worker and preserves Date objects", async () => {
      const departmentWorkers = new Map<string, cluster.Worker>();

      cluster.setupPrimary({
        exec: import.meta.filename,
        serialization: "advanced",
      });

      bindPrimaryRouter(departmentWorkers);

      const readyPromises: Promise<string>[] = [];

      for (const departmentId of ["1", "2"]) {
        const worker = cluster.fork({ ARIKA_DEPARTMENT_ID: departmentId });
        departmentWorkers.set(departmentId, worker);

        readyPromises.push(
          new Promise((resolve) => {
            const onMsg = (msg: unknown) => {
              if (
                typeof msg === "object" &&
                msg !== null &&
                (msg as { type?: string }).type === "WORKER_READY"
              ) {
                worker.off("message", onMsg);
                resolve(departmentId);
              }
            };
            worker.on("message", onMsg);
          }),
        );
      }

      const callWorker = (departmentId: string, cmd: TestWorkerCmd) =>
        new Promise<{
          handledBy: string;
          owner: string;
          isDate: boolean;
          data: { id: string; username: string; count: number; updatedAt: Date };
        }>((resolve) => {
          const worker = departmentWorkers.get(departmentId)!;
          const onMsg = (msg: unknown) => {
            if (
              typeof msg === "object" &&
              msg !== null &&
              (msg as { type?: string; cmdId?: string }).type === "TEST_RESULT" &&
              (msg as { cmdId?: string }).cmdId === cmd.cmdId
            ) {
              worker.off("message", onMsg);
              resolve(
                msg as {
                  handledBy: string;
                  owner: string;
                  isDate: boolean;
                  data: {
                    id: string;
                    username: string;
                    count: number;
                    updatedAt: Date;
                  };
                },
              );
            }
          };
          worker.on("message", onMsg);
          worker.send(cmd);
        });

      try {
        await Promise.all(readyPromises);

        // Mutate key "alpha" via Worker 1, then via Worker 2 (one of them is guaranteed non-owner)
        const res1 = await callWorker("1", {
          type: "TEST_MUTATE",
          cmdId: "c1",
          key: "alpha",
          username: "Arika",
          delta: 2,
        });

        const res2 = await callWorker("2", {
          type: "TEST_MUTATE",
          cmdId: "c2",
          key: "alpha",
          delta: 5,
        });

        const getFromW1 = await callWorker("1", {
          type: "TEST_GET",
          cmdId: "c3",
          key: "alpha",
        });

        const getFromW2 = await callWorker("2", {
          type: "TEST_GET",
          cmdId: "c4",
          key: "alpha",
        });

        assert.equal(res1.isDate, true);
        assert.equal(res2.isDate, true);
        assert.equal(res1.owner, res2.owner);
        assert.equal(res2.data.username, "Arika");
        assert.equal(res2.data.count, 7);
        assert.equal(getFromW1.data.count, 7);
        assert.equal(getFromW2.data.count, 7);
      } finally {
        for (const worker of departmentWorkers.values()) {
          worker.kill("SIGKILL");
        }
      }
    });
  });
}
