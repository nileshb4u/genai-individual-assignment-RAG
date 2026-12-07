import { describe, expect, it } from "vitest";
import { averagePrecision, meanScores, ndcgAt, recallAt, reciprocalRank, rrf, scoreRanking } from "@/lib/metrics";

const gold = new Set(["a", "c"]);

describe("metrics", () => {
  it("computes recall, MRR, AP and nDCG", () => {
    const ranked = ["b", "a", "d", "c"];
    expect(recallAt(ranked, gold, 2)).toBe(0.5);
    expect(recallAt(ranked, gold, 4)).toBe(1);
    expect(reciprocalRank(ranked, gold)).toBe(0.5);
    expect(averagePrecision(ranked, gold)).toBeCloseTo((1 / 2 + 2 / 4) / 2);
    expect(ndcgAt(["a", "c"], gold, 10)).toBeCloseTo(1);
    expect(ndcgAt(ranked, gold, 10)).toBeLessThan(1);
  });

  it("handles no hits", () => {
    const s = scoreRanking(["x", "y"], ["a"]);
    expect(s.MRR).toBe(0);
    expect(s["R@10"]).toBe(0);
  });

  it("averages score rows", () => {
    const m = meanScores([scoreRanking(["a"], ["a"]), scoreRanking(["x"], ["a"])]);
    expect(m.MRR).toBe(0.5);
  });

  it("fuses rankings with RRF", () => {
    expect(rrf([["a", "b", "c"], ["b", "a", "d"]]).slice(0, 2).sort()).toEqual(["a", "b"]);
    expect(rrf([["a"], ["b"], ["b"]])[0]).toBe("b");
  });
});
