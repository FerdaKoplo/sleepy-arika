import { pocketRuntime } from "@arika/pockets/runtime";
import { defineWhisper } from "@arika/tools/router";

export function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function clampStreamInterval(rawInterval: unknown): number {
  const parsed = Number(rawInterval);
  if (!Number.isFinite(parsed) || parsed <= 0) return 1000;
  return Math.min(10_000, Math.max(250, Math.floor(parsed)));
}

export const arikaStatsWhisper = defineWhisper({
  method: "GET",
  url: "/api/arika/stats",
  handler: async () => {
    return pocketRuntime.collectClusterStats();
  },
});

export const arikaStreamWhisper = defineWhisper<{
  Querystring: { interval?: string | number };
}>({
  method: "GET",
  url: "/api/arika/stream",
  handler: async (request, reply) => {
    const intervalMs = clampStreamInterval(request.query?.interval);

    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    let closed = false;
    const pushSnapshot = async () => {
      if (closed) return;
      try {
        const snapshot = await pocketRuntime.collectClusterStats();
        if (!closed) {
          reply.raw.write(formatSseEvent("stats", snapshot));
        }
      } catch (err) {
        if (!closed) {
          reply.raw.write(
            formatSseEvent("error", {
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }
    };

    await pushSnapshot();

    const timer = setInterval(() => {
      void pushSnapshot();
    }, intervalMs);
    timer.unref?.();

    request.raw.on("close", () => {
      closed = true;
      clearInterval(timer);
    });
  },
});
