import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Pocket } from "../template/arika/pockets/pocket.ts";
import { ArikaRing } from "../template/arika/pockets/ring.ts";
import { PocketRuntime } from "../template/arika/pockets/runtime.ts";
import { PocketStore } from "../template/arika/pockets/store.ts";
import type { PocketTransport } from "../template/arika/pockets/type.ts";
import { SyncScheduler } from "../template/arika/sleeves/worker.ts";
import { skimNotebook } from "../template/arika/tools/pagination.ts";

describe("ArikaRing", () => {
  it("routes keys deterministically across nodes and supports removal", () => {
    const ring = new ArikaRing(["1", "2", "3", "4"]);
    const counts = new Map<string, number>();

    for (let i = 0; i < 400; i++) {
      const node = ring.getNodeKey(`user-${i}`);
      assert.ok(["1", "2", "3", "4"].includes(node));
      assert.equal(ring.getNodeKey(`user-${i}`), node);
      counts.set(node, (counts.get(node) ?? 0) + 1);
    }

    // All 4 nodes should receive a reasonable share of keys
    for (const node of ["1", "2", "3", "4"]) {
      assert.ok((counts.get(node) ?? 0) > 40, `node ${node} got too few keys`);
    }

    ring.removeNode("2");
    assert.deepEqual(ring.getNodes().sort(), ["1", "3", "4"]);
    for (let i = 0; i < 50; i++) {
      assert.notEqual(ring.getNodeKey(`user-${i}`), "2");
    }
  });
});

describe("PocketStore", () => {
  it("evicts stale clean entries without ever dropping dirty keys", () => {
    const store = new PocketStore<number>({ ttlMs: 100, maxEntries: 2 });

    store.set("dirty-1", 10, true);
    store.set("clean-old", 20, false);
    const now = Date.now();
    // Advance clock past ttlMs: dirty-1 must survive, clean-old must be evicted
    const evicted = store.evictStale(now + 200);
    assert.equal(evicted, 1);
    assert.equal(store.has("dirty-1"), true);
    assert.equal(store.has("clean-old"), false);

    // Enforce maxEntries on clean entries while preserving dirty entries
    store.set("clean-a", 1, false);
    store.set("clean-b", 2, false);
    const evictedOverflow = store.evictStale(now);
    assert.equal(evictedOverflow, 1);
    assert.equal(store.has("dirty-1"), true);
    assert.equal(store.stats().size, 2);
  });
});

