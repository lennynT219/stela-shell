// Real Pi selectors, synthetic GitHub. Pi itself stays offline. This fixture replaces
// Sessions for this scenario so that only the plugin manager sees the fake transport.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { pack } from "../../../plugins/archive.ts";
import { listing } from "../../../plugins/catalog.ts";
import { registerPlugins } from "../../../plugins/index.ts";
import { descriptor, readPackage } from "../../../plugins/package.ts";

export default function fixture(pi: ExtensionAPI) {
  const catalog = "https://raw.githubusercontent.com/fixture/synthetic/main/catalog.json";
  const asset = "https://github.com/fixture/synthetic/releases/download/v1.2.0/example.ssplugin";
  const tools = Array.from({ length: 9 }, (_, i) => ({ name: `ss_example_action_${i}`, mode: i ? "review" : "query",
    label: `Acción ${i}`, description: `Synthetic operation ${i}.`, parameters: { type: "object", properties: {}, additionalProperties: false } }));
  const manifest = { api: 1, id: "example", publisher: "Fixture Lab", version: "1.2.0", entry: "main.mjs", tools };
  const pkg = readPackage(asset, name => Buffer.from(name === descriptor ? JSON.stringify(manifest) : "throw Error('not an activation');"));
  const bytes = pack(pkg);
  const entry = { ...listing(pkg.spec), sha256: createHash("sha256").update(bytes).digest("hex"), channel: "community", url: asset };
  const log = (line: string) => appendFileSync(join(process.cwd(), "transfers"), line + "\n");
  let first = true;
  registerPlugins(pi, process.env.PI_CODING_AGENT_DIR!, {
    env: { SS_PLUGINS_CATALOG: catalog }, resolve: async () => ["1.1.1.1"],
    open: async (url, _address, signal) => {
      if (url.href !== catalog && url.href !== asset) throw Error("Unexpected fixture URL");
      const index = url.href === catalog, hold = !index && first;
      if (hold) first = false;
      log(index ? "catalog" : "package");
      const stream = hold ? new Readable({ read() {} }) : Readable.from([index ? Buffer.from(JSON.stringify({ catalog: 1, entries: [entry] })) : bytes]);
      const response = Object.assign(stream, { statusCode: 200, headers: {} }) as IncomingMessage;
      return { response, close() { if (hold && signal.aborted) log("cancelled"); response.destroy(); } };
    },
  }, wrapTextWithAnsi);
}
