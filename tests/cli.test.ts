import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/cli.js");

describe("call-arika CLI scaffolding", () => {
  for (const db of ["mysql", "postgres", "mongo"] as const) {
    it(`scaffolds a valid ${db} project`, () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `arika-${db}-`));
      const targetDir = path.join(tmpRoot, `app-${db}`);

      try {
        execFileSync("node", [CLI_PATH, targetDir, "--db", db], {
          stdio: "pipe",
        });

        assert.equal(fs.existsSync(path.join(targetDir, "_db-options")), false);
        assert.equal(fs.existsSync(path.join(targetDir, "adapter.ts")), false);
        assert.equal(
          fs.existsSync(path.join(targetDir, "compartments/adapter.ts")),
          true,
        );
        assert.equal(
          fs.existsSync(path.join(targetDir, "schema.prisma")),
          true,
        );
        assert.equal(fs.existsSync(path.join(targetDir, ".env")), true);
        assert.equal(fs.existsSync(path.join(targetDir, ".gitignore")), true);

        const pkg = JSON.parse(
          fs.readFileSync(path.join(targetDir, "package.json"), "utf8"),
        );
        assert.equal(pkg.name, `app-${db}`);
        assert.equal(pkg.bin, undefined);
        assert.equal(pkg.dependencies.cors, undefined);
        assert.ok(pkg.dependencies.dotenv);

        const adapter = fs.readFileSync(
          path.join(targetDir, "compartments/adapter.ts"),
          "utf8",
        );
        const schema = fs.readFileSync(
          path.join(targetDir, "schema.prisma"),
          "utf8",
        );
        const env = fs.readFileSync(path.join(targetDir, ".env"), "utf8");

        if (db === "mysql") {
          assert.match(adapter, /PrismaMariaDb/);
          assert.match(schema, /provider = "mysql"/);
          assert.match(env, /^DATABASE_URL="mysql:\/\//);
          assert.equal(
            fs.existsSync(path.join(targetDir, "prisma.config.ts")),
            true,
          );
        } else if (db === "postgres") {
          assert.match(adapter, /PrismaPg/);
          assert.match(schema, /provider = "postgresql"/);
          assert.match(env, /^DATABASE_URL="postgresql:\/\//);
          assert.equal(
            fs.existsSync(path.join(targetDir, "prisma.config.ts")),
            true,
          );
        } else {
          assert.doesNotMatch(adapter, /PrismaMariaDb/);
          assert.match(schema, /provider = "mongodb"/);
          assert.match(env, /^DATABASE_URL="mongodb:\/\//);
          assert.equal(pkg.dependencies["@prisma/client"], "^6.19.0");
          assert.equal(
            fs.existsSync(path.join(targetDir, "prisma.config.ts")),
            false,
          );
        }
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });
  }
});
