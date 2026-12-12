"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { CaseBoard, Gauge, ProvenanceMix } from "./components/Charts";
import { KnowledgeGraph } from "./components/KnowledgeGraph";
import { LiveProgress, Waterfall } from "./components/Pipeline";
import { CHANNEL_LABEL, channelsOf, type Result, type Source } from "./ui-types";

const SAMPLES = [
  {
    label: "Dowry death · 304B IPC",
    text: `I have no idea how to find related cases for this filing. Can you help me get started, with some search phrases?

Filing: The appellant was convicted under Section 304B IPC for the death of his wife within four years of marriage. She died of burn injuries at the matrimonial home. Her father deposed that the appellant repeatedly demanded money to start a business and beat her when the demand was not met. The defence argues the death was accidental, that no demand was made "soon before" the death, and that the dying declaration recorded by the doctor is unreliable.`,
  },
  {
    label: "Private defence · murder",
    text: `Find similar Supreme Court cases for this matter.

The accused was convicted under Section 302 read with Section 34 IPC. During a land dispute, the deceased's group arrived armed with lathis. The accused fired a licensed gun, killing one person. The defence claims the right of private defence of person and property; the prosecution says the accused exceeded that right because the deceased had already turned to flee.`,
  },
  {
    label: "Circumstantial evidence",
    text: `Which precedents deal with a conviction based only on circumstantial evidence and "last seen together"?

The accused was last seen with the deceased child near a canal. The body was recovered two days later. Recovery of the child's slippers was made at the accused's instance under Section 27 of the Evidence Act. There is no eyewitness, and the motive alleged is a prior quarrel with the child's father.`,
  },
];

type Tab = "pack" | "graph" | "scores" | "sources" | "trace";

