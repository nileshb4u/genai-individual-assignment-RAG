import { randomUUID } from "node:crypto";
import type { AgentResult } from "./agent";
import { config } from "./config";
import { db, must } from "./db";
import { writeProvenance } from "./graph";

/**
 * Stores the full trace (Supabase) and the provenance sub-graph (Neo4j) for one answer.
 * Failures here are logged, never shown to the user as an answer failure.
 */
export async function persistTrace(r: AgentResult): Promise<string> {
  const id = randomUUID();
  const a = r.answer;
  const citedChunks = new Set<number>(a?.similar_cases.flatMap((c) => c.chunk_ids) ?? []);
  const citedDocs = new Set<string>([
    ...(a?.similar_cases.map((c) => c.case_id) ?? []),
    ...(a?.statutes.map((s) => s.statute_id) ?? []),
  ]);
  const chunkDoc = new Map(r.context.map((c) => [c.hit.chunkId, c.hit.docId]));

  try {
    must(
      await db().from("answer_traces").insert({
        id,
        question: r.question,
        answer: a ?? {},
        steps: r.steps,
        cited_chunk_ids: [...citedChunks],
        cited_doc_ids: [...citedDocs],
        latency_ms: r.latencyMs,
        input_tokens: r.usage.reduce((s, u) => s + u.inputTokens, 0),
        output_tokens: r.usage.reduce((s, u) => s + u.outputTokens, 0),
      }),
      "insert trace",
    );
  } catch (err) {
    console.error("[trace] supabase", err);
  }

  if (config.neo4j.enabled() && a) {
    try {
      await writeProvenance({
        answerId: id,
        question: r.question.slice(0, 500),
        chunks: [...citedChunks].map((cid) => ({ id: cid, docId: chunkDoc.get(cid) ?? "" })),
        docIds: [...citedDocs],
        phrases: a.search_phrases.map((p) => p.phrase),
        sessionIds: r.sessionIds,
      });
    } catch (err) {
      console.error("[trace] neo4j", err);
    }
  }
  return id;
}
