import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { check, descriptorLimit, localPath, payloadLimit, parse, object, only, readPackage, regular, releaseVersion, type Package } from "./package.ts";

const magic = Buffer.from("SSPLUGIN/1\n");
const headerSize = magic.length + 32;
export const hostTarget = `${process.platform}-${process.arch}`;
export const archiveLimit = headerSize + 33 + 14 * 4 + descriptorLimit + payloadLimit;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest();
const versionError = "Versión de distribución inválida. Usa major.minor.patch sin ceros iniciales, con sufijo opcional.";

/** No compression, paths, permissions, hooks or independent file table. */
export function pack(pkg: Package): Buffer {
  check(releaseVersion(pkg.spec.version), versionError);
  const parts = [Buffer.from(`${hostTarget}\n`)];
  for (const file of pkg.files.values()) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(file.length);
    parts.push(length, file);
  }
  const body = Buffer.concat(parts);
  return Buffer.concat([magic, digest(body), body]);
}

export function unpack(bytes: Buffer, source: string, expected?: string) {
  const invalid = "Archivo .ssplugin incompleto, alterado o de formato no admitido.";
  check(bytes.length > headerSize && bytes.length <= archiveLimit && bytes.subarray(0, magic.length).equals(magic), invalid);
  const sha256 = digest(bytes).toString("hex");
  check(expected === undefined || expected === sha256, "El SHA-256 del archivo no coincide con el catálogo.");
  const body = bytes.subarray(headerSize);
  check(digest(body).equals(bytes.subarray(magic.length, headerSize)), invalid);
  const end = body.subarray(0, 33).indexOf(10);
  check(end > 0, invalid);
  check(body.subarray(0, end).equals(Buffer.from(hostTarget)), `El archivo no es compatible con ${hostTarget}.`);
  let offset = end + 1;
  const pkg = readPackage(source, (_name, max) => {
    check(offset + 4 <= body.length, invalid);
    const size = body.readUInt32BE(offset);
    offset += 4;
    check(size > 0 && size <= max && offset + size <= body.length, invalid);
    const file = body.subarray(offset, offset + size);
    offset += size;
    return file;
  });
  check(offset === body.length, invalid);
  check(releaseVersion(pkg.spec.version), versionError);
  return { pkg, sha256, target: hostTarget };
}

export function readArchive(path: string) {
  check(localPath(path) && /\.ssplugins?$/u.test(path), "Indica la ruta absoluta de un archivo .ssplugin.");
  const source = realpathSync(path);
  check(localPath(source));
  return unpack(regular(path, archiveLimit), source);
}

/** A local pointer selects one sibling-tree archive, never a URL or a search. */
export function readLocalRelease(path: string): ReturnType<typeof readArchive> {
  if (!path.endsWith(".json")) return readArchive(path);
  check(localPath(path), "Indica la ruta absoluta del JSON de origen.");
  const pointer = parse(regular(path, 4096));
  check(object(pointer));
  only(pointer, ["version", "file"]);
  check(releaseVersion(pointer.version) && typeof pointer.file === "string" && pointer.file.length <= 768 &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9_.-]*)*\.ssplugin$/u.test(pointer.file),
    "El JSON debe indicar una versión y una ruta relativa .ssplugin sin enlaces externos.");
  const source = realpathSync(path), root = dirname(source);
  const target = resolve(root, pointer.file);
  const rel = relative(root, realpathSync(target));
  check(rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`), "El paquete está fuera de la carpeta del JSON.");
  const archive = readArchive(target);
  check(archive.pkg.spec.version === pointer.version, "La versión del JSON no coincide con la del paquete.");
  return { ...archive, pkg: { ...archive.pkg, source } };
}
