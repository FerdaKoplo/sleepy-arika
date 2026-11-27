import { Arika } from "@arika/tools/loom";
import { prisma } from "compartments/adapter";
import { ProfilePocket } from "wakes/profile.wake";
import { healthCheckWhisper } from "whispers/health";
import {
  clusteredProfileWhisper,
  getProfileWhisper,
  searchProfileWhisper,
} from "whispers/profile.whisper";

const arika = new Arika();

arika
  .pockets([ProfilePocket])
  .whispers([
    healthCheckWhisper,
    clusteredProfileWhisper,
    getProfileWhisper,
    searchProfileWhisper,
  ])
  .onShutdown(() => prisma.$disconnect())
  .wake(3005);
