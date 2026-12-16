// The RLS-gated tenant tables — the single source of truth for "which tables
// enforce per-tenant isolation" (spec-440 dec-2 / ac-11).
//
// Each table here carries a `<table>_memex_isolation` policy (FOR ALL, USING +
// WITH CHECK on `app.memex_id = memex_id`) created by the migrations (0081,
// 0087, 0092, 0100, 0114, 0115, 0125). A write to any of these tables only satisfies
// RLS when `app.memex_id` is set in the session — supplied by the rlsClient
// proxy from the `memexContext` ALS store (connection.ts). Under the non-owner
// runtime role `memex_app` (prod), a context-less write is REJECTED; under the
// owner role (dev/test/migrations) it is bypassed (std-36: ENABLE, NO FORCE).
//
// This list is HAND-MAINTAINED but drift-proofed: `rls-tables.pg-policy-parity`
// asserts it exactly equals `SELECT tablename FROM pg_policies WHERE policyname
// LIKE '%_memex_isolation'` against the live schema, so a new gated table (or a
// removed policy) that isn't reflected here fails CI. When you add/remove a
// `*_memex_isolation` policy in a migration, update this set in the same change.
//
// NOTE the deliberate EXCLUSION of `memex_emission_keys`: it was given the
// policy in 0081 but had it DROPPED in 0087_emission_keys_rls_exclusion.sql — it
// is an identity-establishment table read BEFORE any tenant context exists, so
// it must stay RLS-free (pinned by __regression__/emission-key-contextless-verify).
export const RLS_TENANT_TABLES: ReadonlySet<string> = new Set([
  // spec-520 dec-7 option C — gated by migration 0136. Registering it here also arms
  // spec-440's context guard for it.
  "ac_first_verified",
  "acs",
  // spec-585 t-5 — the Mindset agent conversation pointer (migration 0160).
  "agent_conversations",
  "clause_refs",
  "comment_mentions",
  "decision_facet_ballots",
  "decisions",
  // spec-660 t-1 — assets on a document, gated by migration 0218.
  "doc_assets",
  "doc_assignees",
  "doc_comments",
  "document_tags",
  "document_versions",
  "documents",
  "facet_routing_log",
  "issues",
  // spec-590 t-3 — the four milestone tables (dec-9, dec-10, dec-11), gated by
  // migration 0166. Listing them here also arms spec-440's context guard for them.
  // spec-591 t-1 — a milestone AC's covering Specs and evidence notes (dec-7), gated by
  // migration 0171. Listing them here also arms spec-440's context guard for them.
  "milestone_ac_evidence",
  "milestone_ac_specs",
  "milestone_acs",
  "milestone_assignees",
  "milestone_events",
  "milestones",
  // spec-692 t-1 — the Outcome events store, gated by migration 0225: the stored counts,
  // the id table that counts one event once, the refusals, the per-day subject sets and the
  // raw events (the policy is on the partitioned parent). Listing them here also arms
  // spec-440's context guard for them.
  "outcome_daily_counts",
  "outcome_event_ids",
  "outcome_event_refusals",
  "outcome_events",
  "outcome_subject_days",
  "outcome_window_counts",
  "presence",
  "qa_report_views",
  "repos",
  // spec-566 t-1 — the Spec lifecycle journal, gated by migration 0149. Listing it
  // here also arms spec-440's context guard, which is what makes a context-less
  // write fail LOUDLY rather than writing a tenant-less row.
  "spec_lifecycle_events",
  "standard_clause_facets",
  "standard_clauses",
  "tags",
  "task_facet_ballots",
  "tasks",
  // spec-520 t-9 / issue-8 — the per-day test-run rollup, gated by migration 0135.
  // The FIRST RLS-gated table written from the ingest path, which is why that path's
  // write transaction had to be wrapped in runWithMemexId in the same change: until
  // this table existed there was no policy a context-less emission write could fail.
  // Listing it here also arms spec-440's context guard for it.
  "test_run_daily",
]);

/** True iff `table` is one of the RLS-gated tenant tables (case-insensitive). */
export function isRlsGatedTable(table: string): boolean {
  return RLS_TENANT_TABLES.has(table.toLowerCase());
}
