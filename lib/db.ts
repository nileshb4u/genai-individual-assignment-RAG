import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { config } from "./config";
import { toPgVector } from "./gemini";
import type { DocKind, Hit } from "./types";

let client: SupabaseClient | null = null;

/** Server-side client with the service-role key. Never import this in client components. */
export function db(): SupabaseClient {
  if (!client)
    client = createClient(config.supabase.url(), config.supabase.serviceKey(), {
      auth: { persistSession: false },
    });
  return client;
}

export function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

export interface SearchOpts {
  kind?: DocKind;
  k?: number;
  keywordWeight?: number;
  vectorWeight?: number;
}

/** Calls the hybrid_search SQL function (see supabase/migrations/0001_init.sql). */
export async function hybridSearch(text: string, embedding: number[], opts: SearchOpts = {}): Promise<Hit[]> {
  const { kind = "case", k = 40, keywordWeight = 1, vectorWeight = 1 } = opts;
  const rows = must(
    await db().rpc("hybrid_search", {
      query_text: text,
      query_embedding: toPgVector(embedding),
      match_count: k,
      filter_kind: kind,
      full_text_weight: keywordWeight,
      semantic_weight: vectorWeight,
    }),
    "hybrid_search",
  ) as { chunk_id: number; doc_id: string; kind: DocKind; content: string; score: number; kw_rank: number | null; vec_rank: number | null }[];

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    docId: r.doc_id,
    kind: r.kind,
    content: r.content,
    score: r.score,
    sources: [r.kw_rank ? `keyword#${r.kw_rank}` : "", r.vec_rank ? `vector#${r.vec_rank}` : ""].filter(Boolean),
  }));
}

/** First chunks of the given docs: used to show graph-found docs to the LLM. */
export async function leadChunks(docIds: string[]): Promise<Hit[]> {
  if (docIds.length === 0) return [];
  const rows = must(
    await db().from("chunks").select("id, doc_id, kind, content").in("doc_id", docIds).eq("chunk_index", 0),
    "leadChunks",
  ) as { id: number; doc_id: string; kind: DocKind; content: string }[];
  return rows.map((r) => ({ chunkId: r.id, docId: r.doc_id, kind: r.kind, content: r.content, score: 0, sources: [] }));
}
