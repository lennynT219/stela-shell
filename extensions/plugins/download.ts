import { checkEnvironment, collect, isPublicAddress, openPinned, resolvePublic, type NetworkDependencies } from "../web/network.ts";
import { archiveLimit } from "./archive.ts";
import { catalogLimit, catalogURL, releaseURL } from "./catalog.ts";
import { check, PluginError } from "./package.ts";

export interface Sources extends NetworkDependencies { env?: NodeJS.ProcessEnv }

// GitHub Releases normally issues a short-lived signed URL. Allow exactly this
// one hop, never accept it as input or return, log or store it (including errors).
function asset(value?: string) {
  check(value && value.length <= 8192 && /^https:\/\/(?:release-assets|objects)\.githubusercontent\.com\/github-production-release-asset(?:-|\/)/u.test(value) &&
    !/[\s#\\]/u.test(value), "Redirección de GitHub Releases no admitida.");
  const url = new URL(value);
  check(/^\/github-production-release-asset(?:-|\/)/u.test(url.pathname));
  return url;
}

export async function fetchRelease(source: string, parent: AbortSignal, deps: Sources = {}, latest = false) {
  const catalog = catalogURL(source);
  check((!latest && catalog) || releaseURL(source), "Usa una URL pública de GitHub Releases sin credenciales ni parámetros.");
  const env = deps.env ?? process.env;
  const signal = AbortSignal.any([parent, AbortSignal.timeout(60_000)]);
  const online = () => {
    signal.throwIfAborted();
    check(env.PI_OFFLINE === undefined, "Sin conexión: usa un archivo local.");
    checkEnvironment(env);
  };
  try {
    const [, , , owner, repo, , , , filename] = source.split("/");
    let origin = source;
    let discovery = latest;
    let url = new URL(latest ? `https://github.com/${owner}/${repo}/releases/latest/download/${filename}` : source);
    for (;;) {
      online();
      const addresses = await (deps.resolve ?? resolvePublic)(url.hostname, signal);
      online();
      check(addresses.length > 0 && addresses.length <= 32 && addresses.every(isPublicAddress), "No se pudo verificar el destino público.");
      const hop = await (deps.open ?? openPinned)(url, addresses[0], signal, { accept: "*/*" });
      try {
        online();
        const response = hop.response;
        if (url.hostname === "github.com" && [301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
          if (discovery) {
            const location = response.headers.location;
            const resolved = location?.startsWith(`/${owner}/${repo}/`) ? `https://github.com${location}` : location;
            check(releaseURL(resolved) && resolved.startsWith(`https://github.com/${owner}/${repo}/releases/download/`) &&
              resolved.split("/").at(-1) === filename, "La última publicación no conserva el repositorio y el nombre del archivo.");
            origin = resolved;
            discovery = false;
            url = new URL(resolved);
          } else url = asset(response.headers.location);
          continue;
        }
        check(!discovery && response.statusCode === 200, "GitHub no entregó el recurso solicitado.");
        const bytes = await collect(response, signal, catalog ? catalogLimit : archiveLimit);
        online();
        return { bytes, origin };
      } finally { hop.close(); }
    }
  } catch (error) {
    if (error instanceof PluginError) throw error;
    throw new PluginError(signal.aborted ? "Descarga cancelada o fuera de plazo." : "No se pudo descargar el archivo de GitHub de forma segura y dentro del límite.");
  }
}

export async function download(source: string, parent: AbortSignal, deps: Sources = {}) {
  return (await fetchRelease(source, parent, deps)).bytes;
}
