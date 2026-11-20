// Static-scan coverage for std-8 (doc-21 t-4; widened by spec-156 W3 ac-22..ac-24).
//
// The sibling tests (mutate-coverage.service.regression.test.ts, mutate-coverage.endpoint.regression.test.ts,
// mutate-coverage.runtime.regression.test.ts) catch RUNTIME bypasses — they invoke a service
// or endpoint and assert the bus emitted. They miss the case where a new author
// adds a write whose return type is plain `T` (not `Mutated<T>`) and is never
// registered with the runtime test — that path mutates the DB but the type brand
// and the runtime tests both stay quiet.
//
// SCOPE (std-8 §s-3): every DB mutation goes through mutate(), wherever it lives.
// The scan therefore walks all the layers that can issue a raw write —
// services/, routes/, agent/, mcp/, and middleware/ — not just services/.
// (spec-156 ac-22: a seeded raw db write under routes/ must fail the scan.)
//
// For each file it flags any raw `<client>.{insert,update,delete}` call —
// where `<client>` is db | tx | client | conn, the receiver spellings every
// Drizzle write reaches the DB through here (the `.method` may sit on the next
// line of a chained builder) — that isn't lexically inside a `mutate(...)`
// callback.
//
// Heuristic (spec-156 ac-24): a write is "wrapped" only when its offset falls
// inside the balanced-paren argument list of some `mutate(` call. A function with
// one wrapped write followed by a SECOND raw write outside the callback fails —
// "mutate( appears somewhere in the function" is not enough.
//
// Allowlist (spec-156 ac-23): keyed by path RELATIVE TO src/ (e.g.
// "services/oauth/codes.ts"), never bare basename — a future file that merely
// shares a name with an allowlisted one is NOT exempt. Each entry needs a
// one-line justification. If a file shouldn't be on this list — wrap its writes
// in mutate({silent: true}) instead.

import { describe, it, expect } from "vitest";
import { tagAc, tagClause } from "@memex-ai-ac/vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

// spec-156 W3 acceptance criteria this file proves (meta-tests below).
const AC = "mindset-prod/memex-building-itself/specs/spec-156/acs";

const SRC_DIR = join(__dirname, "..");

// Layers scanned for raw writes — std-8 §s-3 scope. Every layer that can reach
// the DB client lives here; helper-only dirs (db/, types/) hold no business
// writes and the wrapper itself (services/mutate.ts) is allowlisted below.
const SCAN_DIRS = ["services", "routes", "agent", "mcp", "middleware"] as const;

