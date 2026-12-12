import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { config } from "./config";

let client: GoogleGenAI | null = null;
function ai(): GoogleGenAI {
  if (!client) client = new GoogleGenAI({ apiKey: config.gemini.apiKey() });
  return client;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; code?: number; message?: string };
  if (typeof e?.status === "number") return e.status;
  if (typeof e?.code === "number") return e.code;
  const m = /\b(429|500|502|503|504)\b/.exec(String(e?.message ?? ""));
  return m ? Number(m[1]) : undefined;
}

/** Seconds Google asks us to wait, from "retryDelay":"49s" or "Please retry in 49.02s". */
export function retryDelayMs(err: unknown): number | undefined {
  const m = String((err as { message?: string })?.message ?? err).match(/retry(?:Delay"?:\s*"|\s+in\s+)(\d+(?:\.\d+)?)s/i);
  return m ? Math.ceil(Number(m[1]) * 1000) : undefined;
}

/** Retries rate-limit (429) and server errors, honouring Google's retry hint, else exponential backoff + jitter. */
export async function withRetry<T>(fn: () => Promise<T>, label: string, maxTries = 8): Promise<T> {
  let delay = 2000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const status = statusOf(err);
      const retryable = status === 429 || (status !== undefined && status >= 500);
      if (!retryable || attempt >= maxTries) throw err;
      if (status === 429 && /per day|PerDay/i.test(String((err as Error)?.message))) {
        const msg = String((err as Error)?.message);
        const quota = [...msg.matchAll(/"quotaId":"([^"]+)"[^}]*?"quotaValue":"([^"]+)"/g)].map((m) => `${m[1]}=${m[2]}`).join(", ");
        throw new Error(`Gemini daily quota used up (${label}; ${quota || "see Google AI Studio"}). Re-run after it resets (midnight Pacific time) or enable billing: finished work is kept and skipped.`);
      }
      const hinted = retryDelayMs(err);
      const wait = hinted !== undefined ? hinted + 1000 : delay + Math.random() * 1000;
      console.warn(`[gemini] ${label} failed (${status}), retry ${attempt}/${maxTries - 1} in ${Math.round(wait / 1000)}s`);
      await sleep(wait);
      delay = Math.min(delay * 2, 60_000);
    }
  }
}

/** True for the error withRetry throws when a Gemini daily (per-day) quota is used up. */
export const isDailyQuotaError = (err: unknown) => /daily quota used up/i.test(String((err as Error)?.message ?? err));

/** L2-normalise so inner product == cosine. Gemini only normalises full-size (3072-d) vectors. */
export function normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

type EmbedTask = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

/** Rough token count for English legal text (~4 chars per token), rounded up to stay safe. */
export const estimateTokens = (t: string) => Math.ceil(t.length / 3.5) + 8;

/**
 * Splits texts into API batches of at most 100 texts (the API limit) and `maxTokens`
 * estimated tokens. A single text larger than maxTokens goes alone.
 */
export function planBatches(texts: string[], maxTokens: number): number[][] {
  const batches: number[][] = [];
  let cur: number[] = [];
  let tokens = 0;
  texts.forEach((t, i) => {
    const n = estimateTokens(t);
    if (cur.length && (cur.length >= 100 || tokens + n > maxTokens)) {
      batches.push(cur);
      cur = [];
      tokens = 0;
    }
    cur.push(i);
    tokens += n;
  });
  if (cur.length) batches.push(cur);
  return batches;
}

// Sliding one-minute window of embedding tokens sent, so we stay under the
// tokens-per-minute quota (free tier: 30k) instead of hitting 429s.
const sent: { at: number; tokens: number }[] = [];
async function reserveTokens(n: number) {
  const tpm = config.gemini.embedTpm();
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0].at > 60_000) sent.shift();
    const used = sent.reduce((s, x) => s + x.tokens, 0);
    if (used + n <= tpm || !sent.length) {
      sent.push({ at: now, tokens: n });
      return;
    }
    await sleep(sent[0].at + 60_000 - now + 250);
  }
}

