/**
 * Tune hybrid retrieval on the TRAIN queries (never the test queries the eval reports on).
 *
 * One hybrid_search call per query returns each chunk's keyword rank and vector rank, so every
 * keyword weight and RRF k can be scored offline: one embedding per query, no chat-model calls.
 *
 *   npm run tune
 */
import { flag } from "./env";
import { db, must } from "../lib/db";
import { embedQuery, toPgVector } from "../lib/gemini";
import { meanScores, scoreRanking } from "../lib/metrics";

type Row = { doc_id: string; kw_rank: number | null; vec_rank: number | null };

export function rankWith(rows: Row[], keywordWeight: number, k: number): string[] {
  const best = new Map<string, number>();
  for (const r of rows) {
    const s = (r.kw_rank ? keywordWeight / (k + r.kw_rank) : 0) + (r.vec_rank ? 1 / (k + r.vec_rank) : 0);
    if (s > 0) best.set(r.doc_id, Math.max(best.get(r.doc_id) ?? 0, s));
  }
  return [...best.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
}

async function main() {
  const split = flag("split", "train")!;
  const queries = must(await db().from("aila_queries").select("id, text").eq("split", split).order("id"), "queries") as { id: string; text: string }[];
  const qrels = must(await db().from("qrels").select("query_id, doc_id"), "qrels") as { query_id: string; doc_id: string }[];

  const perQuery: { gold: string[]; rows: Row[] }[] = [];
  for (const q of queries) {
    const gold = qrels.filter((r) => r.query_id === q.id && r.doc_id.startsWith("C")).map((r) => r.doc_id);
    if (!gold.length) continue;
    const emb = await embedQuery(q.text);
    const rows = must(
      await db().rpc("hybrid_search", { query_text: q.text, query_embedding: toPgVector(emb), match_count: 300, filter_kind: "case" }),
      "hybrid_search",
    ) as Row[];
    perQuery.push({ gold, rows });
  }

  const lines = [`## Hybrid tuning on ${perQuery.length} ${split} queries`, "", "| keyword weight | RRF k | R@10 | MRR | nDCG@10 |", "|---|---|---|---|---|"];
  const results: { w: number; k: number; r10: number; mrr: number; ndcg: number }[] = [];
  for (const w of [0, 0.1, 0.2, 0.3, 0.5, 0.7, 1])
    for (const k of [10, 30, 60]) {
      const m = meanScores(perQuery.map((p) => scoreRanking(rankWith(p.rows, w, k), p.gold)));
      results.push({ w, k, r10: m["R@10"], mrr: m.MRR, ndcg: m["nDCG@10"] });
      lines.push(`| ${w} | ${k} | ${m["R@10"].toFixed(3)} | ${m.MRR.toFixed(3)} | ${m["nDCG@10"].toFixed(3)} |`);
    }
  const best = [...results].sort((a, b) => b.ndcg - a.ndcg)[0];
  lines.push("", `Best by nDCG@10: keyword weight ${best.w}, RRF k ${best.k}.`);
  const md = lines.join("\n");
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) (await import("node:fs")).appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
}

if (process.argv[1]?.endsWith("tune.ts")) main().catch((e) => { console.error(e); process.exit(1); });
