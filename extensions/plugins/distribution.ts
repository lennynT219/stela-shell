import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hostTarget, readLocalRelease, unpack } from "./archive.ts";
import { catalogLimit, catalogSource, catalogURL, listing, matches, newer, readCatalog, releaseURL, type CatalogEntry, type Listing } from "./catalog.ts";
import { fetchRelease, type Sources } from "./download.ts";
import { check, inspect, regular, type Manifest, type Package } from "./package.ts";
import type { Distribution, Installation, PluginStore, Snapshot } from "./store.ts";

export const folder = "Instalar desde carpeta…";
const file = "Instalar desde archivo…", url = "Instalar desde GitHub Releases…";
const catalog = "Explorar catálogo…", updates = "Ver actualizaciones…";
export const channels = [file, url, catalog, updates];
const cancel = "Cancelar", details = "Ver ficha completa";
const access = "Sin sandbox: al usarlo puede leer, escribir y usar la red con tus permisos.";
const unsigned = "Editor no autenticado. El SHA-256 comprueba integridad, no autoría.";
const category = (_channel: CatalogEntry["channel"]) => "Tercero";
export const updateOrigin = "Actualizar desde el origen", replaceOrigin = "Actualizar con otro archivo o enlace…";
export const installFrom = "Instalar…";
const compatible = (entry: Listing) => entry.api === 1 && entry.target === hostTarget;
const features = (spec: Listing) => [
  ...(spec.command ? [`/${spec.command}`] : []),
  ...spec.tools.map(t => `${t.name} (${t.mode === "review" ? "revisión" : "consulta"})`),
].join(", ");
const description = (entry: Listing) => `Autor declarado: ${entry.publisher}\nAPI ${entry.api} · ${entry.target} · ${compatible(entry) ? "compatible" : "no compatible"}\n${features(entry)}\n${access}`;
const provenance = (source: string, dist?: Distribution) => `Origen: ${source}` +
  (dist?.catalog ? `\n${category(dist.channel!)} · catálogo: ${dist.catalog}` : "") +
  (dist ? `\nSHA-256 archivo: ${dist.sha256}` : "");

export function installed(item: Installation) {
  const target = item.distribution?.target;
  const platform = target ? `${target}${target === hostTarget ? "" : " · no compatible"}` : "carpeta de desarrollo";
  return `${item.id} ${item.version} · Tercero\nAutor declarado: ${item.publisher}\nAPI 1 · ${platform}\n${provenance(item.source, item.distribution)}\nSHA-256 copia: ${item.digest}\n${unsigned}`;
}

type Select = (title: string, options: string[], permission?: boolean) => Promise<string | undefined>;
export type Wrap = (text: string, width: number) => string[];

// Pi's native selector wraps the entire title above its options, without scrolling
// it. Split oversized reviews *before* offering any action, retaining the heading
// and the native permission selector. Every page goes through context validation.
export function pagedReviews(select: Select, wrap?: Wrap): Select {
  if (!wrap) return select;
  return async (title, options, permission) => {
    const { columns, rows } = process.stdout;
    if (!columns || !rows || options.length > 10) return select(title, options, permission);
    const width = Math.max(1, columns - 2);
    const lines = wrap(title, width);
    // Leave room for Pi's borders, gaps, key hints, footer and option prefixes.
    const room = rows - 12 - options.reduce((n, label) => n + wrap(label, Math.max(1, width - 2)).length, 0);
    if (lines.length <= room || (!permission && lines.length <= 2)) return select(title, options, permission);
    const size = room - 3; // repeated first line, page number and back option
    check(size >= 3, "Amplía la terminal para revisar todas las opciones del plugin.");
    const count = Math.ceil((lines.length - 1) / size);
    let page = 0;
    const previous = "Página anterior", next = "Siguiente página";
    for (;;) {
      const body = lines.slice(1 + page * size, 1 + (page + 1) * size);
      const text = [lines[0], `Página ${page + 1} de ${count}`, ...body].join("\n");
      const last = page === count - 1;
      const buttons = last ? [...options, previous] : [cancel, next, ...(page ? [previous] : [])];
      const answer = await select(text, buttons, permission);
      if (answer === previous) page--;
      else if (!last && answer === next) page++;
      else return last ? answer : undefined;
    }
  };
}
interface Dialog {
  ui: ExtensionContext["ui"];
  signal: AbortSignal;
  valid(): void;
  select: Select;
  sources: Sources;
}
interface Candidate { pkg: Package; distribution?: Distribution }

