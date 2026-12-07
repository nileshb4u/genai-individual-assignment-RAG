import { describe, expect, it } from "vitest";
import { verifyAnswer, type ContextItem } from "@/lib/agent";
import type { Answer } from "@/lib/prompts";

const ctx: ContextItem[] = [
  { hit: { chunkId: 10, docId: "C1", kind: "case", content: "x", score: 1, sources: [] }, how: [] },
  { hit: { chunkId: 20, docId: "S1", kind: "statute", content: "y", score: 1, sources: [] }, how: [] },
];

const answer: Answer = {
  summary: "s",
  search_phrases: [{ phrase: "dowry death soon before", why: "w", source_ids: ["C1", "SES-FAKE"] }],
  similar_cases: [
    { case_id: "C1", why_relevant: "r", chunk_ids: [10, 99] },
    { case_id: "C999", why_relevant: "invented", chunk_ids: [10] },
  ],
  statutes: [{ statute_id: "S1", why_relevant: "r" }, { statute_id: "S7", why_relevant: "invented" }],
  lessons_from_past_sessions: [],
  next_steps: [],
  confidence: "medium",
  caveats: [],
};

describe("verifyAnswer", () => {
  it("removes ids that are not in the retrieved context", () => {
    const { answer: a, verification } = verifyAnswer(structuredClone(answer), ctx);
    expect(a.similar_cases.map((c) => c.case_id)).toEqual(["C1"]);
    expect(a.similar_cases[0].chunk_ids).toEqual([10]);
    expect(a.statutes.map((s) => s.statute_id)).toEqual(["S1"]);
    expect(a.search_phrases[0].source_ids).toEqual(["C1"]);
    expect(verification.groundedCaseRatio).toBe(0.5);
    expect(verification.removed).toEqual(expect.arrayContaining(["case C999", "chunk 99 on C1", "statute S7"]));
  });
});
