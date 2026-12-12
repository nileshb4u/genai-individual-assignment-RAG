import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const calls: string[] = [];
const dailyQuota = () =>
  Object.assign(new Error('429 {"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier","quotaValue":"20"}'), { status: 429 });

// Fake SDK: key "k1" has no daily quota left for any model, "k2" has quota for the fast model only.
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    key: string;
    constructor(o: { apiKey: string }) {
      this.key = o.apiKey;
    }
    models = {
      generateContent: async ({ model }: { model: string }) => {
        calls.push(`${this.key}:${model}`);
        if (this.key === "k1" || model === "chat-m") throw dailyQuota();
        return { text: '{"ok":true}', usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } };
      },
    };
  },
}));

const { generateJSON, keysAvailable, resetKeyState } = await import("../lib/gemini");
const { config } = await import("../lib/config");

describe("multiple Gemini API keys", () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "k1";
    process.env.GEMINI_API_KEY_2 = "k2";
    process.env.GEMINI_CHAT_MODEL = "chat-m";
    process.env.GEMINI_FAST_MODEL = "fast-m";
    delete process.env.GEMINI_API_KEYS;
    calls.length = 0;
    resetKeyState();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("reads keys from GEMINI_API_KEY, _2 and GEMINI_API_KEYS without duplicates", () => {
    process.env.GEMINI_API_KEYS = "k3, k1";
    expect(config.gemini.apiKeys()).toEqual(["k1", "k2", "k3"]);
  });

  it("moves to the next key when the first key's daily quota is used up", async () => {
    const r = await generateJSON("p", z.object({ ok: z.boolean() }), { model: "fast" });
    expect(r.data.ok).toBe(true);
    expect(calls).toEqual(["k1:fast-m", "k2:fast-m"]);
    // Key 1 is now skipped for that model until the reset.
    calls.length = 0;
    await generateJSON("p", z.object({ ok: z.boolean() }), { model: "fast" });
    expect(calls).toEqual(["k2:fast-m"]);
    expect(keysAvailable("fast-m")).toEqual([1]);
  });

  it("falls back to the fast model only when every key's chat quota is used up", async () => {
    const r = await generateJSON("p", z.object({ ok: z.boolean() }));
    expect(r.usage.model).toBe("fast-m");
    expect(calls).toEqual(["k1:chat-m", "k2:chat-m", "k1:fast-m", "k2:fast-m"]);
  });

  it("without fallback, the daily-quota error reaches the caller", async () => {
    await expect(generateJSON("p", z.object({ ok: z.boolean() }), { noFallback: true })).rejects.toThrow(/daily quota used up/);
  });
});
