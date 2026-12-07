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

/** Retries rate-limit (429) and server errors with exponential backoff + jitter. */
export async function withRetry<T>(fn: () => Promise<T>, label: string, maxTries = 6): Promise<T> {
  let delay = 2000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const status = statusOf(err);
      const retryable = status === 429 || (status !== undefined && status >= 500);
      if (!retryable || attempt >= maxTries) throw err;
      const wait = delay + Math.random() * 1000;
      console.warn(`[gemini] ${label} failed (${status}), retry ${attempt}/${maxTries - 1} in ${Math.round(wait / 1000)}s`);
      await sleep(wait);
      delay = Math.min(delay * 2, 60_000);
    }
  }
}

/** L2-normalise so inner product == cosine. Gemini only normalises full-size (3072-d) vectors. */
export function normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

type EmbedTask = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

/** Embeds texts in batches of 100 (the API's batch limit). */
export async function embed(texts: string[], taskType: EmbedTask): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 100) {
    const batch = texts.slice(i, i + 100);
    const res = await withRetry(
      () =>
        ai().models.embedContent({
          model: config.gemini.embedModel(),
          contents: batch,
          config: { taskType, outputDimensionality: config.gemini.embedDim() },
        }),
      `embed ${i}-${i + batch.length}`,
    );
    const vecs = res.embeddings?.map((e) => e.values ?? []) ?? [];
    if (vecs.length !== batch.length) throw new Error(`Expected ${batch.length} embeddings, got ${vecs.length}`);
    out.push(...vecs.map(normalize));
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  return (await embed([text], "RETRIEVAL_QUERY"))[0];
}

/** Postgres vector literal, e.g. "[0.1,0.2]" (works for vector and halfvec columns). */
export const toPgVector = (v: number[]) => `[${v.map((x) => x.toFixed(6)).join(",")}]`;

export interface GenOptions {
  model?: "chat" | "fast";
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
  const model = opts.model === "fast" ? config.gemini.fastModel() : config.gemini.chatModel();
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
