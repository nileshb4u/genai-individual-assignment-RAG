/**
 * Step 4: evaluate on the held-out TEST queries (never used to build the KB).
 *
 * Retrieval ablation (gold = AILA relevance labels):
 *   keyword -> vector -> hybrid -> +query decomposition -> +knowledge graph -> +corrective grading
 * Generation quality on the full system:
 *   faithfulness (LLM judge, claim level), phrase usefulness (1-5), citation validity,
 *   latency and tokens.
 *
 * Resumable across days (Gemini free tier): every finished query is saved to Supabase Storage
 * (bucket aila-raw, eval/results.json) and skipped on the next run. When a daily quota runs out
 * the run stops, saves and still writes the report. Systems are compared on the queries that
 * every system finished ("paired"), so a partial run never compares different query sets.
 *
 *   npm run eval
 *   npm run eval -- --limit 5 --no-generation
 *   npm run eval -- --fresh          # ignore saved results and start over
 *   npm run eval -- --rerun 3,4,5,6  # re-score those systems, keep saved analyses and answers
 *   npm run eval -- --limit 10 --reanswer  # regenerate answers for the first 10 queries
 */
import fs from "node:fs";
import { flag } from "./env";
import { runAgent, type AgentOptions } from "../lib/agent";
import { config } from "../lib/config";
import { db, must } from "../lib/db";
import { disableChatFallback, embedQuery, generateJSON, isDailyQuotaError } from "../lib/gemini";
import { closeGraph } from "../lib/graph";
import { meanScores, scoreRanking, type RetrievalScores } from "../lib/metrics";
import { FaithfulnessSchema, faithfulnessPrompt, type Analysis } from "../lib/prompts";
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

export interface AnswerResult {
  faithful: number;
  usefulness: number;
  grounded: number;
  removed: string[];
  cited: string[];
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
}

export interface Saved {
  version: 1;
  /** query id -> system name -> rankings */
  results: Record<string, Record<string, { cases: string[]; statutes: string[] }>>;
  /** query id -> analysis shared by systems 4-6 */
  analyses: Record<string, Analysis>;
  answers: Record<string, AnswerResult>;
}

const STORE_PATH = "eval/results.json";
const empty = (): Saved => ({ version: 1, results: {}, analyses: {}, answers: {} });

async function load(): Promise<Saved> {
  const { data, error } = await db().storage.from(config.supabase.bucket()).download(STORE_PATH);
  if (error || !data) return empty();
  try {
    return { ...empty(), ...(JSON.parse(await data.text()) as Saved) };
  } catch {
    return empty();
  }
}

async function save(s: Saved) {
  const { error } = await db()
    .storage.from(config.supabase.bucket())
    .upload(STORE_PATH, Buffer.from(JSON.stringify(s)), { upsert: true, contentType: "application/json" });
  if (error) console.warn(`could not save progress: ${error.message}`);
}

const fmt = (x: number) => x.toFixed(3);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? 0;

