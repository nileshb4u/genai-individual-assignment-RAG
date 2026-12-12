"use client";

import { useEffect, useState } from "react";
import { STEP_LABEL, type Result } from "../ui-types";

const LIVE_STEPS = [
  { key: "analyse", label: "Analysing the filing", hint: "intent, legal issues, provisions, sub-queries" },
  { key: "retrieve", label: "Searching the knowledge base", hint: "keyword + semantic search over cases, statutes, past sessions" },
  { key: "graph_expand", label: "Walking the knowledge graph", hint: "what past searchers found, shared provisions and issues" },
  { key: "grade", label: "Checking relevance", hint: "grading top cases, re-querying if weak" },
  { key: "generate", label: "Writing the research pack", hint: "phrases, similar cases, statutes, lessons" },
  { key: "verify", label: "Verifying citations", hint: "dropping any id not in the sources" },
];
// Rough typical durations (ms), used only to pace the progress animation while waiting.
const TYPICAL = [3500, 2500, 1500, 5000, 9000, 300];

/** Animated stepper shown while the agent runs (the API is not streamed, so progress is estimated). */
export function LiveProgress({ useGraph, useGrading }: { useGraph: boolean; useGrading: boolean }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = setInterval(() => setT(Date.now() - start), 150);
    return () => clearInterval(id);
  }, []);
  const steps = LIVE_STEPS.filter((s) => (s.key !== "graph_expand" || useGraph) && (s.key !== "grade" || useGrading));
  const dur = steps.map((s) => TYPICAL[LIVE_STEPS.indexOf(s)]);
  let acc = 0;
  let active = steps.length - 1;
  for (let i = 0; i < steps.length; i++) {
    if (t < acc + dur[i]) {
      active = i;
      break;
    }
    acc += dur[i];
  }
  const total = dur.reduce((a, b) => a + b, 0);
  const pct = Math.min(95, (t / total) * 100);

  return (
    <div className="panel live">
      <div className="live-head">
        <span className="pulse" />
        <strong>{steps[active].label}…</strong>
        <span className="muted small">{(t / 1000).toFixed(1)} s</span>
      </div>
      <div className="progress">
        <div style={{ width: `${pct}%` }} />
      </div>
      <ol className="stepper">
        {steps.map((s, i) => (
          <li key={s.key} className={i < active ? "done" : i === active ? "active" : ""}>
            <span className="bullet">{i < active ? "✓" : i + 1}</span>
            <div>
              <div className="step-title">{s.label}</div>
              <div className="muted small">{s.hint}</div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Waterfall of where the time went, one bar per agent step. */
export function Waterfall({ res }: { res: Result }) {
  const steps = res.steps;
  const total = Math.max(res.latencyMs, steps.reduce((a, s) => a + s.ms, 0), 1);
  let offset = 0;
  return (
    <div className="waterfall">
      {steps.map((s, i) => {
        const left = (offset / total) * 100;
        offset += s.ms;
        const w = Math.max((s.ms / total) * 100, 0.6);
        return (
          <div className="wf-row" key={i} title={s.error ?? `${s.ms} ms`}>
            <span className="wf-label">
              {STEP_LABEL[s.name] ?? s.name}
              {s.error && <span className="warn-text"> · skipped</span>}
            </span>
            <span className="wf-track">
              <span className={`wf-bar s-${s.name}`} style={{ left: `${left}%`, width: `${w}%` }} />
            </span>
            <span className="wf-ms">{s.ms >= 1000 ? `${(s.ms / 1000).toFixed(1)} s` : `${s.ms} ms`}</span>
          </div>
        );
      })}
      <div className="wf-row wf-axis">
        <span className="wf-label" />
        <span className="wf-track axis">
          <span>0</span>
          <span>{(total / 2000).toFixed(1)} s</span>
          <span>{(total / 1000).toFixed(1)} s</span>
        </span>
        <span className="wf-ms" />
      </div>
    </div>
  );
}
