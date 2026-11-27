import { PocketBatchItem } from "@arika/pockets/type";
import { prisma } from "compartments/adapter";
import { ProfileData } from "compartments/interfaces";

export async function syncProfileBatch(
  batch: PocketBatchItem<ProfileData>[],
): Promise<void> {
  if (batch.length === 0) return;

  const syncOperations = batch.map(({ key, data }) =>
    prisma.profile.upsert({
      where: { id: key },
      update: {
        username: data.username,
        actionsLogged: data.actionsLogged,
      },
      create: {
        id: key,
        username: data.username,
        actionsLogged: data.actionsLogged,
      },
    }),
  );

  await prisma.$transaction(syncOperations);
}
