/**
 * Paragraph-aware chunker. Keeps paragraphs whole where possible, splits over-long
 * ones on sentence boundaries, and carries a small overlap into the next chunk so a
 * holding that spans two paragraphs is not cut in half.
 */
export function chunkText(text: string, maxChars = 1800, overlap = 200): string[] {
  const paras = text
    .split(/\n\s*\n|\n(?=\s*\d+\.\s)|\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const pieces: string[] = [];
  for (const p of paras) {
    if (p.length <= maxChars) pieces.push(p);
    else pieces.push(...splitLong(p, maxChars));
  }

  const chunks: string[] = [];
  let cur = "";
  for (const piece of pieces) {
    if (cur && cur.length + piece.length + 1 > maxChars) {
      chunks.push(cur);
      const tail = cur.slice(-overlap);
      const cut = tail.indexOf(" ");
      cur = (cut >= 0 ? tail.slice(cut + 1) : tail) + " " + piece;
      if (cur.length > maxChars) cur = piece;
    } else {
      cur = cur ? `${cur} ${piece}` : piece;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function splitLong(p: string, maxChars: number): string[] {
  const sentences = p.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [p];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (s.length > maxChars) {
      if (cur) out.push(cur.trim()), (cur = "");
      for (let i = 0; i < s.length; i += maxChars) out.push(s.slice(i, i + maxChars).trim());
    } else if (cur.length + s.length > maxChars) {
      out.push(cur.trim());
      cur = s;
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Statute section mentions like "Section 302 of the Indian Penal Code" or "s. 34 IPC". */
export function extractProvisions(text: string): string[] {
  const acts: [RegExp, string][] = [
    [/Indian Penal Code|I\.?P\.?C\.?/i, "IPC"],
    [/Code of Criminal Procedure|Cr\.?\s?P\.?C\.?/i, "CrPC"],
    [/Code of Civil Procedure|C\.?P\.?C\.?/i, "CPC"],
    [/Evidence Act/i, "Evidence Act"],
    [/Constitution/i, "Constitution"],
  ];
  const found = new Set<string>();
  const re = /\b(?:Sections?|Secs?\.|Ss?\.|Articles?|Arts?\.)\s*(\d+[A-Z]?)((?:\s*(?:,|and|\/)\s*\d+[A-Z]?)*)\s*(?:\(\d+\))?\s*(?:of\s+(?:the\s+)?)?([A-Z][A-Za-z.\s]{0,40})?/g;
  for (const m of text.matchAll(re)) {
    const nums = [m[1], ...(m[2]?.match(/\d+[A-Z]?/g) ?? [])];
    const tail = m[3] ?? "";
    const isArticle = /^Art/i.test(m[0]);
    const act = isArticle ? "Constitution" : acts.find(([r]) => r.test(tail))?.[1];
    if (!act) continue;
    for (const n of nums) found.add(`${isArticle ? "Article" : "Section"} ${n} ${act}`);
  }
  return [...found];
}
