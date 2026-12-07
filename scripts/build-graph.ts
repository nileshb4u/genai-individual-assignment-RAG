/**
 * Step 3: build the Neo4j knowledge graph from Supabase.
 * Test-split relevance labels are never written, so the graph cannot leak eval answers.
 *
 *   npm run graph                     # nodes + edges, LLM issue tags for 300 cases
 *   npm run graph -- --extract 1000   # tag more cases (resumable, rate-limited by the free tier)
 *   npm run graph -- --extract 0      # skip LLM tagging
 */
import fs from "node:fs";
import { flag, pool } from "./env";
import { db, must } from "../lib/db";
import { generateJSON } from "../lib/gemini";
import { closeGraph, cypher } from "../lib/graph";
import { ExtractionSchema, extractionPrompt } from "../lib/prompts";
import type { SearchSession } from "../lib/types";

interface DocRow {
  id: string;
  kind: string;
  title: string | null;
  metadata: { provisions?: string[]; legal_issues?: string[]; summary?: string; outcome?: string };
}

async function fetchAll<T>(table: string, columns: string, filter?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db().from(table).select(columns).range(from, from + 999);
    if (filter) q = filter(q);
    const rows = must(await q, `fetch ${table}`) as T[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function applySchema(file = "neo4j/schema.cypher") {
  const statements = fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of statements) await cypher(s);
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

async function main() {
  await applySchema();
  const docs = await fetchAll<DocRow>("documents", "id, kind, title, metadata", (q) => q.in("kind", ["case", "statute"]));
  const queries = await fetchAll<{ id: string; split: string }>("aila_queries", "id, split");
  const qrels = await fetchAll<{ query_id: string; doc_id: string }>("qrels", "query_id, doc_id");
  const sessions = await fetchAll<{ id: string; data: SearchSession }>("search_sessions", "id, data");
  console.log(`docs ${docs.length}, queries ${queries.length}, sessions ${sessions.length}`);

  // 1. LLM issue tagging for cases (resumable via documents.metadata).
  const extractN = Number(flag("extract", "300"));
  if (extractN > 0) {
    const train = new Set(queries.filter((q) => q.split === "train").map((q) => q.id));
    const priority = new Set([
      ...qrels.filter((r) => train.has(r.query_id)).map((r) => r.doc_id),
      ...sessions.flatMap((s) => s.data.search_steps.flatMap((st) => st.results)),
    ]);
    const cases = docs.filter((d) => d.kind === "case" && !d.metadata.legal_issues);
    const todo = [...cases.filter((d) => priority.has(d.id)), ...cases.filter((d) => !priority.has(d.id))].slice(0, extractN);
    console.log(`Tagging ${todo.length} cases with legal issues`);
    let n = 0;
    await pool(todo, 4, async (d) => {
      const chunks = must(
        await db().from("chunks").select("content").eq("doc_id", d.id).order("chunk_index").limit(4),
        "chunks",
      ) as { content: string }[];
      try {
        const { data } = await generateJSON(extractionPrompt(chunks.map((c) => c.content).join("\n").slice(0, 7000)), ExtractionSchema, { model: "fast" });
        d.metadata = { ...d.metadata, legal_issues: data.legal_issues.map(norm), summary: data.summary, outcome: data.outcome };
        must(await db().from("documents").update({ metadata: d.metadata }).eq("id", d.id), "save tags");
      } catch (err) {
        console.warn(`tag ${d.id}: ${String(err).slice(0, 120)}`);
      }
      if (++n % 25 === 0) console.log(`tagged ${n}/${todo.length}`);
    });
  }

  // 2. Nodes
  const batch = async (q: string, rows: unknown[], size = 500) => {
    for (let i = 0; i < rows.length; i += size) await cypher(q, { rows: rows.slice(i, i + size) });
  };
  const caseRows = docs.filter((d) => d.kind === "case").map((d) => ({ id: d.id, title: d.title ?? d.id, summary: d.metadata.summary ?? "", outcome: d.metadata.outcome ?? "" }));
  await batch(`UNWIND $rows AS r MERGE (c:Case {id: r.id}) SET c.title = r.title, c.summary = r.summary, c.outcome = r.outcome`, caseRows);
  const statuteRows = docs.filter((d) => d.kind === "statute").map((d) => ({ id: d.id, title: d.title ?? d.id }));
  await batch(`UNWIND $rows AS r MERGE (s:Statute {id: r.id}) SET s.title = r.title`, statuteRows);
  await batch(`UNWIND $rows AS r MERGE (q:Query {id: r.id}) SET q.split = r.split`, queries);

  // 3. Case -> Provision (regex) and Case -> Issue (LLM tags)
  const mentions = docs.flatMap((d) => (d.metadata.provisions ?? []).map((p) => ({ id: d.id, p })));
  await batch(`UNWIND $rows AS r MATCH (c:Case {id: r.id}) MERGE (p:Provision {name: r.p}) MERGE (c)-[:MENTIONS]->(p)`, mentions);
  const about = docs.flatMap((d) => (d.metadata.legal_issues ?? []).map((i) => ({ id: d.id, i })));
  await batch(`UNWIND $rows AS r MATCH (c:Case {id: r.id}) MERGE (x:Issue {name: r.i}) MERGE (c)-[:ABOUT]->(x)`, about);

  // 4. Gold labels: TRAIN split only.
  const split = new Map(queries.map((q) => [q.id, q.split]));
  const trainQrels = qrels.filter((r) => split.get(r.query_id) === "train");
  await batch(
    `UNWIND $rows AS r MATCH (q:Query {id: r.query_id})
     OPTIONAL MATCH (c:Case {id: r.doc_id}) OPTIONAL MATCH (s:Statute {id: r.doc_id})
     FOREACH (_ IN CASE WHEN c IS NULL THEN [] ELSE [1] END | MERGE (q)-[:RELEVANT_CASE]->(c))
     FOREACH (_ IN CASE WHEN s IS NULL THEN [] ELSE [1] END | MERGE (q)-[:RELEVANT_STATUTE]->(s))`,
    trainQrels,
  );

  // 5. Search sessions: the KB as a graph.
  for (const { id, data: s } of sessions) {
    await cypher(
      `MERGE (ses:Session {id: $id})
         SET ses.level = $level, ses.practice_area = $area, ses.minutes = $minutes, ses.notes = $notes
       WITH ses MATCH (q:Query {id: $qid}) MERGE (ses)-[:FOR_QUERY]->(q)
       WITH ses
       FOREACH (i IN $issues | MERGE (x:Issue {name: i}) MERGE (ses)-[:ABOUT]->(x))`,
      { id, level: s.searcher_level, area: s.practice_area, minutes: s.outcome.time_spent_min, notes: s.outcome.expert_notes, qid: s.query_id, issues: s.legal_issues.map(norm) },
    );
    await cypher(
      `UNWIND $steps AS st
       MATCH (ses:Session {id: $id})
       MERGE (p:Phrase {text: st.query})
       MERGE (ses)-[t:TRIED]->(p) SET t.step = st.step, t.note = st.note
       WITH p, st
       UNWIND st.results AS rid
         MATCH (d) WHERE (d:Case OR d:Statute) AND d.id = rid
         MERGE (p)-[:SURFACED]->(d)`,
      { id, steps: s.search_steps.map((st) => ({ step: st.step, query: norm(st.query), note: st.note, results: st.results })) },
    );
    await cypher(
      `MATCH (ses:Session {id: $id})
       UNWIND $ids AS did
         MATCH (d) WHERE (d:Case OR d:Statute) AND d.id = did
         MERGE (ses)-[:FOUND_RELEVANT]->(d)`,
      { id, ids: [...s.outcome.relevant_cases, ...s.outcome.relevant_statutes] },
    );
  }

  const counts = await cypher<{ label: string; n: number }>(`MATCH (n) RETURN labels(n)[0] AS label, count(*) AS n ORDER BY n DESC`);
  console.table(counts);
  await closeGraph();
}

main().catch(async (e) => {
  console.error(e);
  await closeGraph();
  process.exit(1);
});
