/**
 * Step 1: load AILA, store raw files in Supabase Storage, chunk + embed into pgvector.
 * Resumable: documents that already have chunks are skipped.
 *
 *   npm run ingest                      # everything
 *   npm run ingest -- --limit-cases 300 # quick trial run
 *   npm run ingest -- --skip-upload     # do not copy raw files to Storage
 *   npm run ingest -- --embed-chunks 1  # embed only each case's first chunk (free-tier quota);
 *                                       # all chunks are still stored for keyword search
 */
import fs from "node:fs";
import { flag, pool } from "./env";
import { loadAila, splitOf } from "../lib/aila";
import { chunkText, extractProvisions } from "../lib/chunk";
import { config } from "../lib/config";
import { db, must } from "../lib/db";
import { embed, toPgVector } from "../lib/gemini";
import type { AilaDoc } from "../lib/types";

async function main() {
  const dir = config.aila.dir();
  const data = loadAila(dir);
  const limit = Number(flag("limit-cases", "0"));
  const goldCases = new Set(data.qrels.map((q) => q.docId));
  // With a limit, always keep the gold cases so evals stay meaningful.
  const cases = limit ? [...data.cases.filter((c) => goldCases.has(c.id)), ...data.cases.filter((c) => !goldCases.has(c.id)).slice(0, limit)] : data.cases;
  console.log(`AILA: ${data.cases.length} cases (using ${cases.length}), ${data.statutes.length} statutes, ${data.queries.length} queries, ${data.qrels.length} relevance labels`);
  if (!data.queries.length || !data.qrels.length) console.warn("No queries or relevance labels found: check AILA_DIR.");

  // Queries + labels
  const tf = config.aila.trainFraction();
  const qRows = data.queries.map((q) => ({ id: q.id, text: q.text, split: splitOf(q.id, tf) }));
  must(await db().from("aila_queries").upsert(qRows), "upsert queries");
  const known = new Set(qRows.map((q) => q.id));
  const qrelRows = data.qrels.filter((q) => known.has(q.queryId)).map((q) => ({ query_id: q.queryId, doc_id: q.docId, relevance: q.relevance }));
  for (let i = 0; i < qrelRows.length; i += 500) must(await db().from("qrels").upsert(qrelRows.slice(i, i + 500)), "upsert qrels");
  console.log(`Queries: ${qRows.filter((q) => q.split === "train").length} train / ${qRows.filter((q) => q.split === "test").length} test`);

  // Documents
  const docs: AilaDoc[] = [...data.statutes, ...cases];
  const docRows = docs.map((d) => ({
    id: d.id,
    kind: d.kind,
    title: d.title,
    storage_path: `${d.kind}s/${d.id}.txt`,
    metadata: d.kind === "case" ? { provisions: extractProvisions(d.text), chars: d.text.length } : { chars: d.text.length },
  }));
  for (let i = 0; i < docRows.length; i += 200) {
    // ignoreDuplicates keeps metadata added later (e.g. extracted issues) on re-runs
    must(await db().from("documents").upsert(docRows.slice(i, i + 200), { ignoreDuplicates: true }), "upsert documents");
  }

  if (flag("skip-upload") !== "true") {
    const bucket = config.supabase.bucket();
    let n = 0;
    await pool(docs, 8, async (d) => {
      const { error } = await db().storage.from(bucket).upload(`${d.kind}s/${d.id}.txt`, fs.readFileSync(d.sourceFile), {
        contentType: "text/plain",
        upsert: true,
      });
      if (error) console.warn(`upload ${d.id}: ${error.message}`);
      if (++n % 250 === 0) console.log(`uploaded ${n}/${docs.length}`);
    });
  }

  // Skip documents that are already chunked (resume after a rate-limit stop).
  const done = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const rows = must(await db().from("chunks").select("doc_id").eq("chunk_index", 0).range(from, from + 999), "list chunked") as { doc_id: string }[];
    rows.forEach((r) => done.add(r.doc_id));
    if (rows.length < 1000) break;
  }
  const todo = docs.filter((d) => !done.has(d.id));
  console.log(`Chunking + embedding ${todo.length} documents (${done.size} already done)`);

  // Free tier: Gemini caps embedded texts per day, so optionally embed only the first N
  // chunks of each case (facts + issues). The other chunks are stored without a vector:
  // keyword search still covers them, and the vector side of hybrid search skips them.
  const embedChunks = Number(flag("embed-chunks", "0"));
  if (embedChunks) console.log(`Embedding the first ${embedChunks} chunk(s) of each case; the rest are keyword-only`);
  const shouldEmbed = (d: AilaDoc, i: number) => d.kind !== "case" || !embedChunks || i < embedChunks;

  // Embed ~100 chunks per API call; flush to the DB per group of documents.
  let group: { doc: AilaDoc; chunks: string[] }[] = [];
  let groupSize = 0;
  let processed = 0;
  const flush = async () => {
    if (!group.length) return;
    const texts = group.flatMap((g) => g.chunks.flatMap((c, i) => (shouldEmbed(g.doc, i) ? [g.doc.kind === "statute" ? c : `${g.doc.title}\n${c}`] : [])));
    const vecs = await embed(texts, "RETRIEVAL_DOCUMENT");
    let v = 0;
    const rows = group.flatMap((g) =>
      g.chunks.map((content, chunk_index) => ({
        doc_id: g.doc.id,
        kind: g.doc.kind,
        chunk_index,
        content,
        embedding: shouldEmbed(g.doc, chunk_index) ? toPgVector(vecs[v++]) : null,
      })),
    );
    for (let i = 0; i < rows.length; i += 100) must(await db().from("chunks").upsert(rows.slice(i, i + 100), { onConflict: "doc_id,chunk_index" }), "insert chunks");
    processed += group.length;
    console.log(`embedded ${processed}/${todo.length} docs`);
    group = [];
    groupSize = 0;
  };
  for (const doc of todo) {
    const chunks = doc.kind === "statute" ? [doc.text.slice(0, 6000)] : chunkText(doc.text);
    group.push({ doc, chunks });
    groupSize += chunks.filter((_, i) => shouldEmbed(doc, i)).length;
    if (groupSize >= 200 || group.length >= 25) await flush();
  }
  await flush();
  console.log("Ingest complete.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
