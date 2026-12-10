/**
 * Test-only module loader. Node can run a .ts file, but not the extensionless
 * imports and the "@/" alias that Next resolves for the app. This loader adds
 * both, and reads .json as a default export, so a test script can import the
 * real scoring module instead of copying its formulas.
 *
 *   node --import ./scripts/lib/ts-load.mjs scripts/test-validation.mjs
 *
 * It changes nothing that the app serves.
 */
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXTENSIONS = [".ts", ".tsx", ".js", "/index.ts", ".json"];
const BASE_EXT = /\.(?:[cm]?[jt]sx?|json)$/;

function withExtension(base) {
  if (BASE_EXT.test(base) && existsSync(base)) return base;
  for (const ext of EXTENSIONS) if (existsSync(base + ext)) return base + ext;
  return base;
}

function fileUrl(url) {
  return url.startsWith("file:") ? fileURLToPath(url) : null;
}

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) {
      return next(pathToFileURL(withExtension(path.join(ROOT, specifier.slice(2)))).href, context);
    }
    const parent = context.parentURL ? fileUrl(context.parentURL) : null;
    if (parent && (specifier.startsWith("./") || specifier.startsWith("../"))) {
      const target = path.resolve(path.dirname(parent), specifier);
      return next(pathToFileURL(withExtension(target)).href, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".json")) {
      const value = JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
      return { format: "module", source: `export default ${JSON.stringify(value)};`, shortCircuit: true };
    }
    return next(url, context);
  },
});
