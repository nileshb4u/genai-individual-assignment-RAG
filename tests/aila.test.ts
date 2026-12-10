import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { goldFor, loadAila, parseQrels, parseQueries, parseStatute, splitOf } from "@/lib/aila";

describe("AILA loader", () => {
  const data = loadAila("data/sample");

  it("loads cases, statutes, queries and positive labels", () => {
    expect(data.cases.map((c) => c.id)).toEqual(["C1", "C2", "C3"]);
    expect(data.statutes.map((s) => s.id)).toEqual(["S1", "S2"]);
    expect(data.queries.map((q) => q.id)).toEqual(["AILA_Q1", "AILA_Q2"]);
    // relevance 0 rows are dropped
    expect(goldFor(data.qrels, "AILA_Q1", "C")).toEqual(["C1"]);
    expect(goldFor(data.qrels, "AILA_Q1", "S")).toEqual(["S1"]);
  });

  it("loads full-size qrels files (150k lines) without overflowing the stack", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aila-big-"));
    const lines: string[] = [];
    for (let q = 1; q <= 50; q++) for (let c = 1; c <= 3000; c++) lines.push(`AILA_Q${q} Q0 C${c} ${c === q ? 1 : 0}`);
    fs.writeFileSync(path.join(dir, "relevance_judgments_priorcases.txt"), lines.join("\n"));
    const big = loadAila(dir);
    expect(big.qrels).toHaveLength(50);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("parses statute title and description", () => {
    const s = parseStatute("S9", "Title: Theft\nDesc: Whoever intends to take...", "x");
    expect(s.title).toBe("Theft");
    expect(s.text).toContain("Whoever intends");
  });

  it("parses query and qrel lines", () => {
    expect(parseQueries("AILA_Q5||facts || more\n\n")).toEqual([{ id: "AILA_Q5", text: "facts || more" }]);
    expect(parseQrels("AILA_Q5 Q0 C7 1\nbad line")).toEqual([{ queryId: "AILA_Q5", docId: "C7", relevance: 1 }]);
  });

  it("splits deterministically and roughly by fraction", () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `AILA_Q${i}`);
    const train = ids.filter((id) => splitOf(id, 0.7) === "train").length;
    expect(train).toBeGreaterThan(640);
    expect(train).toBeLessThan(760);
    expect(splitOf("AILA_Q1", 0.7)).toBe(splitOf("AILA_Q1", 0.7));
  });
});