/** Embeds texts, batching and pacing to the tokens-per-minute quota (GEMINI_EMBED_TPM). */
export async function embed(texts: string[], taskType: EmbedTask): Promise<number[][]> {
  const out: number[][] = new Array(texts.length);
  const perRequest = Math.min(20_000, Math.floor(config.gemini.embedTpm() * 0.8));
  for (const idx of planBatches(texts, perRequest)) {
    const batch = idx.map((i) => texts[i]);
    await reserveTokens(batch.reduce((s, t) => s + estimateTokens(t), 0));
    const res = await withRetry(
      () =>
        ai().models.embedContent({
          model: config.gemini.embedModel(),
          contents: batch,
          config: { taskType, outputDimensionality: config.gemini.embedDim() },
        }),
      `embed ${idx[0]}-${idx[idx.length - 1] + 1}`,
    );
    const vecs = res.embeddings?.map((e) => e.values ?? []) ?? [];
    if (vecs.length !== batch.length) throw new Error(`Expected ${batch.length} embeddings, got ${vecs.length}`);
    vecs.forEach((v, j) => (out[idx[j]] = normalize(v)));
  }
  return out;
}

// Same query text -> same vector: saves daily quota when evals compare several systems.
const queryCache = new Map<string, Promise<number[]>>();
export function embedQuery(text: string): Promise<number[]> {
  let p = queryCache.get(text);
  if (!p) {
    p = embed([text], "RETRIEVAL_QUERY").then((v) => v[0]);
    p.catch(() => queryCache.delete(text));
    queryCache.set(text, p);
  }
  return p;
}

/** Postgres vector literal, e.g. "[0.1,0.2]" (works for vector and halfvec columns). */
export const toPgVector = (v: number[]) => `[${v.map((x) => x.toFixed(6)).join(",")}]`;

/** Free daily quotas reset at midnight Pacific (08:00 UTC in winter): next reset after `now`. */
export function nextQuotaReset(now = new Date()): number {
  const r = new Date(now);
  r.setUTCHours(8, 0, 0, 0);
  if (r.getTime() <= now.getTime()) r.setUTCDate(r.getUTCDate() + 1);
  return r.getTime();
}

/** Once the chat model's daily quota is used up, calls go straight to the fast model until the reset. */
let chatQuotaGoneUntil = 0;
let fallbackEnabled = true;
/** Evals call this so every answer they score comes from the configured chat model. */
export function disableChatFallback() {
  fallbackEnabled = false;
}

export interface GenOptions {
  model?: "chat" | "fast";
  /** Throw on chat-model daily quota instead of falling back to the fast model. */
  noFallback?: boolean;
  temperature?: number;
  system?: string;
}

export interface Usage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  ms: number;
}

/**
 * Asks Gemini for JSON matching a zod schema and validates the reply.
 * Returns the parsed value plus token usage (recorded in traces for cost/latency reporting).
 */
export async function generateJSON<S extends z.ZodTypeAny>(
  prompt: string,
  schema: S,
  opts: GenOptions = {},
): Promise<{ data: z.infer<S>; usage: Usage }> {
  const wantsChat = opts.model !== "fast";
  if (wantsChat && Date.now() < chatQuotaGoneUntil && !opts.noFallback && fallbackEnabled) return generateJSON(prompt, schema, { ...opts, model: "fast" });
  const model = wantsChat ? config.gemini.chatModel() : config.gemini.fastModel();
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  delete jsonSchema.$schema;

  const call = (useSchema: boolean) =>
    withRetry(
      () =>
        ai().models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction: opts.system,
            temperature: opts.temperature ?? 0.2,
            responseMimeType: "application/json",
            ...(useSchema ? { responseJsonSchema: jsonSchema } : {}),
          },
        }),
      `generate ${model}`,
    );

  const t0 = Date.now();
  let res;
  try {
    res = await call(true);
  } catch (err) {
    // Chat model's free daily quota used up: keep answering with the fast model (it has its own quota).
    if (wantsChat && !opts.noFallback && fallbackEnabled && isDailyQuotaError(err)) {
      chatQuotaGoneUntil = nextQuotaReset();
      console.warn(`[gemini] ${model} daily quota used up: falling back to ${config.gemini.fastModel()}`);
      return generateJSON(prompt, schema, { ...opts, model: "fast" });
    }
    // Some schema keywords are not supported by every model; fall back to plain JSON mode.
    if (statusOf(err) !== 400) throw err;
    res = await call(false);
  }
  const usage: Usage = {
    model,
    inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
    ms: Date.now() - t0,
  };

  const text = res.text ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = /\{[\s\S]*\}|\[[\s\S]*\]/.exec(text);
    if (!m) throw new Error(`Gemini returned non-JSON: ${text.slice(0, 200)}`);
    parsed = JSON.parse(m[0]);
  }
  return { data: schema.parse(parsed), usage };
}

export async function listModels(): Promise<string[]> {
  const names: string[] = [];
  const pager = await ai().models.list();
  for await (const m of pager) if (m.name) names.push(m.name);
  return names;
}
