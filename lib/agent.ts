import { config } from "./config";
import { embed, embedQuery, generateJSON, type Usage } from "./gemini";
import { leadChunks } from "./db";
import {
  leadsFromIssues,
  leadsFromNeighbours,
  leadsFromSessions,
  phrasesFromSessions,
  type GraphLead,
  type PastPhrase,
} from "./graph";
import { rrf } from "./metrics";
import {
  AnalysisSchema,
  AnswerSchema,
  GradeSchema,
  SYSTEM_LEGAL_ASSISTANT,
  analysisPrompt,
  answerPrompt,
  gradePrompt,
  type Analysis,
  type Answer,
} from "./prompts";
import { bestChunks, multiSearch, type Mode } from "./retrieval";
import type { Hit } from "./types";

export interface TraceStep {
  name: string;
  ms: number;
  detail: unknown;
}

export interface ContextItem {
  hit: Hit;
  how: string[]; // retrieval provenance: keyword#3, vector#1, graph path ...
}

export interface AgentOptions {
  mode?: Mode; // retrieval mode for the ablation study
  useGraph?: boolean;
  useGrading?: boolean; // CRAG-style relevance check + one corrective re-query
  generate?: boolean; // false = retrieval only (for retrieval evals)
  analysis?: Analysis; // reuse an earlier analysis of the same question (evals: same sub-queries for every system)
}

export interface AgentResult {
  question: string;
  analysis: Analysis;
  rankedCases: string[]; // final case ranking (used by the retrieval evals)
  rankedStatutes: string[];
  context: ContextItem[];
  pastPhrases: PastPhrase[];
  sessionIds: string[];
  answer: Answer | null;
  verification: { removed: string[]; groundedCaseRatio: number } | null;
  steps: TraceStep[];
  usage: Usage[];
  latencyMs: number;
}

async function timed<T>(steps: TraceStep[], name: string, fn: () => Promise<T>, detail: (r: T) => unknown): Promise<T> {
  const t0 = Date.now();
  const r = await fn();
  steps.push({ name, ms: Date.now() - t0, detail: detail(r) });
  return r;
}

const excerpt = (s: string, n: number) => (s.length > n ? s.slice(0, n) + " ..." : s);

