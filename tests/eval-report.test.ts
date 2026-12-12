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

import { nextQuotaReset } from "../lib/gemini";
import { rankWith } from "../scripts/tune";

describe("quota reset and hybrid tuning", () => {
  it("next reset is the coming 08:00 UTC", () => {
    expect(new Date(nextQuotaReset(new Date("2026-12-12T07:59:00Z"))).toISOString()).toBe("2026-12-12T08:00:00.000Z");
    expect(new Date(nextQuotaReset(new Date("2026-12-12T08:00:00Z"))).toISOString()).toBe("2026-12-13T08:00:00.000Z");
  });
  it("a lower keyword weight lets the vector match win", () => {
    const rows = [
      { doc_id: "C1", kw_rank: 1, vec_rank: null },
      { doc_id: "C2", kw_rank: null, vec_rank: 1 },
    ];
    expect(rankWith(rows, 1, 60)).toEqual(["C1", "C2"]);
    expect(rankWith(rows, 0.3, 60)).toEqual(["C2", "C1"]);
  });
});
