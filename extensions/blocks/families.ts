/** Presentation vocabulary only. No tool registration, routing, permission or outcome is inferred from a color. */
export const FAMILIES = {
  // Icon and the hue of this family's blue or purple ink.
  memory: ["🧠", 300], knowledge: ["📚", 279], web: ["🌐", 231], sessions: ["💬", 245.7],
  tasks: ["🧩", 291], images: ["🖼️", 328], files: ["📄", 254], terminal: [">_", 316.5],
  code: ["</>", 261], other: ["", 237],
} as const;
export type Family = keyof typeof FAMILIES;
export const TOOLS = {
  read: ["files", "Leer"], edit: ["files", "Editar"], write: ["files", "Escribir"], bash: ["terminal", "Ejecutar"],
  codemode: ["code", "Codemode"], ss_memory_read: ["memory", "Leer"], ss_memory_save: ["memory", "Guardar"],
  ss_knowledge_sources: ["knowledge", "Fuentes"], ss_knowledge_list: ["knowledge", "Listar"],
  ss_knowledge_read: ["knowledge", "Leer"], ss_knowledge_create: ["knowledge", "Crear"], ss_knowledge_update: ["knowledge", "Actualizar"],
  ss_knowledge_rename: ["knowledge", "Renombrar"],
  ss_web_search: ["web", "Buscar"], ss_web_read: ["web", "Leer"],
  ss_sessions_list: ["sessions", "Listar"], ss_sessions_send: ["sessions", "Enviar"],
  ss_tasks_delegate: ["tasks", "Delegar"], ss_tasks_cancel: ["tasks", "Cancelar"],
  ss_images_generate: ["images", "Generar"], ss_images_generate_with_references: ["images", "Generar con refs."],
  ss_images_edit: ["images", "Editar"], ss_images_save: ["images", "Guardar"],
} as const satisfies Record<string, readonly [Family, string]>;
export type Tool = keyof typeof TOOLS;
export const known = (s: unknown): s is Tool => typeof s === "string" && Object.hasOwn(TOOLS, s);
export const foldable = (s: string) => s === "read" || s === "ss_web_read" || s === "ss_web_search";
export type Level = "ok" | "pending" | "warn" | "error";
export interface Line { family: Family; verb: string; subject: string; level: Level; notice: string; tool?: Tool; groupCount?: number }

// Presentation only. A pending call, denial, ambiguous receipt or partial result keeps the action verb.
export const COMPLETED_TITLES = { edit: "Archivo editado", write: "Archivo escrito", ss_memory_save: "Memoria guardada" } as const;
export function cardWords(row: Line): Line {
  const ok = row.level === "ok";
  if (ok && row.tool === "edit" && row.notice === "Editado") return { ...row, verb: COMPLETED_TITLES.edit, notice: "" };
  if (row.tool === "write") return ok && row.notice === "Escrito"
    ? { ...row, verb: COMPLETED_TITLES.write, notice: "" } : { ...row, verb: "Escribir archivo" };
  if (row.tool === "ss_memory_save") return ok && row.notice === "Guardada · verificada"
    ? { ...row, verb: COMPLETED_TITLES.ss_memory_save, subject: ["Relectura confirmada",row.subject].filter(Boolean).join(" · "), notice: "" }
    : { ...row, verb: "Guardar memoria" };
  return row;
}

/** User-provided names, paths and terminal output are text, never terminal sequences or line breaks. */
export function short(v: unknown, max = 160): string {
  if (typeof v !== "string") return "";
  const s = v.slice(0, max * 4).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/gu, " ").trim();
  return (s.length > max || v.length > max * 4) ? s.slice(0, max - 1).trimEnd() + "…" : s;
}
export const field = (v: unknown): Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : {};
