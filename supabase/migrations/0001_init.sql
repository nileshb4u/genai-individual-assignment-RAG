-- Legal precedent RAG: storage for documents, chunks (vector + full-text), AILA
-- queries/qrels, synthetic search sessions, and answer traces.
-- Run once in Supabase: Dashboard -> SQL Editor -> paste -> Run.

create extension if not exists vector;

-- Raw documents (the original file lives in Storage at storage_path)
create table if not exists documents (
  id text primary key,                          -- C123 | S45 | SES-AILA_Q1-1
  kind text not null check (kind in ('case', 'statute', 'session')),
  title text,
  storage_path text,
  metadata jsonb not null default '{}'::jsonb,  -- provisions, issues, summary ...
  created_at timestamptz not null default now()
);

-- Retrieval units. halfvec(768) halves storage vs vector(768) so ~40k chunks
-- fit easily in the 500 MB free database.
create table if not exists chunks (
  id bigserial primary key,
  doc_id text not null references documents(id) on delete cascade,
  kind text not null,
  chunk_index int not null,
  content text not null,
  embedding halfvec(768),
  fts tsvector generated always as (to_tsvector('english', content)) stored,
  unique (doc_id, chunk_index)
);

create index if not exists chunks_fts_idx on chunks using gin (fts);
create index if not exists chunks_doc_idx on chunks (doc_id);
-- One HNSW index per kind: a filter on a shared index would drop the few statute
-- and session rows. Embeddings are L2-normalised, so inner product == cosine.
create index if not exists chunks_case_hnsw on chunks using hnsw (embedding halfvec_ip_ops) where kind = 'case';
create index if not exists chunks_statute_hnsw on chunks using hnsw (embedding halfvec_ip_ops) where kind = 'statute';
create index if not exists chunks_session_hnsw on chunks using hnsw (embedding halfvec_ip_ops) where kind = 'session';

create table if not exists aila_queries (
  id text primary key,
  text text not null,
  split text not null check (split in ('train', 'test'))
);

create table if not exists qrels (
  query_id text not null references aila_queries(id) on delete cascade,
  doc_id text not null,
  relevance int not null default 1,
  primary key (query_id, doc_id)
);

create table if not exists search_sessions (
  id text primary key,
  query_id text not null references aila_queries(id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now()
);

-- Every answer the app gives, with the steps and the chunks it relied on.
create table if not exists answer_traces (
  id uuid primary key default gen_random_uuid(),
  question text not null,
  answer jsonb not null,
  steps jsonb not null,
  cited_chunk_ids bigint[] not null default '{}',
  cited_doc_ids text[] not null default '{}',
  latency_ms int,
  input_tokens int,
  output_tokens int,
  created_at timestamptz not null default now()
);

-- Server-only access: RLS on with no policies means only the service-role key
-- (used by the Vercel API routes and scripts) can read or write.
alter table documents enable row level security;
alter table chunks enable row level security;
alter table aila_queries enable row level security;
alter table qrels enable row level security;
alter table search_sessions enable row level security;
alter table answer_traces enable row level security;

-- Hybrid search = keyword (Postgres full-text) + semantic (pgvector), fused with
-- Reciprocal Rank Fusion. Set a weight to 0 for keyword-only / vector-only runs.
-- Long fact-pattern queries are turned into an OR of their stemmed terms, because
-- an AND of 200 words would match nothing.
create or replace function hybrid_search(
  query_text text,
  query_embedding text,          -- '[0.1,0.2,...]' literal
  match_count int default 20,
  filter_kind text default 'case',
  full_text_weight float default 1,
  semantic_weight float default 1,
  rrf_k int default 60
)
returns table (chunk_id bigint, doc_id text, kind text, content text, score float, kw_rank int, vec_rank int)
language plpgsql
stable
set hnsw.ef_search = 100
as $$
begin
  if filter_kind not in ('case', 'statute', 'session') then
    raise exception 'bad filter_kind %', filter_kind;
  end if;

  -- Dynamic SQL so the kind is a literal and the matching partial HNSW index is used.
  return query execute format($q$
    with q as (
      select to_tsquery('english',
               coalesce(nullif(array_to_string(tsvector_to_array(to_tsvector('english', $1)), ' | '), ''), 'xyzzy')) as tsq,
             $2::halfvec(768) as emb
    ),
    full_text as (
      select c.id, row_number() over (order by ts_rank_cd(c.fts, q.tsq) desc)::int as rank_ix
      from chunks c, q
      where c.kind = %1$L and c.fts @@ q.tsq
      order by ts_rank_cd(c.fts, q.tsq) desc
      limit $3 * 3
    ),
    semantic as (
      select c.id, row_number() over (order by c.embedding <#> q.emb)::int as rank_ix
      from chunks c, q
      where c.kind = %1$L and c.embedding is not null
      order by c.embedding <#> q.emb
      limit $3 * 3
    )
    select c.id, c.doc_id, c.kind, c.content,
           (coalesce(1.0 / ($6 + ft.rank_ix), 0.0) * $4
          + coalesce(1.0 / ($6 + s.rank_ix), 0.0) * $5)::float as score,
           ft.rank_ix, s.rank_ix
    from full_text ft
    full outer join semantic s on ft.id = s.id
    join chunks c on c.id = coalesce(ft.id, s.id)
    order by score desc
    limit $3
  $q$, filter_kind)
  using query_text, query_embedding, match_count, full_text_weight, semantic_weight, rrf_k;
end;
$$;

-- Storage bucket for raw files (private).
insert into storage.buckets (id, name, public)
values ('aila-raw', 'aila-raw', false)
on conflict (id) do nothing;
