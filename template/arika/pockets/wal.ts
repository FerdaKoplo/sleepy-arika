import fs from "node:fs";
import path from "node:path";

export type WalRecord<TState = unknown> =
  | {
      op: "set";
      key: string;
      data: TState;
      ts: number;
    }
  | {
      op: "delete";
      key: string;
      ts: number;
    };

/**
 * Append-only per-department Write-Ahead Log (WAL) for crash durability.
 * Supports both state mutations ("set") and tombstones ("delete").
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
    this.appendRecord({
      op: "set",
      key,
      data,
      ts: Date.now(),
    });
  }

  public appendDelete(key: string): void {
    this.appendRecord({
      op: "delete",
      key,
      ts: Date.now(),
    });
  }

  private appendRecord(record: WalRecord<TState>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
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
        if (
          parsed &&
          typeof parsed.key === "string" &&
          (parsed.op === "set" || parsed.op === "delete")
        ) {
          records.push(parsed);
        }
      } catch {
        // Ignore a partially written trailing line from an unclean power loss.
      }
    }
    return records;
  }

  /**
   * Truncates the WAL if no dirty/tombstoned entries remain, or atomically rewrites it
   * with only the keys that changed while a flush was in flight.
   */
  public compact(
    remainingDirty: Array<{ key: string; data: TState }>,
    remainingTombstones: string[] = [],
  ): void {
    if (
      !fs.existsSync(this.filePath) &&
      remainingDirty.length === 0 &&
      remainingTombstones.length === 0
    ) {
      return;
    }

    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (remainingDirty.length === 0 && remainingTombstones.length === 0) {
      fs.writeFileSync(this.filePath, "", "utf8");
      return;
    }

    const tempPath = `${this.filePath}.tmp`;
    const now = Date.now();
    const lines: string[] = [];

    for (const { key, data } of remainingDirty) {
      lines.push(
        JSON.stringify({
          op: "set",
          key,
          data,
          ts: now,
        } satisfies WalRecord<TState>),
      );
    }

    for (const key of remainingTombstones) {
      lines.push(
        JSON.stringify({
          op: "delete",
          key,
          ts: now,
        } satisfies WalRecord<TState>),
      );
    }

    fs.writeFileSync(tempPath, `${lines.join("\n")}\n`, "utf8");
    fs.renameSync(tempPath, this.filePath);
  }

  public clear(): void {
    if (fs.existsSync(this.filePath)) {
      fs.rmSync(this.filePath, { force: true });
    }
  }
}
