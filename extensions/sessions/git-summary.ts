import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
export interface GitSummary { root: string; branch: string; ahead?: string; behind?: string; tracked?: number; untracked?: number }
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** With -z a rename has a second, opaque path field. Never split paths on whitespace,
 * decode them for display, or add the index and working-tree columns together. */
export function panelStatus(root: string, bytes: Buffer, complete: boolean): GitSummary | undefined {
  const records = bytes.toString("latin1").split("\0"); // reversible even for non-UTF-8 pathnames
  if (records.pop() !== "") return;
  let head: string | undefined, revision: string | undefined, ahead: string | undefined, behind: string | undefined;
  const tracked = new Set<string>(), untracked = new Set<string>();
  for (let i=0;i<records.length;i++) {
    const r = records[i];
    if (r.startsWith("# branch.head ")) head = Buffer.from(r.slice(14),"latin1").toString("utf8");
    else if (r.startsWith("# branch.oid ")) revision = r.slice(13);
    else if (r.startsWith("# branch.ab ")) { const m = /^# branch\.ab \+(\d+) -(\d+)$/.exec(r); ahead=m?.[1]; behind=m?.[2]; }
    else if (r.startsWith("# ") || r.startsWith("! ")) continue;
    else if (r.startsWith("? ") && r.length>2) untracked.add(r.slice(2));
    else {
      const fields = r.startsWith("1 ") ? 8 : r.startsWith("2 ") ? 9 : r.startsWith("u ") ? 10 : 0;
      if (!fields) return;
      let p = -1;
      for (let n=0;n<fields;n++) { p=r.indexOf(" ",p+1); if (p<0) return; }
      if (p+1>=r.length) return;
      tracked.add(r.slice(p+1));
      if (fields===9 && !records[++i]) return;
    }
  }
  if (!head || !revision || (!oid.test(revision) && revision!=="(initial)")) return;
  for (const path of tracked) untracked.delete(path);
  return {root, branch:head==="(detached)" ? `HEAD@${revision.slice(0,7)}` : head, ahead, behind,
    ...(complete ? {tracked:tracked.size,untracked:untracked.size} : {})};
}

/** Local worktree and tracking refs. No fetch, index refresh, external clean filter or scan from render(). */
export async function readGitSummary(cwd: string, signal: AbortSignal): Promise<GitSummary | undefined> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL:"C", GIT_ALLOW_PROTOCOL:"", GIT_NO_LAZY_FETCH:"1", GIT_TERMINAL_PROMPT:"0" };
  for (const key of ["GIT_DIR","GIT_COMMON_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES","GIT_NAMESPACE"]) delete env[key];
  const git = async (...args: string[]) => {
    const cmd=exec("git",["--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false",...args],
      {cwd,signal,env,windowsHide:true,timeout:2500,maxBuffer:2*1024*1024,encoding:"buffer"});
    cmd.child.stdin?.on("error",()=>{}); cmd.child.stdin?.end();
    return (await cmd).stdout;
  };
  try {
    const root=(await git("rev-parse","--show-toplevel")).toString("utf8").replace(/\r?\n$/,"");
    if (!root) return;
    const status=["status","--porcelain=v2","-z","--branch","--ahead-behind","--renames","--ignore-submodules=dirty"];
    try {
      let drivers="";
      try { drivers=(await git("config","--null","--name-only","--get-regexp","^filter\\..*\\.(clean|process)$")).toString(); }
      catch (e) { if ((e as {code?:number}).code!==1) throw e; }
      const config:string[]=[];
      for (const d of new Set(drivers.split("\0").filter(Boolean).map(k=>k.slice(0,k.lastIndexOf("."))))) {
        if (!/^filter\.[\w.-]+$/.test(d)) throw new Error("Unsupported filter name");
        config.push("-c",`${d}.clean=`,"-c",`${d}.process=`,"-c",`${d}.required=false`);
      }
      const bytes=await git(...config,...status,"--untracked-files=all","--");
      return signal.aborted ? undefined : panelStatus(root,bytes,true);
    } catch {
      // Oversized/failed scan: keep the local branch if possible, never replace unknown counts with zeros.
      if (signal.aborted) return;
      const bytes=await git(...status,"-uno","--",":(top,exclude,glob)**");
      return signal.aborted ? undefined : panelStatus(root,bytes,false);
    }
  } catch { return undefined; }
}

export function watchGit(cwd: string, publish: (row?: GitSummary) => void) {
  const controller = new AbortController(); let timer: NodeJS.Timeout | undefined;
  const update = async () => {
    const row = await readGitSummary(cwd,controller.signal);
    if (controller.signal.aborted) return;
    publish(row); timer = setTimeout(update,5000); timer.unref();
  };
  void update();
  return () => { controller.abort(); clearTimeout(timer); };
}
