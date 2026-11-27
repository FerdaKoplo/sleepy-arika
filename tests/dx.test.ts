import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { Arika } from "../template/arika/tools/loom.ts";
import { defineWhisper } from "../template/arika/tools/router.ts";
import {
  clampStreamInterval,
  formatSseEvent,
} from "../template/whispers/metrics.whisper.ts";

describe("Developer Experience, Hooks & CI (Milestone 4)", () => {
  it("mounts configure, onRequest, onError hooks, and whispers onto Fastify app", async () => {
    const events: string[] = [];
    const routes: Array<{
      method: string;
      url: string;
      handler: (req: unknown, reply: unknown) => Promise<unknown>;
    }> = [];
    const hooks: Array<{ name: string; fn: unknown }> = [];
    let registeredErrorHandler:
      | ((err: Error, req: unknown, reply: unknown) => unknown)
      | undefined;

    const fakeApp = {
      addHook(name: string, fn: unknown) {
        events.push(`addHook:${name}`);
        hooks.push({ name, fn });
      },
      setErrorHandler(fn: (err: Error, req: unknown, reply: unknown) => unknown) {
        events.push("setErrorHandler");
        registeredErrorHandler = fn;
      },
      route(def: {
        method: string;
        url: string;
        handler: (req: unknown, reply: unknown) => Promise<unknown>;
      }) {
        events.push(`route:${def.method}:${def.url}`);
        routes.push(def);
      },
    };

    const arika = new Arika({ workers: 2 })
      .configure(async (app) => {
        assert.equal(app, fakeApp as never);
        events.push("configure:1");
      })
      .onRequest(async () => {
        events.push("onRequest:1");
      })
      .onError((err) => ({
        handled: true,
        message: err.message,
      }))
      .whispers([
        defineWhisper({
          method: "GET",
          url: "/api/test",
          handler: (_req, _reply, ctx) => ({
            dept: ctx.departmentId,
            workers: ctx.workerCount,
            owner: ctx.ownerOf("user-1"),
          }),
        }),
      ]);

    await arika.mountOnApp(fakeApp as never, {
      departmentId: "2",
      workerCount: 2,
      ownerOf: () => "1",
    });

    assert.deepEqual(events, [
      "configure:1",
      "addHook:onRequest",
      "setErrorHandler",
      "route:GET:/api/test",
    ]);
    assert.equal(hooks.length, 1);

    const routeResult = await routes[0].handler({}, {});
    assert.deepEqual(routeResult, { dept: "2", workers: 2, owner: "1" });

    const errorResult = registeredErrorHandler?.(
      new Error("boom"),
      {},
      {},
    );
    assert.deepEqual(errorResult, { handled: true, message: "boom" });
  });

  it("formats SSE events and clamps stream polling intervals", () => {
    assert.equal(
      formatSseEvent("stats", { ok: true }),
      'event: stats\ndata: {"ok":true}\n\n',
    );
    assert.equal(clampStreamInterval(undefined), 1000);
    assert.equal(clampStreamInterval("50"), 250);
    assert.equal(clampStreamInterval("999999"), 10000);
    assert.equal(clampStreamInterval("1500"), 1500);
  });

  it("includes GitHub Actions CI workflow covering tests and scaffolded typecheck", () => {
    const ciPath = path.resolve(
      import.meta.dirname,
      "../.github/workflows/ci.yml",
    );
    assert.equal(fs.existsSync(ciPath), true);
    const content = fs.readFileSync(ciPath, "utf8");
    assert.match(content, /npm test/);
    assert.match(content, /prisma generate/);
    assert.match(content, /npm run typecheck/);
  });
});
