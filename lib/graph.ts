import neo4j, { type Driver } from "neo4j-driver";
import { config } from "./config";

let driver: Driver | null = null;

export function graph(): Driver {
  if (!driver)
    driver = neo4j.driver(config.neo4j.uri(), neo4j.auth.basic(config.neo4j.user(), config.neo4j.password()), {
      disableLosslessIntegers: true,
    });
  return driver;
}

export async function closeGraph() {
  await driver?.close();
  driver = null;
}

export async function cypher<T = Record<string, unknown>>(query: string, params: Record<string, unknown> = {}): Promise<T[]> {
  const res = await graph().executeQuery(query, params);
  return res.records.map((r) => r.toObject() as T);
}

/** One hop of a graph path, kept structured so the UI can draw it. */
export interface GraphEdge {
  from: string;
  to: string;
  rel: string;
  toType?: "Issue" | "Provision" | "Phrase" | "Case" | "Statute" | "Session";
}

/** A document found by walking the graph, with the path that justifies it. */
export interface GraphLead {
  docId: string;
  reason: string; // human-readable path, shown in the UI and stored in the trace
  weight: number;
  edges?: GraphEdge[];
}

export interface PastPhrase {
  sessionId: string;
  phrase: string;
  step: number;
  productive: number; // how many relevant cases this phrase surfaced in that session
}

/** Cases and statutes that past searchers marked relevant in the given sessions. */
export async function leadsFromSessions(sessionIds: string[]): Promise<GraphLead[]> {
  if (!sessionIds.length) return [];
  const rows = await cypher<{ id: string; sessions: string[]; n: number }>(
    `MATCH (s:Session)-[:FOUND_RELEVANT]->(d) WHERE s.id IN $ids
     RETURN d.id AS id, collect(DISTINCT s.id)[..3] AS sessions, count(DISTINCT s) AS n
     ORDER BY n DESC LIMIT 40`,
    { ids: sessionIds },
  );
  return rows.map((r) => ({
    docId: r.id,
    reason: `Session ${r.sessions.join(", ")} -[FOUND_RELEVANT]-> ${r.id}`,
    weight: 1 + r.n,
    edges: r.sessions.map((s) => ({ from: s, to: r.id, rel: "FOUND_RELEVANT" })),
  }));
}

/** Search phrases used in similar past sessions, ranked by how productive they were. */
export async function phrasesFromSessions(sessionIds: string[]): Promise<PastPhrase[]> {
  if (!sessionIds.length) return [];
  return cypher<PastPhrase>(
    `MATCH (s:Session)-[t:TRIED]->(p:Phrase) WHERE s.id IN $ids
     OPTIONAL MATCH (p)-[:SURFACED]->(c)<-[:FOUND_RELEVANT]-(s)
     RETURN s.id AS sessionId, p.text AS phrase, t.step AS step, count(DISTINCT c) AS productive
     ORDER BY productive DESC, step ASC LIMIT 25`,
    { ids: sessionIds },
  );
}

/** Cases that share at least two provisions or legal issues with the seed cases. */
export async function leadsFromNeighbours(seedCaseIds: string[], limit = 15): Promise<GraphLead[]> {
  if (!seedCaseIds.length) return [];
  const rows = await cypher<{ id: string; seed: string; shared: number; via: string[]; viaTypes: string[] }>(
    `MATCH (s:Case)-[:MENTIONS|ABOUT]->(x)<-[:MENTIONS|ABOUT]-(c:Case)
     WHERE s.id IN $seeds AND NOT c.id IN $seeds
     WITH c, s, count(DISTINCT x) AS shared, collect(DISTINCT [coalesce(x.name, x.text), labels(x)[0]])[..3] AS pairs
     WHERE shared >= 2
     RETURN c.id AS id, s.id AS seed, shared, [p IN pairs | p[0]] AS via, [p IN pairs | p[1]] AS viaTypes
     ORDER BY shared DESC LIMIT $limit`,
    { seeds: seedCaseIds, limit: neo4j.int(limit) },
  );
  return rows.map((r) => ({
    docId: r.id,
    reason: `${r.seed} and ${r.id} share ${r.shared} provisions/issues (${r.via.join("; ")})`,
    weight: r.shared,
    edges: r.via.flatMap((v, i) => {
      const toType = r.viaTypes[i] === "Provision" ? "Provision" : "Issue";
      return [
        { from: r.seed, to: v, rel: "SHARES", toType },
        { from: r.id, to: v, rel: "SHARES", toType },
      ] as GraphEdge[];
    }),
  }));
}

/** Cases tagged with legal issues that match the question's issues (full-text match on Issue names). */
export async function leadsFromIssues(issues: string[], limit = 15): Promise<GraphLead[]> {
  if (!issues.length) return [];
  const q = issues.map((i) => i.replace(/[^\w\s]/g, " ").trim()).filter(Boolean).join(" OR ");
  if (!q) return [];
  const rows = await cypher<{ id: string; issue: string; score: number }>(
    `CALL db.index.fulltext.queryNodes('issue_ft', $q) YIELD node, score
     WITH node, score ORDER BY score DESC LIMIT 10
     MATCH (c:Case)-[:ABOUT]->(node)
     RETURN c.id AS id, node.name AS issue, max(score) AS score
     ORDER BY score DESC LIMIT $limit`,
    { q, limit: neo4j.int(limit) },
  );
  return rows.map((r) => ({
    docId: r.id,
    reason: `${r.id} -[ABOUT]-> Issue "${r.issue}"`,
    weight: r.score,
    edges: [{ from: r.id, to: r.issue, rel: "ABOUT", toType: "Issue" }],
  }));
}

export interface Provenance {
  answerId: string;
  question: string;
  chunks: { id: number; docId: string }[];
  docIds: string[];
  phrases: string[];
  sessionIds: string[];
}

/** Writes the answer's provenance sub-graph so every claim can be traced back to its sources. */
export async function writeProvenance(p: Provenance) {
  await cypher(
    `MERGE (a:Answer {id: $answerId})
       SET a.question = $question, a.created_at = datetime()
     WITH a
     UNWIND $chunks AS c
       MERGE (ch:Chunk {id: c.id}) SET ch.doc_id = c.docId
       MERGE (a)-[:SUPPORTED_BY]->(ch)
       WITH ch, c
       OPTIONAL MATCH (d) WHERE (d:Case OR d:Statute OR d:Session) AND d.id = c.docId
       FOREACH (_ IN CASE WHEN d IS NULL THEN [] ELSE [1] END | MERGE (d)-[:HAS_CHUNK]->(ch))`,
    {
      answerId: p.answerId,
      question: p.question,
      chunks: p.chunks.map((c) => ({ id: neo4j.int(c.id), docId: c.docId })),
    },
  );
  await cypher(
    `MATCH (a:Answer {id: $answerId})
     UNWIND $docIds AS did
       OPTIONAL MATCH (d) WHERE (d:Case OR d:Statute) AND d.id = did
       FOREACH (_ IN CASE WHEN d IS NULL THEN [] ELSE [1] END | MERGE (a)-[:RECOMMENDS]->(d))`,
    { answerId: p.answerId, docIds: p.docIds },
  );
  await cypher(
    `MATCH (a:Answer {id: $answerId})
     FOREACH (t IN $phrases | MERGE (ph:Phrase {text: t}) MERGE (a)-[:SUGGESTS]->(ph))
     WITH a
     UNWIND $sessionIds AS sid
       MATCH (s:Session {id: sid})
       MERGE (a)-[:USED_SESSION]->(s)`,
    { answerId: p.answerId, phrases: p.phrases, sessionIds: p.sessionIds },
  );
}
