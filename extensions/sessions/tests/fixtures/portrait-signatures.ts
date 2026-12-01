import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Tool } from "../../../blocks/families.ts";
import { SLEEP, SPIN, THINK, WAKE } from "../../mascot-sequence-art.ts";
import { framePNGs, type Frame } from "../../mascot-sequences.ts";

// A signature identifies one complete frame, not an arbitrary combination of valid strips.
export function portraitSignatures(banded: boolean, tools: readonly Tool[] = []) {
  const signature = (frame: Frame) => framePNGs(frame, banded)
    .map(png => createHash("sha256").update(png, "base64").digest("hex")).join(":");
  const phases = (steps: readonly (readonly [number, number])[]) => [...new Set(steps.map(([, frame]) => signature(frame)))];
  return {
    calm: [signature("calm")], sleep: phases(SLEEP), wake: phases(WAKE), think: phases(THINK),
    tools: Object.fromEntries(tools.map(name => [name, [name, ...SPIN[name]].map(signature)])),
  };
}

export async function runPortraitFixture(file: URL, args: string[], signatures: object, timeout: number) {
  // The full atlas of rotated signatures can exceed the maximum size of an environment value.
  const run = promisify(execFile)("python3", ["-B", fileURLToPath(file), ...args], { timeout });
  const [done, sent] = await Promise.allSettled([
    run,
    pipeline(Readable.from([JSON.stringify(signatures)]), run.child.stdin!),
  ]);
  if (done.status === "rejected") throw done.reason;
  if (sent.status === "rejected") throw sent.reason;
  return done.value.stdout;
}
