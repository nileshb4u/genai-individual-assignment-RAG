"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Result } from "../ui-types";

type NodeType = "query" | "issue" | "provision" | "session" | "case" | "statute" | "phrase";

interface GNode {
  id: string;
  type: NodeType;
  label: string;
  cited: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
}
interface GEdge {
  a: string;
  b: string;
  rel: string;
}

const TYPE_META: Record<NodeType, { label: string; r: number }> = {
  query: { label: "Your matter", r: 20 },
  issue: { label: "Legal issue", r: 9 },
  provision: { label: "Provision", r: 8 },
  session: { label: "Past session", r: 11 },
  case: { label: "Case", r: 10 },
  statute: { label: "Statute", r: 10 },
  phrase: { label: "Search phrase", r: 6 },
};
const ORDER: NodeType[] = ["query", "case", "statute", "session", "issue", "provision", "phrase"];
const RING: Record<NodeType, number> = { query: 0, issue: 150, provision: 210, session: 200, case: 330, statute: 290, phrase: 400 };

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const W = 1100;
const H = 620;

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

/** Builds the evidence graph for one answer: matter → issues/sessions → cases/statutes, plus graph-walk paths. */
export function buildGraph(res: Result) {
  const nodes = new Map<string, GNode>();
  const edges: GEdge[] = [];
  const seen = new Set<string>();
  const cited = new Set([...res.answer.similar_cases.map((c) => c.case_id), ...res.answer.statutes.map((s) => s.statute_id)]);

  const add = (id: string, type: NodeType, label = id) => {
    if (!nodes.has(id)) nodes.set(id, { id, type, label, cited: cited.has(id), x: 0, y: 0, vx: 0, vy: 0 });
    return id;
  };
  const link = (a: string, b: string, rel: string) => {
    const k = a < b ? `${a}|${b}|${rel}` : `${b}|${a}|${rel}`;
    if (a === b || seen.has(k)) return;
    seen.add(k);
    edges.push({ a, b, rel });
  };
  const docType = (id: string): NodeType => (id.startsWith("S") && !id.startsWith("SES") ? "statute" : id.startsWith("SES") ? "session" : "case");

  add("Q", "query", "Your matter");
  for (const issue of res.analysis?.legal_issues ?? []) link("Q", add(`issue:${issue.toLowerCase()}`, "issue", issue), "HAS_ISSUE");

  for (const s of res.sources) {
    const id = add(s.docId, s.kind === "session" ? "session" : s.kind);
    if (s.how.some((h) => h.startsWith("keyword") || h.startsWith("vector"))) link("Q", id, "RETRIEVED");
  }
  for (const sid of res.sessionIds ?? []) link("Q", add(sid, "session"), "SIMILAR_SESSION");

  // Graph-walk paths. Keep only leads whose target made it into the context, so the picture stays readable.
  const inContext = new Set(res.sources.map((s) => s.docId));
  for (const lead of res.graphLeads ?? []) {
    if (!inContext.has(lead.docId)) continue;
    for (const e of lead.edges) {
      const from = add(e.from, docType(e.from));
      const t = e.toType === "Provision" ? "provision" : e.toType === "Issue" ? "issue" : docType(e.to);
      const to = t === "issue" ? add(`issue:${e.to.toLowerCase()}`, "issue", e.to) : t === "provision" ? add(`prov:${e.to}`, "provision", e.to) : add(e.to, t);
      link(from, to, e.rel);
    }
  }

  // The most productive phrases from past sessions.
  for (const p of [...res.pastPhrases].sort((a, b) => b.productive - a.productive).slice(0, 6)) {
    if (!nodes.has(p.sessionId)) continue;
    link(p.sessionId, add(`phrase:${p.phrase}`, "phrase", p.phrase), "TRIED");
  }

  // Cases recommended in the answer.
  for (const id of cited) if (nodes.has(id)) link("Q", id, "RECOMMENDS");

  return { nodes: [...nodes.values()], edges };
}

