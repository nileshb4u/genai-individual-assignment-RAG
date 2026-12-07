/**
 * Every prompt the system uses, in one file, so they can be quoted in the report
 * and tuned without touching the pipeline code.
 */
import { z } from "zod";

export const SYSTEM_LEGAL_ASSISTANT = `You are a research assistant for new legal assistants at an Indian law firm.
You help them find prior Supreme Court of India judgments and statutes relevant to a new matter.
Rules:
- Use ONLY the numbered sources you are given. Never invent case names, citations, sections or holdings.
- Every case, statute or past-session insight you mention must carry its source id, e.g. [C123] or [SES-AILA_Q7-2].
- If the sources are not enough, say so plainly and suggest what to search next.
- You assist research; you do not give legal advice or predict outcomes.`;

// ---------- 1. Query analysis (router + decomposition) ----------

export const AnalysisSchema = z.object({
  intent: z.enum(["search_phrases", "similar_cases", "statutes", "general"]),
  matter_summary: z.string().describe("2-3 sentence neutral summary of the facts"),
  legal_issues: z.array(z.string()).describe("3-6 short legal issue labels, e.g. 'dowry death', 'common intention'"),
  provisions: z.array(z.string()).describe("statute sections that probably apply, e.g. 'Section 304B IPC'"),
  sub_queries: z.array(z.string()).describe("2-4 focused search queries, each under 15 words"),
});
export type Analysis = z.infer<typeof AnalysisSchema>;

export const analysisPrompt = (question: string) => `Analyse this request from a legal assistant.

REQUEST:
"""${question}"""

1. intent: "search_phrases" if they want help with how/what to search, "similar_cases" if they want precedents,
   "statutes" if they want applicable law, else "general".
2. Summarise the matter facts neutrally (no names).
3. List the legal issues and the Indian statute provisions that probably apply.
4. Write 2-4 short, distinct search queries a skilled researcher would run (vary the angle: offence, defence, procedure, evidence).
Return JSON only.`;

// ---------- 2. Corrective check (CRAG-style) ----------

export const GradeSchema = z.object({
  grades: z.array(
    z.object({
      id: z.string(),
      relevance: z.number().int().min(0).max(3).describe("0 unrelated, 1 same area, 2 similar issue, 3 closely analogous facts and issue"),
    }),
  ),
  sufficient: z.boolean().describe("true if at least 3 sources score 2 or more"),
  rewritten_query: z.string().describe("a better search query if not sufficient, else empty"),
});

export const gradePrompt = (summary: string, issues: string[], sources: string) => `You are screening search results for a legal research task.

MATTER: ${summary}
ISSUES: ${issues.join("; ")}

SOURCES (id: excerpt):
${sources}

Score each source 0-3 for how useful it is as a precedent or statute for this matter.
Then decide whether the set is sufficient; if not, write one improved search query using different legal terms.
Return JSON only.`;

// ---------- 3. Answer generation ----------

export const AnswerSchema = z.object({
  summary: z.string().describe("3-5 sentence orientation for the assistant, with source ids"),
  search_phrases: z
    .array(
      z.object({
        phrase: z.string(),
        why: z.string(),
        source_ids: z.array(z.string()).describe("sessions or cases that justify this phrase"),
      }),
    )
    .describe("5-8 search phrases to try, best first"),
  similar_cases: z.array(
    z.object({
      case_id: z.string(),
      why_relevant: z.string(),
      chunk_ids: z.array(z.number()).describe("ids of the excerpts that support this"),
    }),
  ),
  statutes: z.array(z.object({ statute_id: z.string(), why_relevant: z.string() })),
  lessons_from_past_sessions: z.array(z.string()).describe("dead ends to avoid and tactics that worked, each with a session id"),
  next_steps: z.array(z.string()),
  confidence: z.enum(["high", "medium", "low"]),
  caveats: z.array(z.string()),
});
export type Answer = z.infer<typeof AnswerSchema>;