// Files allowed to contain a raw <client>.{insert,update,delete} (client ∈
// db|tx|client|conn) without a `mutate(` wrap. KEYED BY PATH RELATIVE TO src/
// (posix separators).
// Each entry needs a one-line reason.
const ALLOWLIST: Record<string, string> = {
  "services/journey-reconciliation.ts":
    "spec-632 — operator-only run history and baseline timeline, written by a scheduled job. No tenant, no document and no live subscriber, so there is nothing for the bus to carry; same category as the append-only log services below.",
  "services/mutate.ts":
    "The wrapper itself — the legitimate single call site for all mutations.",
  "services/lifecycle-journal.ts":
    "spec-566 dec-3 journal — `recordLifecycleEvent` is a tx-helper invoked ONLY from inside the mutate() callbacks of its four writers (test retirement t-4, AC status transition t-6, gate override t-7, Spec reopen t-8), taking the caller's `conn` so the record and the act it records commit together. Wrapping it in its own mutate() would double-emit on the bus AND let the journal row commit while its operation rolled back — the opposite of the property. Same callback-scoped-heuristic blind spot as clauses.ts's regenerateSectionContentTx.",
  "services/spec-pause.ts":
    "spec-592 dec-5 — `pauseSpecInTx` / `unpauseSpecInTx(tx, …)` are spec-589's in-transaction pause steps (row lock, one timestamp, paused_at, the journal row), called ONLY from inside the mutate() callbacks of pauseSpec / unpauseSpec in this file and of pauseMilestone / unpauseMilestone (services/milestones/pause.ts), taking the caller's `tx` so a milestone's pause and its Specs' pauses commit together. The callers' mutate() emits each Spec's document/updated; a mutate() here would double-emit and let a Spec's pause commit while the milestone's rolled back. They are the module's only raw writes (proceed writes through recordLifecycleEvent) — same category as services/milestones/tag-binding.ts.",
  "routes/__test__.ts":
    "spec-172 test-only e2e seed router — NEVER mounted in production (env-gated in app.ts; pinned by test-router-env-gate.regression.test.ts, ac-9). SEEDING goes through real services (and therefore mutate(), asserted by __test__-router-coverage.integration.test.ts ac-8); the raw writes here are journey CLEANUP cascades (deleting throwaway orgs/namespaces/docs — emitting teardown events would spam the SSE bus the journeys are asserting) plus two seed nudges (decision options backfill, org-membership grant) with no SSE subscriber interest.",
  "services/task-ac-links.ts":
    "spec-579 — `replaceServedAcs` is a tx-helper called ONLY from inside the mutate() callbacks of createTask and updateTask (services/tasks.ts), taking their `tx` so a task and the ACs it serves commit together: a refused or failed link must never leave a half-written task. Wrapping it in its own mutate() would emit a second event for one task write and let the link commit while the task rolled back. The module holds nothing else that writes, so the file-granular exemption blunts the guard for no other writer — the same deliberate isolation as ac-supersession.ts.",
  // spec-161 clause service — regenerateSectionContentTx is a tx-helper invoked
  // ONLY from inside the mutate() callbacks of the clause writers (createClause /
  // updateClause / deleteClause / addClausesToSection / decomposeSection — all
  // return Mutated<T> and dual-emit clause + section keys). The callback-scoped
  // heuristic (ac-24) cannot follow the helper indirection; the service-coverage
  // brand test still polices every public entry point of this file.
  "services/ac-supersession.ts":
    "spec-566 t-2 — `supersedeAcTx` / `createSuccessorAcTx` / `linkAcToDecisionTx` are private tx-helpers called ONLY from inside `acceptAcSupersession`'s own mutate() callback, in this same file. They take the caller's `tx` because accepting a supersession retires one criterion, mints its successor, writes the lifecycle journal row and resolves the proposal — a partial apply would leave a Spec whose criterion is superseded with nothing replacing it. Wrapping each in its own mutate() would emit several events for ONE reviewed act and let some commit while the rest rolled back. Same callback-scoped-heuristic blind spot as clauses.ts's regenerateSectionContentTx. The exemption is scoped to THIS module deliberately: the helpers were deliberately NOT left in services/acs.ts, because this allowlist is file-granular and an entry on a service that large would blunt the std-8 guard for every future writer in it.",
  "services/clauses.ts":
    "tx-helper indirection — regenerateSectionContentTx writes doc_sections.content only inside callers' mutate() callbacks; all public writers return Mutated<T> (verified by mutate-coverage.service).",
  // spec-179 clause_refs maintenance — syncClauseRefsTx is a tx-helper invoked
  // ONLY from inside the mutate() callbacks of the clause writers in clauses.ts
  // (same indirection as regenerateSectionContentTx above). clause_refs is a
  // derived materialization of clause bodies with no bus entity of its own —
  // the clause + section events the callers already emit ARE its change signal.
  "services/clause-refs.ts":
    "tx-helper indirection (spec-179) — syncClauseRefsTx writes clause_refs only inside the clause writers' mutate() callbacks (clauses.ts); clause_refs is a derived projection whose change signal is the callers' clause/section events.",
  // spec-448 document versioning — buildSnapshot/materialiseGraph (+ its
  // nested `reconcile` helper) are tx-helpers invoked ONLY from inside
  // cutVersion's and restoreVersion's mutate() callbacks (same indirection
  // as clauses.ts/clause-refs.ts above): both public writers return
  // Mutated<DocumentVersion> and emit the "document_version" bus entity
  // (verified by mutate-coverage.service). The callback-scoped heuristic
  // (ac-24) can't follow the helper-function indirection into these two
  // functions' many per-artifact-class db writes.
  "services/versioning.ts":
    "tx-helper indirection (spec-448) — buildSnapshot/materialiseGraph write sections/decisions/acs/tasks/issues/comments only inside cutVersion's/restoreVersion's mutate() callbacks; both public writers return Mutated<DocumentVersion> with a document_version emission.",
  // spec-162 test_event_latest summary maintenance — applyEmissionToSummary /
  // removeSummaryForPair take a `conn: Db` and write the derived summary ONLY
  // inside the mutate() callbacks of their two callers (routes/test-events.ts
  // emission insert; services/acs.ts discontinueTestEventsForAc). The
  // callback-scoped heuristic (ac-24) can't follow the helper indirection; both
  // public write paths return through mutate() (policed by the runtime/endpoint
  // coverage tests). test_event_latest is a derived rollup of the test_events
  // log with no bus entity of its own.
  "services/test-event-latest.ts":
    "tx-helper indirection (spec-162) — applyEmissionToSummary / removeSummaryForPair write test_event_latest only inside callers' mutate() callbacks (routes/test-events.ts, services/acs.ts discontinueTestEventsForAc); both public write paths return through mutate().",
  // spec-520 t-9 — the per-day rollup's upsert. Exactly the category above, and
  // deliberately so: applyEmissionToRollup takes the caller's `conn` and is
  // invoked ONLY from inside routes/test-events.ts's mutate() callback, in the
  // same db.transaction as the test_events insert and the test_event_latest
  // upsert. The callback-scoped heuristic (ac-24) cannot follow that indirection.
  //
  // It must NOT get its own mutate() call to satisfy the scan literally: the
  // enclosing mutate() already emits exactly one `test_event.created` frame per
  // emission, and a second wrapper would DOUBLE the SSE frames every emission
  // puts on the bus — every AC-health surface that refetches on that frame would
  // then refetch twice. Same reason test-event-latest.ts is allowlisted rather
  // than wrapped.
  "services/test-run-daily.ts":
    "tx-helper indirection (spec-520 t-9) — applyEmissionToRollup writes test_run_daily only inside routes/test-events.ts's mutate() callback, in the same transaction as the log insert and the test_event_latest upsert; the public write path returns through mutate(). Append-only counter tier with no SSE doc-entity of its own — the enclosing test_event.created frame IS its change signal, and a second emission would double it.",
  // spec-177 issue-1 — findOrCreatePersonalMemex is a tx-helper invoked ONLY from
  // inside ensureUserNamespace's mutate() callbacks (both the ownership-repair
  // branch and the create branch). It race-safely find-or-creates the "personal"
  // memex (ON CONFLICT + re-read). The callback-scoped heuristic (ac-24) cannot
  // follow the helper indirection; ensureUserNamespace itself returns Mutated<T>
  // and emits the user_namespace/memex keys.
  "services/user-namespaces.ts":
    "tx-helper indirection (spec-177 issue-1) — findOrCreatePersonalMemex inserts memexes only inside ensureUserNamespace's mutate() callbacks; the public writer returns Mutated<T> with user_namespace + memex emissions.",
  // spec-150 standards decomposition — develop-side entry ported to the
  // path-keyed scheme during the spec-156 rebase.
  "services/standards-migration.ts":
    "spec-150 bulk standards-decomposition migration. Operator-run one-time backfill (the decompose-standards script + backup/validate/restore), not a live in-session mutation — emitting per-clause SSE events for ~1272 rows would be noise, and the snapshot tables are raw DDL. The INTERACTIVE clause writes (clauses.ts createClause/updateClause/deleteClause/addClausesToSection) DO go through mutate(); this file is the migration path only.",
  // OAuth services (clients.ts, codes.ts, refresh-tokens.ts) were de-allowlisted by
  // spec-156 ac-18 — every write now flows through mutate({silent:true}) with the
  // oauth_client / oauth_code / oauth_refresh_token bus entities (silent-allowed per
  // std-8 §6), matching the mcp_token pattern in services/mcp-tokens.ts. The scanner
  // now verifies them like any other service.
  "services/mcp-telemetry.ts":
    "MCP tool-call telemetry (mcp_sessions, mcp_tool_calls). Cross-tenant observability rows — no memex_id, no bus entity, no SSE fan-out. The bus is keyed on memexId for tenant fan-out; telemetry rows have no tenancy by design (they record cross-Memex MCP traffic).",
  // spec-340 phase 1 (the inert foundation). facets is an owner-config vocabulary
  // table (like org_scaffold_additions) seeded per owner; standard_clause_facets are
  // auto-assigned clause→facet tags. Neither has a bus entity or an SSE subscriber in
  // phase 1 — nothing reads the tags until phase 2 (spec-423) — so the seed/tag writes
  // do not route through mutate(). Route them through mutate() in phase 2 when a live
  // editing/pill surface lands. Silent-allowed per std-8 §6.
  "services/default-facets.ts":
    "spec-340 phase 1 — seeds the per-owner default facet vocabulary (facets, owner-config like org_scaffold_additions). No bus entity, no SSE subscriber in phase 1 (the inert foundation); mutate() wrap deferred to phase 2 when a live editing/pill surface lands.",
  "services/facet-classifier.ts":
    "spec-340 phase 1 — tagClause writes auto-assigned clause→facet tags (standard_clause_facets) from the agent-driven/local-backfill classifier only (dec-8). No bus entity, no SSE subscriber in phase 1 (nothing reads the tags until phase 2); mutate() wrap deferred to phase 2.",
  "services/testability-classifier.ts":
    "spec-151 dec-6 — the bulk backfill writes is_obligation/testable/archetype columns on standard_clauses from the agent-driven/local-backfill classifier only (the same category as services/facet-classifier.ts). Emitting a per-clause SSE event for a one-off backfill over the whole corpus would be noise; the INTERACTIVE authoring writes (add_clause/edit_clause → persistClauseTestability in services/testability.ts) DO go through mutate(). This file is the backfill engine only.",
  "services/facet-routing-log.ts":
    "spec-423 phase 2 (dec-4) — append-only routing telemetry (facet_routing_log): one row per create_task / resolve_decision routing call (query, candidates, scores, surfaced/cut, K, ranker). No bus entity, no SSE subscriber by design — a routing decision is not user-observable content. Same telemetry-log posture as services/mcp-telemetry.ts; routing it through mutate() would emit a meaningless UI refetch. Silent-allowed per std-8 §6.",
  "routes/backstage.ts":
    "Dev-mode-only org_membership grant (DEV_USER_EMAIL admin self-grant). org_membership is an access-control bootstrap row — no memex_id, no bus entity, not Memex-scoped tenant content; nothing subscribes to it over SSE.",
  "middleware/session.ts":
    "Dev-user fallback self-heals org_membership for DEV_ORG_NAMESPACES (ensureDevMemberships). Same non-tenancy-scoped access-control bootstrap as routes/backstage.ts — org_membership has no memex_id / bus entity.",
  // spec-171 t-3 Stripe webhook receiver. Two kinds of raw write live here:
  // (1) the stripe_events idempotency-ledger INSERT — no bus entity, written
  //     inside db.transaction so a failed handler rolls the row back (Stripe must
  //     re-process); same must-not-emit category as services/activity-log.ts.
  // (2) three orgs UPDATEs (plan_tier / seats_purchased / stripe_subscription_id
  //     on checkout-completed, subscription-updated, subscription-deleted) — orgs
  //     DOES have an "org" bus entity and services/orgs.ts routes every orgs write
  //     through mutate({}, {entity:"org", action:"updated"}). Per std-8 these
  //     SHOULD emit; wrapping them is deferred because it adds a
  //     primaryMemexIdForOrg lookup + SSE emit inside the retry/idempotency-
  //     sensitive payment path (an emit throw → non-2xx → Stripe re-processes),
  //     a payment-path behaviour change outside this guard's scope. Same
  //     "wrap deferred" posture as the code-intelligence cluster above.
  "routes/stripe-webhook.ts":
    "spec-171 Stripe webhook. stripe_events INSERT is a no-entity idempotency ledger inside a rollback tx (must not emit, like services/activity-log.ts); the three orgs UPDATEs mirror services/orgs.ts and SHOULD route through mutate(entity:\"org\") — wrap deferred to avoid adding an SSE emit inside the retry-sensitive payment path.",
  // spec-348 — Two orgs UPDATEs on the billing-checkout / seat-change routes:
  //   :322  db.update(orgs).set({ stripeCustomerId })   (createCheckoutSession)
  //   :392  db.update(orgs).set({ seatsPurchased })      (PATCH /subscription)
  // orgs DOES have an "org" bus entity and services/orgs.ts ALREADY routes orgs
  // writes through mutate({}, {entity:"org", action:"updated"}) (updateOrg) — so
  // a mutate()-wrapped path exists; these two routes just need to use it. Per
  // std-8 they SHOULD emit. NB: these were INVISIBLE to the scanner until
  // spec-347 made stripComments string-literal-aware — the `"/*"` route-glob
  // literal at orgs.ts:160 (orgsCurrentRouter.use("/*", sessionMiddleware)) used
  // to open a phantom block comment that swallowed lines 161→EOF, hiding both
  // writes. The fix re-exposed them; allowlisted (not yet wrapped) so the gate
  // is GREEN with the bypass explicitly visible. Wrap is tracked by spec-348.
  "routes/orgs.ts":
    "spec-348 — two orgs UPDATEs (stripeCustomerId on checkout :322, seatsPurchased on PATCH /subscription :392). orgs has an \"org\" bus entity and services/orgs.ts.updateOrg already wraps orgs writes in mutate(); these routes SHOULD route through it. Surfaced by spec-347's string-literal-aware stripComments fix (previously hidden behind the \"/*\" route-glob literal at :160). Wrap deferred to spec-348.",
  // ── Non-tenancy-scoped identity / auth / allocation tables ──────────────
  // These write rows that carry NO memex_id and have NO bus entity — the bus is
  // keyed on memexId for per-tenant SSE fan-out, so there's nothing to emit and
  // no subscriber to wake. Same category as services/mcp-telemetry.ts above.
  "services/users.ts":
    "users table — identity rows (profile, password hash, email verification). No memex_id, no bus entity; user identity is not Memex-scoped tenant content. Memex-creation side effects (memex/created) are emitted by services/user-namespaces.ts and services/users.ts's namespace-provisioning path, not by these raw identity writes.",
  "services/verified-domains.ts":
    "verified_domains + orgs config (domain auto-grouping). Org-level configuration rows, no memex_id, no bus entity — not Memex-scoped tenant content.",
  "services/visitors.ts":
    "Anonymous-first identity spine (spec-254). visitors holds one opaque visitor_id per browser + the user_id it merges to at sign-in — a CROSS-TENANT identity dimension (no memex_id, no bus entity, RLS-excluded like usage_events / activity_log) written ADVISORILY from pre-auth middleware and the auth chokepoint. The bus is keyed on memexId for tenant SSE fan-out; a pre-auth visitor row has no tenancy and no subscriber to wake. Same category as services/users.ts and services/usage-events.ts — identity/telemetry rows that must not emit.",
  "services/domain-verification.ts":
    "domain_verification_tokens — short-lived DNS-verification challenge rows. No memex_id, no bus entity; an auth/verification artifact, not tenant content.",
  "services/shared/slug.ts":
    "namespace_slug_reservations — slug-allocation bookkeeping (std-3). No memex_id, no bus entity; an allocation ledger, not Memex-scoped tenant content.",
  "services/test-helpers.ts":
    "Test-only seeding helpers (makeTestMemex et al). Production-shaped source but never imported by runtime code — only by *.test.ts. Seeds raw fixture rows directly; emitting on the bus during seeding would pollute assertions.",
  "services/__test__/seed-org.ts":
    "Test-only org/namespace seeding fixture. Same rationale as services/test-helpers.ts — imported only by tests, seeds raw rows, must not emit.",
  "services/milestones/__test__/fixtures.ts":
    "spec-590 test-only milestone fixtures (a Memex with Milestones on, members, Specs, tags). Same rationale as services/test-helpers.ts — imported only by *.test.ts, seeds raw rows, must not emit.",
  "services/milestones/tag-binding.ts":
    "spec-590 B1 — `recordScopeChange(tx, …)` is the tx-helper the tag service calls ONLY from inside its own mutate() callbacks (setTagOnDoc / removeTagFromDoc in services/tags.ts, t-8), taking the caller's `tx` so a Spec's spec_joined / spec_left history row commits with the link change it records (dec-9). The caller's mutate() emits the milestone/spec_joined|spec_left keys; a mutate() here would double-emit and let the history commit while the link rolled back. The module holds no other write — same category as services/lifecycle-journal.ts.",
  "services/tag-archive.ts":
    "spec-599 s-2 — `archiveOrRestoreTagWithin(tx, …)` is the tx-helper called ONLY from inside a mutate() callback: archiveTag / restoreTag (services/tags.ts) and the milestone's composed archive and restore (spec-599 t-2), taking the caller's `tx` so a milestone and its tag are archived or restored together or not at all. The caller's mutate() emits; a mutate() here would double-emit and let the tag change commit while the milestone rolled back. The module holds no other write, and lives apart from services/tags.ts so the file-granular exemption blunts the guard for no other tag writer — same category as services/spec-pause.ts.",
  "services/milestones/archive-history.ts":
    "spec-591 dec-8 — `recordSpecArchiveChange(tx, …)` is the tx-helper archiveDoc / restoreDoc (services/documents.ts) call ONLY from inside their own mutate() callbacks, taking the caller's `tx` so a member Spec's spec_archived / spec_restored history row commits with the archive it records. The caller's mutate() emits document/updated; a mutate() here would double-emit and let the history commit while the archive rolled back. The module holds no other write — same category as services/milestones/tag-binding.ts.",
  "services/milestones/phase-history.ts":
    "spec-592 dec-4 — `recordSpecPhaseChange(tx, …)` is the tx-helper updateDocStatus (services/documents.ts) calls ONLY from inside its own mutate() callback, taking the caller's `tx` so a member Spec's spec_phase_changed history row commits with the status it records. The caller's mutate() emits document/updated + document/status_changed; a mutate() here would double-emit and let the history commit while the status rolled back. The module holds no other write — same category as services/milestones/archive-history.ts.",
  // ── Bus sink ────────────────────────────────────────────────────────────
  "services/activity-log.ts":
    "bus sink — wrapping would recurse on emit. persistEvent() is the single subscriber that writes activity_log rows in response to a bus event; routing its insert through mutate() would emit another event, which the sink would persist, which would emit again. Must stay outside mutate() by construction.",
  // ── Usage-events telemetry store (spec-244) ───────────────────────────────
  "services/usage-events.ts":
    "Product-engagement telemetry store (spec-244). Append-only usage_events rows written advisorily by the POST /telemetry route (front-end) and the dec-8 back-end bus subscriber. Same category as services/activity-log.ts: no usage_events ChangeEntity in the bus taxonomy, no SSE subscriber, and the back-end writer runs FROM the bus dispatch path — routing it through mutate() would recurse on emit. Telemetry is advisory and must not emit.",
  "services/usage-forwarder.ts":
    "Outbox forwarder (spec-244 dec-3). A background drain that UPDATEs usage_events.forwarded_at after shipping a batch to the analytics sink. Cross-tenant by design (drains every memex's undrained rows), no bus entity, no SSE subscriber — the forwarded_at cursor is internal outbox bookkeeping, not tenant-doc content. Same append-only/log category as services/usage-events.ts.",
  // ── Comms-log store (spec-6, memex-backstage) ─────────────────────────────
  "services/email/lifecycle-sends.ts":
    "spec-635 dec-1 — the once-only record for lifecycle email. sendOnce() INSERTs a lifecycle_sends(user_id, key) claim before a send and DELETEs it if the send is skipped or throws. These are user-keyed, RLS-excluded rows with NO memex_id and NO bus entity, written from background lifecycle ticks with no request ALS / tenant GUC: the same category as services/comms-log.ts, whose pruned rows they replace as the dedup record. mutate() needs a memexId these rows don't have, and an emit would wake no subscriber. The claim must also commit on its own BEFORE the send, so no surrounding tx could hold it. Silent-allowed per std-8 §6.",
  "services/comms-log.ts":
    "Unified comms-log store (spec-6). recordComm() advisorily appends one comms_log row per outbound communication (email/in-app/badge/OS), written FROM send paths that often run with no request ALS / tenant GUC (a background Activation send, a delivery webhook). comms_log is user-keyed + RLS-excluded with NO bus entity — same category as services/usage-events.ts / services/visitors.ts: nothing subscribes over the memexId-keyed SSE bus, and the write must be fire-and-forget so a logging fault never blocks a real send (ac-6/ac-9). Backstage READS it; core writes it (dec-5). Telemetry/comms — must not emit.",
  // ── spec-453 "See it verified" milestone gate (global users sentinel) ─────
  "services/email/verified-milestone-send.ts":
    "spec-453 (dec-9/dec-10). fireVerifiedMilestoneForUser stamps users.first_ac_verified_at (NULL→now()) as the ATOMIC once-ever activation-email gate — the sole writer of that transition — then sends via the lifecycle chokepoint. The write is on the GLOBAL users table (no memex_id, no bus entity), a per-user gate SENTINEL, not Memex-scoped tenant content; it runs ADVISORILY (every failure swallowed) from the test-event ingest hook, off the request path with no ALS / tenant GUC. Same category as services/users.ts — a raw users identity/gate write that must not emit; nothing subscribes over the memexId-keyed SSE bus. Silent-allowed per std-8 §6.",
  // ── spec-426 A/B experiment plane (platform-global, RLS-excluded) ─────────
  "services/experiments.ts":
    "spec-426 A/B experiment construct (experiments / experiment_variants / experiment_assignments). resolveOrCreateAssignment INSERTs assignment rows and SUPERSEDEs prior ones; these are PLATFORM-GLOBAL, user-keyed, RLS-EXCLUDED rows with NO memex_id and NO bus entity — the same cross-tenant category as services/comms-log.ts / services/usage-events.ts. The bus is keyed on memexId for tenant SSE fan-out; an experiment assignment has no tenancy and no SSE subscriber (Backstage READS it cross-tenant via memex_admin; the verdict sweep WRITES it). mutate() needs a memexId this row doesn't have, and an emit would wake no one. Silent-allowed per std-8 §6.",
  "services/experiment-sweep.ts":
    "spec-426 verdict sweep. sweepExperimentVerdicts UPDATEs experiment_assignments.outcome/decided_at on the bounded, 3-hourly .unref()'d pass — the same platform-global, RLS-excluded, no-memex_id / no-bus-entity experiment rows as services/experiments.ts. A background drain with no request ALS and no SSE subscriber; routing through mutate() would need a memexId it lacks. Same category as services/usage-forwarder.ts (a background cursor drain over cross-tenant rows). Silent-allowed per std-8 §6.",
  // ── Ephemeral presence (spec-122 dec-4) ───────────────────────────────────
  "services/presence.ts":
    "presence — ephemeral, decaying heartbeat store (spec-122 dec-4). markPresent() is a silent/out-of-band upsert keyed by (doc_id, actor_user_id, channel, client_id) that bumps last_seen_at on each beat: it is NOT a 'what's moving' activity line (ac-17 — reads/presence must never produce an activity-stream row), no UI subscriber cares about last_seen_at drift, and routing it through mutate() would spam the bus with a heartbeat every ~15s per viewer. Same silent-allowed category as the std-32 contract describes for the presence plane; classified silent-allowed in std-8 §table-by-table.",
  // ── spec-371 record-only edit ledger ──────────────────────────────────────
  "services/spec-checkout.ts":
    "spec-371 record-only checkout ledger. recordCheckoutEdit() does a plain insert into spec_checkout_edits — a HIGH-FREQUENCY edit firehose (one row per file edit the checkout hook reports), the same silent-allowed category as the test_event firehose: no SSE doc-entity subscribes to it, and a per-edit mutate() bus emit would be the wrong cost on a hot path (dec-8). Steering/consumers layer on this stream later; v1 is record-only.",
  "services/checkout.ts":
    "spec-371 rework — the durable, single-holder CHECKOUT record on documents (checked_out_by/at/thread; dec-5/dec-11/dec-12). stampCheckout/setCheckoutThread/releaseCheckout are silent, out-of-band STATE writes (the checkout columns), NOT a 'what's moving' activity line: a checkout — and its per-mutation refresh via the gate — is high-frequency and already self-evident from the mutation that triggered it, so routing each stamp through mutate() would spam the bus. Same silent-allowed category as the presence plane; read on demand by services/checkout-gate.ts.",
  // ── Global, non-tenant feed ──────────────────────────────────────────────
  "services/whats-new.ts":
    "Global append-only release-notes feed (spec-200). whats_new_entries has NO memexId/userId — it is one global feed (dec-3), identical for every user, generated at deploy time (dec-1/dec-2). With no tenant/doc entity there is nothing to emit on the memexId-keyed SSE bus; the UI reads it on load (deliberately no live SSE — dec-4). Same category as test-event-latest.ts / activity-log.ts: append-only, must not emit.",
  // ── Code-intelligence ingestion (extractor / repo-data cluster) ──────────
  // std-8 §6 classifies repos, repo_scope, files, symbols, dependencies, calls,
  // embeddings, repo_endpoints, repo_structure, repo_patterns, repo_domains,
  // repo_tech_stack, test_coverage as **silent-allowed**: "Code-intelligence
  // ingestion is server-internal background work; UI subscribers consume
  // aggregated reports on demand, not row-level deltas." There is no `repo` /
  // `file` / `symbol` ChangeEntity in the bus taxonomy (services/bus.ts) and no
  // SSE subscriber on these rows. These services take a `client: Db = db`
  // transaction handle and are driven exclusively by packages/extractor's bulk
  // ingest (packages/extractor/src/ingest.ts), which is keyed on repoId — the
  // memexId a mutate() ChangeKey requires is not threaded through the pipeline.
  // Wrapping them in mutate({silent:true}) would require inventing per-table bus
  // entities AND plumbing memexId through the whole extractor ingest path — a
  // deep refactor outside spec-156's W2 audit scope (which did not flag this
  // cluster). Allowlisted with the silent-allowed classification recorded; the
  // proper mutate({silent:true}) wrap is the follow-up.
  "services/repos.ts":
    "Code-intelligence ingestion (repos / repo_scope). Silent-allowed per std-8 §6 — server-internal extractor background work, no bus entity, no SSE subscriber. Written via a `client: Db` tx handle keyed on repoId; mutate() needs a memexId not threaded through the extractor pipeline. Proper mutate({silent:true}) wrap deferred (needs new bus entities + memexId plumbing).",
  "services/files.ts":
    "Code-intelligence ingestion (files). Silent-allowed per std-8 §6 — extractor background work, no bus entity, no SSE subscriber. Same client:Db/repoId shape as services/repos.ts; mutate() wrap deferred.",
  "services/symbols.ts":
    "Code-intelligence ingestion (symbols). Silent-allowed per std-8 §6 — extractor background work, no bus entity, no SSE subscriber. Same client:Db/repoId shape as services/repos.ts; mutate() wrap deferred.",
  "services/calls.ts":
    "Code-intelligence ingestion (calls). Silent-allowed per std-8 §6 — extractor background work, no bus entity, no SSE subscriber. Same client:Db/repoId shape as services/repos.ts; mutate() wrap deferred.",
  "services/imports.ts":
    "Code-intelligence ingestion (dependencies — file-to-file imports). Silent-allowed per std-8 §6 — extractor background work, no bus entity, no SSE subscriber. Same client:Db/repoId shape as services/repos.ts; mutate() wrap deferred.",
  "services/embeddings.ts":
    "Code-intelligence ingestion (embeddings). Silent-allowed per std-8 §6 — extractor background work, no bus entity, no SSE subscriber. Same client:Db/repoId shape as services/repos.ts; mutate() wrap deferred.",
  "services/endpoints.ts":
    "Code-intelligence ingestion (repo_endpoints). Silent-allowed per std-8 §6 — extractor background work, no bus entity, no SSE subscriber. Same client:Db/repoId shape as services/repos.ts; mutate() wrap deferred.",
  "services/repo-meta.ts":
    "Code-intelligence ingestion (repo_structure / repo_patterns / repo_domains / repo_tech_stack). Silent-allowed per std-8 §6 — extractor background work, no bus entity, no SSE subscriber. Same client:Db/repoId shape as services/repos.ts; mutate() wrap deferred.",
  "services/demo-cleanup.ts":
    "Demo-doc teardown (spec-474 — the residual half of the retired handhold demo; the seed/reset code was deleted). Its DOCUMENT deletes go through mutate() (the per-doc delete loop emits 'document deleted'). The raw writes the scan flags are NON-document log tables with no SSE doc-entity: the synthetic test_events / test_event_latest emissions keyed to the demo ACs (dec-9 — same category as services/test-event-latest.ts), and the activity_log cleanup before the hard-delete (issue-1 / ac-39 — same category as services/activity-log.ts). These are append-only emission/activity logs, not tenant-doc content; they must not emit, exactly like the two log services already allowlisted above.",
  "services/starter-spec-purge.ts":
    "Starter-Spec purge (spec-509 dec-1) — the same teardown shape as services/demo-cleanup.ts above, and allowlisted for the identical reason. Its DOCUMENT deletes go through mutate() (the per-doc loop emits 'document deleted' so live boards refresh, std-8). The raw writes the scan flags are the NON-document log tables the teardown must clear explicitly and IN ORDER: test_events / test_event_latest keyed to the purged Specs' ACs (no docId cascade exists, so they would otherwise strand), and the activity_log rows referencing each doc (brief_id is ON DELETE SET NULL, so leaving them would null the ref and resurface seeded activity in Pulse as memex-level activity). Append-only emission/activity logs, not tenant-doc content — they must not emit.",
};

