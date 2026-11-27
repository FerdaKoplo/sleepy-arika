import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { Pocket } from "../template/arika/pockets/pocket.ts";
import { PocketRuntime } from "../template/arika/pockets/runtime.ts";
import {
  DistributedTransport,
  type DistributedRpcAction,
  type DistributedRpcBody,
} from "../template/arika/tools/distributed.ts";

describe("Richer Pocket Operations (Milestone 2)", () => {
  it("supports delete() with tombstones, WAL replay, and blocks stale DB reads until flush", async () => {
    const walDir = fs.mkdtempSync(path.join(os.tmpdir(), "arika-del-wal-"));
    try {
      const db = new Map<string, { name: string }>([
        ["u1", { name: "Arika" }],
        ["u2", { name: "KeepMe" }],
      ]);
      const deletedBatches: string[][] = [];

      const runtime1 = new PocketRuntime();
      runtime1.configureWal(walDir);
      const pocket1 = new Pocket<{ name: string }, { name: string }>(
        {
          name: "users",
          reduce: (_cur, input) => ({ name: input.name }),
          load: async (key) => db.get(key),
          onDelete: async (keys) => {
            deletedBatches.push(keys);
            for (const k of keys) db.delete(k);
          },
        },
        runtime1,
      );

      // Load u1 from DB, then delete it before flush
      assert.deepEqual(await pocket1.get("u1"), { name: "Arika" });
      assert.equal(await pocket1.delete("u1"), true);
      // Reading u1 must return undefined (must NOT resurrect stale DB row!)
      assert.equal(await pocket1.get("u1"), undefined);

      // Simulate restart before flush -> WAL replays delete tombstone
      const runtime2 = new PocketRuntime();
      runtime2.configureWal(walDir);
      const pocket2 = new Pocket<{ name: string }, { name: string }>(
        {
          name: "users",
          reduce: (_cur, input) => ({ name: input.name }),
          load: async (key) => db.get(key),
          onDelete: async (keys) => {
            deletedBatches.push(keys);
            for (const k of keys) db.delete(k);
          },
        },
        runtime2,
      );

      runtime2.recoverAll();
      assert.equal(await pocket2.get("u1"), undefined);
      assert.deepEqual(await pocket2.get("u2"), { name: "KeepMe" });

      const flushed = await pocket2.flush();
      assert.equal(flushed, 1);
      assert.deepEqual(deletedBatches, [["u1"]]);
      assert.equal(db.has("u1"), false);
      assert.equal(db.has("u2"), true);
    } finally {
      fs.rmSync(walDir, { recursive: true, force: true });
    }
  });

  it("batches mutateMany and getMany per owning peer via DistributedTransport", async () => {
    const rtA = new PocketRuntime();
    const rtB = new PocketRuntime();
    const peerCalls: Array<{ url: string; body: DistributedRpcBody }> = [];

    let transportA!: DistributedTransport;
    let transportB!: DistributedTransport;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const action = url.split("/_arika/rpc/")[1] as DistributedRpcAction;
      const body = JSON.parse(String(init?.body)) as DistributedRpcBody;
      peerCalls.push({ url, body });

      const headers = (init?.headers ?? {}) as Record<string, string>;
      const targetTransport = url.startsWith("http://node-a")
        ? transportA
        : transportB;
      const res = await targetTransport.handleRpcRequest(
        action,
        body,
        headers["x-arika-token"],
      );
      return new Response(JSON.stringify(res.payload), {
        status: res.status,
        headers: { "content-type": "application/json" },
      });
    };

    const peers = {
      "node-a": "http://node-a:3005",
      "node-b": "http://node-b:3005",
    };

    transportA = new DistributedTransport({
      nodeId: "node-a",
      peers,
      authToken: "secret-123",
      runtime: rtA,
      fetchFn: mockFetch,
    });
    transportB = new DistributedTransport({
      nodeId: "node-b",
      peers,
      authToken: "secret-123",
      runtime: rtB,
      fetchFn: mockFetch,
    });

    rtA.bindTransport(transportA);
    rtB.bindTransport(transportB);

    const makePocket = (rt: PocketRuntime) =>
      new Pocket<{ score: number }, { delta: number }>(
        {
          name: "scores",
          reduce: (cur, input) => ({ score: (cur?.score ?? 0) + input.delta }),
        },
        rt,
      );

    const pocketA = makePocket(rtA);
    makePocket(rtB);

    // Build 12 keys so both node-a and node-b own multiple keys
    const entries = Array.from({ length: 12 }, (_, i) => ({
      key: `player-${i}`,
      input: { delta: i + 1 },
    }));

    const mutated = await pocketA.mutateMany(entries);
    assert.equal(mutated.size, 12);
    // Order preserved + only 1 batch RPC sent to node-b (instead of N individual calls!)
    assert.deepEqual(
      Array.from(mutated.keys()),
      entries.map((e) => e.key),
    );
    assert.equal(peerCalls.length, 1);
    assert.match(peerCalls[0].url, /node-b.*mutate-many$/);

    peerCalls.length = 0;
    const fetched = await pocketA.getMany(entries.map((e) => e.key));
    assert.equal(peerCalls.length, 1);
    assert.match(peerCalls[0].url, /node-b.*get-many$/);
    assert.equal(fetched.get("player-0")?.score, 1);
    assert.equal(fetched.get("player-11")?.score, 12);

    // Unauthorized RPC token is rejected
    const unauth = await transportB.handleRpcRequest(
      "get",
      { pocketName: "scores", key: "player-0" },
      "wrong-token",
    );
    assert.equal(unauth.status, 401);
  });
});
