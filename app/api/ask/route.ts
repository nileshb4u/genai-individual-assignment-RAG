import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { persistTrace } from "@/lib/trace";

export const runtime = "nodejs";
// Several Gemini calls in sequence (free tier: 45-90 s with grading). Vercel Fluid compute allows
// up to 300 s on every plan; 60 s cut off full-pipeline answers with a 504.
export const maxDuration = 300;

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
      steps: result.steps.map((s) => ({ name: s.name, ms: s.ms })),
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
