import { defineWhisper } from "@arika/tools/router";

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