// Keep the native consent selector, with a separate paged view for long URLs,
// fingerprints, instructions and tool declarations on small terminals.
async function consent(select: Select, title: string, actions: string[], info: string[]) {
  const pages = info.flatMap(line => line.match(/.{1,216}/gu) ?? []);
  for (;;) {
    const choice = await select(title, [cancel, ...actions, details], true);
    if (choice !== details) return choice;
    let page = 0;
    while (page < pages.length) {
      const next = await select(`Ficha · ${page + 1}/${pages.length}\n${pages[page]}`,
        [page === pages.length - 1 ? "Volver a la revisión" : "Siguiente", ...(page ? ["Anterior"] : []), cancel]);
      if (!next || next === cancel) return;
      page += next === "Anterior" ? -1 : 1;
    }
  }
}
function fields(spec: Manifest) {
  return [`Entrada: ${spec.entry} · Archivos adicionales: ${spec.files?.join(", ") || "ninguno"}`,
    ...spec.tools.flatMap(tool => [`${tool.name} · ${tool.label} · ${tool.mode}: ${tool.description}`, `Parámetros de ${tool.name}: ${JSON.stringify(tool.parameters)}`]),
    ...(spec.instructions ? [`Instrucciones declaradas: ${spec.instructions}`] : [])];
}
export async function authorize(select: Select, item: Installation, spec: Manifest, scope: string, actions: string[]) {
  const title = `Autorizar código externo · ${item.id} ${item.version} · ${item.origin}\n${scope}\n${description(listing(spec))}\n${provenance(item.source, item.distribution)}\n${unsigned}`;
  return await consent(select, title, actions, [installed(item), scope, access, ...fields(spec)]);
}

