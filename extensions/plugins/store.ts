import { createHash, randomUUID } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { check, descriptor, inspect, localPath, object, parse, plain, regular, validId, type Package } from "./package.ts";
import { hostTarget } from "./archive.ts";
import { catalogSource, newer, releaseURL, type CatalogEntry } from "./catalog.ts";

const registryLimit = 2 * 1024 * 1024;
const uuid = (s: unknown) => typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(s);
const hash = (s: unknown) => typeof s === "string" && /^[0-9a-f]{64}$/u.test(s);
export interface Preference {
  project: string;
  revision: string;
  remember: boolean;
  config: Record<string, unknown>;
}
export interface Distribution {
  target: string;
  sha256: string;
  catalog?: string;
  channel?: CatalogEntry["channel"];
}
export interface Installation {
  id: string;
  version: string;
  publisher: string;
  origin: "Tercero" | "Oficial (operador)";
  source: string;
  distribution?: Distribution;
  digest: string;
  instance: string;
  dataInstance?: string;
  preferences: Preference[];
}
export interface Snapshot { raw: string; items: Installation[] }

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  check(stat.isDirectory() && realpathSync(path) === path && (process.platform === "win32" ||
    (stat.uid === process.getuid?.() && !(stat.mode & 0o022))), "Directorio de plugins no confiable.");
  return true;
}
export function settings(value: unknown): asserts value is Record<string, unknown> {
  check(object(value) && Buffer.byteLength(JSON.stringify(value)) <= 8192,
    "Usa un objeto JSON de hasta 8 KiB, sin credenciales ni datos personales.");
}
function validate(data: unknown): asserts data is { api: 1; items: Installation[] } {
  const invalid = "Registro de plugins inválido. No se sobrescribió.";
  check(object(data) && data.api === 1 && Array.isArray(data.items) && data.items.length <= 64, invalid);
  const ids = new Set(), instances = new Set();
  for (const item of data.items) {
    check(object(item) && validId(item.id) && !ids.has(item.id) && uuid(item.instance) && !instances.has(item.instance) &&
      (item.dataInstance === undefined || uuid(item.dataInstance)) && hash(item.digest) && plain(item.version, 48) && plain(item.publisher, 80) && (localPath(item.source) || releaseURL(item.source)) &&
      (item.origin === "Tercero" || item.origin === "Oficial (operador)") && Array.isArray(item.preferences), invalid);
    const dist = item.distribution;
    if (dist === undefined) check(localPath(item.source), invalid);
    else check(object(dist) && hash(dist.sha256) && plain(dist.target, 32) && /^[a-z0-9_]+-[a-z0-9_]+$/u.test(dist.target) &&
      (dist.catalog === undefined ? dist.channel === undefined : catalogSource(dist.catalog) && releaseURL(item.source) &&
        (dist.channel === "official" || dist.channel === "community")), invalid);
    ids.add(item.id); instances.add(item.instance);
    const projects = new Set();
    for (const pref of item.preferences) {
      check(object(pref) && hash(pref.project) && !projects.has(pref.project) && uuid(pref.revision) && typeof pref.remember === "boolean", invalid);
      settings(pref.config);
      projects.add(pref.project);
    }
  }
}

// A failed pre-publication step must leave the old installation usable. Only
// remove entries this attempt created and still owns, never recursively.
class Staging {
  private readonly created = new Map<string, Stats>();
  directory(path: string) {
    mkdirSync(path, { mode: 0o700 });
    this.created.set(path, lstatSync(path));
  }
  write(path: string, bytes: Buffer | string, mode = 0o600) {
    const fd = openSync(path, "wx", mode);
    try { this.created.set(path, fstatSync(fd)); writeFileSync(fd, bytes); }
    finally { closeSync(fd); }
  }
  discard() {
    let clean = true;
    for (const [path, expected] of [...this.created].reverse()) {
      try {
        const actual = lstatSync(path, { throwIfNoEntry: false });
        if (!actual) continue;
        if (expected.dev !== actual.dev || expected.ino !== actual.ino) { clean = false; continue; }
        if (expected.isDirectory()) rmdirSync(path); else unlinkSync(path);
      } catch { clean = false; }
    }
    check(clean, "No se pudo publicar el registro. Revisa los archivos residuales de ss-plugins antes de continuar.");
  }
}

function fresh(pkg: Package, origin: Installation["origin"], distribution?: Distribution): Installation {
  const { id, publisher, version } = pkg.spec;
  return { id, publisher, version, origin, source: pkg.source, distribution, instance: randomUUID(), digest: pkg.digest, preferences: [] };
}

