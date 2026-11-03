-- spec-522 t-8 — read-only prod sizing + EXPLAIN for the ⌘K decisions/issues FTS arms.
--
-- Run through spec-522-search-sizing.sh, never by hand against a writable session: the
-- wrapper sets default_transaction_read_only=on and a statement_timeout via PGOPTIONS, so
-- every statement below is refused if it would write, and none can hang prod.
--
-- psql variables (set by the wrapper):
--   :ns  namespace slug of the Memex to EXPLAIN against   (e.g. mindset-prod)
--   :mx  memex slug                                       (e.g. mindset-four)
--   :q   a common free-text query                         (e.g. agent)
--
-- Answers three questions spec-522 never had a number for (s-2, s-8 §4, s-10):
--   §1  how big decisions/issues are on prod — which decides whether dec-4's STORED
--       generated column (a full-table rewrite under ACCESS EXCLUSIVE) is still acceptable
--   §2  which half of the decisions arm holds the ~5 s on mindset-four: FTS scan or vector
--   §3  how long the rewrite's tokenisation would take (a lower bound on the lock hold)
--
-- The SQL in §2 mirrors packages/server/src/services/memex-search/retrieval.ts
-- (runDecisionFts / runDecisionVector / runIssueFts) as of origin/develop 27183a80.
-- If those functions change, re-copy them — an EXPLAIN of a stale query measures nothing.
--
-- std-31: tenant Memexes outside the mindset-prod namespace print as anonymous labels.

\set ON_ERROR_STOP on
\pset pager off
\timing on

\echo '══ §0 session guard — both MUST read on / non-zero ══'
SHOW default_transaction_read_only;
SHOW statement_timeout;
SELECT extversion AS pgvector_version FROM pg_extension WHERE extname = 'vector';
-- NULL until pgvector's library is loaded in this session; the vector EXPLAIN in §2c loads
-- it, so a NULL here means "default 40", not "unset".
SELECT coalesce(current_setting('hnsw.ef_search', true), '(default 40)') AS hnsw_ef_search;

\echo ''
\echo '══ §1a table sizes ══'
SELECT relname,
       pg_size_pretty(pg_relation_size(c.oid))        AS heap,
       pg_size_pretty(pg_total_relation_size(c.oid))  AS total_incl_toast_and_indexes,
       c.reltuples::bigint                            AS est_rows
FROM pg_class c
WHERE c.relname IN ('decisions', 'issues') AND c.relkind = 'r';

SELECT 'decisions' AS tbl, count(*) AS rows,
       round(avg(length(coalesce(title,'') || ' ' || coalesce(context,'') || ' ' || coalesce(resolution,''))))::int AS avg_chars,
       max(length(coalesce(title,'') || ' ' || coalesce(context,'') || ' ' || coalesce(resolution,''))) AS max_chars
FROM decisions
UNION ALL
SELECT 'issues', count(*),
       round(avg(length(coalesce(title,'') || ' ' || coalesce(body,''))))::int,
       max(length(coalesce(title,'') || ' ' || coalesce(body,'')))
FROM issues;

\echo ''
\echo '══ §1b the 10 largest Memexes by decision count (others anonymised, std-31) ══'
WITH per AS (
  SELECT dec.memex_id, count(*) AS decisions,
         round(avg(length(coalesce(dec.title,'') || ' ' || coalesce(dec.context,'') || ' ' || coalesce(dec.resolution,''))))::int AS avg_chars
  FROM decisions dec GROUP BY dec.memex_id
), ranked AS (
  SELECT per.*, row_number() OVER (ORDER BY decisions DESC) AS rk FROM per
)
SELECT r.rk,
       CASE WHEN n.slug = 'mindset-prod' THEN n.slug || '/' || m.slug ELSE 'tenant-' || r.rk END AS memex,
       r.decisions, r.avg_chars
FROM ranked r
JOIN memexes m ON m.id = r.memex_id
JOIN namespaces n ON n.id = m.namespace_id
WHERE r.rk <= 10
ORDER BY r.rk;

\echo ''
\echo '══ §1c decision embeddings by model (the vector arm filters on embedding_model) ══'
SELECT embedding_model, count(*) FROM decisions GROUP BY 1 ORDER BY 2 DESC;

-- Resolve the target Memex once.
SELECT m.id AS memex_id
FROM memexes m JOIN namespaces n ON n.id = m.namespace_id
WHERE n.slug = :'ns' AND m.slug = :'mx' \gset

\echo ''
\echo '══ §1d target Memex ══'
SELECT :'ns' || '/' || :'mx' AS memex,
       (SELECT count(*) FROM decisions WHERE memex_id = :'memex_id') AS decisions,
       (SELECT count(*) FROM issues    WHERE memex_id = :'memex_id') AS issues;

