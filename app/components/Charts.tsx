"use client";

import { CHANNEL_LABEL, channelsOf, type Channel, type Result } from "../ui-types";

const CHANNELS: Channel[] = ["keyword", "vector", "graph", "session"];
const GRADE_LABEL = ["Unrelated", "Same area", "Similar issue", "Closely analogous"];

/** Ranked cases with their relevance grade and how each was found. */
export function CaseBoard({ res, onOpen }: { res: Result; onOpen: (id: string) => void }) {
  const grade = new Map((res.grades ?? []).map((g) => [g.id, g.relevance]));
  const cited = new Set(res.answer.similar_cases.map((c) => c.case_id));
  const how = new Map<string, Set<Channel>>();
  for (const s of res.sources) {
    const set = how.get(s.docId) ?? new Set<Channel>();
    channelsOf(s.how).forEach((c) => set.add(c));
    how.set(s.docId, set);
  }
  for (const l of res.graphLeads ?? []) {
    const set = how.get(l.docId) ?? new Set<Channel>();
    set.add(l.reason.startsWith("Session") ? "session" : "graph");
    how.set(l.docId, set);
  }
  const ranked = (res.rankedCases ?? [...new Set(res.sources.filter((s) => s.kind === "case").map((s) => s.docId))]).slice(0, 12);

  if (!ranked.length) return <p className="muted">No cases were ranked for this question.</p>;
  return (
    <div className="board">
      <div className="board-head muted small">
        <span>#</span>
        <span>Case</span>
        <span>Relevance grade (0–3)</span>
        <span>Found via</span>
      </div>
      {ranked.map((id, i) => {
        const g = grade.get(id);
        const ch = how.get(id) ?? new Set();
        return (
          <button key={id} className={`board-row ${cited.has(id) ? "cited" : ""}`} onClick={() => onOpen(id)}>
            <span className="rank">{i + 1}</span>
            <span className="case-id">
              {id}
              {cited.has(id) && <span className="star" title="Recommended in the answer">★</span>}
            </span>
            <span className="grade">
              {g === undefined ? (
                <span className="muted small">not graded</span>
              ) : (
                <>
                  <span className="grade-track">
                    {[1, 2, 3].map((k) => (
                      <span key={k} className={`seg ${g >= k ? `g${g}` : ""}`} />
                    ))}
                  </span>
                  <span className="small muted">{GRADE_LABEL[g]}</span>
                </>
              )}
            </span>
            <span className="via">
              {CHANNELS.map((c) => (
                <span key={c} className={`ch ch-${c} ${ch.has(c) ? "" : "off"}`} title={CHANNEL_LABEL[c]} />
              ))}
            </span>
          </button>
        );
      })}
      <div className="ch-legend small muted">
        {CHANNELS.map((c) => (
          <span key={c}>
            <span className={`ch ch-${c}`} /> {CHANNEL_LABEL[c]}
          </span>
        ))}
        <span>
          <span className="star">★</span> recommended
        </span>
      </div>
    </div>
  );
}

/** Share of context excerpts reached through each retrieval channel. */
export function ProvenanceMix({ res }: { res: Result }) {
  const counts: Record<Channel, number> = { keyword: 0, vector: 0, graph: 0, session: 0 };
  for (const s of res.sources) for (const c of channelsOf(s.how)) counts[c]++;
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  return (
    <div className="mix">
      <div className="mix-bar">
        {CHANNELS.filter((c) => counts[c] > 0).map((c) => (
          <span key={c} className={`ch-${c}`} style={{ width: `${(counts[c] / total) * 100}%` }} title={`${CHANNEL_LABEL[c]}: ${counts[c]}`} />
        ))}
      </div>
      <div className="mix-legend small">
        {CHANNELS.map((c) => (
          <span key={c}>
            <span className={`ch ch-${c}`} /> {CHANNEL_LABEL[c]} <strong>{counts[c]}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Semi-circular gauge, 0-100. */
export function Gauge({ value, label, tone }: { value: number; label: string; tone: "ok" | "mid" | "warn" }) {
  const r = 34;
  const c = Math.PI * r;
  const v = Math.max(0, Math.min(100, value));
  return (
    <svg viewBox="0 0 84 50" className={`gauge ${tone}`} role="img" aria-label={`${label} ${Math.round(v)}%`}>
      <path d="M8 44 A34 34 0 0 1 76 44" className="g-bg" />
      <path d="M8 44 A34 34 0 0 1 76 44" className="g-fg" strokeDasharray={`${(v / 100) * c} ${c}`} />
      <text x="42" y="42" textAnchor="middle" className="g-text">
        {Math.round(v)}%
      </text>
    </svg>
  );
}
