import { pocketRuntime } from "@arika/pockets/runtime";
import { defineWhisper } from "@arika/tools/router";

export const arikaStatsWhisper = defineWhisper({
  method: "GET",
  url: "/api/arika/stats",
  handler: async () => {
    return pocketRuntime.collectClusterStats();
  },
});
