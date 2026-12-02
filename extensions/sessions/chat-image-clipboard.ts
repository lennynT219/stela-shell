import { spawn } from "node:child_process";
import { win32 } from "node:path";

export interface ChatImage { data: string; mimeType: string }
export type ImageCopy = "copied" | "unavailable" | "failed";
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

// Clipboard transfers are initiated only by a person in the TUI. The script is fixed;
// image bytes pass by stdin, never as a command, file path, argument or history entry.
const psScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$stream = [IO.MemoryStream]::new($bytes, $false)
try {
  $image = [Drawing.Image]::FromStream($stream, $false, $true)
  try {
    $bitmap = [Drawing.Bitmap]::new($image)
    try {
      $stream.Position = 0
      $formats = [Windows.Forms.DataObject]::new()
      $formats.SetData('PNG', $false, $stream)
      $formats.SetImage($bitmap)
      [Windows.Forms.Clipboard]::SetDataObject($formats, $true, 1, 0)
    } finally { $bitmap.Dispose() }
  } finally { $image.Dispose() }
} finally { $stream.Dispose() }
`;
const psEncoded = Buffer.from(psScript, "utf16le").toString("base64");
const pngHeader = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

interface Writer { bin: string; args: string[]; encoding: "binary" | "base64" }
export function imageWriter(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, mime: string): Writer | undefined {
  // OSC 52 is Pi's text route, not an acknowledgement from a client image clipboard.
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY || env.MOSH_CONNECTION || env.PI_CLIPBOARD_OSC52 === "1") return;
  if (platform === "win32" && mime === "image/png" && env.SystemRoot && win32.isAbsolute(env.SystemRoot)) {
    return {bin: win32.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", psEncoded], encoding: "base64"};
  }
  if (platform !== "linux" || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime)) return;
  if (env.WAYLAND_DISPLAY) return {bin: "wl-copy", args: ["--type", mime], encoding: "binary"};
  if (env.DISPLAY) return {bin: "xclip", args: ["-selection", "clipboard", "-t", mime, "-i"], encoding: "binary"};
}

function copyBytes(writer: Writer, bytes: Buffer, signal: AbortSignal): Promise<ImageCopy> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve("failed");
    const {bin, args, encoding} = writer;
    const child = spawn(bin, args, {stdio: ["pipe", "ignore", "ignore"], shell: false, windowsHide: true});
    let settled = false;
    const done = (status: ImageCopy) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); signal.removeEventListener("abort", abort); resolve(status);
    };
    const abort = () => { child.kill(); done("failed"); };
    const timeout = setTimeout(abort, 7000);
    timeout.unref();
    signal.addEventListener("abort", abort, {once: true});
    child.once("error", (error: NodeJS.ErrnoException) => done(error.code === "ENOENT" ? "unavailable" : "failed"));
    child.once("exit", code => done(code === 0 ? "copied" : "failed"));
    child.stdin.on("error", () => { /* keep exit/spawn status authoritative */ });
    child.stdin.end(encoding === "base64" ? bytes.toString("base64") : bytes);
  });
}

export async function copyChatImage(image: ChatImage, signal: AbortSignal): Promise<ImageCopy> {
  const writer = imageWriter(process.platform, process.env, image.mimeType);
  if (!writer) return "unavailable";
  if (!image.data || image.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) return "failed";
  const bytes = Buffer.from(image.data, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== image.data) return "failed";
  if (image.mimeType === "image/png") {
    if (bytes.length < 33 || !bytes.subarray(0, pngHeader.length).equals(pngHeader)) return "failed";
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    if (!width || !height || width > 8192 || height > 8192 || width * height > 12_000_000) return "failed";
  }
  try { return await copyBytes(writer, bytes, signal); } catch { return "failed"; }
}