describe("Pocket & PocketRuntime", () => {
  it("isolates namespaces and prevents duplicate pocket names", async () => {
    const runtime = new PocketRuntime();
    const profiles = new Pocket<{ name: string }, { name: string }>(
      {
        name: "profile",
        reduce: (_cur, input) => ({ name: input.name }),
      },
      runtime,
    );
    const sessions = new Pocket<{ token: string }, { token: string }>(
      {
        name: "session",
        reduce: (_cur, input) => ({ token: input.token }),
      },
      runtime,
    );

    await profiles.mutate("shared-id", { name: "Arika" });
    await sessions.mutate("shared-id", { token: "tok-123" });

    assert.deepEqual(await profiles.get("shared-id"), { name: "Arika" });
    assert.deepEqual(await sessions.get("shared-id"), { token: "tok-123" });

    assert.throws(
      () =>
        new Pocket(
          {
            name: "profile",
            reduce: (c) => c,
          },
          runtime,
        ),
      /already registered/,
    );
  });

  it("serializes concurrent cold-start mutations after read-through load", async () => {
    const runtime = new PocketRuntime();
    let loadCalls = 0;

    const counter = new Pocket<{ count: number }, { delta: number }>(
      {
        name: "counter",
        load: async () => {
          loadCalls++;
          await new Promise((r) => setTimeout(r, 15));
          return { count: 10 };
        },
        reduce: (current, input) => ({
          count: (current?.count ?? 0) + input.delta,
        }),
      },
      runtime,
    );

    const [a, b, c] = await Promise.all([
      counter.mutate("u1", { delta: 1 }),
      counter.mutate("u1", { delta: 2 }),
      counter.mutate("u1", { delta: 3 }),
    ]);

    assert.equal(loadCalls, 1);
    assert.equal(a.count, 11);
    assert.equal(b.count, 13);
    assert.equal(c.count, 16);
    assert.deepEqual(await counter.get("u1"), { count: 16 });
  });

  it("executes remote mutations on the owning core instead of overwriting", async () => {
    const worker1Runtime = new PocketRuntime();
    const worker2Runtime = new PocketRuntime();

    const makeTransport = (
      localId: string,
      remoteRuntime: PocketRuntime,
    ): PocketTransport => ({
      resolveOwner: () => "2",
      isLocalOwner: () => localId === "2",
      getLocalDepartmentId: () => localId,
      getWorkerCount: () => 2,
      mutateRemote: async <TState, TInput>(
        pocketName: string,
        key: string,
        input: TInput,
      ) => {
        return (await remoteRuntime.handleRemoteMutate(
          pocketName,
          key,
          input,
        )) as TState;
      },
      getRemote: async <TState>(pocketName: string, key: string) => {
        return (await remoteRuntime.handleRemoteGet(
          pocketName,
          key,
        )) as TState | undefined;
      },
    });

    worker1Runtime.bindTransport(makeTransport("1", worker2Runtime));
    worker2Runtime.bindTransport(makeTransport("2", worker1Runtime));

    const pocketOnW1 = new Pocket<{ hits: number; name: string }, { hits?: number; name?: string }>(
      {
        name: "profile",
        reduce: (cur, input, key) => ({
          name: input.name ?? cur?.name ?? `user_${key}`,
          hits: (cur?.hits ?? 0) + (input.hits ?? 0),
        }),
      },
      worker1Runtime,
    );

    const pocketOnW2 = new Pocket<{ hits: number; name: string }, { hits?: number; name?: string }>(
      {
        name: "profile",
        reduce: (cur, input, key) => ({
          name: input.name ?? cur?.name ?? `user_${key}`,
          hits: (cur?.hits ?? 0) + (input.hits ?? 0),
        }),
      },
      worker2Runtime,
    );

    // Owner worker (W2) initializes user-42
    await pocketOnW2.mutate("user-42", { name: "Arika", hits: 5 });
    // Non-owner worker (W1) increments hits without passing name:
    // previously this wiped name to "Unknown" and hits to 1!
    const updated = await pocketOnW1.mutate("user-42", { hits: 3 });

    assert.deepEqual(updated, { name: "Arika", hits: 8 });
    assert.deepEqual(await pocketOnW1.get("user-42"), { name: "Arika", hits: 8 });
    assert.equal(pocketOnW1.stats().size, 0);
    assert.equal(pocketOnW2.stats().dirty, 1);
  });

  it("re-queues dirty keys when flush fails and prevents overlapping flushes", async () => {
    const runtime = new PocketRuntime();
    let failNext = true;
    let activeFlushes = 0;
    let maxConcurrentFlushes = 0;

    const synced: Array<{ key: string; val: number }> = [];

    const pocket = new Pocket<{ val: number }, { val: number }>(
      {
        name: "resilient",
        reduce: (_cur, input) => ({ val: input.val }),
        onSync: async (batch) => {
          activeFlushes++;
          maxConcurrentFlushes = Math.max(maxConcurrentFlushes, activeFlushes);
          await new Promise((r) => setTimeout(r, 15));
          activeFlushes--;

          if (failNext) {
            failNext = false;
            throw new Error("DB down");
          }
          for (const item of batch) {
            synced.push({ key: item.key, val: item.data.val });
          }
        },
      },
      runtime,
    );

    await pocket.mutate("k1", { val: 99 });

    await assert.rejects(() => pocket.flush(), /DB down/);
    assert.equal(pocket.stats().dirty, 1);

    const scheduler = new SyncScheduler({ intervalMs: 60_000, runtime });
    const [r1, r2] = await Promise.all([
      scheduler.flushNow(),
      scheduler.flushNow(),
    ]);
    scheduler.stop();

    assert.equal(maxConcurrentFlushes, 1);
    assert.equal(r1 + r2, 1);
    assert.equal(pocket.stats().dirty, 0);
    assert.deepEqual(synced, [{ key: "k1", val: 99 }]);
  });
});

describe("skimNotebook pagination", () => {
  it("clamps bounds and avoids MySQL-incompatible insensitive mode by default", async () => {
    let capturedWhere: unknown;
    let capturedSkip: number | undefined;
    let capturedTake: number | undefined;

    const mockModel = {
      count: async (args?: { where?: Record<string, unknown> }) => {
        capturedWhere = args?.where;
        return 12;
      },
      findMany: async (args?: { skip?: number; take?: number }) => {
        capturedSkip = args?.skip;
        capturedTake = args?.take;
        return [{ id: "1", username: "arika" }];
      },
    };

    const res = await skimNotebook(
      { query: { page: "-3", limit: "9999", search: "ari" } } as never,
      mockModel,
      { searchField: "username", maxLimit: 50 },
    );

    assert.deepEqual(capturedWhere, { username: { contains: "ari" } });
    assert.equal(capturedSkip, 0);
    assert.equal(capturedTake, 50);
    assert.equal(res.meta.page, 1);
    assert.equal(res.meta.limit, 50);
    assert.equal(res.meta.totalPages, 1);

    await skimNotebook(
      { query: { page: "2", limit: "5", search: "ari" } } as never,
      mockModel,
      { searchField: "username", caseInsensitive: true },
    );
    assert.deepEqual(capturedWhere, {
      username: { contains: "ari", mode: "insensitive" },
    });
    assert.equal(capturedSkip, 5);
  });
});
