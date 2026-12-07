/**
 * Step 4: evaluate on the held-out TEST queries (never used to build the KB).
 *
 * Retrieval ablation (gold = AILA relevance labels):
 *   keyword -> vector -> hybrid -> +query decomposition -> +knowledge graph -> +corrective grading
 * Generation quality on the full system:
 *   faithfulness (LLM judge, claim level), phrase usefulness (1-5), citation validity,
 *   latency and tokens.
 *
 *   npm run eval
 *   npm run eval -- --limit 5 --no-generation
 */
import fs from "node:fs";
import { flag } from "./env";
import { runAgent, type AgentOptions } from "../lib/agent";
import { config } from "../lib/config";
import { db, must } from "../lib/db";
import { embedQuery, generateJSON } from "../lib/gemini";
import { closeGraph } from "../lib/graph";
import { meanScores, scoreRanking, type RetrievalScores } from "../lib/metrics";
import { FaithfulnessSchema, faithfulnessPrompt } from "../lib/prompts";
import { multiSearch, type Mode } from "../lib/retrieval";

type System =
  | { name: string; kind: "baseline"; mode: Mode }
  | { name: string; kind: "agent"; opts: AgentOptions };

const SYSTEMS: System[] = [
  { name: "1. Keyword (BM25-style)", kind: "baseline", mode: "keyword" },
  { name: "2. Vector (Gemini embeddings)", kind: "baseline", mode: "vector" },
  { name: "3. Hybrid (RRF)", kind: "baseline", mode: "hybrid" },
  { name: "4. + Query decomposition", kind: "agent", opts: { useGraph: false, useGrading: false, generate: false } },
  { name: "5. + Knowledge graph", kind: "agent", opts: { useGraph: true, useGrading: false, generate: false } },
  { name: "6. + Corrective grading (full)", kind: "agent", opts: { useGraph: true, useGrading: true, generate: true } },
];

const fmt = (x: number) => x.toFixed(3);
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? 0;

