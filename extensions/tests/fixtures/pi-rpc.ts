import assert from "node:assert/strict";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

type Predicate = (event: any) => boolean;
type Wait = { start: number; predicate: Predicate; accept(event: any): void; reject(error: Error): void; timer: NodeJS.Timeout };

/** Transport for an already isolated fixture process. Callers own its cwd, flags, environment and scenarios. */
export function fixtureRpc(child: ChildProcessWithoutNullStreams, options: { maxBytes: number; idPrefix: string; diagnosticEvents: number }) {
  const events: any[] = [], waits = new Set<Wait>();
  const decoder = new StringDecoder("utf8");
  let bytes = 0, counter = 0, buffer = "", stderr = "", broken: Error | undefined, ended: Error | undefined;
  const rejectWaits = (error: Error) => {
    for (const wait of waits) { clearTimeout(wait.timer); wait.reject(error); }
    waits.clear();
  };
  const fail = (error: Error) => { broken ??= error; rejectWaits(broken); };
  child.stdout.on("data", (chunk: Buffer) => {
    if (broken) return;
    bytes += chunk.length;
    if (bytes > options.maxBytes) { fail(new Error("Fixture output bound exceeded")); child.kill("SIGKILL"); return; }
    buffer += decoder.write(chunk);
    for (;;) {
      const split = buffer.indexOf("\n");
      if (split < 0) break;
      const line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
      if (!line.trim()) continue;
      let event: any;
      try { event = JSON.parse(line); }
      catch { fail(new Error("Malformed RPC fixture output")); child.kill("SIGKILL"); return; }
      const index = events.push(event) - 1;
      for (const wait of waits) if (index >= wait.start) {
        try {
          if (!wait.predicate(event)) continue;
          wait.accept(event);
        } catch (error) { wait.reject(error as Error); }
        clearTimeout(wait.timer); waits.delete(wait);
      }
    }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-8_192); });
  child.once("error", fail); child.stdin.on("error", fail);
  const closed = new Promise<number | null>(resolve => child.once("close", (code, signal) => {
    ended = new Error(`Fixture exit ${code ?? signal}: ${stderr}`);
    rejectWaits(broken ?? ended); resolve(code);
  }));
  const waitFor = (predicate: Predicate, start = 0) => {
    const pending = new Promise<any>((accept, reject) => {
      if (broken) { reject(broken); return; }
      const index = events.findIndex((event, i) => i >= start && predicate(event));
      if (index >= 0) { accept(events[index]); return; }
      if (ended) { reject(ended); return; }
      const timer = setTimeout(() => {
        waits.delete(wait);
        const tail = JSON.stringify(events.slice(-options.diagnosticEvents)).slice(-8_192);
        reject(new Error(`Fixture deadline: ${stderr}\n${tail}`));
      }, 20_000);
      const wait = { start, predicate, accept, reject, timer };
      waits.add(wait);
    });
    // Arrange for events to arrive before the caller awaits this particular waiter.
    void pending.catch(() => {});
    return pending;
  };
  const send = (value: object) => { if (!broken && !ended) child.stdin.write(JSON.stringify(value) + "\n"); };
  return {
    events, waitFor, send,
    async request(type: string, extra = {}) {
      const id = `${options.idPrefix}${++counter}`;
      const pending = waitFor(event => event.type === "response" && event.id === id);
      send({ ...extra, id, type });
      const response = await pending;
      assert.equal(response.success, true, JSON.stringify(response));
      return response.data;
    },
    async close() {
      if (!ended) child.stdin.end();
      const timer = setTimeout(() => {
        fail(new Error("Fixture cleanup deadline exceeded"));
        child.kill("SIGKILL");
        child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      }, 5_000);
      let code: number | null;
      try { code = await closed; } finally { clearTimeout(timer); }
      if (broken) throw broken;
      assert.equal(code, 0, stderr);
      assert.doesNotMatch(stderr, /Failed to load extension|Extension error|Unhandled/);
    },
  };
}
