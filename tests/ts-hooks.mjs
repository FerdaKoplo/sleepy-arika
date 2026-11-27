import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEMPLATE_ARIKA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../template/arika",
);

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@arika/")) {
    const target = path.join(
      TEMPLATE_ARIKA_DIR,
      specifier.slice("@arika/".length) + ".ts",
    );
    if (fs.existsSync(target)) {
      return {
        url: pathToFileURL(target).href,
        shortCircuit: true,
        format: "module-typescript",
      };
    }
  }

  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    !path.extname(specifier) &&
    context.parentURL?.startsWith("file:")
  ) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const candidate = path.resolve(parentDir, `${specifier}.ts`);
    if (fs.existsSync(candidate)) {
      return {
        url: pathToFileURL(candidate).href,
        shortCircuit: true,
        format: "module-typescript",
      };
    }
  }

  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith(".ts") && url.includes("/template/")) {
    const source = fs.readFileSync(fileURLToPath(url), "utf8");
    return {
      format: "module-typescript",
      source,
      shortCircuit: true,
    };
  }
  return nextLoad(url, context);
}
