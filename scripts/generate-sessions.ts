/**
 * Step 2: build the Knowledge Base the assignment asks for: logs of past search
 * sessions and outcomes. For each TRAIN query we simulate how researchers of
 * different seniority searched, using the AILA gold labels as the true outcome
 * and real near-miss documents (retrieved but not relevant) as dead ends.
 *
 *   npm run sessions                       # 3 sessions per train query
 *   npm run sessions -- --per-query 2 --limit 10
 */
import { flag } from "./env";
import { db, leadChunks, must } from "../lib/db";
import { embed, embedQuery, generateJSON, toPgVector } from "../lib/gemini";
import { SessionSchema, sessionPrompt } from "../lib/prompts";
import { multiSearch } from "../lib/retrieval";
import type { SearchSession } from "../lib/types";

const LEVELS: SearchSession["searcher_level"][] = ["junior_paralegal", "senior_paralegal", "associate"];
const excerpt = (s: string) => s.replace(/\s+/g, " ").slice(0, 450);

/** Text form of a session that is embedded for retrieval. */
export function sessionToText(s: SearchSession): string {
  return [
    `Past search session ${s.session_id} (${s.searcher_level.replace("_", " ")}, ${s.practice_area})`,
    `Matter: ${s.matter_summary}`,
    `Issues: ${s.legal_issues.join("; ")}`,
    ...s.search_steps.map((st) => `Step ${st.step}: "${st.query}" -> relevant: ${st.marked_relevant.join(", ") || "none"}. ${st.note}`),
    `Relevant cases: ${s.outcome.relevant_cases.join(", ")}. Statutes: ${s.outcome.relevant_statutes.join(", ") || "none"}`,
    `Dead ends: ${s.outcome.dead_ends.join("; ")}`,
    `Expert notes: ${s.outcome.expert_notes}`,
  ].join("\n");
}

async function main() {
  const perQuery = Number(flag("per-query", "3"));
  const limit = Number(flag("limit", "0"));

  let queries = must(await db().from("aila_queries").select("id, text").eq("split", "train").order("id"), "train queries") as { id: string; text: string }[];
  if (limit) queries = queries.slice(0, limit);
  const qrels = must(await db().from("qrels").select("query_id, doc_id"), "qrels") as { query_id: string; doc_id: string }[];
  const existing = new Set((must(await db().from("search_sessions").select("id"), "sessions") as { id: string }[]).map((r) => r.id));

  for (const q of queries) {
    const gold = qrels.filter((r) => r.query_id === q.id).map((r) => r.doc_id);
    const goldCases = gold.filter((d) => d.startsWith("C"));
    const goldStatutes = gold.filter((d) => d.startsWith("S"));
    if (!gold.length) continue;

    // Near misses: highly ranked by plain retrieval but not relevant.
    const emb = await embedQuery(q.text);
    const near = await multiSearch([{ text: q.text, emb }], "case", "hybrid", 30);
    const distractorIds = near.ranked.filter((d) => !gold.includes(d)).slice(0, 6);
    const leads = await leadChunks([...gold, ...distractorIds]);
    const ex = (ids: string[]) => ids.map((id) => `${id}: ${excerpt(leads.find((l) => l.docId === id)?.content ?? "")}`).join("\n");

    for (let v = 0; v < perQuery; v++) {
      const id = `SES-${q.id}-${v + 1}`;
      if (existing.has(id)) continue;
      const level = LEVELS[v % LEVELS.length];
      const { data } = await generateJSON(sessionPrompt(level, q.text, ex(gold), ex(distractorIds)), SessionSchema, {
        model: "fast",
        temperature: 0.8,
      });

      // Enforce invariants: only real ids, and the outcome equals the gold labels.
      const allowed = new Set([...gold, ...distractorIds]);
      const steps = data.search_steps.map((s, i) => {
        const results = s.results.filter((r) => allowed.has(r));
        return { step: i + 1, query: s.query, filters: s.filters, results, marked_relevant: s.marked_relevant.filter((r) => gold.includes(r) && results.includes(r)), note: s.note };
      });
      const found = new Set(steps.flatMap((s) => s.marked_relevant));
      const missed = gold.filter((g) => !found.has(g));
      if (missed.length) {
        const last = steps[steps.length - 1];
        last.results = [...new Set([...last.results, ...missed])];
        last.marked_relevant = [...new Set([...last.marked_relevant, ...missed])];
      }

      const session: SearchSession = {
        session_id: id,
        query_id: q.id,
        matter_summary: q.text.slice(0, 1500),
        practice_area: data.practice_area,
        legal_issues: data.legal_issues,
        searcher_level: level,
        search_steps: steps,
        outcome: {
          relevant_cases: goldCases,
          relevant_statutes: goldStatutes,
          dead_ends: data.dead_ends,
          time_spent_min: Math.round(data.time_spent_min),
          expert_notes: data.expert_notes,
        },
      };

      const text = sessionToText(session);
      const [vec] = await embed([text], "RETRIEVAL_DOCUMENT");
      must(await db().from("search_sessions").upsert({ id, query_id: q.id, data: session }), "save session");
      must(
        await db().from("documents").upsert({
          id,
          kind: "session",
          title: `Search session for ${q.id} (${level})`,
          storage_path: null,
          metadata: { query_id: q.id, level },
        }),
        "save session doc",
      );
      must(
        await db().from("chunks").upsert({ doc_id: id, kind: "session", chunk_index: 0, content: text, embedding: toPgVector(vec) }, { onConflict: "doc_id,chunk_index" }),
        "save session chunk",
      );
      console.log(`${id}: ${steps.length} steps, ${goldCases.length} relevant cases`);
    }
  }
  console.log("Sessions complete.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
