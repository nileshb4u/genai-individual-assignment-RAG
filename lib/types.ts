export type DocKind = "case" | "statute" | "session";

export interface AilaDoc {
  id: string; // e.g. C123 or S45
  kind: "case" | "statute";
  title: string;
  text: string;
  sourceFile: string;
}

export interface AilaQuery {
  id: string; // e.g. AILA_Q1
  text: string;
}

export interface Qrel {
  queryId: string;
  docId: string;
  relevance: number;
}

export interface Chunk {
  docId: string;
  kind: DocKind;
  chunkIndex: number;
  content: string;
}

/** One retrieved chunk, with where it came from (needed for traceability). */
export interface Hit {
  chunkId: number;
  docId: string;
  kind: DocKind;
  content: string;
  score: number;
  sources: string[]; // e.g. ["keyword","vector"] or ["graph:session S-12"]
}

/** A synthetic log of a past search session: the KB the assignment asks for. */
export interface SearchSession {
  session_id: string;
  query_id: string;
  matter_summary: string;
  practice_area: string;
  legal_issues: string[];
  searcher_level: "junior_paralegal" | "senior_paralegal" | "associate";
  search_steps: {
    step: number;
    query: string;
    filters: Record<string, string>;
    results: string[];
    marked_relevant: string[];
    note: string;
  }[];
  outcome: {
    relevant_cases: string[];
    relevant_statutes: string[];
    dead_ends: string[];
    time_spent_min: number;
    expert_notes: string;
  };
}
