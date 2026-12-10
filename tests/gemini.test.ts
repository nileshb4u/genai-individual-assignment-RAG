import { describe, expect, it } from "vitest";
import { estimateTokens, planBatches, retryDelayMs } from "@/lib/gemini";

describe("embedding batches", () => {
  it("keeps each request under the token budget and the 100-text API limit", () => {
    const chunk = "x".repeat(1800); // a full chunk, ~520 estimated tokens
    const texts = Array.from({ length: 250 }, () => chunk);
    const batches = planBatches(texts, 20_000);
    for (const b of batches) {
      expect(b.length).toBeLessThanOrEqual(100);
      expect(b.reduce((s, i) => s + estimateTokens(texts[i]), 0)).toBeLessThanOrEqual(20_000);
    }
    expect(batches.flat()).toEqual(texts.map((_, i) => i)); // every text once, in order
  });

  it("sends an oversized text on its own", () => {
    const batches = planBatches(["a", "y".repeat(100_000), "b"], 20_000);
    expect(batches).toEqual([[0], [1], [2]]);
  });
});

describe("retry hint", () => {
  it("reads Google's retry delay from a 429 message", () => {
    const msg = `{"error":{"code":429,"message":"Embed content tokens per minute limit exceeded on Free Tier.\\nPlease retry in 49.028896781s.","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"49s"}]}}`;
    expect(retryDelayMs(new Error(msg))).toBeGreaterThanOrEqual(49_000);
    expect(retryDelayMs(new Error(msg))).toBeLessThanOrEqual(50_000);
    expect(retryDelayMs(new Error("boom"))).toBeUndefined();
  });
});
