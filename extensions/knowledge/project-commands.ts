import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { observeBrain } from "../panel-observations.ts";
import { canReadProjectStatus, reserveProjectAssociation } from "../project-association.ts";
import { stringify, uuid, type ObjectValue, type Value } from "../memory/protocol.ts";
import type { SourceScope } from "./client.ts";
import { choice, record, type projectClient } from "./project-client.ts";
import { draftProject } from "./project-draft.ts";
import { projectMenu, sourcesMenu, type ProjectChoice, type ProjectStatus, type Publication } from "./project-menu.ts";
import { showProjectSheet } from "./project-sheet.ts";
import type { SourcePreference } from "./sources.ts";
import { basename } from "node:path";

const LIMIT = 4 * 1024 * 1024;
const UNCHECKED = "No se pudo comprobar el vínculo de esta carpeta. No se hicieron cambios.";
const OPERATION_FAILED = "No se pudo completar la operación. Verifica el ámbito o la compatibilidad de Brain. No hubo reintento automático.";
const equal = (a: Value, b: Value) => stringify(a, LIMIT) === stringify(b, LIMIT);
function need(condition: unknown): asserts condition {
  if (!condition) throw new Error("Project scope or receipt unavailable");
}
function dialogs(ui: ExtensionContext["ui"], current: () => boolean, signal: AbortSignal, canApprove = current) {
  const good = () => !signal.aborted && current();
  return {
    select: (title: string, values: string[]) => good() ? ui.select(title, values, { signal }) : Promise.resolve(undefined),
    input: (title: string, value?: string) => good() ? ui.input(title, value, { signal }) : Promise.resolve(undefined),
    editor: (title: string, value?: string) => good() ? ui.editor(title, value) : Promise.resolve(undefined),
    confirm: (title: string, message: string) => good() && canApprove() ? ui.confirm(title, message, { signal }) : Promise.resolve(false),
    notify: ui.notify.bind(ui),
  };
}

export function visibleProjects(result: ObjectValue): ProjectChoice[] {
  if (result.status !== "listed" || !Array.isArray(result.projects)) throw new Error("Project catalog unavailable");
  return result.projects.map(choice);
}

type ProjectClient = ReturnType<typeof projectClient>;

/** undefined is an unchecked/failed binding; only Brain can confirm null. */
export async function sourcePrincipal(scope: SourceScope, brain: ProjectClient, signal: AbortSignal,
  current: () => boolean, canConsult = current): Promise<string | null | undefined> {
  if (!current()) return;
  const listed = await scope.call("list", {}, signal);
  if (!current()) return;
  if (listed.status === "listed" && uuid(listed.project_id)) return listed.project_id;
  if (listed.status !== "unbound" || !canConsult()) return;
  const checked = await brain.call("principal_title", {}, signal);
  if (current() && canConsult() && checked.status === "unbound") return null;
}

export interface MenuHooks {
  acquire(ctx: ExtensionCommandContext): { signal: AbortSignal; valid(): boolean; release(): void } | undefined;
  projects(cwd: string): ProjectClient;
  sourcesScope(ctx: ExtensionContext): SourceScope;
  preference(ctx: ExtensionContext, principal: string | null, vaultScope: string | undefined): Promise<SourcePreference>;
  changed(uncertain: boolean): void;
  writesPaused(): boolean;
}