// Dismissing the wait cancels the transfer. Completion closes only this selector.
async function transfer(dialog: Dialog, source: string, latest = false) {
  dialog.valid();
  const done = new AbortController(), stop = new AbortController();
  const signal = AbortSignal.any([dialog.signal, stop.signal]);
  const wait = dialog.ui.select("Descargando desde GitHub…", ["Cancelar descarga"], { signal: AbortSignal.any([signal, done.signal]) })
    .finally(() => { if (!done.signal.aborted) stop.abort(); });
  const task = fetchRelease(source, signal, dialog.sources, latest).finally(() => done.abort());
  const [result, view] = await Promise.allSettled([task, wait]);
  dialog.valid();
  if (view.status === "rejected") throw view.reason;
  if (signal.aborted) return;
  if (result.status === "rejected") throw result.reason;
  return result.value;
}
async function input(dialog: Dialog, prompt: string, hint: string) {
  const value = await dialog.ui.input(prompt, hint, { signal: dialog.signal });
  dialog.valid();
  return value;
}
async function browse(dialog: Dialog, base: Snapshot, onlyUpdates: boolean): Promise<Candidate | undefined> {
  const { select, ui } = dialog, env = dialog.sources.env ?? process.env;
  const source = env.SS_PLUGINS_CATALOG || await input(dialog, "Catálogo JSON · SS_PLUGINS_CATALOG", "Ruta absoluta o URL pública de GitHub");
  if (!source) return;
  check(catalogSource(source), "Usa un catálogo .json local o de GitHub público, sin credenciales ni parámetros.");
  const offline = env.PI_OFFLINE !== undefined;
  let bytes: Buffer | undefined;
  if (catalogURL(source)) {
    check(!offline, "Sin conexión: elige un catálogo local.");
    if (await select(`Consultar catálogo público\n${source}\nNo se envía la lista de instalados.`, [cancel, "Consultar catálogo"], true) !== "Consultar catálogo") return;
    bytes = (await transfer(dialog, source))?.bytes;
  } else bytes = regular(source, catalogLimit);
  if (!bytes) return;
  const choices = readCatalog(bytes).flatMap(entry => {
    const item = base.items.find(i => i.id === entry.id);
    const upgrade = compatible(entry) && item && item.publisher === entry.publisher && newer(entry.version, item.version);
    if (onlyUpdates && !upgrade) return [];
    const state = !compatible(entry) ? "No compatible" : !item ? "Disponible" : upgrade ? "Actualización" :
      item.publisher !== entry.publisher ? "Otro autor" : "Sin actualización";
    const row = `${entry.id} ${item ? `${item.version} → ` : ""}${entry.version} · ${entry.target} · ${state} · ${category(entry.channel)}`;
    return [{ entry, row, state, allowed: !offline && compatible(entry) && (!item || upgrade) }];
  });
  if (!choices.length) {
    ui.notify(onlyUpdates ? "No hay versiones posteriores compatibles en este catálogo." : "El catálogo está vacío.", "info");
    return;
  }
  for (;;) {
    const back = "Volver a plugins";
    const choice = await select(`${onlyUpdates ? "Actualizaciones" : "Catálogo"} · ${hostTarget} · canales sin autenticar${offline ? " · Sin conexión" : ""}\n${source}`,
      [...choices.map(c => c.row), back]);
    if (!choice || choice === back) return;
    const { entry, state, allowed } = choices.find(c => c.row === choice)!;
    const title = `${entry.id} ${entry.version} · ${category(entry.channel)} · ${state}${entry.summary ? `\n${entry.summary}` : ""}\n${description(entry)}\n${entry.url}\nSHA-256 declarado: ${entry.sha256}\n${unsigned}`;
    const action = "Descargar y revisar", goBack = "Volver al catálogo";
    const option = allowed ? await consent(select, title, [action, goBack], [title]) :
      await select(`${title}${offline ? "\nSin conexión: solo lectura." : ""}`, [goBack, cancel]);
    if (option === goBack) continue;
    if (option !== action || !allowed) return;
    const file = await transfer(dialog, entry.url);
    if (!file) return;
    const { pkg, target, sha256 } = unpack(file.bytes, file.origin, entry.sha256);
    matches(entry, pkg.spec);
    return { pkg, distribution: { target, sha256, catalog: source, channel: entry.channel } };
  }
}
async function choose(dialog: Dialog, choice: string, base: Snapshot): Promise<Candidate | undefined> {
  if (choice === catalog || choice === updates) return browse(dialog, base, choice === updates);
  if (choice === folder) {
    const path = await input(dialog, "Carpeta del paquete local", "Ruta absoluta");
    return path ? { pkg: inspect(path) } : undefined;
  }
  let archive: ReturnType<typeof unpack>;
  const entered = choice === installFrom || choice === replaceOrigin ?
    await input(dialog, "Instalar o actualizar un plugin", "Ruta a .ssplugin o latest.json, o enlace público de GitHub Releases") : undefined;
  if ((choice === installFrom || choice === replaceOrigin) && !entered) return;
  if (choice === file || entered && !entered.startsWith("https://")) {
    const path = entered ?? await input(dialog, "Archivo .ssplugin local", "Ruta absoluta");
    if (!path) return;
    archive = readLocalRelease(path);
  } else {
    check((choice === url || entered) && (dialog.sources.env ?? process.env).PI_OFFLINE === undefined, "Sin conexión: usa un archivo local.");
    const source = entered ?? await input(dialog, "GitHub Releases · archivo .ssplugin público", "https://github.com/…/releases/download/…");
    if (!source) return;
    check(releaseURL(source), "Usa el enlace público directo al archivo en GitHub Releases, sin credenciales ni parámetros.");
    const action = "Descargar y revisar";
    if (await dialog.select(`Descargar desde GitHub Releases\n${source}\nSin catálogo ni firma. Compara el SHA-256 antes de instalar.`, [cancel, action], true) !== action) return;
    const bytes = await transfer(dialog, source);
    if (!bytes) return;
    archive = unpack(bytes.bytes, bytes.origin);
  }
  return { pkg: archive.pkg, distribution: { target: archive.target, sha256: archive.sha256 } };
}

