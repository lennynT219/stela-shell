// Synthetic, uncompressed Latin-1 text using a standard PDF font. No external files or writer dependency.
export function samplePdf(lines: string[], protectedHeader = false) {
  const pages = lines.map((_, i) => `${4 + 2 * i} 0 R`).join(" ");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages}] /Count ${lines.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  for (const line of lines) {
    const rows = line.split("\n").map(row => `<${Buffer.from(row, "latin1").toString("hex")}> Tj`);
    const stream = `BT /F1 8 Tf 32 760 Td 10 TL ${rows.join(" T* ")} ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  const encryption = protectedHeader ? `/Encrypt ${objects.length + 1} 0 R /ID [<01020304> <01020304>]` : "";
  if (protectedHeader) objects.push(`<< /Filter /Standard /V 1 /R 2 /O <${"00".repeat(32)}> /U <${"00".repeat(32)}> /P -4 >>`);
  let doc = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const obj of objects) {
    const i = offsets.length;
    offsets.push(`${String(doc.length).padStart(10, "0")} 00000 n `);
    doc += `${i} 0 obj\n${obj}\nendobj\n`;
  }
  return Buffer.from(`${doc}xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R ${encryption} >>\nstartxref\n${doc.length}\n%%EOF\n`);
}