function layout(nodes: GNode[], edges: GEdge[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Deterministic start: each type on its own ring, spread by a hash of the id.
  for (const n of nodes) {
    const a = hash(n.id) * Math.PI * 2;
    n.x = W / 2 + Math.cos(a) * RING[n.type];
    n.y = H / 2 + Math.sin(a) * RING[n.type] * 0.8;
  }
  const iters = 320;
  for (let it = 0; it < iters; it++) {
    const cool = 1 - it / iters;
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d2 = Math.max(dx * dx + dy * dy, 25);
        const f = 5200 / d2;
        const d = Math.sqrt(d2);
        dx /= d;
        dy /= d;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    for (const e of edges) {
      const a = byId.get(e.a)!;
      const b = byId.get(e.b)!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const len = a.type === "query" || b.type === "query" ? 200 : 95;
      const f = (d - len) * 0.03;
      a.vx += (dx / d) * f;
      a.vy += (dy / d) * f;
      b.vx -= (dx / d) * f;
      b.vy -= (dy / d) * f;
    }
    for (const n of nodes) {
      if (n.type === "query") {
        n.x = W / 2;
        n.y = H / 2;
        n.vx = n.vy = 0;
        continue;
      }
      n.vx += (W / 2 - n.x) * 0.0025;
      n.vy += (H / 2 - n.y) * 0.006;
      const max = 18 * cool + 1;
      n.x += Math.max(-max, Math.min(max, n.vx * 0.5));
      n.y += Math.max(-max, Math.min(max, n.vy * 0.5));
      n.vx *= 0.6;
      n.vy *= 0.6;
    }
  }
  // Stretch horizontally so the graph fills a wide panel instead of a square in the middle.
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const w = Math.max(...xs) - Math.min(...xs) || 1;
  const h = Math.max(...ys) - Math.min(...ys) || 1;
  const stretch = Math.min(1.9, Math.max(1, (h * (W / H)) / w));
  for (const n of nodes) n.x = W / 2 + (n.x - W / 2) * stretch;
}

export function KnowledgeGraph({ res, selected, onSelect }: { res: Result; selected: string | null; onSelect: (id: string | null) => void }) {
  const base = useMemo(() => {
    const g = buildGraph(res);
    layout(g.nodes, g.edges);
    return g;
  }, [res]);
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>({});
  const [hidden, setHidden] = useState<Set<NodeType>>(new Set());
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ id: string; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  useEffect(() => setPos(Object.fromEntries(base.nodes.map((n) => [n.id, { x: n.x, y: n.y }]))), [base]);

  const visible = base.nodes.filter((n) => !hidden.has(n.type) && pos[n.id]);
  const vis = new Set(visible.map((n) => n.id));
  const edges = base.edges.filter((e) => vis.has(e.a) && vis.has(e.b));
  const focus = hover ?? selected;
  const near = useMemo(() => {
    if (!focus) return null;
    const s = new Set([focus]);
    for (const e of base.edges) {
      if (e.a === focus) s.add(e.b);
      if (e.b === focus) s.add(e.a);
    }
    return s;
  }, [focus, base]);

  const counts = Object.fromEntries(ORDER.map((t) => [t, base.nodes.filter((n) => n.type === t).length])) as Record<NodeType, number>;

  // Fit the view to the laid-out nodes (not the dragged positions, so the view stays still while dragging).
  const xs = visible.map((n) => n.x);
  const ys = visible.map((n) => n.y);
  const pad = 60;
  const vb = xs.length
    ? [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2]
    : [0, 0, W, H];

  const toSvg = (e: React.PointerEvent) => {
    const el = svg.current!;
    const pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const m = el.getScreenCTM();
    return m ? pt.matrixTransform(m.inverse()) : { x: 0, y: 0 };
  };

  const hoverNode = hover ? base.nodes.find((n) => n.id === hover) : null;

  return (
    <div className="kg">
      <div className="kg-legend">
        {ORDER.filter((t) => counts[t] > 0).map((t) => (
          <button
            key={t}
            className={`legend-item ${hidden.has(t) ? "off" : ""}`}
            onClick={() => {
              if (t === "query") return;
              const h = new Set(hidden);
              if (h.has(t)) h.delete(t);
              else h.add(t);
              setHidden(h);
            }}
            title={t === "query" ? "" : hidden.has(t) ? "Show" : "Hide"}
          >
            <span className={`dot n-${t}`} />
            {TYPE_META[t].label} <span className="muted">{counts[t]}</span>
          </button>
        ))}
        <span className="legend-item static">
          <span className="ring-key" /> Recommended in answer
        </span>
      </div>
      <svg
        ref={svg}
        className="kg-svg"
        viewBox={vb.join(" ")}
        role="img"
        aria-label="Evidence graph linking your matter to issues, past sessions, cases and statutes"
        onPointerMove={(e) => {
          if (!drag.current) return;
          drag.current.moved = true;
          const p = toSvg(e);
          setPos((old) => ({ ...old, [drag.current!.id]: { x: p.x, y: p.y } }));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerLeave={() => (drag.current = null)}
        onClick={(e) => {
          if (e.target === svg.current) onSelect(null);
        }}
      >
        <g>
          {edges.map((e, i) => {
            const a = pos[e.a];
            const b = pos[e.b];
            const on = !near || (near.has(e.a) && near.has(e.b) && (e.a === focus || e.b === focus));
            return (
              <line
                key={i}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                className={`edge e-${e.rel.toLowerCase()} ${on ? "" : "dim"} ${near && on ? "lit" : ""}`}
              />
            );
          })}
        </g>
        <g>
          {visible.map((n) => {
            const p = pos[n.id];
            const r = TYPE_META[n.type].r + (n.cited ? 3 : 0);
            const dim = near && !near.has(n.id);
            const showLabel = n.type !== "phrase" || near?.has(n.id);
            return (
              <g
                key={n.id}
                className={`node ${dim ? "dim" : ""} ${selected === n.id ? "sel" : ""}`}
                transform={`translate(${p.x},${p.y})`}
                onPointerDown={(e) => {
                  (e.target as Element).setPointerCapture?.(e.pointerId);
                  drag.current = { id: n.id, moved: false };
                }}
                onPointerUp={() => {
                  if (drag.current && !drag.current.moved) onSelect(selected === n.id ? null : n.id);
                  drag.current = null;
                }}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover(null)}
              >
                {n.cited && <circle r={r + 5} className="cited-ring" />}
                <circle r={r} className={`n-${n.type}`} />
                {n.type === "query" && (
                  <text className="q-glyph" dy="5">
                    ⚖
                  </text>
                )}
                {showLabel && (
                  <text className="node-label" y={r + 13}>
                    {clip(n.type === "session" ? n.label.replace(/^SES-/, "") : n.label, n.type === "phrase" ? 28 : 22)}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="kg-foot muted small">
        {hoverNode ? (
          <>
            <span className={`dot n-${hoverNode.type}`} /> <strong>{hoverNode.label}</strong> · {TYPE_META[hoverNode.type].label}
            {hoverNode.cited && " · recommended"} · {near ? near.size - 1 : 0} connections
          </>
        ) : (
          <>Hover to trace a node's connections · click a case, statute or session to open its source · drag to rearrange · legend toggles layers</>
        )}
      </div>
    </div>
  );
}
