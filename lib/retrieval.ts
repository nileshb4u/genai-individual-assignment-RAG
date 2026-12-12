import { hybridSearch } from "./db";
import { rrf } from "./metrics";
import type { DocKind, Hit } from "./types";

export type Mode = "keyword" | "vector" | "hybrid";

// Keyword weight in hybrid mode, tuned on the train queries (npm run tune): full-text matches on
// long fact patterns are noisy, so an equal weight drags hybrid below vector-only.
export const HYBRID_KEYWORD_WEIGHT = Number(process.env.HYBRID_KEYWORD_WEIGHT ?? "0.3");

const weights: Record<Mode, { keywordWeight: number; vectorWeight: number }> = {
  keyword: { keywordWeight: 1, vectorWeight: 0 },
  vector: { keywordWeight: 0, vectorWeight: 1 },
  hybrid: { keywordWeight: HYBRID_KEYWORD_WEIGHT, vectorWeight: 1 },
};

export async function search(text: string, emb: number[], kind: DocKind, mode: Mode = "hybrid", k = 40): Promise<Hit[]> {
  const hits = await hybridSearch(text, emb, { kind, k, ...weights[mode] });
  // With a zero weight the other side still returns rows (score 0); drop them.
  return hits.filter((h) => h.score > 0);
}

/** Collapse chunk hits into a document ranking (a document ranks by its best chunk). */
export function rankDocs(hits: Hit[]): string[] {
  const best = new Map<string, number>();
  for (const h of hits) best.set(h.docId, Math.max(best.get(h.docId) ?? -Infinity, h.score));
  return [...best.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
}

/** Multi-query retrieval: run every query, rank documents per query, fuse with RRF. */
export async function multiSearch(
  queries: { text: string; emb: number[] }[],
  kind: DocKind,
  mode: Mode = "hybrid",
  k = 40,
): Promise<{ ranked: string[]; hits: Hit[] }> {
  const results = await Promise.all(queries.map((q) => search(q.text, q.emb, kind, mode, k)));
  return { ranked: rrf(results.map(rankDocs)), hits: results.flat() };
}

/** Best chunks per document, keeping retrieval provenance on each hit. */
export function bestChunks(hits: Hit[], docId: string, n = 2): Hit[] {
  const seen = new Map<number, Hit>();
  for (const h of hits.filter((x) => x.docId === docId)) {
    const prev = seen.get(h.chunkId);
    if (!prev) seen.set(h.chunkId, { ...h, sources: [...h.sources] });
    else {
      prev.score = Math.max(prev.score, h.score);
      prev.sources = [...new Set([...prev.sources, ...h.sources])];
    }
  }
  return [...seen.values()].sort((a, b) => b.score - a.score).slice(0, n);
}
