/** Standard IR metrics over a ranked list of doc ids and a set of relevant ids. */

export function recallAt(ranked: string[], gold: Set<string>, k: number): number {
  if (gold.size === 0) return 0;
  return ranked.slice(0, k).filter((d) => gold.has(d)).length / gold.size;
}

export function precisionAt(ranked: string[], gold: Set<string>, k: number): number {
  return ranked.slice(0, k).filter((d) => gold.has(d)).length / k;
}

export function reciprocalRank(ranked: string[], gold: Set<string>): number {
  const i = ranked.findIndex((d) => gold.has(d));
  return i < 0 ? 0 : 1 / (i + 1);
}

export function averagePrecision(ranked: string[], gold: Set<string>): number {
  if (gold.size === 0) return 0;
  let hits = 0;
  let sum = 0;
  ranked.forEach((d, i) => {
    if (gold.has(d)) sum += ++hits / (i + 1);
  });
  return sum / gold.size;
}

export function ndcgAt(ranked: string[], gold: Set<string>, k: number): number {
  const dcg = ranked.slice(0, k).reduce((s, d, i) => s + (gold.has(d) ? 1 / Math.log2(i + 2) : 0), 0);
  const ideal = Array.from({ length: Math.min(gold.size, k) }, (_, i) => 1 / Math.log2(i + 2)).reduce((a, b) => a + b, 0);
  return ideal === 0 ? 0 : dcg / ideal;
}

export interface RetrievalScores {
  "R@5": number;
  "R@10": number;
  "R@20": number;
  "P@10": number;
  MRR: number;
  MAP: number;
  "nDCG@10": number;
}

export function scoreRanking(ranked: string[], goldIds: string[]): RetrievalScores {
  const gold = new Set(goldIds);
  return {
    "R@5": recallAt(ranked, gold, 5),
    "R@10": recallAt(ranked, gold, 10),
    "R@20": recallAt(ranked, gold, 20),
    "P@10": precisionAt(ranked, gold, 10),
    MRR: reciprocalRank(ranked, gold),
    MAP: averagePrecision(ranked, gold),
    "nDCG@10": ndcgAt(ranked, gold, 10),
  };
}

export function meanScores(rows: RetrievalScores[]): RetrievalScores {
  const keys = Object.keys(rows[0] ?? {}) as (keyof RetrievalScores)[];
  const out = {} as RetrievalScores;
  for (const k of keys) out[k] = rows.reduce((s, r) => s + r[k], 0) / rows.length;
  return out;
}

/** Reciprocal Rank Fusion of several ranked id lists. */
export function rrf(lists: string[][], k = 60): string[] {
  const score = new Map<string, number>();
  for (const list of lists) list.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1)));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
