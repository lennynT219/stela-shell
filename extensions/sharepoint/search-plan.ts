import { PilotError } from "./client.ts";

export const SEARCH_MODES = ["filename", "content", "phrase"] as const;
export const SEARCH_TYPES = ["pdf", "docx", "txt"] as const;
export type SearchPlan = { mode: typeof SEARCH_MODES[number]; terms: string[]; types: readonly typeof SEARCH_TYPES[number][] };
const invalid = () => new PilotError("Usa términos de búsqueda simples, un modo admitido y tipos PDF, DOCX o TXT. No se admite sintaxis de consulta libre.");

/** Explicit mode changes only the scoped index query; legacy free-text search remains compatible. */
export function searchPlan(query: string, mode: unknown, types: unknown): SearchPlan {
  const selected = SEARCH_MODES.find(value => value === mode);
  if (!selected || !/^[\p{L}\p{M}\p{N} ._-]+$/u.test(query)) throw invalid();
  const phrase = query.normalize("NFC").trim().replace(/ +/g, " ");
  const terms = selected === "phrase" ? [phrase] : phrase.split(" ");
  if (terms.length > 8 || terms.some(term => term.length > 80 || !/[\p{L}\p{N}]/u.test(term))) throw invalid();
  if (types === undefined) return { mode: selected, terms, types: SEARCH_TYPES };
  if (!Array.isArray(types) || types.length < 1 || types.length > SEARCH_TYPES.length || new Set(types).size !== types.length ||
      types.some(value => !SEARCH_TYPES.includes(value))) throw invalid();
  return { mode: selected, terms, types };
}

export function scopedQuery(plan: SearchPlan, site: URL) {
  const prefix = plan.mode === "filename" ? "FileName:" : "";
  const literals = plan.terms.map(term => `${prefix}"${term}"`).join(" AND ");
  return `(${literals}) AND IsDocument:true AND (${plan.types.map(type => `FileType:${type}`).join(" OR ")}) AND Path:"${site.href.replace(/\/+$/u, "")}"`;
}

export function matchesType(plan: SearchPlan, name: string) {
  return plan.types.some(type => name.toLowerCase().endsWith(`.${type}`));
}
