# Precedent Finder: agentic RAG for legal assistants

Assignment task: **Legal assistant: for a new case, find connected / similar past cases.**
Knowledge base: **logs of past search sessions and their outcomes**, built from the open
**AILA** (FIRE 2019/2020) Indian Supreme Court precedent and statute retrieval dataset.

Sample query: *"I have no idea how to find related cases for this filing. Can you help me get started, with some search phrases?"*

## What it does

```
 question ─► 1 Analyse (Gemini fast) ─ intent, issues, provisions, 2-4 sub-queries
           ─► 2 Retrieve (Supabase)  ─ hybrid keyword + vector search over cases, statutes, past sessions
           ─► 3 Graph expand (Neo4j) ─ cases past searchers found relevant, productive past phrases,
                                       cases sharing provisions/issues with the top hits
           ─► 4 Corrective check     ─ LLM grades top cases; if weak, rewrites the query and searches again
           ─► 5 Generate (Gemini)    ─ search phrases, similar cases, statutes, lessons, each with source ids
           ─► 6 Verify               ─ drops any case/statute/chunk id not in the retrieved sources
           ─► 7 Trace                ─ Supabase answer_traces + Neo4j (:Answer)-[:SUPPORTED_BY]->(:Chunk) ...
```

| Layer | Choice (free tier) |
|---|---|
| App + API | Next.js on Vercel (`app/`) |
| LLM + embeddings | Gemini API (`lib/gemini.ts`), 768-d normalised embeddings |
| Vectors, full-text, tables, raw files | Supabase Postgres + pgvector (`halfvec`) + Storage (`supabase/migrations/0001_init.sql`) |
| Knowledge graph + provenance | Neo4j AuraDB Free (`neo4j/schema.cypher`, `lib/graph.ts`) |
| Evals | `scripts/eval.ts`: retrieval ablation + LLM-judge answer quality |

## Repository map

| Path | Purpose |
|---|---|
| `lib/prompts.ts` | **Every prompt** (analysis, grading, answer, KB generation, judge): quote these in the report |
| `lib/agent.ts` | The agent loop and the citation verifier |
| `lib/retrieval.ts`, `lib/db.ts` | Hybrid search and document ranking |
| `lib/graph.ts`, `lib/trace.ts` | Graph walks and provenance writing |
| `lib/aila.ts`, `lib/chunk.ts` | Data loader, train/test split, chunker, provision extractor |
| `lib/metrics.ts` | Recall@k, P@k, MRR, MAP, nDCG, RRF |
| `scripts/` | `ingest` → `sessions` → `graph` → `eval`, plus `keepalive` and `models` |
| `data/sample/` | 3 synthetic cases in AILA format for tests and dry runs |

## Setup without a local machine (Vercel + GitHub Actions)

Vercel serves the app, but its functions time out after a minute, so the one-time KB build runs in
GitHub Actions (`.github/workflows/build-kb.yml`, up to ~6 h per run):

1. Supabase: run `supabase/migrations/0001_init.sql`, then **Storage → aila-raw → Upload** your AILA zip as `aila.zip`.
2. GitHub: **Settings → Secrets and variables → Actions** → add `GEMINI_API_KEY`, `SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD`.
3. **Actions → build-kb → Run workflow**, in order: `models` → `ingest` → `sessions` → `graph`.
   Set the `GEMINI_CHAT_MODEL` / `GEMINI_FAST_MODEL` repository variables if `models` shows the defaults are unavailable.
4. Vercel: import the repo, add the same variables (plus the two model names), deploy.
5. Later: run `build-kb` with `eval`; the report is attached to the run as `eval-report`.

**More free quota with a second key.** Add a key from another Google account as `GEMINI_API_KEY_2`
(GitHub secret and Vercel variable; more keys: `_3`, `_4`, ... or a comma-separated `GEMINI_API_KEYS`).
When a key's free daily quota for a model runs out, the next key takes over until the reset (midnight
Pacific). Only when every key's chat-model quota is gone does the app answer with the fast model.

## Setup on a local machine (about 1 hour)