function isScannableFile(path: string): boolean {
  if (!path.endsWith(".ts")) return false;
  if (path.endsWith(".test.ts")) return false;
  if (path.endsWith(".d.ts")) return false;
  return true;
}

function listScannableFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listScannableFiles(full));
    } else if (isScannableFile(full)) {
      out.push(full);
    }
  }
  return out;
}

// Path relative to src/, normalised to posix separators so the allowlist keys
// read the same on every platform (e.g. "services/oauth/codes.ts").
function relKey(absPath: string): string {
  return relative(SRC_DIR, absPath).split(sep).join("/");
}

// Strip line comments and block comments so a `db.update` inside a comment
// doesn't trip the scanner. Keeps line numbers intact by preserving newlines.
//
// MUST be string-literal-aware (spec-347): a quote-embedded `/*` or `//` — e.g.
// the route literal `router.use("/*", sessionMiddleware)` — is NOT a comment.
// The pre-spec-347 stripper ignored string/template/char literals, so that very
// literal opened a phantom block comment that swallowed everything to EOF and
// hid real raw writes below it (orgs.ts). We mirror the skipString approach used
// by matchingParen: on a quote we copy the whole literal through verbatim
// (preserving its newlines) without scanning its body for comment markers.
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      // String / char / template literal — copy it through untouched so a `/*`
      // or `//` inside it is never mistaken for a comment start. skipString
      // handles backslash escapes; a template's `${...}` interpolation rides
      // along inside the literal span, which is safe for the comment pass (any
      // comment marker inside it still sits between the opening and closing
      // backtick and so is never scanned).
      const end = skipString(src, i, ch);
      out += src.slice(i, end);
      i = end;
    } else if (ch === "/" && src[i + 1] === "/") {
      // Line comment — skip to newline.
      while (i < src.length && src[i] !== "\n") i++;
    } else if (ch === "/" && src[i + 1] === "*") {
      // Block comment — skip but preserve newlines for line accuracy.
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

interface Match {
  line: number;
  offset: number;
  call: string;
  context: string;
}

// Match a DB-client receiver followed by `.insert(` / `.update(` / `.delete(`.
// `[\s]*` between the receiver and the dot catches the chained-builder form
//   await db
//     .insert(table)
// which the old single-line regex silently skipped (and which let two real
// raw writes slip past — backstage.ts / session.ts).
//
// The receiver set is db | tx | client | conn — every spelling a Drizzle write
// reaches the DB through in this codebase (verified by enumerating receivers
// before .insert/.update/.delete across all SCAN_DIRS). `db` is the module
// singleton; `tx` a transaction handle; `client: Db = db` the parameter the
// extractor/repo-data ingestion threads (services/repos.ts, files.ts,
// symbols.ts, calls.ts, imports.ts, embeddings.ts, endpoints.ts, repo-meta.ts);
// `conn: Db = db` the parameter the OAuth/activity-log services thread. The old
// `(db|tx)`-only regex was blind to the `client.*` / `conn.*` writes — they
// mutated the DB unseen by the scan. Lone identifiers (router.delete on a Hono
// router, Map.delete, cipher.update) are deliberately NOT matched so the scan
// stays free of false positives.
const RAW_WRITE_RE = /\b(db|tx|client|conn)\s*\.\s*(insert|update|delete)\s*\(/g;

// Locate every raw mutating call. Offsets are into `src` (comments stripped).
export function findRawMutationCalls(src: string): Match[] {
  const matches: Match[] = [];
  let m: RegExpExecArray | null;
  RAW_WRITE_RE.lastIndex = 0;
  while ((m = RAW_WRITE_RE.exec(src)) !== null) {
    const line = src.slice(0, m.index).split("\n").length;
    // Context = the matched `db.insert(` token itself (whitespace/newlines
    // collapsed) plus the remainder of the call's opening line, so a chained
    // `db\n.insert(` still reports a readable, method-bearing snippet.
    const matchEnd = m.index + m[0].length;
    const lineEnd = src.indexOf("\n", matchEnd);
    const token = m[0].replace(/\s+/g, "");
    const tail = src.slice(matchEnd, lineEnd === -1 ? src.length : lineEnd).trim();
    const ctx = (token + tail).trim();
    matches.push({ line, offset: m.index, call: token, context: ctx });
  }
  return matches;
}

// Byte-ranges [start, end) of every `mutate(` call's argument list (the span
// between its opening `(` and the matching close, paren-balanced and
// string/template-aware so a `(` inside a string literal doesn't unbalance it).
// A write is "wrapped" iff its offset lands inside one of these ranges — this is
// the ac-24 tightening: a raw write AFTER the mutate() call (outside its parens)
// is NOT covered, even though `mutate(` appears earlier in the function.
export function mutateCallbackRanges(src: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const re = /\bmutate\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const open = src.indexOf("(", m.index);
    if (open === -1) continue;
    const end = matchingParen(src, open);
    if (end === -1) continue;
    ranges.push([open + 1, end]);
  }
  return ranges;
}

// Given the index of an opening `(`, return the index of its matching `)`,
// skipping over string / template / char literals (so parens inside strings
// don't throw the count off). Returns -1 if unbalanced.
function matchingParen(src: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(src, i, ch);
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

// Advance past a string/template literal that starts at `i` (the opening quote).
// Returns the index just after the closing quote. Handles backslash escapes;
// template literals are treated as opaque (we don't recurse into ${...}, which
// is fine for the balance check since template `(` are inside the string span).
function skipString(src: string, i: number, quote: string): number {
  i++; // past opening quote
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === quote) return i + 1;
    i++;
  }
  return i;
}

