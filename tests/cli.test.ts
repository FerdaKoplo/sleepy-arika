import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/cli.js");

describe("call-arika CLI scaffolding", () => {
  it("scaffolds a valid MySQL Arika project without database picker prompts", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "arika-app-"));
    const targetDir = path.join(tmpRoot, "my-arika-app");

    try {
      execFileSync("node", [CLI_PATH, targetDir], {
        stdio: "pipe",
      });

      assert.equal(fs.existsSync(path.join(targetDir, "_db-options")), false);
      assert.equal(
        fs.existsSync(path.join(targetDir, "compartments/adapter.ts")),
        true,
      );
      assert.equal(
        fs.existsSync(path.join(targetDir, "schema.prisma")),
        true,
      );
      assert.equal(
        fs.existsSync(path.join(targetDir, "docker-compose.yml")),
        true,
      );
      assert.equal(
        fs.existsSync(path.join(targetDir, "prisma.config.ts")),
        true,
      );
      assert.equal(fs.existsSync(path.join(targetDir, ".env")), true);
      assert.equal(fs.existsSync(path.join(targetDir, ".gitignore")), true);

      const pkg = JSON.parse(
        fs.readFileSync(path.join(targetDir, "package.json"), "utf8"),
      );
      assert.equal(pkg.name, "my-arika-app");
      assert.equal(pkg.bin, undefined);
      assert.ok(pkg.dependencies.dotenv);
      assert.ok(pkg.dependencies["@prisma/adapter-mariadb"]);
      assert.ok(pkg.dependencies.mariadb);

      const adapter = fs.readFileSync(
        path.join(targetDir, "compartments/adapter.ts"),
        "utf8",
      );
      const schema = fs.readFileSync(
        path.join(targetDir, "schema.prisma"),
        "utf8",
      );
      const env = fs.readFileSync(path.join(targetDir, ".env"), "utf8");

      assert.match(adapter, /PrismaMariaDb/);
      assert.match(schema, /provider = "mysql"/);
      assert.match(env, /^DATABASE_URL="mysql:\/\//);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
