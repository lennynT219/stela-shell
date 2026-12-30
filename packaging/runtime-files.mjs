import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Inventory only: no builds, copies, package hooks, profile reads or publication.
const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const [platform, ...extra] = process.argv.slice(2);
if (!['linux', 'windows'].includes(platform) || extra.length) throw new Error("Usage: node packaging/runtime-files.mjs linux|windows");
const at = name => resolve(root, ...name.split("/"));
function checkedFile(name) {
  const path = at(name);
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw new Error(`Not an ordinary checkout file: ${name}`);
  return path;
}
const manifest = JSON.parse(readFileSync(checkedFile("package.json"), "utf8"));
const lock = JSON.parse(readFileSync(checkedFile("package-lock.json"), "utf8"));
const entries = manifest.pi?.extensions;
if (!Array.isArray(entries) || !entries.length || new Set(entries).size !== entries.length) throw new Error("Invalid Pi extension entry list");

const modules = new Set();
function visit(name) {
  if (modules.has(name)) return;
  if (!/^extensions\/(?:[\w-]+\/)*[\w-]+\.(?:ts|mjs|md)$/u.test(name) ||
      name.split("/").includes("tests") || name.includes("/assets/render-")) throw new Error(`Unexpected runtime resource: ${name}`);
  const path = checkedFile(name);
  modules.add(name);
  if (name.endsWith(".md")) return;
  // Cover this repository's literal import/export/import() and resource URL forms.
  // Native binaries and external dependencies are explicit, not inferred from source text.
  const edges = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\bnew\s+URL\s*\(\s*)["'](\.{1,2}\/[^"'\r\n]+)["']/gu;
  for (const [, relative] of readFileSync(path, "utf8").matchAll(edges)) visit(posix.normalize(posix.join(posix.dirname(name), relative)));
}
for (const entry of entries) {
  if (typeof entry !== "string" || !entry.startsWith("./extensions/") || !entry.endsWith("/index.ts")) throw new Error(`Unexpected Pi entry: ${entry}`);
  visit(entry.slice(2));
}

const lockFiles = ["package.json", "package-lock.json", "extensions/web/THIRD_PARTY_NOTICES.md"];
for (const name of lockFiles) checkedFile(name);
const dependencies = Object.fromEntries(Object.entries(manifest.dependencies ?? {}).map(([name, version]) => {
  if (lock.packages?.[`node_modules/${name}`]?.version !== version) throw new Error(`Direct dependency is not pinned in the lockfile: ${name}`);
  return [name, version];
}));
const native = platform === "windows" ? [
  { feature: "Delegation and optional plugins", path: "native/windows-job/target/release/stela-job.exe" },
  { feature: "Sessions and Windows write confirmations", path: "native/windows-sessions/target/release/stela-sessions.exe" },
] : [];
console.log(JSON.stringify({
  status: "inventory_only", platform, entries,
  sourceFiles: [...new Set([...lockFiles, ...modules])].sort(), dependencies,
  native: native.map(value => ({ ...value, presentInCheckout: lstatSync(at(value.path), { throwIfNoEntry: false })?.isFile() ?? false })),
  external: ["Pi and its Node runtime", "Brain executable and operator-selected configuration"],
}, null, 2));