export function registerProjectCommands(pi: ExtensionAPI, hooks: MenuHooks) {
  const owned = (name: string, description: string, run: (ctx: ExtensionCommandContext, client: ProjectClient, signal: AbortSignal, current: () => boolean) => Promise<void>, openFailure = OPERATION_FAILED) => {
    pi.registerCommand(name, { description, async handler(_args, ctx) {
      if (!ctx.hasUI || !ctx.isProjectTrusted()) {
        if (ctx.hasUI) ctx.ui.notify("Este menú requiere una sesión interactiva con la carpeta aprobada en Pi.", "warning");
        return;
      }
      const claim = hooks.acquire(ctx);
      if (!claim) { ctx.ui.notify("Espera a que termine el trabajo activo antes de abrir este menú.", "warning"); return; }
      const signal = AbortSignal.any([claim.signal, ...(ctx.signal ? [ctx.signal] : [])]);
      let failure = openFailure;
      try {
        const client = hooks.projects(ctx.cwd);
        const current = () => !signal.aborted && claim.valid() && ctx.isProjectTrusted() && ctx.isIdle() && !ctx.hasPendingMessages() && client.valid();
        need(current());
        failure = OPERATION_FAILED;
        await run(ctx, client, signal, current);
      } catch { if (!signal.aborted && claim.valid() && ctx.isProjectTrusted()) ctx.ui.notify(failure, "warning"); }
      finally { claim.release(); }
    } });
  };

  owned("ss-project", "Ver o editar la ficha del proyecto de Brain de esta carpeta, o cambiar el vínculo", async (ctx, brain, signal, current) => {
    const canRead = () => current() && canReadProjectStatus(ctx, brain.authority);
    const unchecked = () => {
      if (current()) observeBrain(pi, ctx, { kind: "project", value: undefined });
      if (!signal.aborted && ctx.isProjectTrusted()) ctx.ui.notify(UNCHECKED, "warning");
    };
    if (!canRead()) return unchecked();
    const reservation = hooks.writesPaused() ? undefined : reserveProjectAssociation(ctx, brain.authority);
    let outcome: "not_applied" | "bound" | "uncertain" = "not_applied";
    const canWrite = () => canRead() && reservation?.valid() === true && pi.getActiveTools().includes("ss_memory_save") && !hooks.writesPaused();
    try {
      const statusReply = await brain.call("status", {}, signal);
      if (!canRead() || !["unbound", "found"].includes(String(statusReply.status)) || !record(statusReply.expected) || !record(statusReply.expected.memory)) return unchecked();
      const expected = statusReply.expected, memory = expected.memory as ObjectValue;
      const principal = statusReply.status === "found" ? choice(statusReply.principal) : undefined;
      observeBrain(pi, ctx, { kind: "project", value: principal?.title ?? null });
      const status: ProjectStatus = { principal, memory: memory.status === "found" ? "found" : memory.status === "unbound" ? "unbound" : "unavailable" };
      const writable = canWrite();
      // Projects read takes a catalog ID, not a cwd binding. Only read the
      // exact principal we showed, and discard the body if the binding moves.
      const readSheet = async (selected: ProjectChoice, allowed: () => boolean) => {
        if (!allowed()) return;
        const r = await brain.call("read", { project_id: selected.id }, signal);
        if (allowed() && r.status === "found" && equal(r.project, statusReply.principal) &&
            typeof r.markdown === "string" && typeof r.body === "string") {
          return { project: r.project, markdown: r.markdown, body: r.body };
        }
      };
      const stillLinked = async () => {
        if (!canRead()) return false;
        const reply = await brain.call("status", {}, signal);
        return canRead() && reply.status === "found" && equal(reply.principal, statusReply.principal) && record(reply.expected) &&
          reply.expected.vault_directory === expected.vault_directory && reply.expected.marker === expected.marker && reply.expected.legacy_marker === expected.legacy_marker;
      };
      const write = async (operation: "bind" | "create_and_bind", args: ObjectValue, selected: ProjectChoice): Promise<Publication> => {
        if (!canWrite() || signal.aborted || outcome !== "not_applied") return { status: "not_applied" };
        try {
          // This bool comes only after the exact preview/selection was confirmed in the user UI.
          outcome = "uncertain";
          observeBrain(pi,ctx,{kind:"project",value:undefined});
          const r = await brain.call(operation, { ...args, expected, human_approved: true }, signal);
          if (r.status === "bound") {
            const actual = choice(r.project);
            if (actual.id !== selected.id) return { status: "save_unconfirmed" };
            if (!canWrite() || signal.aborted || actual.path !== selected.path || actual.title !== selected.title)
              return { status: "linked_scope_changed", project: actual };
            outcome = "bound";
            observeBrain(pi,ctx,{kind:"project",value:actual.title});
            return { status: "linked", project: actual };
          }
          if (r.status === "partial") return { status: "partial", project: choice(r.project),
            effects: { created: r.project_created === true, reserved: r.project_reserved === true, notesCreated: r.notes_created === true } };
          if (r.status === "save_unconfirmed") return { status: "save_unconfirmed" };
          outcome = "not_applied";
          return { status: "not_applied" };
        } catch { return { status: outcome === "uncertain" ? "save_unconfirmed" : "not_applied" }; }
      };
      await projectMenu(dialogs(ctx.ui, canRead, signal, canWrite), basename(ctx.cwd), {
        status: async () => status,
        list: async () => { need(canWrite()); return visibleProjects(await brain.call("list", {}, signal)); },
        view: async selected => {
          if (!await stillLinked()) return unchecked();
          const sheet = await readSheet(selected, canRead);
          if (!await stillLinked()) return unchecked();
          if (!sheet) return ctx.ui.notify("No se pudo leer la ficha del proyecto vinculado.", "warning");
          await showProjectSheet(ctx, selected.title, sheet.body, canRead, signal);
        },
        async draft(input) {
          if (!canWrite()) return;
          const r = await brain.call("draft_context", {}, signal);
          if (!canWrite()) return;
          // Refuse to generate from a changed baseline; the operator may start a new command.
          if (r.status === "found") need(equal(r.memory, memory));
          if (input.previousBody !== undefined) {
            const latest = await brain.call("status", {}, signal);
            need(canWrite() && !signal.aborted && latest.status === "found" && latest.allow_write &&
              equal(latest.principal, statusReply.principal) && equal(latest.expected, expected));
          }
          try { return await draftProject(ctx, input, r.status === "found" ? r : undefined, AbortSignal.any([signal, AbortSignal.timeout(60_000)])); }
          catch { return undefined; }
        },
        edit: writable && statusReply.allow_write === true ? async selected => {
          const r = await readSheet(selected, canWrite);
          need(r);
          const expected_markdown = r.markdown;
          // Editing the sheet does not associate or publish Memory. Only the
          // vault and marker portion of the status baseline enters this write.
          const { vault_directory, marker, legacy_marker } = expected;
          let used = false;
          return { body: r.body, async save(body) {
            if (used || !canWrite() || signal.aborted) return "not_applied";
            used = true;
            const uncertain = () => { hooks.changed(true); return "save_unconfirmed" as const; };
            try {
              const result = await brain.call("update_body", {
                expected_project: r.project, expected: { vault_directory, marker, legacy_marker },
                expected_markdown, body, human_approved: true,
              }, signal);
              switch (result.status) {
                case "updated":
                  if (canWrite() && !signal.aborted) return "updated";
                  hooks.changed(true); return "updated_scope_changed";
                case "unchanged": case "conflict": case "invalid": case "unsupported": return result.status;
                case "save_unconfirmed": return uncertain();
                default: return "not_applied";
              }
            } catch { return uncertain(); }
          } };
        } : undefined,
        preview: writable ? async (title, body) => {
          need(canWrite() && !signal.aborted);
          const r = await brain.call("preview_create", { title, body }, signal);
          need(canWrite() && !signal.aborted);
          if (r.status === "invalid") {
            ctx.ui.notify(r.reason === "INVALID_PROJECT_FILENAME"
              ? "El título no se puede usar como nombre de archivo. Elige un título válido y vuelve a abrir /ss-project."
              : "Brain rechazó la vista previa. Revisa el título y los encabezados de la ficha.", "warning");
            return;
          }
          need(r.status === "preview" && record(r.preview) && equal(r.expected, expected));
          const preview = r.preview;
          const selected = choice({ project_id: preview.project_id, path: preview.path, title: preview.title });
          return { path: selected.path, apply: () => write("create_and_bind", { preview }, selected) };
        } : undefined,
        bind: writable ? async selected => {
          if (!canWrite() || signal.aborted) return { status: "not_applied" };
          const active = visibleProjects(await brain.call("list", {}, signal));
          if (!active.some(p => p.id === selected.id && p.path === selected.path && p.title === selected.title)) return { status: "not_applied" };
          return write("bind", { project_id: selected.id,
            expected_project: { project_id: selected.id, title: selected.title, path: selected.path } }, selected);
        } : undefined,
      });
    } finally {
      reservation?.finish(outcome);
      if (outcome !== "not_applied") hooks.changed(outcome === "uncertain");
    }
  }, UNCHECKED);

  owned("ss-knowledge", "Activar, desactivar o restablecer fuentes de conocimiento de solo lectura", async (ctx, brain, signal, current) => {
    const activeTool = () => current() && pi.getActiveTools().includes("ss_knowledge_list");
    need(activeTool());
    const scope = hooks.sourcesScope(ctx);
    const canRead = () => activeTool() && scope.valid();
    const binding = await sourcePrincipal(scope, brain, signal, canRead);
    need(binding !== undefined && canRead());
    const catalog = visibleProjects(await brain.call("list", {}, signal));
    const principal = catalog.find(p => p.id === binding);
    need((binding === null || principal) && canRead());
    observeBrain(pi, ctx, { kind: "project", value: principal?.title ?? null });
    const preference = await hooks.preference(ctx, binding, brain.authority.vaultScope);
    const allowed = () => canRead() && preference.valid();
    await sourcesMenu(dialogs(ctx.ui, allowed, signal), {
      status: async () => ({ principal, memory: "unavailable" }),
      list: async () => catalog,
      selected: async () => preference.ids,
      async apply(ids) {
        need(allowed() && await sourcePrincipal(scope, brain, signal, allowed) === binding);
        const active = visibleProjects(await brain.call("list", {}, signal));
        need(allowed() && [binding, ...ids].every(id => id === null || active.some(p =>
          p.id === id && catalog.some(before => before.id === id && before.path === p.path && before.title === p.title))));
        preference.commit(ids);
        hooks.changed(false);
      },
    });
  });
}
