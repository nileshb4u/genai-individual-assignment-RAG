import fs from "node:fs";
import path from "node:path";
import type { AilaDoc, AilaQuery, Qrel } from "./types";

/**
 * Loader for the AILA (FIRE 2019/2020) precedent & statute retrieval data.
 * Expected layout (folder names are matched loosely, nesting is fine):
 *   Object_casedocs/C1.txt ...          prior case judgments
 *   Object_statutes/S1.txt ...          statutes ("Title: ...\nDesc: ...")
 *   Query_doc.txt                        lines "AILA_Q1||<facts>"
 *   relevance_judgments_priorcases.txt   TREC qrels "AILA_Q1 Q0 C1 1"
 *   relevance_judgments_statutes.txt     TREC qrels "AILA_Q1 Q0 S1 1"
 */

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) throw new Error(`AILA folder not found: ${dir}. See README "Get the data".`);
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const read = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

export function parseStatute(id: string, raw: string, sourceFile: string): AilaDoc {
  const title = /^\s*Title:\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? id;
  const desc = /^\s*Desc:\s*([\s\S]+)$/m.exec(raw)?.[1]?.trim() ?? raw.trim();
  return { id, kind: "statute", title, text: `${title}\n${desc}`, sourceFile };
}

export function parseCase(id: string, raw: string, sourceFile: string): AilaDoc {
  const text = raw.trim();
  const firstLine = text.split("\n").find((l) => l.trim().length > 0) ?? id;
  return { id, kind: "case", title: firstLine.trim().slice(0, 160), text, sourceFile };
}

export function parseQueries(raw: string): AilaQuery[] {
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.includes("||"))
    .map((l) => {
      const [id, ...rest] = l.split("||");
      return { id: id.trim(), text: rest.join("||").trim() };
    });
}

export function parseQrels(raw: string): Qrel[] {
  return raw
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 4)
    .map(([queryId, , docId, rel]) => ({ queryId, docId, relevance: Number(rel) }));
}

export interface AilaData {
  cases: AilaDoc[];
  statutes: AilaDoc[];
  queries: AilaQuery[];
  qrels: Qrel[]; // only relevance > 0
}

export function loadAila(dir: string): AilaData {
  const files = walk(dir).filter((f) => f.endsWith(".txt"));
  const cases: AilaDoc[] = [];
  const statutes: AilaDoc[] = [];
  const queries = new Map<string, AilaQuery>();
  const qrels: Qrel[] = [];

  for (const f of files) {
    const base = path.basename(f, ".txt");
    const folder = path.basename(path.dirname(f)).toLowerCase();
    const name = path.basename(f).toLowerCase();
    if (folder.includes("casedoc") && /^C\d+$/i.test(base)) cases.push(parseCase(base.toUpperCase(), read(f), f));
    else if (folder.includes("statute") && /^S\d+$/i.test(base)) statutes.push(parseStatute(base.toUpperCase(), read(f), f));
    // AILA qrels list every query x every doc (~150k lines): append in a loop, a spread would overflow the stack
    else if (/relevance|qrel/.test(name)) for (const q of parseQrels(read(f))) qrels.push(q);
    else if (/query/.test(name)) for (const q of parseQueries(read(f))) queries.set(q.id, q);
  }

  const byNum = (a: AilaDoc, b: AilaDoc) => Number(a.id.slice(1)) - Number(b.id.slice(1));
  return {
    cases: cases.sort(byNum),
    statutes: statutes.sort(byNum),
    queries: [...queries.values()],
    qrels: dedupeQrels(qrels.filter((q) => q.relevance > 0)),
  };
}

function dedupeQrels(qrels: Qrel[]): Qrel[] {
  const seen = new Map<string, Qrel>();
  for (const q of qrels) seen.set(`${q.queryId}|${q.docId}`, q);
  return [...seen.values()];
}

/** FNV-1a hash -> [0,1). Deterministic, so the train/test split never changes between runs. */
function unitHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 2 ** 32;
}

/**
 * Train queries become synthetic search sessions (the KB). Test queries are held out
 * and only used for evaluation, so the KB never contains the answers to the eval set.
 */
export function splitOf(queryId: string, trainFraction: number): "train" | "test" {
  return unitHash(queryId) < trainFraction ? "train" : "test";
}

export function goldFor(qrels: Qrel[], queryId: string, prefix: "C" | "S"): string[] {
  return qrels.filter((q) => q.queryId === queryId && q.docId.startsWith(prefix)).map((q) => q.docId);
}