### 1. Accounts (all free)
1. **Gemini API key**: https://aistudio.google.com/apikey
2. **Supabase**: create a project → SQL Editor → paste `supabase/migrations/0001_init.sql` → Run.
   Copy the project URL and the `service_role` key (Project Settings → API).
3. **Neo4j AuraDB Free**: create an instance and download the credentials file (URI + password).
4. **Vercel**: import this GitHub repo.

### 2. Local config
```bash
npm install
```
```bash
cp .env.example .env.local
```
Fill in `.env.local`, then check which Gemini models your key can use and set `GEMINI_CHAT_MODEL` / `GEMINI_FAST_MODEL` to match:
```bash
npm run models
```

### 3. Get the data
Download the **AILA 2019** dataset ("AILA 2019 Precedent & Statute Retrieval Task", published on figshare;
AILA 2020 adds more queries in the same format). Unzip into `data/aila/` so it contains `Object_casedocs/`,
`Object_statutes/`, `Query_doc.txt` and the `relevance_judgments_*.txt` files. This folder is git-ignored:
check the dataset's terms before redistributing it.

### 4. Build the knowledge base (run in order; each step can be re-run and resumes)
```bash
npm run ingest -- --limit-cases 300
```
Remove `--limit-cases` for the full corpus (~3k judgments; free-tier embedding rate limits make this take a while).
```bash
npm run sessions
```
Generates 3 synthetic search sessions (junior, senior, associate) per **train** query.
```bash
npm run graph
```
Builds the Neo4j graph and tags 300 cases with legal issues (`--extract N` for more).

### 5. Run the app
```bash
npm run dev
```
Open http://localhost:3000. For Vercel, add the same variables under Project → Settings → Environment Variables.

### 6. Evaluate
```bash
npm run eval
```
Writes `reports/eval-<time>.md` with the ablation table. Copy the run you report into `reports/final/`.
Resumable on the free tier: finished queries are saved to Supabase Storage (`aila-raw/eval/results.json`), a run
stops cleanly when a daily Gemini quota runs out, and the next run (after 08:00 UTC) continues. Tables only use
queries that every system finished, so partial runs stay comparable. `--fresh` starts over.

### 7. Keep free databases awake
Add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD` as GitHub
Actions secrets; `.github/workflows/keepalive.yml` pings both daily.

## Evaluation design

* **No leakage**: queries are split 70/30 by a fixed hash. Only **train** queries become search sessions and
  gold-label graph edges; **test** queries are used only by `npm run eval`.
* **Retrieval ablation** against AILA gold labels: keyword → vector → hybrid → + query decomposition →
  + knowledge graph → + corrective grading. Metrics: R@5/10/20, P@10, MRR, MAP, nDCG@10 for cases and statutes.
* **Answer quality**: claim-level faithfulness and search-phrase usefulness (LLM judge), share of cited cases
  that were grounded before the verifier, ids removed by the verifier, latency (mean/p95), tokens per answer.

## Traceability

Every answer has a trace id. In Neo4j Browser, show one answer's evidence trail:
```cypher
MATCH p = (a:Answer {id: $id})-[:SUPPORTED_BY|RECOMMENDS|SUGGESTS|USED_SESSION]->()
OPTIONAL MATCH q = (a)-[:USED_SESSION]->(:Session)-[:FOUND_RELEVANT|TRIED]->()
RETURN p, q
```
And how a past session found its cases:
```cypher
MATCH p = (s:Session)-[:TRIED]->(:Phrase)-[:SURFACED]->(c:Case)<-[:FOUND_RELEVANT]-(s)
RETURN p LIMIT 50
```

## Known limitations (starting list for the report)

* The search-session logs are **synthetic** (LLM-simulated from real AILA labels), not real paralegal logs.
* AILA is small (tens of queries), so metric differences between systems have wide confidence intervals.
* The LLM judge is the same model family as the generator, so its scores may be optimistic.
* Free tiers: Gemini rate limits slow ingestion; Supabase (500 MB) and Aura Free pause when idle;
  Vercel functions are time-limited, so an answer (4-6 model calls) takes roughly 10-30 s.
* Gemini free-tier requests may be used by Google to improve its models; fine for public judgments,
  not for real client matters.
* Indian Supreme Court only, English only; no check for whether a precedent was later overruled.