/** Markdown report from saved rankings. Exported for tests. */
export function buildReport(
  saved: Saved,
  queryIds: string[],
  systemNames: string[],
  gold: (qid: string, prefix: "C" | "S") => string[],
  header: string,
): string {
  const keys = ["R@5", "R@10", "R@20", "P@10", "MRR", "MAP", "nDCG@10"] as const;
  const withCases = queryIds.filter((q) => gold(q, "C").length);
  const paired = withCases.filter((q) => systemNames.every((s) => saved.results[q]?.[s]));

  const table = (prefix: "C" | "S", qids: string[]) => {
    const lines = [`| System | n | ${keys.join(" | ")} |`, `|---|---|${keys.map(() => "---").join("|")}|`];
    for (const s of systemNames) {
      const rows: RetrievalScores[] = [];
      for (const q of qids) {
        const r = saved.results[q]?.[s];
        const g = gold(q, prefix);
        if (r && g.length) rows.push(scoreRanking(prefix === "C" ? r.cases : r.statutes, g));
      }
      const m = meanScores(rows);
      lines.push(`| ${s} | ${rows.length} | ${keys.map((k) => (rows.length ? fmt(m[k]) : "-")).join(" | ")} |`);
    }
    return lines.join("\n");
  };

  const answers = paired.map((q) => saved.answers[q]).filter(Boolean) as AnswerResult[];
  const allAnswers = withCases.map((q) => saved.answers[q]).filter(Boolean) as AnswerResult[];
  const ans = answers.length ? answers : allAnswers;
  const lat = ans.map((a) => a.latencyMs);

  return `${header}

Coverage: ${paired.length} of ${withCases.length} test queries finished on all ${systemNames.length} systems (the tables below use only these, so every system is scored on the same queries).

## Prior-case retrieval
${table("C", paired)}

## Statute retrieval
${table("S", paired)}

## Answer quality (full system, n = ${ans.length})
| Metric | Value |
|---|---|
| Faithfulness (supported claims, LLM judge) | ${fmt(avg(ans.map((a) => a.faithful)))} |
| Search-phrase usefulness (1-5, LLM judge) | ${avg(ans.map((a) => a.usefulness)).toFixed(2)} |
| Grounded case citations (before verifier) | ${fmt(avg(ans.map((a) => a.grounded)))} |
| Unsupported ids removed by verifier | ${ans.reduce((s, a) => s + a.removed.length, 0)} |
| Latency mean / p95 | ${(avg(lat) / 1000).toFixed(1)} s / ${(pct(lat, 0.95) / 1000).toFixed(1)} s |
| Tokens per answer (in / out) | ${Math.round(avg(ans.map((a) => a.tokensIn)))} / ${Math.round(avg(ans.map((a) => a.tokensOut)))} |

Note: the judge is the same model family as the generator, so judge scores may be optimistic. Spot-check a sample by hand.
`;
}