export async function runAgent(question: string, opts: AgentOptions = {}): Promise<AgentResult> {
  const { mode = "hybrid", useGraph = config.neo4j.enabled(), useGrading = true, generate = true } = opts;
  const t0 = Date.now();
  const steps: TraceStep[] = [];
  const usage: Usage[] = [];

  // 1. Understand the request and plan searches.
  const analysis = await timed(
    steps,
    "analyse",
    async () => {
      if (opts.analysis) return opts.analysis;
      const r = await generateJSON(analysisPrompt(question), AnalysisSchema, { model: "fast" });
      usage.push(r.usage);
      return r.data;
    },
    (a) => a,
  );

  const queryTexts = [analysis.matter_summary, ...analysis.sub_queries, question.slice(0, 2000)];
  const statuteText = `${analysis.matter_summary} ${analysis.provisions.join(" ")}`;
  // Cached per text, so systems that share an analysis do not embed the same sub-queries again.
  const embs = await Promise.all([...queryTexts, statuteText].map(embedQuery));
  const queries = queryTexts.map((text, i) => ({ text, emb: embs[i] }));
  const statuteQuery = [{ text: statuteText, emb: embs[embs.length - 1] }];

  // 2. Retrieve cases, statutes and past search sessions (hybrid keyword + vector).
  const [cases, statutes, sessions] = await timed(
    steps,
    "retrieve",
    () =>
      Promise.all([
        multiSearch(queries, "case", mode, 40),
        multiSearch(statuteQuery, "statute", mode, 10),
        multiSearch(queries.slice(0, 1), "session", mode, 10),
      ]),
    ([c, s, ses]) => ({ queries: queryTexts, topCases: c.ranked.slice(0, 15), topStatutes: s.ranked.slice(0, 5), topSessions: ses.ranked.slice(0, 4) }),
  );
  const sessionIds = sessions.ranked.slice(0, 4);
  let caseRanking = cases.ranked;
  const allHits: Hit[] = [...cases.hits, ...statutes.hits, ...sessions.hits];
  const graphReasons = new Map<string, string[]>();
  let pastPhrases: PastPhrase[] = [];

  // 3. Walk the knowledge graph: what did past searchers find, and what is connected to our top cases?
  if (useGraph) {
    try {
      const [fromSessions, phrases, fromNeighbours, fromIssues] = await timed(
        steps,
        "graph_expand",
        () =>
          Promise.all([
            leadsFromSessions(sessionIds),
            phrasesFromSessions(sessionIds),
            leadsFromNeighbours(caseRanking.slice(0, 5)),
            leadsFromIssues(analysis.legal_issues),
          ]),
        ([a, p, b, c]) => ({ fromSessions: a, phrases: p.length, fromNeighbours: b, fromIssues: c }),
      );
      pastPhrases = phrases;
      const leads: GraphLead[] = [...fromSessions, ...fromNeighbours, ...fromIssues].filter((l) => l.docId.startsWith("C"));
      for (const l of leads) graphReasons.set(l.docId, [...(graphReasons.get(l.docId) ?? []), l.reason]);
      const graphRank = [...leads].sort((a, b) => b.weight - a.weight).map((l) => l.docId);
      const sessionRank = fromSessions.filter((l) => l.docId.startsWith("C")).map((l) => l.docId);
      caseRanking = rrf([caseRanking, graphRank, sessionRank]);
    } catch (err) {
      steps.push({ name: "graph_expand", ms: 0, detail: { error: String(err) } });
    }
  }

  // Context: best chunks for the top cases (+ a lead chunk for graph-only finds), statutes, sessions.
  const buildContext = async (ranking: string[]) => {
    const top = ranking.slice(0, 12);
    const missing = top.filter((d) => !allHits.some((h) => h.docId === d));
    allHits.push(...(await leadChunks(missing)));
    const items: ContextItem[] = [];
    for (const d of top)
      for (const h of bestChunks(allHits, d, 2)) items.push({ hit: h, how: [...h.sources, ...(graphReasons.get(d) ?? [])] });
    for (const d of statutes.ranked.slice(0, 4)) for (const h of bestChunks(allHits, d, 1)) items.push({ hit: h, how: h.sources });
    for (const d of sessionIds) for (const h of bestChunks(allHits, d, 1)) items.push({ hit: h, how: h.sources });
    return items;
  };

  // 4. Corrective RAG: grade the top cases; if too few are on point, re-query once with better terms.
  if (useGrading) {
    const grade = async () => {
      const top = caseRanking.slice(0, 12);
      if (top.length === 0) return { grades: [], sufficient: false, rewritten_query: analysis.matter_summary };
      await buildContext(caseRanking);
      const listing = top
        .map((d) => `${d}: ${excerpt(bestChunks(allHits, d, 1)[0]?.content ?? "", 600)}`)
        .join("\n\n");
      const r = await generateJSON(gradePrompt(analysis.matter_summary, analysis.legal_issues, listing), GradeSchema, { model: "fast" });
      usage.push(r.usage);
      return r.data;
    };
    let g = await timed(steps, "grade", grade, (x) => x);
    if (!g.sufficient && g.rewritten_query) {
      const [emb] = await embed([g.rewritten_query], "RETRIEVAL_QUERY");
      const extra = await timed(
        steps,
        "corrective_retrieve",
        () => multiSearch([{ text: g.rewritten_query, emb }], "case", mode, 40),
        (r) => ({ query: g.rewritten_query, top: r.ranked.slice(0, 10) }),
      );
      allHits.push(...extra.hits);
      caseRanking = rrf([caseRanking, extra.ranked]);
      g = await timed(steps, "regrade", grade, (x) => x);
    }
    // Rerank: LLM grade first, fused retrieval rank as tie-breaker; drop cases graded 0.
    const gradeOf = new Map(g.grades.map((x) => [x.id, x.relevance]));
    const pos = new Map(caseRanking.map((d, i) => [d, i]));
    const graded = caseRanking.filter((d) => gradeOf.has(d));
    graded.sort((a, b) => gradeOf.get(b)! - gradeOf.get(a)! || pos.get(a)! - pos.get(b)!);
    caseRanking = [...graded.filter((d) => gradeOf.get(d)! > 0), ...caseRanking.filter((d) => !gradeOf.has(d)), ...graded.filter((d) => gradeOf.get(d) === 0)];
  }

  const context = await buildContext(caseRanking);
  const base = { question, analysis, rankedCases: caseRanking, rankedStatutes: statutes.ranked, context, pastPhrases, sessionIds };

  if (!generate) {
    return { ...base, answer: null, verification: null, steps, usage, latencyMs: Date.now() - t0 };
  }

  // 5. Generate the answer from numbered, provenance-tagged sources.
  const contextText = context
    .map((c) => `[${c.hit.docId} #${c.hit.chunkId}] (found via: ${c.how.join("; ") || "lookup"})\n${excerpt(c.hit.content, 1500)}`)
    .join("\n\n---\n\n");
  const phraseText = pastPhrases.map((p) => `${p.sessionId} | ${p.phrase} | ${p.productive}`).join("\n");
  const raw = await timed(
    steps,
    "generate",
    async () => {
      const r = await generateJSON(answerPrompt(question, analysis, contextText, phraseText), AnswerSchema, {
        system: SYSTEM_LEGAL_ASSISTANT,
        temperature: 0.3,
      });
      usage.push(r.usage);
      return r.data;
    },
    () => "ok",
  );

  // 6. Verify: every id the model cites must exist in the context (blocks hallucinated cases).
  const { answer, verification } = verifyAnswer(raw, context);
  steps.push({ name: "verify", ms: 0, detail: verification });

  return { ...base, answer, verification, steps, usage, latencyMs: Date.now() - t0 };
}

export function verifyAnswer(raw: Answer, context: ContextItem[]) {
  const docIds = new Set(context.map((c) => c.hit.docId));
  const chunkIds = new Set(context.map((c) => c.hit.chunkId));
  const removed: string[] = [];

  const similar_cases = raw.similar_cases.filter((c) => {
    const ok = docIds.has(c.case_id) && c.case_id.startsWith("C");
    if (!ok) removed.push(`case ${c.case_id}`);
    return ok;
  });
  for (const c of similar_cases) {
    const bad = c.chunk_ids.filter((id) => !chunkIds.has(id));
    if (bad.length) removed.push(...bad.map((b) => `chunk ${b} on ${c.case_id}`));
    c.chunk_ids = c.chunk_ids.filter((id) => chunkIds.has(id));
  }
  const statutes = raw.statutes.filter((s) => {
    const ok = docIds.has(s.statute_id);
    if (!ok) removed.push(`statute ${s.statute_id}`);
    return ok;
  });
  const search_phrases = raw.search_phrases.map((p) => ({ ...p, source_ids: p.source_ids.filter((id) => docIds.has(id)) }));

  const total = raw.similar_cases.length;
  return {
    answer: { ...raw, similar_cases, statutes, search_phrases },
    verification: { removed, groundedCaseRatio: total ? similar_cases.length / total : 1 },
  };
}
