import { Arika } from "@arika/tools/loom";
import { prisma } from "compartments/adapter";
import { ProfilePocket } from "wakes/profile.wake";
import {
  healthCheckWhisper,
  readinessCheckWhisper,
} from "whispers/health";
import { arikaStatsWhisper } from "whispers/metrics.whisper";
import {
  clusteredProfileWhisper,
  deleteProfileWhisper,
  getProfileWhisper,
  searchProfileWhisper,
  unclusteredProfileWhisper,
} from "whispers/profile.whisper";

const arika = new Arika({
  walDir: process.env["ARIKA_WAL_DIR"] || ".arika-wal",
});

arika
  .pockets([ProfilePocket])
  .whispers([
    healthCheckWhisper,
    readinessCheckWhisper,
    arikaStatsWhisper,
    clusteredProfileWhisper,
    unclusteredProfileWhisper,
    getProfileWhisper,
    deleteProfileWhisper,
    searchProfileWhisper,
  ])
  .onShutdown(() => prisma.$disconnect())
  .wake(3005);