function changes(previous: Manifest, spec: Manifest) {
  const differences: string[] = [];
  if (previous.command !== spec.command) differences.push(`Comando: ${previous.command ?? "—"} → ${spec.command ?? "—"}`);
  if (previous.instructions !== spec.instructions) differences.push("Cambian las instrucciones del modelo.");
  for (const tool of previous.tools) if (!spec.tools.some(t => t.name === tool.name)) differences.push(`Se retira ${tool.name}`);
  for (const tool of spec.tools) {
    const old = previous.tools.find(t => t.name === tool.name);
    if (!old) differences.push(`Nueva: ${tool.name} (${tool.mode})`);
    else {
      const edits: string[] = [];
      if (old.mode !== tool.mode) edits.push(`${old.mode} → ${tool.mode}`);
      if (old.label !== tool.label) edits.push("etiqueta");
      if (old.description !== tool.description) edits.push("descripción");
      if (JSON.stringify(old.parameters) !== JSON.stringify(tool.parameters)) edits.push("parámetros");
      if (edits.length) differences.push(`Cambia ${tool.name}: ${edits.join(", ")}`);
    }
  }
  return differences.join("\n") || "Mismas declaraciones de herramientas, comando e instrucciones. El código puede cambiar.";
}

async function fromOrigin(dialog: Dialog, old: Installation): Promise<Candidate | undefined> {
  if (!old.distribution) return { pkg: inspect(old.source) };
  const release = releaseURL(old.source) ? await transfer(dialog, old.source, true) : undefined;
  if (releaseURL(old.source) && !release) return;
  const archive = release ? unpack(release.bytes, release.origin) : readLocalRelease(old.source);
  return { pkg: archive.pkg, distribution: { target: archive.target, sha256: archive.sha256 } };
}

export async function reviewDistribution(dialog: Dialog, choice: string, store: PluginStore, base: Snapshot, expected?: Installation) {
  const selected = choice === updateOrigin && expected ? await fromOrigin(dialog, expected) : await choose(dialog, choice, base);
  if (!selected) return;
  dialog.valid();
  const { pkg, distribution } = selected, { spec } = pkg;
  const old = base.items.find(item => item.id === spec.id);
  check(!expected || old === expected, "El paquete no corresponde al plugin seleccionado.");
  if (choice === updateOrigin && old?.version === spec.version && old.digest === pkg.digest) {
    dialog.ui.notify("Ya tienes esta versión.", "info");
    return;
  }
  if (old && choice !== updateOrigin && pkg.source.endsWith(".json") && !releaseURL(pkg.source) &&
      old.source !== pkg.source && old.version === spec.version && old.digest === pkg.digest && distribution) {
    const action = "Adoptar origen";
    if (await dialog.select(`Adoptar origen de ${old.id} ${old.version}\n${pkg.source}\nEl paquete es idéntico. No se reemplaza el código ni se cambian datos, ajustes o activación.`,
      [cancel, action], true) !== action) return;
    return { pkg, distribution, trust: "Tercero" as const, old, adopt: true };
  }
  const label = old ? "Actualizar" : "Instalar";
  const origin = provenance(pkg.source, distribution);
  const title = `${label} sin activar · ${spec.id} ${old ? `${old.version} → ` : ""}${spec.version}\n${description(listing(spec))}\n${origin}\nSHA-256 copia: ${pkg.digest}\n${unsigned}`;
  const info = [title, ...fields(spec)];
  if (old) {
    check(old.publisher === spec.publisher && newer(spec.version, old.version), "Ya instalado. Se requiere el mismo autor declarado y una versión posterior.");
    const previous = store.inspectCopy(old);
    const diff = changes(previous, spec);
    const consequences = "Se conserva la activación y sus ámbitos anteriores. La nueva versión tendrá acceso a los datos y ajustes existentes. StelaShell no migra los datos.";
    const review = `Revisar actualización de ${spec.id} · ${old.version} → ${spec.version}\nOrigen anterior: ${old.source}\nOrigen nuevo: ${pkg.source}\n${diff}\n${consequences}`;
    info.unshift(`Versión anterior · ${old.version}`, installed(old), ...fields(previous), review, `Versión nueva · ${spec.version}`);
    if (await consent(dialog.select, `${review}\n${access}\n${unsigned}`, ["Actualizar"], info) !== "Actualizar") return;
  } else if (await consent(dialog.select, title, ["Instalar como tercero"], info) !== "Instalar como tercero") return;
  return { ...selected, trust: "Tercero" as const, old, adopt: false };
}
