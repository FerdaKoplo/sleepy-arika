import { pocketRuntime } from "@arika/pockets/runtime";
import { defineWhisper } from "@arika/tools/router";
import { prisma } from "compartments/adapter";

export const healthCheckWhisper = defineWhisper({
  method: "GET",
  url: "/api/health",
  handler: async (_request, _reply, context) => {
    return {
      status: "Arika is awake and dreaming beyond.",
      departmentId: context.departmentId,
      workerCount: context.workerCount,
      timestamp: new Date().toISOString(),
    };
  },
});

export const readinessCheckWhisper = defineWhisper({
  method: "GET",
  url: "/api/health/ready",
  handler: async (_request, reply, context) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      const local = pocketRuntime.collectLocalStats();
      const dirtyCount = local.pockets.reduce(
        (sum, pocket) => sum + pocket.dirty + pocket.tombstones,
        0,
      );

      return {
        ready: true,
        database: "up",
        departmentId: context.departmentId,
        workerCount: context.workerCount,
        dirtyCount,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      return reply.code(503).send({
        ready: false,
        database: "down",
        departmentId: context.departmentId,
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });
    }
  },
});