export const answerPrompt = (question: string, analysis: Analysis, context: string, pastPhrases: string) => `REQUEST FROM A NEW LEGAL ASSISTANT:
"""${question}"""

MATTER SUMMARY: ${analysis.matter_summary}
ISSUES: ${analysis.legal_issues.join("; ")}

SEARCH PHRASES USED IN SIMILAR PAST SESSIONS (session id | phrase | relevant cases it surfaced):
${pastPhrases || "(none found)"}

SOURCES. Each starts with [doc_id #chunk_id] and how it was found:
${context}

Write a research starter pack:
- search_phrases: prefer phrases that were productive in past sessions; adapt them to this matter; add new ones only if needed.
- similar_cases: only cases from the SOURCES that are genuinely analogous; cite the chunk ids you relied on.
- statutes: only statute ids (S...) present in the SOURCES.
- lessons_from_past_sessions: what experienced searchers learned (cite session ids).
- confidence: low if few sources are clearly on point.
Use only ids that appear in the SOURCES. Return JSON only.`;

// ---------- 4. Knowledge-base construction ----------

export const ExtractionSchema = z.object({
  summary: z.string().describe("2 sentence summary of facts and holding"),
  legal_issues: z.array(z.string()).describe("3-6 short, reusable issue labels in lower case"),
  outcome: z.string().describe("e.g. 'appeal allowed', 'conviction upheld'"),
});

export const extractionPrompt = (caseText: string) => `Read this Indian Supreme Court judgment excerpt and extract structured metadata.
Issue labels must be short and reusable across cases (e.g. "dying declaration", "dowry death", "right of private defence").

JUDGMENT:
"""${caseText}"""
Return JSON only.`;

export const SessionSchema = z.object({
  practice_area: z.string(),
  legal_issues: z.array(z.string()),
  search_steps: z
    .array(
      z.object({
        query: z.string(),
        filters: z.record(z.string(), z.string()),
        results: z.array(z.string()),
        marked_relevant: z.array(z.string()),
        note: z.string(),
      }),
    )
    .min(3)
    .max(7),
  dead_ends: z.array(z.string()),
  time_spent_min: z.number(),
  expert_notes: z.string(),
});

export const sessionPrompt = (
  level: string,
  matter: string,
  relevant: string,
  distractors: string,
) => `Simulate the search log of a ${level.replace("_", " ")} at an Indian law firm researching precedents for a new matter.

MATTER FACTS:
"""${matter}"""

DOCUMENTS THAT TURNED OUT TO BE RELEVANT (id: excerpt):
${relevant}

DOCUMENTS THAT LOOKED RELATED BUT WERE NOT USEFUL (id: excerpt):
${distractors}

Write 3-7 realistic search steps in order. Each step: the exact query typed into a case-law search engine,
optional filters (court, years, act), the ids it returned (taken only from the two lists above), which were marked relevant,
and a one-line note on why the searcher changed approach.
A junior makes more broad or misdirected searches; an associate uses precise legal terms and sections early.
By the end, every relevant document must have been found. Include dead ends and an expert note on what worked.
Return JSON only.`;

// ---------- 5. Evaluation judges ----------

export const FaithfulnessSchema = z.object({
  claims: z.array(z.object({ claim: z.string(), supported: z.boolean() })),
  phrase_usefulness: z.number().int().min(1).max(5).describe("how useful the search phrases are for this matter"),
});

export const faithfulnessPrompt = (answer: string, context: string) => `You are auditing an AI research assistant.

ANSWER:
${answer}

SOURCES IT WAS GIVEN:
${context}

1. Split the answer's summary, similar_cases and lessons into atomic factual claims and mark each as supported
   (stated or directly implied by the sources) or not.
2. Rate the search_phrases 1-5 for usefulness to a researcher on this matter.
Return JSON only.`;
