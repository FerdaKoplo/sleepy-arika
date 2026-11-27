import { definePocket } from "@arika/pockets/pocket";
import { prisma } from "compartments/adapter";
import { ProfileData, ProfileMutationInput } from "compartments/interfaces";
import {
  deleteProfileBatch,
  syncProfileBatch,
} from "dreams/profile-sync.dream";

export const ProfilePocket = definePocket<ProfileData, ProfileMutationInput>({
  name: "profile",
  ttlMs: 5 * 60 * 1000,
  maxEntries: 50_000,
  maxDirtyKeys: 1_000,
  maxRetries: 3,
  reduce: (current, input, key) => ({
    id: key,
    username: input.username ?? current?.username ?? `user_${key}`,
    actionsLogged: (current?.actionsLogged ?? 0) + (input.actionsLogged ?? 0),
    lastActive: new Date(),
  }),
  load: async (key) => {
    const existing = await prisma.profile.findUnique({ where: { id: key } });
    if (!existing) return undefined;
    return {
      id: existing.id,
      username: existing.username,
      actionsLogged: existing.actionsLogged,
      lastActive: existing.lastActive,
    };
  },
  onSync: syncProfileBatch,
  onDelete: deleteProfileBatch,
  onDeadLetter: (item, error) => {
    console.error(
      `[ProfilePocket] Dead-lettered key "${item.key}" after max retries:`,
      error,
    );
  },
});

export const ProfileWake = {
  recordActivity(userId: string, input: ProfileMutationInput) {
    return ProfilePocket.mutate(userId, input);
  },

  getProfile(userId: string) {
    return ProfilePocket.get(userId);
  },

  deleteProfile(userId: string) {
    return ProfilePocket.delete(userId);
  },
};
