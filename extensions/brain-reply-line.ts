/** Decode one UTF-8 response line without normalizing it. Protocol owners validate JSON and receipts. */
export function brainReplyLine(bytes: Uint8Array): string | undefined {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return text.endsWith("\n") && text.indexOf("\n") === text.length - 1 ? text : undefined;
}
