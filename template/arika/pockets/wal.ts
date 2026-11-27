import fs from "node:fs";
import path from "node:path";

export interface WalRecord<TState = unknown> {
  op: "set";
  key: string;
  data: TState;
  ts: number;
}

/**
 * Append-only per-department Write-Ahead Log (WAL) for crash durability.
 * Entries are written synchronously to the OS page cache and compacted after successful DB flushes.
 */
export class PocketWal<TState = unknown> {
  private readonly filePath: string;

  constructor(walDir: string, pocketName: string, departmentId: string) {
    const safePocket = pocketName.replace(/[^a-zA-Z0-9_-]/g, "_");
    const safeDept = departmentId.replace(/[^a-zA-Z0-9_-]/g, "_");
    this.filePath = path.join(walDir, `${safePocket}.dept-${safeDept}.wal.jsonl`);
  }

  public getFilePath(): string {
    return this.filePath;
  }

  public appendSet(key: string, data: TState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const record: WalRecord<TState> = {
      op: "set",
      key,
      data,
      ts: Date.now(),
    };
    fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, "utf8");
  }

  public replay(): WalRecord<TState>[] {
    if (!fs.existsSync(this.filePath)) return [];
    const content = fs.readFileSync(this.filePath, "utf8");
    if (!content.trim()) return [];

    const records: WalRecord<TState>[] = [];
    const lines = content.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as WalRecord<TState>;
        if (parsed && parsed.op === "set" && typeof parsed.key === "string") {
          records.push(parsed);
        }
      } catch {
        // Ignore a partially written trailing line from an unclean power loss.
      }
    }
    return records;
  }

  /**
   * Truncates the WAL if no dirty entries remain, or atomically rewrites it
   * with only the keys that became dirty while a flush was in flight.
   */
  public compact(remainingDirty: Array<{ key: string; data: TState }>): void {
    if (!fs.existsSync(this.filePath) && remainingDirty.length === 0) return;

    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (remainingDirty.length === 0) {
      fs.writeFileSync(this.filePath, "", "utf8");
      return;
    }

    const tempPath = `${this.filePath}.tmp`;
    const payload =
      remainingDirty
        .map(({ key, data }) =>
          JSON.stringify({
            op: "set",
            key,
            data,
            ts: Date.now(),
          } satisfies WalRecord<TState>),
        )
        .join("\n") + "\n";

    fs.writeFileSync(tempPath, payload, "utf8");
    fs.renameSync(tempPath, this.filePath);
  }

  public clear(): void {
    if (fs.existsSync(this.filePath)) {
      fs.rmSync(this.filePath, { force: true });
    }
  }
}