-- A real stored decision embedding from this Memex stands in for the query vector, so the
-- script makes no provider call. The prod provider name comes from the same row.
SELECT count(*) > 0 AS has_vec FROM decisions
WHERE memex_id = :'memex_id' AND embedding IS NOT NULL \gset
\if :has_vec
SELECT embedding::text AS qvec, embedding_model AS qmodel
FROM decisions
WHERE memex_id = :'memex_id' AND embedding IS NOT NULL
ORDER BY created_at DESC
LIMIT 1 \gset
\endif

\echo ''
\echo '══ §2a decisions FTS arm — common query ══'
EXPLAIN (ANALYZE, BUFFERS)
SELECT dec.id, dec.doc_id, dec.seq, dec.title, dec.context, dec.resolution, dec.status,
       dec.created_at, dec.resolved_at,
       COALESCE(NULLIF(TRIM(dec.actor_name), ''), NULLIF(TRIM(au.name), ''), au.email) AS author_name,
       d.handle, d.title, d.doc_type,
       ts_rank(
         to_tsvector('english',
           coalesce(dec.title, '') || ' ' ||
           coalesce(dec.context, '') || ' ' ||
           coalesce(dec.resolution, '')),
         plainto_tsquery('english', :'q')
       ) AS rank
FROM decisions dec
INNER JOIN documents d ON d.id = dec.doc_id
LEFT JOIN users au ON au.id = dec.actor_user_id
WHERE dec.memex_id = :'memex_id'
  AND d.archived_at IS NULL
  AND d.is_demo IS NOT TRUE
  AND to_tsvector('english',
        coalesce(dec.title, '') || ' ' ||
        coalesce(dec.context, '') || ' ' ||
        coalesce(dec.resolution, ''))
      @@ plainto_tsquery('english', :'q')
ORDER BY rank DESC
LIMIT 50;

\echo ''
\echo '══ §2b decisions FTS arm — zero-match query (pure scan cost, s-2 experiment 2) ══'
EXPLAIN (ANALYZE, BUFFERS)
SELECT dec.id
FROM decisions dec
INNER JOIN documents d ON d.id = dec.doc_id
WHERE dec.memex_id = :'memex_id'
  AND d.archived_at IS NULL
  AND d.is_demo IS NOT TRUE
  AND to_tsvector('english',
        coalesce(dec.title, '') || ' ' ||
        coalesce(dec.context, '') || ' ' ||
        coalesce(dec.resolution, ''))
      @@ plainto_tsquery('english', 'zqxjvkw')
LIMIT 50;

\echo ''
\echo '══ §2c decisions VECTOR arm ══'
\if :has_vec
EXPLAIN (ANALYZE, BUFFERS)
SELECT dec.id, dec.doc_id, dec.seq, dec.title,
       (dec.embedding <=> :'qvec'::vector) AS distance
FROM decisions dec
INNER JOIN documents d ON d.id = dec.doc_id
LEFT JOIN users au ON au.id = dec.actor_user_id
WHERE dec.memex_id = :'memex_id'
  AND d.archived_at IS NULL
  AND d.is_demo IS NOT TRUE
  AND dec.embedding IS NOT NULL
  AND dec.embedding_model = :'qmodel'
  AND (dec.embedding <=> :'qvec'::vector) < 0.65
ORDER BY dec.embedding <=> :'qvec'::vector
LIMIT 50;
\else
\echo '   (skipped — no embedded decision in this Memex to borrow a query vector from)'
\endif

\echo ''
\echo '══ §2d issues FTS arm — the control (same unindexed shape) ══'
EXPLAIN (ANALYZE, BUFFERS)
SELECT iss.id
FROM issues iss
INNER JOIN documents d ON d.id = iss.doc_id
WHERE iss.memex_id = :'memex_id'
  AND d.archived_at IS NULL
  AND d.is_demo IS NOT TRUE
  AND to_tsvector('english', coalesce(iss.title, '') || ' ' || coalesce(iss.body, ''))
      @@ plainto_tsquery('english', :'q')
LIMIT 50;

\echo ''
\echo '══ §3 rewrite cost lower bound — tokenise EVERY row once, as ADD COLUMN … STORED would ══'
\echo '   (the real rewrite also writes the heap + rebuilds every index: treat this as a floor)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(to_tsvector('english',
         coalesce(title, '') || ' ' || coalesce(context, '') || ' ' || coalesce(resolution, '')))
FROM decisions;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, '')))
FROM issues;

\echo ''
\echo '══ §4 write rate on decisions — how many writers an ACCESS EXCLUSIVE lock would block ══'
SELECT n_tup_ins, n_tup_upd, n_tup_del, n_live_tup, n_dead_tup, last_autovacuum
FROM pg_stat_user_tables WHERE relname IN ('decisions', 'issues');
