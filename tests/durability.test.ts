import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { Pocket } from "../template/arika/pockets/pocket.ts";
import { PocketRuntime } from "../template/arika/pockets/runtime.ts";
import { PocketWal } from "../template/arika/pockets/wal.ts";
import { SyncScheduler } from "../template/arika/sleeves/worker.ts";

describe("Durability & Resilience (Milestone 1)", () => {
  it("recovers un-flushed mutations from WAL and compacts without losing in-flight writes", async () => {
    const walDir = fs.mkdtempSync(path.join(os.tmpdir(), "arika-wal-"));
    try {
      // Simulate worker 1 mutating keys then crashing before flush
      const runtimeBeforeCrash = new PocketRuntime();
      runtimeBeforeCrash.configureWal(walDir);
      const pocketBeforeCrash = new Pocket<{ hits: number }, { delta: number }>(
        {
          name: "wal_profile",
          reduce: (cur, input) => ({ hits: (cur?.hits ?? 0) + input.delta }),
        },
        runtimeBeforeCrash,
      );

      await pocketBeforeCrash.mutate("u1", { delta: 3 });
      await pocketBeforeCrash.mutate("u1", { delta: 4 });
      await pocketBeforeCrash.mutate("u2", { delta: 10 });

      // Simulate fresh worker process recovering from WAL
      const synced: Array<{ key: string; hits: number }> = [];
      let releaseFlush!: () => void;
      const flushStarted = new Promise<void>((resolve) => {
        // resolved inside onSync
        void resolve;
      });
      let notifyFlushStarted!: () => void;
      const onFlushStarted = new Promise<void>((r) => {
        notifyFlushStarted = r;
      });

      const runtimeAfterRestart = new PocketRuntime();
      runtimeAfterRestart.configureWal(walDir);
      const pocketAfterRestart = new Pocket<{ hits: number }, { delta: number }>(
        {
          name: "wal_profile",
          reduce: (cur, input) => ({ hits: (cur?.hits ?? 0) + input.delta }),
          onSync: async (batch) => {
            notifyFlushStarted();
            await new Promise<void>((r) => {
              releaseFlush = r;
            });
            for (const item of batch) {
              synced.push({ key: item.key, hits: item.data.hits });
            }
          },
        },
        runtimeAfterRestart,
      );

      const recovered = runtimeAfterRestart.recoverAll();
      assert.equal(recovered, 3);
      assert.deepEqual(await pocketAfterRestart.get("u1"), { hits: 7 });
      assert.deepEqual(await pocketAfterRestart.get("u2"), { hits: 10 });
      assert.equal(pocketAfterRestart.stats().dirty, 2);

      // Start flush, then write u3 WHILE flush is still in flight
      const flushPromise = pocketAfterRestart.flush();
      await onFlushStarted;
      await pocketAfterRestart.mutate("u3", { delta: 99 });
      releaseFlush();
      const flushedCount = await flushPromise;

      assert.equal(flushedCount, 2);
      assert.deepEqual(synced, [
        { key: "u1", hits: 7 },
        { key: "u2", hits: 10 },
      ]);

      // WAL must still retain u3 after compaction because u3 arrived mid-flush
      const wal = new PocketWal<{ hits: number }>(walDir, "wal_profile", "1");
      const remainingRecords = wal.replay();
      assert.equal(remainingRecords.length, 1);
      assert.equal(remainingRecords[0].key, "u3");
      assert.deepEqual(remainingRecords[0].data, { hits: 99 });
      void flushStarted;
    } finally {
      fs.rmSync(walDir, { recursive: true, force: true });
    }
  });

  it("isolates poison-pill items, retries healthy keys, and sends persistent failures to onDeadLetter", async () => {
    const runtime = new PocketRuntime();
    const persisted: string[] = [];
    const deadLetters: Array<{ key: string; error: string }> = [];

    const pocket = new Pocket<{ name: string }, { name: string }>(
      {
        name: "poison_test",
        maxRetries: 2,
        reduce: (_cur, input) => ({ name: input.name }),
        onSync: async (batch) => {
          for (const item of batch) {
            if (item.data.name === "BAD_UNIQUE") {
              throw new Error(`Unique constraint failed for ${item.key}`);
            }
          }
          for (const item of batch) {
            persisted.push(item.key);
          }
        },
        onDeadLetter: (item, err) => {
          deadLetters.push({
            key: item.key,
            error: err instanceof Error ? err.message : String(err),
          });
        },
      },
      runtime,
    );

    await pocket.mutate("good-1", { name: "Alice" });
    await pocket.mutate("bad-1", { name: "BAD_UNIQUE" });
    await pocket.mutate("good-2", { name: "Bob" });

    // First flush: batch fails, isolation saves good-1 & good-2, re-queues bad-1 (attempt 1/2)
    const firstCount = await pocket.flush();
    assert.equal(firstCount, 2);
    assert.deepEqual(persisted, ["good-1", "good-2"]);
    assert.equal(pocket.stats().dirty, 1);
    assert.equal(deadLetters.length, 0);

    // Second flush: bad-1 fails attempt 2/2 -> sent to dead-letter & cleared from dirty queue
    await assert.rejects(() => pocket.flush(), /Unique constraint failed/);
    assert.equal(pocket.stats().dirty, 0);
    assert.equal(deadLetters.length, 1);
    assert.equal(deadLetters[0].key, "bad-1");
  });

  it("short-circuits isolation on full outage so remaining keys stay queued", async () => {
    const runtime = new PocketRuntime();
    let syncCalls = 0;

    const pocket = new Pocket<{ v: number }, { v: number }>(
      {
        name: "outage_test",
        maxRetries: 3,
        reduce: (_cur, input) => ({ v: input.v }),
        onSync: async () => {
          syncCalls++;
          throw new Error("ECONNREFUSED");
        },
      },
      runtime,
    );

    for (let i = 0; i < 12; i++) {
      await pocket.mutate(`k${i}`, { v: i });
    }

    await assert.rejects(() => pocket.flush(), /ECONNREFUSED/);
    // 1 initial batch attempt + 5 consecutive single-item attempts before circuit breaker stops
    assert.equal(syncCalls, 6);
    assert.equal(pocket.stats().dirty, 12);
  });

  it("triggers an early background flush when maxDirtyKeys threshold is reached", async () => {
    const runtime = new PocketRuntime();
    const flushedBatches: number[] = [];

    const pocket = new Pocket<{ v: number }, { v: number }>(
      {
        name: "threshold_test",
        maxDirtyKeys: 3,
        reduce: (_cur, input) => ({ v: input.v }),
        onSync: async (batch) => {
          flushedBatches.push(batch.length);
        },
      },
      runtime,
    );

    const scheduler = new SyncScheduler({ intervalMs: 60_000, runtime });
    scheduler.start();

    try {
      await pocket.mutate("a", { v: 1 });
      await pocket.mutate("b", { v: 2 });
      assert.equal(flushedBatches.length, 0);

      await pocket.mutate("c", { v: 3 });
      // Allow queued microtask flush to complete
      await new Promise((r) => setTimeout(r, 20));

      assert.deepEqual(flushedBatches, [3]);
      assert.equal(pocket.stats().dirty, 0);
    } finally {
      scheduler.stop();
    }
  });
});
