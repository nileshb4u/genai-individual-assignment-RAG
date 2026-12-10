import { afterEach, describe, expect, it, vi } from "vitest";

// Fake Gemini that enforces a 30k tokens-per-minute quota like the free tier.
const calls: { at: number; tokens: number }[] = [];
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = {
      embedContent: async ({ contents }: { contents: string[] }) => {
        const now = Date.now();
        const tokens = contents.reduce((s, t) => s + Math.ceil(t.length / 4), 0);
        const used = calls.filter((c) => now - c.at < 60_000).reduce((s, c) => s + c.tokens, 0);
        if (used + tokens > 30_000) throw Object.assign(new Error("Please retry in 30s."), { status: 429 });
        calls.push({ at: now, tokens });
        return { embeddings: contents.map(() => ({ values: [3, 4] })) };
      },
    };
  },
}));

describe("embed pacing", () => {
  afterEach(() => vi.useRealTimers());

  it("embeds ~100k tokens under a 30k/min quota without any 429", async () => {
    vi.useFakeTimers();
    process.env.GEMINI_API_KEY = "test";
    process.env.GEMINI_EMBED_TPM = "25000";
    const { embed } = await import("@/lib/gemini");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const texts = Array.from({ length: 220 }, (_, i) => `${i} ` + "x".repeat(1800));
    const p = embed(texts, "RETRIEVAL_DOCUMENT");
    await vi.runAllTimersAsync();
    const vecs = await p;
    expect(vecs).toHaveLength(220);
    expect(vecs[0][0]).toBeCloseTo(0.6); // normalised
    expect(warn).not.toHaveBeenCalled(); // never hit the quota
    expect(Date.now() - calls[0].at).toBeGreaterThan(60_000); // it actually paced itself
  });
});
