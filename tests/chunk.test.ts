import { describe, expect, it } from "vitest";
import { chunkText, extractProvisions } from "@/lib/chunk";

describe("chunkText", () => {
  it("keeps short text as one chunk", () => {
    expect(chunkText("Para one.\n\nPara two.")).toEqual(["Para one. Para two."]);
  });

  it("respects the size limit and overlaps neighbouring chunks", () => {
    const paras = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ` + "word ".repeat(40));
    const chunks = chunkText(paras.join("\n\n"), 800, 150);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(800);
    // the start of each chunk repeats words from the end of the previous one
    const tailWords = chunks[0].slice(-100).split(" ").slice(-3).join(" ");
    expect(chunks[1]).toContain(tailWords);
  });

  it("splits a single huge paragraph", () => {
    const chunks = chunkText("This is a sentence. ".repeat(500), 1000, 100);
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);
  });
});

describe("extractProvisions", () => {
  it("finds IPC, Evidence Act and Constitution references", () => {
    const p = extractProvisions(
      "convicted under Section 304B of the Indian Penal Code; presumption under Section 113B of the Evidence Act; Sections 302 and 34 IPC; Article 21 of the Constitution",
    );
    expect(p).toEqual(expect.arrayContaining(["Section 304B IPC", "Section 113B Evidence Act", "Section 302 IPC", "Section 34 IPC", "Article 21 Constitution"]));
  });

  it("ignores sections without a known act", () => {
    expect(extractProvisions("see section 5 of the agreement")).toEqual([]);
  });
});
