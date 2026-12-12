import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { persistTrace } from "@/lib/trace";

export const runtime = "nodejs";
// Several Gemini calls in sequence; allow up to 60s on Vercel.
export const maxDuration = 60;

const Body = z.object({
  question: z.string().min(10).max(8000),
  useGraph: z.boolean().optional(),
  useGrading: z.boolean().optional(),
});

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Send { question: string } (10-8000 characters)." }, { status: 400 });
  }
  try {
    const result = await runAgent(parsed.data.question, {
      useGraph: parsed.data.useGraph,
      useGrading: parsed.data.useGrading,
    });
    const traceId = await persistTrace(result);
    return NextResponse.json({
      traceId,
      answer: result.answer,
      verification: result.verification,
      analysis: result.analysis,
      sources: result.context.map((c) => ({
        docId: c.hit.docId,
        chunkId: c.hit.chunkId,
        kind: c.hit.kind,
        how: c.how,
        excerpt: c.hit.content.slice(0, 700),
      })),
      pastPhrases: result.pastPhrases,
      sessionIds: result.sessionIds,
      rankedCases: result.rankedCases.slice(0, 15),
      grades: lastGrades(result.steps),
      graphLeads: result.graphLeads.slice(0, 40).map((l) => ({ docId: l.docId, reason: l.reason, weight: l.weight, edges: l.edges ?? [] })),
      steps: result.steps.map((s) => ({ name: s.name, ms: s.ms, error: errorOf(s.detail) })),
      latencyMs: result.latencyMs,
      tokens: {
        input: result.usage.reduce((s, u) => s + u.inputTokens, 0),
        output: result.usage.reduce((s, u) => s + u.outputTokens, 0),
      },
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "The assistant failed to answer. Check the server logs." }, { status: 500 });
  }
}

/** Relevance grades (0-3) from the last corrective check, for the case score chart. */
function lastGrades(steps: { name: string; detail: unknown }[]): { id: string; relevance: number }[] {
  const g = [...steps].reverse().find((s) => s.name === "grade" || s.name === "regrade");
  const d = g?.detail as { grades?: { id: string; relevance: number }[] } | undefined;
  return d?.grades ?? [];
}

function errorOf(detail: unknown): string | undefined {
  return detail && typeof detail === "object" && "error" in detail ? String((detail as { error: unknown }).error) : undefined;
}