async function main() {
  const limit = Number(flag("limit", "0"));
  const withGeneration = flag("no-generation") !== "true";
  let queries = must(await db().from("aila_queries").select("id, text").eq("split", "test").order("id"), "test queries") as { id: string; text: string }[];
  if (limit) queries = queries.slice(0, limit);
  const qrels = must(await db().from("qrels").select("query_id, doc_id"), "qrels") as { query_id: string; doc_id: string }[];
  const gold = (qid: string, p: string) => qrels.filter((r) => r.query_id === qid && r.doc_id.startsWith(p)).map((r) => r.doc_id);
  const systems = SYSTEMS.filter((s) => (s.kind === "agent" && s.opts.useGraph ? config.neo4j.enabled() : true));
  console.log(`Evaluating ${queries.length} held-out queries on ${systems.length} systems`);

  const caseScores = new Map<string, RetrievalScores[]>();
  const statuteScores = new Map<string, RetrievalScores[]>();
  const gen = { faithful: [] as number[], usefulness: [] as number[], grounded: [] as number[], removed: 0, latency: [] as number[], tokensIn: [] as number[], tokensOut: [] as number[] };
  const perQuery: unknown[] = [];

  for (const q of queries) {
    const goldCases = gold(q.id, "C");
    const goldStatutes = gold(q.id, "S");
    if (!goldCases.length) continue;
    const row: Record<string, unknown> = { query: q.id, goldCases };

    for (const s of systems) {
      try {
        let rankedCases: string[];
        let rankedStatutes: string[];
        if (s.kind === "baseline") {
          const emb = await embedQuery(q.text);
          rankedCases = (await multiSearch([{ text: q.text, emb }], "case", s.mode, 60)).ranked;
          rankedStatutes = (await multiSearch([{ text: q.text, emb }], "statute", s.mode, 20)).ranked;
        } else {
          const opts = { ...s.opts, generate: s.opts.generate && withGeneration };
          const r = await runAgent(q.text, opts);
          rankedCases = r.rankedCases;
          rankedStatutes = r.rankedStatutes;
          if (r.answer && r.verification) {
            const ctx = r.context.map((c) => `[${c.hit.docId} #${c.hit.chunkId}] ${c.hit.content.slice(0, 1200)}`).join("\n\n");
            const judge = await generateJSON(faithfulnessPrompt(JSON.stringify(r.answer, null, 1), ctx), FaithfulnessSchema, { model: "chat", temperature: 0 });
            const claims = judge.data.claims;
            const faithful = claims.length ? claims.filter((c) => c.supported).length / claims.length : 1;
            gen.faithful.push(faithful);
            gen.usefulness.push(judge.data.phrase_usefulness);
            gen.grounded.push(r.verification.groundedCaseRatio);
            gen.removed += r.verification.removed.length;
            gen.latency.push(r.latencyMs);
            gen.tokensIn.push(r.usage.reduce((a, u) => a + u.inputTokens, 0));
            gen.tokensOut.push(r.usage.reduce((a, u) => a + u.outputTokens, 0));
            row.answer = { faithful, usefulness: judge.data.phrase_usefulness, cited: r.answer.similar_cases.map((c) => c.case_id), removed: r.verification.removed };
          }
        }
        const sc = scoreRanking(rankedCases, goldCases);
        caseScores.set(s.name, [...(caseScores.get(s.name) ?? []), sc]);
        if (goldStatutes.length) statuteScores.set(s.name, [...(statuteScores.get(s.name) ?? []), scoreRanking(rankedStatutes, goldStatutes)]);
        row[s.name] = { top10: rankedCases.slice(0, 10), ...sc };
        console.log(`${q.id} | ${s.name.padEnd(32)} R@10 ${fmt(sc["R@10"])} MRR ${fmt(sc.MRR)}`);
      } catch (err) {
        console.warn(`${q.id} | ${s.name}: ${String(err).slice(0, 160)}`);
      }
    }
    perQuery.push(row);
  }

  const table = (scores: Map<string, RetrievalScores[]>) => {
    const keys = ["R@5", "R@10", "R@20", "P@10", "MRR", "MAP", "nDCG@10"] as const;
    const lines = [`| System | n | ${keys.join(" | ")} |`, `|---|---|${keys.map(() => "---").join("|")}|`];
    for (const [name, rows] of scores) {
      const m = meanScores(rows);
      lines.push(`| ${name} | ${rows.length} | ${keys.map((k) => fmt(m[k])).join(" | ")} |`);
    }
    return lines.join("\n");
  };
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

  const md = `# Evaluation report (${new Date().toISOString()})

Held-out test queries: ${queries.length}. Gold labels: AILA relevance judgments. Chat model: ${config.gemini.chatModel()}, fast model: ${config.gemini.fastModel()}, embeddings: ${config.gemini.embedModel()} (${config.gemini.embedDim()}-d).

## Prior-case retrieval
${table(caseScores)}

## Statute retrieval
${table(statuteScores)}

## Answer quality (full system)
| Metric | Value |
|---|---|
| Faithfulness (supported claims, LLM judge) | ${fmt(avg(gen.faithful))} |
| Search-phrase usefulness (1-5, LLM judge) | ${avg(gen.usefulness).toFixed(2)} |
| Grounded case citations (before verifier) | ${fmt(avg(gen.grounded))} |
| Unsupported ids removed by verifier | ${gen.removed} |
| Latency mean / p95 | ${(avg(gen.latency) / 1000).toFixed(1)} s / ${(pct(gen.latency, 0.95) / 1000).toFixed(1)} s |
| Tokens per answer (in / out) | ${Math.round(avg(gen.tokensIn))} / ${Math.round(avg(gen.tokensOut))} |

Note: the judge is the same model family as the generator, so judge scores may be optimistic. Spot-check a sample by hand.
`;
  fs.mkdirSync("reports", { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(`reports/eval-${stamp}.md`, md);
  fs.writeFileSync(`reports/eval-${stamp}.json`, JSON.stringify({ perQuery, generation: gen }, null, 2));
  console.log(md);
  console.log(`Saved reports/eval-${stamp}.md`);
  await closeGraph();
}

main().catch(async (e) => {
  console.error(e);
  await closeGraph();
  process.exit(1);
});
