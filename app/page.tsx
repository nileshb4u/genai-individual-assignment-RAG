"use client";

import { useState } from "react";
import type { Answer } from "@/lib/prompts";

interface Source { docId: string; chunkId: number; kind: string; how: string[]; excerpt: string }
interface Result {
  traceId: string;
  answer: Answer;
  verification: { removed: string[]; groundedCaseRatio: number };
  sources: Source[];
  steps: { name: string; ms: number }[];
  latencyMs: number;
  tokens: { input: number; output: number };
}

const SAMPLE = `I have no idea how to find related cases for this filing. Can you help me get started, with some search phrases?

Filing: The appellant was convicted under Section 304B IPC for the death of his wife within four years of marriage. She died of burn injuries at the matrimonial home. Her father deposed that the appellant repeatedly demanded money to start a business and beat her when the demand was not met. The defence argues the death was accidental, that no demand was made "soon before" the death, and that the dying declaration recorded by the doctor is unreliable.`;

export default function Home() {
  const [q, setQ] = useState(SAMPLE);
  const [useGraph, setUseGraph] = useState(true);
  const [useGrading, setUseGrading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<Result | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  async function ask() {
    setLoading(true);
    setErr("");
    setRes(null);
    try {
      const r = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, useGraph, useGrading }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.statusText);
      setRes(j);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setLoading(false);
    }
  }

  const Ref = ({ id }: { id: string | number }) => (
    <button className="chip" onClick={() => setFocus(String(id))} title="Show source">
      {id}
    </button>
  );
  const isFocused = (s: Source) => focus === s.docId || focus === String(s.chunkId);

  return (
    <main>
      <h1>Precedent Finder</h1>
      <p className="sub">Learns from past search sessions to help you start precedent research. Every claim links to its source.</p>

      <div className="panel">
        <textarea value={q} onChange={(e) => setQ(e.target.value)} placeholder="Describe the filing and what you need..." />
        <div className="row">
          <button onClick={ask} disabled={loading || q.trim().length < 10}>{loading ? "Researching..." : "Ask"}</button>
          <label><input type="checkbox" checked={useGraph} onChange={(e) => setUseGraph(e.target.checked)} /> Knowledge graph</label>
          <label><input type="checkbox" checked={useGrading} onChange={(e) => setUseGrading(e.target.checked)} /> Corrective relevance check</label>
          {err && <span className="error">{err}</span>}
        </div>
      </div>

      {res && (
        <div className="grid">
          <div>
            <div className="panel">
              <h2>Summary <span className={`badge ${res.answer.confidence}`}>{res.answer.confidence} confidence</span></h2>
              <p>{res.answer.summary}</p>
            </div>
            <div className="panel">
              <h2>Search phrases to try</h2>
              <ol>
                {res.answer.search_phrases.map((p, i) => (
                  <li key={i}>
                    <strong>{p.phrase}</strong> <span className="muted small">{p.why}</span>{" "}
                    {p.source_ids.map((s) => <Ref key={s} id={s} />)}
                  </li>
                ))}
              </ol>
            </div>
            <div className="panel">
              <h2>Similar past cases</h2>
              {res.answer.similar_cases.length === 0 && <p className="muted">No closely analogous case in the sources.</p>}
              <ul>
                {res.answer.similar_cases.map((c) => (
                  <li key={c.case_id}>
                    <Ref id={c.case_id} /> {c.why_relevant}{" "}
                    {c.chunk_ids.map((id) => <Ref key={id} id={id} />)}
                  </li>
                ))}
              </ul>
            </div>
            {res.answer.statutes.length > 0 && (
              <div className="panel">
                <h2>Statutes</h2>
                <ul>{res.answer.statutes.map((s) => <li key={s.statute_id}><Ref id={s.statute_id} /> {s.why_relevant}</li>)}</ul>
              </div>
            )}
            <div className="panel">
              <h2>Lessons from past sessions</h2>
              <ul>{res.answer.lessons_from_past_sessions.map((l, i) => <li key={i}>{l}</li>)}</ul>
              <h2 style={{ marginTop: 16 }}>Next steps</h2>
              <ul>{res.answer.next_steps.map((l, i) => <li key={i}>{l}</li>)}</ul>
              {res.answer.caveats.length > 0 && (
                <>
                  <h2 style={{ marginTop: 16 }}>Caveats</h2>
                  <ul>{res.answer.caveats.map((l, i) => <li key={i}>{l}</li>)}</ul>
                </>
              )}
            </div>
          </div>

          <div>
            <div className="panel small">
              <h2>Trace</h2>
              <div className="steps">{res.steps.map((s, i) => <span key={i} className="step">{s.name} {s.ms} ms</span>)}</div>
              <p className="muted">
                Total {(res.latencyMs / 1000).toFixed(1)} s · {res.tokens.input.toLocaleString()} in / {res.tokens.output.toLocaleString()} out tokens ·
                grounded cases {Math.round(res.verification.groundedCaseRatio * 100)}%
                {res.verification.removed.length > 0 && <> · removed unsupported: {res.verification.removed.join(", ")}</>}
              </p>
              <p className="muted">Trace id <code>{res.traceId}</code> (Supabase answer_traces, Neo4j :Answer)</p>
            </div>
            <div className="panel">
              <h2>Sources {focus && <button className="ghost" onClick={() => setFocus(null)}>show all</button>}</h2>
              {res.sources.filter((s) => !focus || isFocused(s)).map((s) => (
                <div key={s.chunkId} className={`source ${isFocused(s) ? "active" : ""}`}>
                  <strong>{s.docId}</strong> <span className="muted small">#{s.chunkId} · {s.kind}</span>
                  <div className="small muted">found via: {s.how.join("; ") || "lookup"}</div>
                  <div className="excerpt">{s.excerpt}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
