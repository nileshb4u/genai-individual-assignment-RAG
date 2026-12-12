import type { Analysis, Answer } from "@/lib/prompts";

export interface Source {
  docId: string;
  chunkId: number;
  kind: "case" | "statute" | "session";
  how: string[];
  excerpt: string;
}

export interface UiEdge {
  from: string;
  to: string;
  rel: string;
  toType?: "Issue" | "Provision" | "Phrase" | "Case" | "Statute" | "Session";
}

export interface Result {
  traceId: string;
  answer: Answer;
  analysis: Analysis;
  verification: { removed: string[]; groundedCaseRatio: number };
  sources: Source[];
  pastPhrases: { sessionId: string; phrase: string; step: number; productive: number }[];
  sessionIds?: string[];
  rankedCases?: string[];
  grades?: { id: string; relevance: number }[];
  graphLeads?: { docId: string; reason: string; weight: number; edges: UiEdge[] }[];
  steps: { name: string; ms: number; error?: string }[];
  latencyMs: number;
  tokens: { input: number; output: number };
}

/** Where a source came from, reduced to four channels for colour coding. */
export type Channel = "keyword" | "vector" | "graph" | "session";

export function channelsOf(how: string[]): Channel[] {
  const out = new Set<Channel>();
  for (const h of how) {
    if (h.startsWith("keyword")) out.add("keyword");
    else if (h.startsWith("vector")) out.add("vector");
    else if (h.startsWith("Session")) out.add("session");
    else if (h) out.add("graph");
  }
  return [...out];
}

export const CHANNEL_LABEL: Record<Channel, string> = {
  keyword: "Keyword",
  vector: "Semantic",
  graph: "Graph walk",
  session: "Past session",
};

export const STEP_LABEL: Record<string, string> = {
  analyse: "Analyse request",
  retrieve: "Hybrid retrieval",
  graph_expand: "Graph expansion",
  grade: "Relevance check",
  corrective_retrieve: "Corrective re-query",
  regrade: "Re-check",
  generate: "Write answer",
  verify: "Verify citations",
};
