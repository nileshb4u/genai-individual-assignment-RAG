import { describe, expect, it } from "vitest";
import { buildReport, type Saved } from "../scripts/eval";

const gold = (q: string, p: "C" | "S") => (p === "C" ? { Q1: ["C1"], Q2: ["C2"] }[q] ?? [] : []);

describe("eval report", () => {
  it("scores every system on the same (paired) queries only", () => {
    const saved: Saved = {
      version: 1,
      analyses: {},
      answers: {},
      results: {
        // Q1 finished on both systems, Q2 only on system A (quota ran out).
        Q1: { A: { cases: ["C9", "C1"], statutes: [] }, B: { cases: ["C1"], statutes: [] } },
        Q2: { A: { cases: ["C2"], statutes: [] } },
      },
    };
    const md = buildReport(saved, ["Q1", "Q2"], ["A", "B"], gold, "# t");
    expect(md).toContain("Coverage: 1 of 2 test queries");
    // System A is scored on Q1 only (MRR 0.5), not on Q2 as well (which would give 0.75).
    expect(md).toMatch(/\| A \| 1 \| [^\n]*\| 0\.500 \|/);
    expect(md).toMatch(/\| B \| 1 \| /);
  });
});
