import { Arika } from "@arika/tools/loom";
import { prisma } from "compartments/adapter";
import { ProfilePocket } from "wakes/profile.wake";
import { healthCheckWhisper } from "whispers/health";
import {
  clusteredProfileWhisper,
  deleteProfileWhisper,
  getProfileWhisper,
  searchProfileWhisper,
} from "whispers/profile.whisper";

const arika = new Arika({
  walDir: process.env["ARIKA_WAL_DIR"] || ".arika-wal",
});

arika
  .pockets([ProfilePocket])
  .whispers([
    healthCheckWhisper,
    clusteredProfileWhisper,
    getProfileWhisper,
    deleteProfileWhisper,
    searchProfileWhisper,
  ])
  .onShutdown(() => prisma.$disconnect())
  .wake(3005);