export default function Home() {
  const [q, setQ] = useState(SAMPLES[0].text);
  const [useGraph, setUseGraph] = useState(true);
  const [useGrading, setUseGrading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<Result | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("pack");
  const [copied, setCopied] = useState<string | null>(null);

  async function ask() {
    setLoading(true);
    setErr("");
    setRes(null);
    setFocus(null);
    try {
      const r = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, useGraph, useGrading }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.statusText);
      setRes(j);
      setTab("pack");
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setLoading(false);
    }
  }

  const openSource = (id: string) => {
    setFocus(id);
    setTab("sources");
  };
  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(text);
    setTimeout(() => setCopied((c) => (c === text ? null : c)), 1400);
  };

  const Ref = ({ id }: { id: string | number }) => {
    const s = String(id);
    const kind = /^SES/.test(s) ? "session" : /^S\d/.test(s) ? "statute" : /^C\d/.test(s) ? "case" : "chunk";
    return (
      <button className={`chip k-${kind}`} onClick={() => openSource(s)} title="Open source">
        {kind === "chunk" ? `#${s}` : s}
      </button>
    );
  };

  /** Turns "[C12]" / "[SES-AILA_Q7-2]" in model text into clickable chips. */
  const cite = (text: string): ReactNode =>
    text.split(/(\[[A-Z][\w-]*(?:\s*#\d+)?\])/g).map((part, i) => {
      const m = part.match(/^\[([A-Z][\w-]*)(?:\s*#\d+)?\]$/);
      return m ? <Ref key={i} id={m[1]} /> : <Fragment key={i}>{part}</Fragment>;
    });

  const stats = useMemo(() => {
    if (!res) return null;
    const docs = (k: Source["kind"]) => new Set(res.sources.filter((s) => s.kind === k).map((s) => s.docId)).size;
    return { cases: docs("case"), statutes: docs("statute"), sessions: docs("session") };
  }, [res]);

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <span className="logo">⚖</span>
          <div>
            <div className="brand-name">Precedent Finder</div>
            <div className="brand-sub">Agentic RAG · learns from past search sessions</div>
          </div>
        </div>
        <div className="stack">
          <span>Gemini</span>
          <span>Supabase pgvector</span>
          <span>Neo4j graph</span>
        </div>
      </header>

      <main>
        <section className="hero">
          <h1>
            Start precedent research in <em>seconds</em>, with every claim traced to its source.
          </h1>
          <p className="sub">
            Paste a filing. The agent analyses it, searches Indian Supreme Court cases and statutes, walks a knowledge graph of what
            past researchers found, checks relevance, and verifies every citation.
          </p>
        </section>

        <section className="panel composer">
          <div className="samples">
            <span className="muted small">Try:</span>
            {SAMPLES.map((s) => (
              <button key={s.label} className={`pill ${q === s.text ? "on" : ""}`} onClick={() => setQ(s.text)}>
                {s.label}
              </button>
            ))}
          </div>
          <textarea value={q} onChange={(e) => setQ(e.target.value)} placeholder="Describe the filing and what you need..." />
          <div className="row">
            <Toggle on={useGraph} set={setUseGraph} label="Knowledge graph" hint="Walk Neo4j for related cases and past sessions" />
            <Toggle on={useGrading} set={setUseGrading} label="Corrective relevance check" hint="Grade results, re-query if weak" />
            <span className="spacer" />
            <span className="muted small">{q.length.toLocaleString()} / 8,000</span>
            <button className="primary" onClick={ask} disabled={loading || q.trim().length < 10}>
              {loading ? "Researching…" : "Find precedents →"}
            </button>
          </div>
          {err && <div className="error-box">⚠ {err}</div>}
        </section>

        {loading && <LiveProgress useGraph={useGraph} useGrading={useGrading} />}

        {!loading && !res && <HowItWorks />}

        {res && stats && (
          <>
            <section className="kpis">
              <div className="kpi">
                <Gauge
                  value={res.answer.confidence === "high" ? 90 : res.answer.confidence === "medium" ? 60 : 30}
                  label="Confidence"
                  tone={res.answer.confidence === "high" ? "ok" : res.answer.confidence === "medium" ? "mid" : "warn"}
                />
                <div>
                  <div className="kpi-label">Confidence</div>
                  <div className={`kpi-value conf-${res.answer.confidence}`}>{res.answer.confidence}</div>
                </div>
              </div>
              <div className="kpi">
                <Gauge
                  value={res.verification.groundedCaseRatio * 100}
                  label="Grounded"
                  tone={res.verification.groundedCaseRatio >= 0.9 ? "ok" : res.verification.groundedCaseRatio >= 0.6 ? "mid" : "warn"}
                />
                <div>
                  <div className="kpi-label">Citations grounded</div>
                  <div className="kpi-value">
                    {res.verification.removed.length ? `${res.verification.removed.length} removed` : "all verified"}
                  </div>
                </div>
              </div>
              <div className="kpi">
                <div className="kpi-big">{(res.latencyMs / 1000).toFixed(1)}s</div>
                <div>
                  <div className="kpi-label">Latency</div>
                  <div className="kpi-value small">
                    {res.steps.length} steps · {(res.tokens.input + res.tokens.output).toLocaleString()} tokens
                  </div>
                </div>
              </div>
              <div className="kpi">
                <div className="kpi-stack">
                  <span>
                    <b>{stats.cases}</b> cases
                  </span>
                  <span>
                    <b>{stats.statutes}</b> statutes
                  </span>
                  <span>
                    <b>{stats.sessions}</b> sessions
                  </span>
                </div>
                <div className="grow">
                  <div className="kpi-label">Evidence mix</div>
                  <ProvenanceMix res={res} />
                </div>
              </div>
            </section>

            <section className="panel summary">
              <div className="summary-head">
                <h2>Orientation</h2>
                <span className="muted small">intent: {res.analysis?.intent?.replace("_", " ")}</span>
              </div>
              <p className="lead">{cite(res.answer.summary)}</p>
              {res.analysis && (
                <div className="tags">
                  {res.analysis.legal_issues.map((i) => (
                    <span key={i} className="tag issue">
                      {i}
                    </span>
                  ))}
                  {res.analysis.provisions.map((p) => (
                    <span key={p} className="tag prov">
                      § {p}
                    </span>
                  ))}
                </div>
              )}
            </section>

            <nav className="tabs" role="tablist">
              {(
                [
                  ["pack", "Research pack", res.answer.search_phrases.length + res.answer.similar_cases.length],
                  ["graph", "Evidence graph", null],
                  ["scores", "Case scores", res.rankedCases?.length ?? null],
                  ["sources", "Sources", res.sources.length],
                  ["trace", "Trace", res.steps.length],
                ] as [Tab, string, number | null][]
              ).map(([k, label, n]) => (
                <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
                  {label}
                  {n != null && <span className="count">{n}</span>}
                </button>
              ))}
            </nav>

            {tab === "pack" && (
              <div className="grid">
                <div>
                  <div className="panel">
                    <h2>Search phrases to try</h2>
                    <ol className="phrases">
                      {res.answer.search_phrases.map((p, i) => (
                        <li key={i}>
                          <span className="num">{i + 1}</span>
                          <div className="grow">
                            <div className="phrase-row">
                              <code className="phrase">{p.phrase}</code>
                              <button className="icon" onClick={() => copy(p.phrase)} title="Copy phrase">
                                {copied === p.phrase ? "✓" : "⧉"}
                              </button>
                            </div>
                            <div className="muted small">{cite(p.why)}</div>
                            <div>
                              {p.source_ids.map((s) => (
                                <Ref key={s} id={s} />
                              ))}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                  <div className="panel">
                    <h2>Similar past cases</h2>
                    {res.answer.similar_cases.length === 0 && <p className="muted">No closely analogous case in the sources.</p>}
                    <div className="cards">
                      {res.answer.similar_cases.map((c) => {
                        const g = res.grades?.find((x) => x.id === c.case_id)?.relevance;
                        return (
                          <div key={c.case_id} className="case-card">
                            <div className="case-top">
                              <Ref id={c.case_id} />
                              {g !== undefined && <span className={`grade-pill g${g}`}>grade {g}/3</span>}
                            </div>
                            <p>{cite(c.why_relevant)}</p>
                            <div className="muted small">
                              evidence:{" "}
                              {c.chunk_ids.map((id) => (
                                <Ref key={id} id={id} />
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <div>
                  {res.answer.statutes.length > 0 && (
                    <div className="panel">
                      <h2>Statutes</h2>
                      <ul className="plain">
                        {res.answer.statutes.map((s) => (
                          <li key={s.statute_id}>
                            <Ref id={s.statute_id} /> {cite(s.why_relevant)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="panel callout lessons">
                    <h2>💡 Lessons from past sessions</h2>
                    <ul className="plain">
                      {res.answer.lessons_from_past_sessions.map((l, i) => (
                        <li key={i}>{cite(l)}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="panel">
                    <h2>Next steps</h2>
                    <ul className="checklist">
                      {res.answer.next_steps.map((l, i) => (
                        <li key={i}>
                          <input type="checkbox" id={`ns${i}`} />
                          <label htmlFor={`ns${i}`}>{cite(l)}</label>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {res.answer.caveats.length > 0 && (
                    <div className="panel callout caveats">
                      <h2>⚠ Caveats</h2>
                      <ul className="plain">
                        {res.answer.caveats.map((l, i) => (
                          <li key={i}>{cite(l)}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "graph" && (
              <div className="panel">
                <h2>Evidence graph</h2>
                <p className="muted small">
                  How the answer was reached: your matter's issues, the past search sessions it resembles, and the cases and statutes reached by
                  search or by walking the Neo4j knowledge graph.
                </p>
                <KnowledgeGraph res={res} selected={focus} onSelect={setFocus} />
                {focus && <SourceList res={res} focus={focus} compact onClear={() => setFocus(null)} />}
              </div>
            )}

            {tab === "scores" && (
              <div className="grid even">
                <div className="panel">
                  <h2>Case ranking after graph fusion &amp; grading</h2>
                  <CaseBoard res={res} onOpen={openSource} />
                </div>
                <div className="panel">
                  <h2>Productive phrases from past sessions</h2>
                  <PhraseBars res={res} />
                </div>
              </div>
            )}

            {tab === "sources" && (
              <div className="panel">
                <SourceList res={res} focus={focus} onClear={() => setFocus(null)} />
              </div>
            )}

            {tab === "trace" && (
              <div className="grid even">
                <div className="panel">
                  <h2>Where the time went</h2>
                  <Waterfall res={res} />
                </div>
                <div className="panel">
                  <h2>Audit trail</h2>
                  <dl className="facts">
                    <dt>Trace id</dt>
                    <dd>
                      <code>{res.traceId}</code>
                    </dd>
                    <dt>Stored in</dt>
                    <dd>Supabase answer_traces · Neo4j (:Answer)-[:SUPPORTED_BY]-&gt;(:Chunk)</dd>
                    <dt>Tokens</dt>
                    <dd>
                      {res.tokens.input.toLocaleString()} in / {res.tokens.output.toLocaleString()} out
                    </dd>
                    <dt>Verifier</dt>
                    <dd>
                      {res.verification.removed.length === 0
                        ? "Every cited id was found in the retrieved sources."
                        : `Removed unsupported: ${res.verification.removed.join(", ")}`}
                    </dd>
                    {res.analysis?.sub_queries?.length > 0 && (
                      <>
                        <dt>Sub-queries</dt>
                        <dd>
                          <ul className="plain">
                            {res.analysis.sub_queries.map((s) => (
                              <li key={s}>
                                <code>{s}</code>
                              </li>
                            ))}
                          </ul>
                        </dd>
                      </>
                    )}
                  </dl>
                </div>
              </div>
            )}
          </>
        )}
      </main>
      <footer className="foot muted small">Research aid only, not legal advice. Data: AILA (FIRE 2019/2020), synthetic search-session logs.</footer>
    </>
  );
}

function Toggle({ on, set, label, hint }: { on: boolean; set: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="toggle" title={hint}>
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      <span className="track">
        <span className="thumb" />
      </span>
      {label}
    </label>
  );
}

function SourceList({ res, focus, compact, onClear }: { res: Result; focus: string | null; compact?: boolean; onClear: () => void }) {
  const [kind, setKind] = useState<"all" | Source["kind"]>("all");
  const isFocused = (s: Source) => focus === s.docId || focus === String(s.chunkId);
  const list = res.sources.filter((s) => (focus ? isFocused(s) : kind === "all" || s.kind === kind));
  const reasons = (res.graphLeads ?? []).filter((l) => l.docId === focus).map((l) => l.reason);
  return (
    <div className={compact ? "sources compact" : "sources"}>
      <div className="src-head">
        <h2>{focus ? `Source ${focus}` : "Sources given to the model"}</h2>
        {focus ? (
          <button className="ghost" onClick={onClear}>
            ✕ show all
          </button>
        ) : (
          <div className="seg-ctl">
            {(["all", "case", "statute", "session"] as const).map((k) => (
              <button key={k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
                {k}
              </button>
            ))}
          </div>
        )}
      </div>
      {focus && list.length === 0 && <p className="muted">This node is not one of the excerpts given to the model.</p>}
      {list.map((s) => (
        <article key={s.chunkId} className={`source k-${s.kind}`}>
          <div className="src-meta">
            <strong>{s.docId}</strong>
            <span className="muted small">
              #{s.chunkId} · {s.kind}
            </span>
            <span className="grow" />
            {channelsOf(s.how).map((c) => (
              <span key={c} className={`via-tag ch-${c}`}>
                {CHANNEL_LABEL[c]}
              </span>
            ))}
          </div>
          {s.how.length > 0 && <div className="small muted path">{s.how.join(" · ")}</div>}
          <div className="excerpt">{s.excerpt}</div>
        </article>
      ))}
      {focus && reasons.length > 0 && (
        <div className="small muted path">Graph paths: {reasons.join(" · ")}</div>
      )}
    </div>
  );
}

function PhraseBars({ res }: { res: Result }) {
  const rows = [...res.pastPhrases].sort((a, b) => b.productive - a.productive).slice(0, 10);
  const max = Math.max(1, ...rows.map((r) => r.productive));
  if (!rows.length) return <p className="muted">No past phrases (graph off or no similar sessions).</p>;
  return (
    <div className="pbars">
      {rows.map((r, i) => (
        <div key={i} className="pbar">
          <div className="pbar-text">
            <code>{r.phrase}</code>
            <span className="muted small">{r.sessionId.replace(/^SES-/, "")}</span>
          </div>
          <div className="pbar-track">
            <span style={{ width: `${(r.productive / max) * 100}%` }} />
            <b>{r.productive}</b>
          </div>
        </div>
      ))}
      <p className="muted small">Bar = relevant cases each phrase surfaced in that past session.</p>
    </div>
  );
}

function HowItWorks() {
  const steps = [
    ["🧭", "Analyse", "Extracts legal issues, provisions and focused sub-queries from your filing."],
    ["🔎", "Hybrid search", "Keyword + semantic search over cases, statutes and logs of past search sessions."],
    ["🕸", "Graph walk", "Follows what past researchers marked relevant and cases sharing provisions."],
    ["✅", "Grade & verify", "Grades relevance, re-queries if weak, and strips any citation not in the sources."],
  ];
  return (
    <section className="how">
      {steps.map(([icon, title, text], i) => (
        <div key={title} className="how-card">
          <div className="how-icon">{icon}</div>
          <div className="how-n">Step {i + 1}</div>
          <h3>{title}</h3>
          <p className="muted small">{text}</p>
        </div>
      ))}
    </section>
  );
}
