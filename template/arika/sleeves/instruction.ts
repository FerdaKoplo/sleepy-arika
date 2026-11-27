import type { SyncScheduler } from "./worker";

export interface ShutdownTarget {
  close(): Promise<void>;
  scheduler: SyncScheduler;
  onShutdownHooks?: Array<() => Promise<void> | void>;
}

/**
 * Coordinates graceful worker shutdown:
 * 1. Stops accepting new HTTP requests.
 * 2. Stops periodic sync timers.
 * 3. Flushes all dirty pockets to persistent storage.
 * 4. Runs userland teardown hooks (e.g., closing database pools).
 */
export async function emptyingPocket(
  signal: string,
  target: ShutdownTarget,
): Promise<never> {
  console.log(
    `\n[${signal}] Arika is emptying her pockets before going to sleep...`,
  );
  try {
    await target.close();
    target.scheduler.stop();
    await target.scheduler.flushNow();
    console.log(`All pending memory safely written to the physical notebook.`);

    if (target.onShutdownHooks) {
      for (const hook of target.onShutdownHooks) {
        await hook();
      }
    }
    console.log(`Teardown complete. Goodnight!`);
    process.exit(0);
  } catch (error) {
    console.error(`Panic during shutdown! Memory might be lost:`, error);
    process.exit(1);
  }
}

export function bindGracefulShutdown(target: ShutdownTarget): void {
  let shuttingDown = false;

  const handle = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    void emptyingPocket(signal, target);
  };

  process.on("SIGINT", () => handle("SIGINT"));
  process.on("SIGTERM", () => handle("SIGTERM"));
}
