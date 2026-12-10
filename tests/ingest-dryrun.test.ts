import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// Records what ingest would write to Supabase and send to Gemini, using data/sample.
const upserts: Record<string, any[]> = {};
const embedded: string[] = [];
vi.mock("@/lib/db", () => {
  const q: any = {
    select: () => q, eq: () => q, range: async () => ({ data: [], error: null }),
    upsert: async (rows: any) => ({ data: null, error: null, rows }),
  };
  return {
    must: (r: any) => r.data,
    db: () => ({
      from: (t: string) => ({ ...q, upsert: async (rows: any) => ((upserts[t] ??= []).push(...[rows].flat()), { data: null, error: null }) }),
    }),
  };
});
vi.mock("@/lib/gemini", () => ({
  embed: async (texts: string[]) => (embedded.push(...texts), texts.map(() => [1, 0])),
  toPgVector: (v: number[]) => `[${v}]`,
}));

describe("ingest --embed-chunks 1 (dry run)", () => {
  it("stores every chunk but embeds only each case's first chunk and every statute", async () => {
    // Sample layout plus one long judgment that splits into many chunks.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aila-ingest-"));
    fs.cpSync("data/sample", dir, { recursive: true });
    const para = "The appellant was convicted under Section 302 of the Indian Penal Code and the High Court confirmed the sentence. ";
    fs.writeFileSync(path.join(dir, "Object_casedocs", "C4.txt"), Array.from({ length: 60 }, () => para.repeat(4)).join("\n\n"));
    process.env.AILA_DIR = dir;
    process.argv = ["node", "ingest", "--embed-chunks", "1", "--skip-upload"];
    vi.spyOn(console, "log").mockImplementation(() => {});
    const done = new Promise<void>((resolve) => {
      const log = console.log as any;
      log.mockImplementation((m: string) => m === "Ingest complete." && resolve());
    });
    await import("../scripts/ingest");
    await done;
    const chunks = upserts.chunks;
    const cases = chunks.filter((c) => c.kind === "case");
    const statutes = chunks.filter((c) => c.kind === "statute");
    expect(cases.some((c) => c.chunk_index > 0)).toBe(true); // sample has multi-chunk cases
    for (const c of cases) expect(c.embedding === null).toBe(c.chunk_index > 0);
    for (const s of statutes) expect(s.embedding).not.toBeNull();
    expect(embedded).toHaveLength(cases.filter((c) => c.chunk_index === 0).length + statutes.length);
  });
});