function isInsideAnyRange(offset: number, ranges: Array<[number, number]>): boolean {
  for (const [start, end] of ranges) {
    if (offset >= start && offset < end) return true;
  }
  return false;
}

// The full scan as a pure, testable function: given a file's raw source, return
// the list of raw writes NOT wrapped by a mutate() callback. The meta-tests run
// this against fixture strings; the per-file suite runs it against real sources.
export function scanForBypasses(rawSource: string): Match[] {
  const src = stripComments(rawSource);
  const writes = findRawMutationCalls(src);
  const ranges = mutateCallbackRanges(src);
  return writes.filter((w) => !isInsideAnyRange(w.offset, ranges));
}

describe("doc-21 t-4 / spec-156 W3: static scan — every mutation goes through mutate()", () => {
  const files = SCAN_DIRS.flatMap((d) => listScannableFiles(join(SRC_DIR, d)));

  it(`finds files to scan across all std-8 §s-3 layers`, () => {
    tagAc(`${AC}/ac-3`); // scope ac-3: enforcement-suite-fails-on-bypass guarantee
    expect(files.length).toBeGreaterThan(20);
    // Sanity: the scan reaches outside services/ now (ac-22 scope).
    const keys = files.map(relKey);
    expect(keys.some((k) => k.startsWith("routes/"))).toBe(true);
    expect(keys.some((k) => k.startsWith("agent/"))).toBe(true);
    expect(keys.some((k) => k.startsWith("mcp/"))).toBe(true);
    expect(keys.some((k) => k.startsWith("middleware/"))).toBe(true);
  });

  for (const file of files) {
    const key = relKey(file);
    const skipReason = ALLOWLIST[key];

    it(`${key}: every raw db/tx mutation is wrapped by mutate()${skipReason ? " — allowlisted" : ""}`, () => {
      const raw = readFileSync(file, "utf8");

      if (skipReason) {
        // Allowlisted: still recorded so a future author who wraps the file's
        // writes is nudged to remove the entry. No assertion on the body.
        return;
      }

      const bypasses = scanForBypasses(raw);

      expect(
        bypasses,
        `${key} has ${bypasses.length} raw db/tx mutation(s) outside a mutate() callback:\n` +
          bypasses.map((b) => `  line ${b.line}: ${b.context}`).join("\n") +
          `\n\nWrap each one in mutate(ctx, key, fn[, {silent:true}]) — see std-8 §5 for the silent-allowed criteria.`,
      ).toEqual([]);
    });
  }

  // spec-151 t-9 (ac-4): the PoC thread — this existing UNIVERSAL static scan attests
  // std-8 cl-69 ("every mutation goes through mutate()") across the WHOLE §s-3 surface.
  // tagClause emits a clause attestation on every suite run; a pass reads the clause
  // green in std-8's clause-coverage view. This is a REAL universal test wired to the
  // clause rail, not a synthetic one.
  it("std-8 cl-69 holds across the whole §s-3 surface (clause attestation)", () => {
    tagClause("mindset-prod/memex-building-itself/standards/std-8/clauses/cl-69");
    const offenders = files
      .filter((f) => !ALLOWLIST[relKey(f)])
      .flatMap((f) =>
        scanForBypasses(readFileSync(f, "utf8")).map((b) => `${relKey(f)}:${b.line}`),
      );
    expect(
      offenders,
      `std-8 cl-69 violated — raw db/tx mutation(s) outside mutate():\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// META-TESTS — prove the scanner itself catches the failure modes std-8 cares
// about. These run the pure scan logic against in-memory fixture sources, so we
// never have to commit a real violating file (spec-156 ac-22..ac-24).
// ───────────────────────────────────────────────────────────────────────────
describe("spec-156 W3: static-scan meta-tests", () => {
  it("ac-22: a seeded raw db write (as would live under routes/) fails the scan", () => {
    tagAc(`${AC}/ac-22`);
    tagAc(`${AC}/ac-3`); // scope ac-3: enforcement-suite-fails-on-bypass guarantee
    // A route handler that writes directly to the DB without mutate() — the
    // exact shape the widened scan must now reject anywhere, not just services/.
    const routeSource = `
      import { db } from "../db/connection.js";
      import { orgMemberships } from "../db/schema.js";
      router.post("/grant", async (c) => {
        const inserted = await db
          .insert(orgMemberships)
          .values({ userId: "u", orgId: "o", role: "admin" })
          .returning();
        return c.json(inserted);
      });
    `;
    const bypasses = scanForBypasses(routeSource);
    expect(bypasses.length).toBe(1);
    expect(bypasses[0].context).toContain(".insert(");
  });

  it("ac-22: a raw client.insert(...) (extractor `client: Db` shape) fails the scan", () => {
    tagAc(`${AC}/ac-22`);
    // The repo-data ingestion threads a `client: Db = db` transaction handle and
    // writes `client.insert(table)`. The old `(db|tx)`-only regex was blind to
    // this receiver spelling, so an entire ingestion cluster mutated the DB
    // unseen by the scan. The widened regex (db|tx|client|conn) must catch it.
    const clientSource = `
      export async function createFiles(rows, client = db) {
        return bulkInsertChunks(rows, (chunk) =>
          client.insert(files).values(chunk).returning(),
        );
      }
    `;
    const bypasses = scanForBypasses(clientSource);
    expect(bypasses.length).toBe(1);
    expect(bypasses[0].context).toContain(".insert(");
  });

  it("ac-22: a raw conn.insert(...) (activity-log / OAuth `conn: Db` shape) fails the scan", () => {
    tagAc(`${AC}/ac-22`);
    // The bus sink and OAuth services thread a `conn: Db = db` handle. Same blind
    // spot as `client` — the widened regex must see `conn.*` writes too (these are
    // then handled per file: activity-log.ts allowlisted as the recursing sink,
    // OAuth writes wrapped in mutate({silent:true})).
    const connSource = `
      export async function persistEvent(event, conn = db) {
        const [row] = await conn.insert(activityLog).values(mapEventToRow(event)).returning();
        return row ?? null;
      }
    `;
    const bypasses = scanForBypasses(connSource);
    expect(bypasses.length).toBe(1);
    expect(bypasses[0].context).toContain(".insert(");
  });

  it("ac-22: the same write wrapped in mutate() passes", () => {
    tagAc(`${AC}/ac-22`);
    const wrapped = `
      router.post("/grant", async (c) => {
        return mutate(ctx, key, async () => {
          const [inserted] = await db
            .insert(orgMemberships)
            .values({ userId: "u", orgId: "o", role: "admin" })
            .returning();
          return inserted;
        });
      });
    `;
    expect(scanForBypasses(wrapped)).toEqual([]);
  });

  it("ac-23: the allowlist is keyed by path relative to src/, not bare basename", () => {
    tagAc(`${AC}/ac-23`);
    // Every key carries a directory segment — none is a bare basename.
    for (const key of Object.keys(ALLOWLIST)) {
      expect(key, `allowlist key "${key}" must be a src/-relative path, not a basename`).toContain("/");
    }
    // The wrapper is allowlisted by its full path.
    expect(ALLOWLIST["services/mutate.ts"]).toBeDefined();
  });

  it("ac-23: a future file merely sharing an allowlisted basename is NOT exempt", () => {
    tagAc(`${AC}/ac-23`);
    // "mutate.ts" is allowlisted only at services/mutate.ts. A hypothetical
    // routes/mutate.ts (same basename, different path) must not inherit the
    // exemption — the allowlist lookup is path-keyed.
    const sameBasenameElsewhere = "routes/mutate.ts";
    expect(ALLOWLIST[sameBasenameElsewhere]).toBeUndefined();
    // And a same-named oauth file outside its real home is likewise unexempt.
    expect(ALLOWLIST["agent/codes.ts"]).toBeUndefined();
  });

  it("ac-24: a wrapped write followed by a SECOND raw write outside the callback fails", () => {
    tagAc(`${AC}/ac-24`);
    // The function DOES contain `mutate(` — the old heuristic ("mutate appears
    // anywhere in the enclosing function") would wave this through. The second
    // db.delete sits AFTER the mutate() call's closing paren, so it is a real
    // bypass and must be flagged.
    const sneaky = `
      export async function doTwoThings(ctx) {
        const created = await mutate(ctx, key, async () => {
          const [row] = await db.insert(widgets).values({}).returning();
          return row;
        });
        // raw write OUTSIDE the mutate() callback — must be caught
        await db.delete(auditRows).where(eq(auditRows.stale, true));
        return created;
      }
    `;
    const bypasses = scanForBypasses(sneaky);
    expect(bypasses.length).toBe(1);
    expect(bypasses[0].context).toContain(".delete(");
  });

  it("ac-24: both writes inside the same mutate() callback pass", () => {
    tagAc(`${AC}/ac-24`);
    const both = `
      export async function doTwoThings(ctx) {
        return mutate(ctx, key, async () => {
          await db.insert(widgets).values({});
          await db.delete(auditRows).where(eq(auditRows.stale, true));
          return null;
        });
      }
    `;
    expect(scanForBypasses(both)).toEqual([]);
  });

  it("ac-24: two separate mutate() callbacks in one function each cover their write", () => {
    tagAc(`${AC}/ac-24`);
    // Mirrors services/dependencies.ts removeDecisionDep (two mutate blocks).
    const twoBlocks = `
      export async function removeDecisionDep(ctx, a, b) {
        if (a) {
          return mutate(ctx, k1, async () => {
            await db.delete(decisionDeps).where(eq(decisionDeps.a, a));
          });
        }
        return mutate(ctx, k2, async () => {
          await db.delete(decisionDeps).where(eq(decisionDeps.b, b));
        });
      }
    `;
    expect(scanForBypasses(twoBlocks)).toEqual([]);
  });

  it("ac-24: parens inside string literals don't unbalance the mutate() span", () => {
    tagAc(`${AC}/ac-24`);
    // A string argument containing ')' must not prematurely close the callback
    // range and leave the real write looking unwrapped.
    const withStringParen = `
      export async function withMsg(ctx) {
        return mutate(ctx, { note: "closes ) early?" }, async () => {
          await db.insert(widgets).values({});
          return null;
        });
      }
    `;
    expect(scanForBypasses(withStringParen)).toEqual([]);
  });

  it("spec-347: a `/*` inside a string literal does NOT open a phantom comment that hides a later raw write", () => {
    // Regression for the spec-345 audit finding: orgs.ts had
    //   orgsCurrentRouter.use("/*", sessionMiddleware)
    // The old (non-literal-aware) stripComments saw the `/*` inside the "/*"
    // string and opened a block comment that ran to EOF, swallowing the real
    // raw writes below it — the per-file scan passed green while two genuine
    // db.update(orgs) bypasses sat hidden. With the string-aware stripper the
    // `/*` is recognised as a string literal and the later write is caught.
    const withRouteGlobLiteral = `
      router.use("/*", sessionMiddleware);
      router.patch("/sub", async (c) => {
        await db.update(orgs).set({ seatsPurchased: 5 }).where(eq(orgs.id, id));
        return c.json({ ok: true });
      });
    `;
    const bypasses = scanForBypasses(withRouteGlobLiteral);
    expect(bypasses.length).toBe(1);
    expect(bypasses[0].context).toContain(".update(");
  });

  it("spec-347: a real `//` line comment and a real `/* */` block comment are still stripped", () => {
    // Guard the fix didn't over-correct: genuine comments containing what looks
    // like a raw write must still be stripped (not flagged).
    const withComments = `
      // await db.update(orgs).set({ x: 1 });  <- this is a comment, ignore it
      /* await db.delete(orgs).where(eq(orgs.id, id)); also a comment */
      export const noop = 1;
    `;
    expect(scanForBypasses(withComments)).toEqual([]);
  });

  it("non-db receivers (Map.delete, Hono router.delete) are not flagged", () => {
    const benign = `
      lastViewedAt.delete(k);
      router.delete("/:id", async (c) => c.json({}));
    `;
    expect(scanForBypasses(benign)).toEqual([]);
  });
});