/** Only manager-owned metadata lives in the registry. Never look for grants in the checkout. */
export class PluginStore {
  readonly root: string;
  readonly cwd: string;
  readonly project: string;
  constructor(profile: string, cwd: string) {
    check(isAbsolute(profile) && isAbsolute(cwd));
    const base = realpathSync(profile);
    this.root = join(base, "ss-plugins");
    this.cwd = realpathSync(cwd);
    check(plain(this.cwd, 1024));
    const outside = (rel: string) => isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
    check(outside(relative(this.cwd, base)) && outside(relative(base, this.cwd)), "El perfil de plugins y el proyecto no deben solaparse.");
    check(directory(base), "No se pudo verificar el perfil de plugins.");
    this.project = createHash("sha256").update(this.cwd).digest("hex");
  }
  read(): Snapshot {
    const path = join(this.root, "registry.json");
    if (!directory(this.root) || !lstatSync(path, { throwIfNoEntry: false })) return { raw: "", items: [] };
    const bytes = regular(path, registryLimit);
    const data: unknown = parse(bytes);
    validate(data);
    return { raw: bytes.toString("utf8"), items: data.items };
  }
  preference(item: Installation) { return item.preferences.find(p => p.project === this.project); }
  code(item: Installation) { return join(this.root, item.instance); }
  data(item: Installation) { return join(this.root, "data", item.dataInstance ?? item.instance, this.project); }
  verified(item: Installation) {
    check(!item.distribution || item.distribution.target === hostTarget, `El archivo no es compatible con ${hostTarget}.`);
    return this.inspectCopy(item);
  }
  // A previous architecture must not prevent review or retirement. Only verified()
  // can supply the manifest for activation or execution on this host.
  inspectCopy(item: Installation) {
    const path = this.code(item);
    check(directory(this.root) && directory(path), "No se encuentra la copia instalada.");
    const pkg = inspect(path, item.distribution?.target.split("-")[0]);
    check(pkg.digest === item.digest && pkg.spec.id === item.id && pkg.spec.version === item.version &&
      pkg.spec.publisher === item.publisher, "El paquete instalado cambió. No se ejecutará.");
    return pkg.spec;
  }
  // Serialize cooperating writers and compare the exact snapshot shown in the confirmation.
  private save(base: Snapshot, items: Installation[], copy?: (stage: Staging) => void) {
    const data = { api: 1, items };
    validate(data);
    const raw = JSON.stringify(data);
    check(Buffer.byteLength(raw) <= registryLimit, "Se alcanzó el límite del registro de plugins.");
    if (!directory(this.root)) mkdirSync(this.root, { mode: 0o700 });
    const lock = join(this.root, "registry.lock"), temp = join(this.root, `${randomUUID()}.tmp`);
    const stage = new Staging();
    writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
    try {
      check(this.read().raw === base.raw, "El registro cambió. Vuelve a abrir /ss-plugins.");
      copy?.(stage);
      stage.write(temp, raw);
      renameSync(temp, join(this.root, "registry.json"));
    } catch (error) {
      stage.discard();
      throw error;
    } finally {
      unlinkSync(lock);
    }
  }
  private copy(stage: Staging, item: Installation, pkg: Package) {
    const path = this.code(item);
    stage.directory(path);
    // Copy the bytes reviewed before consent, not a second selection from the source.
    for (const [name, bytes] of pkg.files) stage.write(join(path, name), bytes, name === descriptor ? 0o600 : 0o700);
    this.verified(item);
  }
  install(base: Snapshot, pkg: Package, origin: Installation["origin"], distribution?: Distribution) {
    check(!base.items.some(p => p.id === pkg.spec.id), "Ese identificador ya está instalado. No se reemplazó.");
    const item = fresh(pkg, origin, distribution);
    this.save(base, [...base.items, item], stage => this.copy(stage, item, pkg));
  }
  adoptOrigin(base: Snapshot, old: Installation, pkg: Package, distribution: Distribution) {
    check(base.items.includes(old) && localPath(pkg.source) && pkg.source.endsWith(".json") &&
      old.id === pkg.spec.id && old.publisher === pkg.spec.publisher && old.version === pkg.spec.version && old.digest === pkg.digest);
    const item: Installation = { ...old, origin: "Tercero", source: pkg.source, distribution };
    this.save(base, base.items.map(p => p === old ? item : p), () => { this.verified(old); });
  }
  update(base: Snapshot, old: Installation, pkg: Package, origin: Installation["origin"], distribution?: Distribution) {
    const { id, publisher, version } = pkg.spec;
    check(base.items.includes(old) && old.id === id && old.publisher === publisher && newer(version, old.version),
      "La actualización exige el mismo ID y autor declarado y una versión posterior.");
    // A fresh code identity invalidates callbacks for the old version. The approved
    // replacement reuses its data namespace and keeps the exact folder preferences.
    const item = { ...fresh(pkg, origin, distribution), dataInstance: old.dataInstance ?? old.instance,
      preferences: old.preferences };
    this.save(base, base.items.map(p => p === old ? item : p), stage => {
      this.inspectCopy(old);
      this.copy(stage, item, pkg);
    });
    return { clean: this.clean(old), item };
  }
  change(base: Snapshot, item: Installation, remember: boolean, config = this.preference(item)?.config ?? {}) {
    const pref = { project: this.project, revision: randomUUID(), remember, config };
    const next = { ...item, preferences: [...item.preferences.filter(p => p.project !== this.project), pref] };
    this.save(base, base.items.map(p => p === item ? next : p));
    return next;
  }
  uninstall(base: Snapshot, item: Installation): boolean {
    // Revoke first. Only unlink the exact verified distribution, never a recursive tree or data/.
    check(base.items.includes(item));
    this.save(base, base.items.filter(p => p !== item));
    return this.clean(item);
  }
  private clean(item: Installation): boolean {
    try {
      const spec = this.inspectCopy(item);
      for (const name of [spec.entry, ...(spec.files ?? []), descriptor]) unlinkSync(join(this.code(item), name));
      rmdirSync(this.code(item));
      return true;
    } catch { return false; }
  }
}