async function main() {
  disableChatFallback();
  const limit = Number(flag("limit", "0"));
  const withGeneration = flag("no-generation") !== "true";
  let queries = must(await db().from("aila_queries").select("id, text").eq("split", "test").order("id"), "test queries") as { id: string; text: string }[];
  if (limit) queries = queries.slice(0, limit);
  const qrels = must(await db().from("qrels").select("query_id, doc_id"), "qrels") as { query_id: string; doc_id: string }[];
  const gold = (qid: string, p: string) => qrels.filter((r) => r.query_id === qid && r.doc_id.startsWith(p)).map((r) => r.doc_id);
  const systems = SYSTEMS.filter((s) => (s.kind === "agent" && s.opts.useGraph ? config.neo4j.enabled() : true));

  const saved = flag("fresh") === "true" ? empty() : await load();
  // --rerun "3,4,5,6": drop saved rankings of those systems (e.g. after a retrieval change), keep analyses.
  const rerun = (flag("rerun", "") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (rerun.length)
    for (const r of Object.values(saved.results))
      for (const name of Object.keys(r)) if (rerun.some((n) => name.startsWith(`${n}.`))) delete r[name];
  // --reanswer: regenerate and re-judge answers for the queries in this run (e.g. after a retrieval change).
  if (flag("reanswer") === "true")
    for (const q of queries) {
      delete saved.answers[q.id];
      for (const name of Object.keys(saved.results[q.id] ?? {})) if (name.startsWith("6.")) delete saved.results[q.id][name];
    }
  const done = (q: string) =>
    systems.every((s) => saved.results[q]?.[s.name]) && (!withGeneration || Boolean(saved.answers[q]));
  console.log(`Evaluating ${queries.length} held-out queries on ${systems.length} systems (${queries.filter((q) => done(q.id)).length} already done)`);

  let stopped = "";
  let generationBlocked = false; // chat-model daily quota used up: keep doing retrieval only
  const chatLabel = `generate ${config.gemini.chatModel()}`;

  for (const q of queries) {
    if (stopped) break;
    const goldCases = gold(q.id, "C");
    const goldStatutes = gold(q.id, "S");
    if (!goldCases.length || done(q.id)) continue;
    saved.results[q.id] ??= {};

    for (const s of systems) {
      const generates = s.kind === "agent" && s.opts.generate && withGeneration && !generationBlocked;
      if (saved.results[q.id][s.name] && !(generates && !saved.answers[q.id])) continue;
      try {
        let cases: string[];
        let statutes: string[];
        if (s.kind === "baseline") {
          const emb = await embedQuery(q.text);
          cases = (await multiSearch([{ text: q.text, emb }], "case", s.mode, 60)).ranked;
          statutes = (await multiSearch([{ text: q.text, emb }], "statute", s.mode, 20)).ranked;
        } else {
          const r = await runAgent(q.text, { ...s.opts, generate: Boolean(generates), analysis: saved.analyses[q.id] });
          saved.analyses[q.id] ??= r.analysis;
          cases = r.rankedCases;
          statutes = r.rankedStatutes;
          if (r.answer && r.verification) {
            const ctx = r.context.map((c) => `[${c.hit.docId} #${c.hit.chunkId}] ${c.hit.content.slice(0, 1200)}`).join("\n\n");
            const judge = await generateJSON(faithfulnessPrompt(JSON.stringify(r.answer, null, 1), ctx), FaithfulnessSchema, { model: "chat", temperature: 0 });
            const claims = judge.data.claims;
            saved.answers[q.id] = {
              faithful: claims.length ? claims.filter((c) => c.supported).length / claims.length : 1,
              usefulness: judge.data.phrase_usefulness,
              grounded: r.verification.groundedCaseRatio,
              removed: r.verification.removed,
              cited: r.answer.similar_cases.map((c) => c.case_id),
              latencyMs: r.latencyMs,
              tokensIn: r.usage.reduce((a, u) => a + u.inputTokens, 0),
              tokensOut: r.usage.reduce((a, u) => a + u.outputTokens, 0),
            };
          }
        }
        saved.results[q.id][s.name] = { cases: cases.slice(0, 60), statutes: statutes.slice(0, 20) };
        const sc = scoreRanking(cases, goldCases);
        const st = goldStatutes.length ? ` | statutes R@10 ${fmt(scoreRanking(statutes, goldStatutes)["R@10"])}` : "";
        console.log(`${q.id} | ${s.name.padEnd(32)} R@10 ${fmt(sc["R@10"])} MRR ${fmt(sc.MRR)}${st}`);
      } catch (err) {
        if (isDailyQuotaError(err) && generates && String(err).includes(chatLabel)) {
          // Answers need the chat model; retrieval does not. Keep going without answers.
          console.warn(`${q.id} | chat-model daily quota used up: continuing with retrieval only (answers resume on the next run)`);
          generationBlocked = true;
          if (!saved.results[q.id][s.name]) {
            const r = await runAgent(q.text, { ...s.opts, generate: false, analysis: saved.analyses[q.id] }).catch((e) => {
              if (isDailyQuotaError(e)) stopped = String(e);
              return null;
            });
            if (r) saved.results[q.id][s.name] = { cases: r.rankedCases.slice(0, 60), statutes: r.rankedStatutes.slice(0, 20) };
          }
          if (stopped) break;
        } else if (isDailyQuotaError(err)) {
          stopped = String(err);
          break;
        } else {
          console.warn(`${q.id} | ${s.name}: ${String(err).slice(0, 160)}`);
        }
      }
    }
    await save(saved);
  }

  if (stopped) console.warn(`\nStopped early: ${stopped.slice(0, 220)}\nProgress is saved; run eval again after the quota resets (08:00 UTC) to continue.\n`);

  const header = `# Evaluation report (${new Date().toISOString()})

Held-out test queries: ${queries.length}. Gold labels: AILA relevance judgments. Chat model: ${config.gemini.chatModel()}, fast model: ${config.gemini.fastModel()}, embeddings: ${config.gemini.embedModel()} (${config.gemini.embedDim()}-d).`;
  const md = buildReport(saved, queries.map((q) => q.id), systems.map((s) => s.name), gold, header);
  fs.mkdirSync("reports", { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(`reports/eval-${stamp}.md`, md);
  fs.writeFileSync(`reports/eval-${stamp}.json`, JSON.stringify(saved, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
  console.log(`Saved reports/eval-${stamp}.md`);
  await closeGraph();
}

// Run only as a script, not when a test imports buildReport.
if (process.argv[1]?.endsWith("eval.ts")) {
  main().catch(async (e) => {
    console.error(e);
    await closeGraph();
    process.exit(1);
  });
}
