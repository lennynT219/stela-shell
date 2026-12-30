import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspect, PluginError, check } from "../extensions/plugins/package.ts";
import { pack, unpack } from "../extensions/plugins/archive.ts";
import { listing } from "../extensions/plugins/catalog.ts";

// Authoring tool, not an installer. Never load an entry, recurse or run build hooks.
try {
  const [directory, destination, ...extra] = process.argv.slice(2);
  check(directory && destination?.endsWith(".ssplugin") && !extra.length,
    "Uso: node --experimental-strip-types packaging/pack-plugin.mjs <carpeta> <destino.ssplugin>");
  const pkg = inspect(resolve(directory));
  const bytes = pack(pkg), path = resolve(destination);
  const verified = unpack(bytes, path);
  check(verified.pkg.digest === pkg.digest);
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ path, files: [...pkg.files.keys()], listing: { ...listing(pkg.spec), sha256: verified.sha256 } }, null, 2));
} catch (error) {
  console.error(error instanceof PluginError ? error.message : error.code === "EEXIST" ? "El destino ya existe. No se sobrescribió." :
    "No se pudo empaquetar. Comprueba la carpeta, los archivos declarados y el destino.");
  process.exitCode = 1;
}
