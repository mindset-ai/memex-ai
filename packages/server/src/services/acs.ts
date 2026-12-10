// Service layer for Acceptance Criteria (feat-ac-spike V0.0.1).
//
// An AC is a forward-facing testable assertion. Two flavours, same shape:
//   'scope'          — manager-authored, plain-English outcome commitment;
//                       direct parent is typically the Spec itself.
//   'implementation' — agent-spawned from a resolved Decision; technical;
//                       direct parent is typically one or more Decisions.
//
// Tenancy is via acs.brief_id (NOT NULL). Direct parentage is via
// ac_parent_links — separate from tenancy because blast-radius cascades
// follow direct parentage, not the tenancy column. See
// docs/ac-primitive-hypothesis.md for the full thesis.
//
// V0.0.1 surface:
//   createAc           — author an AC under a Spec, optionally linked to one parent
//   listAcsForBrief    — list ACs for a Spec, optionally filtered by kind/status
//   getAc              — fetch one AC by id
//   updateAc           — mutate AC statement (kind and status are NOT editable here)
//   deleteAc           — hard delete (FKs cascade ac_parent_links + task_satisfies_ac)
//   linkAcToParent     — add a parent link (parent_kind + parent_id)
//   unlinkAcFromParent — remove a parent link

import { and, eq, asc, desc, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  acs,
  acParentLinks,
  decisions,
  docComments,
  documents,
  memexes,
  namespaces,
  // spec-566 t-6 — the status journal the alignment series replays, so a
  // supersession changes today's number without redrawing the past.
  specLifecycleEvents,
  testEvents,
  testEventLatest,
} from "../db/schema.js";
import type { InferSelectModel } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "./mutate.js";
import { resolveActorColumns } from "./actor.js";
import { recordLifecycleEvent } from "./lifecycle-journal.js";
import { removeSummaryForPair } from "./test-event-latest.js";
import { countGateOverridesForBriefs } from "./done-gate.js";
import { countReopensForBriefs } from "./spec-reopen.js";
import { nextSeq, withSeqRetry } from "./shared/sequence.js";
import { parseAcSupersessionBody } from "./ac-supersession-body.js";
import { servingTasksByAc } from "./task-ac-links.js";
import type { ListTiming } from "../observability/docs-list-timing.js";

export type Ac = InferSelectModel<typeof acs>;
export type AcParentLink = InferSelectModel<typeof acParentLinks>;

export type AcKind = "scope" | "implementation";
export type AcStatus = "proposed" | "active" | "rejected" | "superseded";
// The parent-kind discriminator is a DB-level value, NOT the product noun.
// The `ac_parent_links` CHECK constraint is `parent_kind IN ('brief','decision')`
// (schema.ts). Renaming this value to 'spec' requires a separate Drizzle
// migration + row backfill and is out of scope for b-105 — same posture as the
// `kind: "brief"` discriminator on comments (see services/comments.ts). The
// product noun is "Spec"; this literal stays "brief" so existing rows + the
// CHECK keep working. Allowlisted in .legacy-spec-vocab-allowlist.txt.
export type ParentKind = "brief" | "decision";

// Verifies the doc exists in the memex; throws NotFoundError otherwise. Mirrors the
// guard pattern in services/decisions.ts:assertDocInAccount.
async function assertBriefInMemex(memexId: string, briefId: string): Promise<void> {
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, briefId), eq(documents.memexId, memexId)),
  });
  if (!doc) {
    throw new NotFoundError(`Spec ${briefId} not found in memex ${memexId}`);
  }
}

export interface CreateAcInput {
  memexId: string;
  briefId: string;
  kind: AcKind;
  statement: string;
  status?: AcStatus;
  // Optional parent link to create alongside the AC. If omitted for a Scope AC,
  // the caller should typically link parent_kind='brief' so blast-radius
  // cascades work. If omitted for an Implementation AC, the AC has no parent
  // Decision (rare but allowed: defaults, mid-build discoveries, imports).
  parent?: { kind: ParentKind; id: string };
}

export async function createAc(
  input: CreateAcInput,
  ctx: RequestCtx = {},
): Promise<Mutated<Ac>> {
  const { memexId, briefId, kind, statement, status = "active", parent } = input;
  if (!statement.trim()) {
    throw new ValidationError("AC statement is required");
  }
  await assertBriefInMemex(memexId, briefId);

  // Allocate seq + insert under withSeqRetry, mirroring createDecision (b-38 F-3).
  // Concurrent creates under the same Spec shouldn't 23505 on the unique constraint.
  const result = await mutate(
    ctx,
    { memexId, docId: briefId, entity: "ac", action: "created" },
    async () =>
      withSeqRetry(
        async () => {
          const seq = await nextSeq(acs, acs.seq, acs.briefId, briefId);
          const [row] = await db
            .insert(acs)
            // spec-122 dec-2/dec-5 — stamp WHO + HOW at write time (ac-20).
            .values({ memexId, briefId, seq, kind, statement, status, ...(await resolveActorColumns(ctx)) })
            .returning();
          if (parent) {
            await db.insert(acParentLinks).values({
              acId: row.id,
              parentKind: parent.kind,
              parentId: parent.id,
            });
          }
          return row;
        },
        "acs_brief_id_seq_unique",
      ),
  );
  return result;
}

export interface ListAcsFilter {
  kind?: AcKind;
  status?: AcStatus;
}

export async function listAcsForBrief(
  memexId: string,
  briefId: string,
  filter: ListAcsFilter = {},
): Promise<Ac[]> {
  await assertBriefInMemex(memexId, briefId);
  const conditions = [eq(acs.memexId, memexId), eq(acs.briefId, briefId)];
  if (filter.kind) conditions.push(eq(acs.kind, filter.kind));
  if (filter.status) conditions.push(eq(acs.status, filter.status));
  // spec-448 (gap closure, ac-18): exclude ACs a version cut left behind
  // (retired_at_version stamped) from the live read — they still render when
  // viewing the version they were retired at (getVersionSnapshot).
  conditions.push(isNull(acs.retiredAtVersion));
  return db.query.acs.findMany({
    where: and(...conditions),
    orderBy: [asc(acs.seq)],
  });
}

export async function getAc(memexId: string, acId: string): Promise<Ac> {
  const row = await db.query.acs.findFirst({
    where: and(eq(acs.id, acId), eq(acs.memexId, memexId)),
  });
  if (!row) {
    throw new NotFoundError(`AC ${acId} not found in memex ${memexId}`);
  }
  return row;
}

/**
 * The verification state of ONE criterion, for the guards below.
 *
 * spec-566 t-3. Deliberately NOT a denormalised `acs.is_verified` column: the
 * value is derived from `test_event_latest` plus the acceptance overlay, and a
 * stored copy would be a second source of truth for something `test_events`
 * already owns — invalidated on every emission, every retirement and every
 * manual accept [per std-50]. The read below is one indexed lookup on the
 * (memex_id, subject_ref) index the AC-tab snapshot already relies on, returning
 * one row per test_identifier — units, not thousands [per std-39].
 */
async function verificationStateOfAc(memexId: string, ac: Ac, slugs: BriefSlugs) {
  const subjectRef = buildAcRef(slugs, ac.seq);
  const summaryRows = await db
    .select({
      testIdentifier: testEventLatest.testIdentifier,
      latestStatus: testEventLatest.latestStatus,
      latestRunAt: testEventLatest.latestRunAt,
      runCount: testEventLatest.runCount,
    })
    .from(testEventLatest)
    .where(
      and(eq(testEventLatest.memexId, memexId), eq(testEventLatest.subjectRef, subjectRef)),
    );
  const tests: AcTestSnapshot[] = summaryRows.map((r) => ({
    testIdentifier: r.testIdentifier === "" ? null : r.testIdentifier,
    latestStatus: r.latestStatus as "pass" | "fail" | "error",
    latestRunAt: r.latestRunAt,
    runCount: r.runCount,
  }));
  // Through the SAME derivation the AC tab and the board roll-up use, so a
  // criterion can never be "verified enough to refuse an edit" while reading
  // untested on the surface the author is looking at.
  return verificationStateForAc(ac, tests);
}

/**
 * The states that mean "this criterion currently reads as satisfied", and are
 * therefore closed to a free rewrite [spec-566 dec-8].
 *
 * ⚠ ac-23 says "verified". This includes `accepted` as well, and that widening is
 * deliberate: spec-188's manual-acceptance overlay presents as satisfied on every
 * coverage surface, so leaving it freely editable would close dec-8's door on one
 * hinge and leave it open on the other. `stale` and `failing` are NOT here — a
 * criterion whose tests are red or have gone quiet is exactly the one most likely
 * to need honest rewording, and refusing it would be the over-blocking ac-24
 * exists to catch.
 */
const SATISFIED_STATES: ReadonlySet<VerificationState> = new Set(["verified", "accepted"]);

export async function updateAc(
  memexId: string,
  acId: string,
  statement: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Ac>> {
  if (!statement.trim()) {
    throw new ValidationError("AC statement is required");
  }
  const ac = await getAc(memexId, acId); // tenancy check

  // ── The two guards [spec-566 dec-8 / dec-9], HOISTED above the write ──
  //
  // Not wrapped around it and not checked afterwards: a guarded validation is an
  // accepted invalid input [per std-53]. Both refusals name the call that clears
  // them — "this criterion is verified" states the obstacle, which is a defect
  // report, not a message.
  const { slugs, docStatus } = await resolveBriefContext(ac.briefId);

  if (docStatus === "done") {
    // dec-9. The marginal population is the UNVERIFIED criteria of a closed Spec;
    // the verified ones are already refused below. Where BOTH hold, say both
    // steps — naming only the reopen would send the author down a path that ends
    // in a second refusal.
    const alsoSatisfied = SATISFIED_STATES.has(
      await verificationStateOfAc(memexId, ac, slugs),
    );
    throw new ValidationError(
      alsoSatisfied
        ? "This Spec is closed and the criterion has already been verified, so its statement is frozen twice over. Reopen the Spec to make it editable again, then change this criterion with ac_supersession(verb: 'propose') — reopening alone will not unlock a verified criterion."
        : "This Spec is closed, so its criteria are frozen — a closed Spec's record of what was accepted must not change after the fact. Reopen the Spec if the criterion genuinely needs to change; the reopen is recorded with its reason.",
    );
  }

  if (SATISFIED_STATES.has(await verificationStateOfAc(memexId, ac, slugs))) {
    // dec-8. This is the enforcement point of the whole Spec: without it, the
    // cheapest way to clear dec-7's done-gate is to edit the criterion until it
    // is true, and every other guard passes vacuously.
    throw new ValidationError(
      // spec-657 dec-1: state the real path, so an agent neither resolves a decision
      // nor asks the person twice when the rules require neither.
      "This criterion has already been verified, so its wording is no longer a free edit — changing it now would retroactively change what the passing tests proved. " +
        "Under a decision on this Spec, call ac_supersession(verb: 'apply') with that decision's ref and the new statement: the decision has to exist but does not need to be resolved (the same change in separate calls is decision create, then ac_supersession propose, then accept). " +
        "Under a decision on another Spec, that decision must be resolved; then call ac_supersession(verb: 'propose') and ac_supersession(verb: 'accept'). Either way the original statement stays on the record.",
    );
  }

  return mutate(
    ctx,
    { memexId, docId: ac.briefId, entity: "ac", action: "updated" },
    async () => {
      const [row] = await db
        .update(acs)
        // spec-122 dec-2/dec-5 — re-attribute on edit (who touched it last).
        .set({ statement, updatedAt: new Date(), ...(await resolveActorColumns(ctx)) })
        .where(and(eq(acs.id, acId), eq(acs.memexId, memexId)))
        .returning();
      return row;
    },
  );
}

export async function deleteAc(memexId: string, acId: string): Promise<Mutated<Ac>> {
  const ac = await getAc(memexId, acId); // tenancy check + capture row for return
  return mutate(
    {},
    { memexId, docId: ac.briefId, entity: "ac", action: "deleted" },
    async () => {
      // FKs cascade: ac_parent_links + task_satisfies_ac rows for this AC
      // are dropped automatically.
      await db.delete(acs).where(and(eq(acs.id, acId), eq(acs.memexId, memexId)));
      return ac;
    },
  );
}

export async function linkAcToParent(
  memexId: string,
  acId: string,
  parent: { kind: ParentKind; id: string },
): Promise<Mutated<AcParentLink>> {
  const ac = await getAc(memexId, acId); // tenancy check
  return mutate(
    {},
    { memexId, docId: ac.briefId, entity: "ac_parent_link", action: "created" },
    async () => {
      const [row] = await db
        .insert(acParentLinks)
        .values({ acId, parentKind: parent.kind, parentId: parent.id })
        .onConflictDoNothing()
        .returning();
      // If the row already existed, the returning is empty; fetch and return it.
      if (row) return row;
      const existing = await db.query.acParentLinks.findFirst({
        where: and(
          eq(acParentLinks.acId, acId),
          eq(acParentLinks.parentKind, parent.kind),
          eq(acParentLinks.parentId, parent.id),
        ),
      });
      if (!existing) {
        throw new Error(`Failed to create or find ac_parent_link for ac ${acId}`);
      }
      return existing;
    },
  );
}

export async function unlinkAcFromParent(
  memexId: string,
  acId: string,
  parent: { kind: ParentKind; id: string },
): Promise<Mutated<void>> {
  const ac = await getAc(memexId, acId);
  return mutate(
    {},
    { memexId, docId: ac.briefId, entity: "ac_parent_link", action: "deleted" },
    async () => {
      await db
        .delete(acParentLinks)
        .where(
          and(
            eq(acParentLinks.acId, acId),
            eq(acParentLinks.parentKind, parent.kind),
            eq(acParentLinks.parentId, parent.id),
          ),
        );
    },
  );
}

export async function listParentLinks(acId: string): Promise<AcParentLink[]> {
  return db.query.acParentLinks.findMany({
    where: eq(acParentLinks.acId, acId),
  });
}

// ══════════════════════════════════════════════════════════════════════
// Verification view — joins acs ↔ test_events for the AC tab
// ══════════════════════════════════════════════════════════════════════
//
// Two queries, joined in memory by subject_ref. We could fold them into one big
// SQL with window functions but readability matters more than the round-trip
// here: the tab is a low-traffic surface, and the two-step shape makes the
// derivation rules (verified/failing/untested/stale) sit in TypeScript where
// they're testable rather than buried in a CTE.
//
// `subject_ref` per the emission contract (docs/ac-primitive-hypothesis.md and
// guidance/ac-emission.json) is the FULL canonical ref, not the bare handle:
//   <namespace>/<memex>/specs/<spec-handle>/acs/ac-<seq>
// We rebuild that string per AC and use it to match test_events.subject_ref.

/**
 * Days after which a verified AC's last test event makes it "stale" — the
 * code may still be doing the right thing, but the proof is out of date.
 * Documented as configurable later; hardcoded for V0.0.1. The number is
 * deliberately not committee-engineered — see the merge-request thread on
 * MR !20 follow-up: "I don't fucking know. Just go for seven." Adjusting
 * this is expected; it's one constant.
 */
export const STALE_THRESHOLD_DAYS = 7;

// spec-188 dec-1: 'accepted' is a first-class fifth state — the audited human
// override for ACs that can't be exercised by a digital test. It counts toward
// the verified percentage in the UI but keeps its own visual identity.
export type VerificationState =
  | "verified"
  | "failing"
  | "untested"
  | "stale"
  | "accepted";

export interface AcTestSnapshot {
  /** file::function or whatever the emitting test passed as test_identifier. */
  testIdentifier: string | null;
  /** Latest emission for this (subject_ref, test_identifier). */
  latestStatus: "pass" | "fail" | "error";
  latestRunAt: Date;
  /** Total emissions ever for this (subject_ref, test_identifier). */
  runCount: number;
}

export interface AcWithVerification {
  ac: Ac;
  canonicalRef: string;
  tests: AcTestSnapshot[];
  verificationState: VerificationState;
  /**
   * spec-566 t-2 (ac-7): this criterion holds an unaccepted supersession
   * proposal.
   *
   * DELIBERATELY NOT a member of `VerificationState`. ac-7's claim is that
   * proposing leaves the verdict UNCHANGED, and folding "supersession proposed"
   * into that union would make the verdict change by definition — silently
   * reclassifying the AC everywhere the union is switched on, including the
   * `=== "verified"` coverage filter below and phase-assessment's rollup. It is a
   * separate fact about the criterion, carried separately.
   */
  supersessionProposed: boolean;
  /** spec-669 dec-8 (ac-24): the id of that open proposal, so the criterion can link
   *  to the Inbox row holding it. null when none is open. */
  openProposalCommentId: string | null;
  /** null when the AC has no test events ever (untested). */
  daysSinceLastRun: number | null;
  /**
   * Polymorphic parent links — exactly mirrors `ac_parent_links` rows for this
   * AC. Implementation ACs typically have one decision parent; Scope ACs
   * typically have the spec itself as parent. The Decisions tab uses this
   * to render a coverage strip per resolved Decision (i.e. "filter ACs whose
   * parents include {kind:'decision', id:dec.id}").
   *
   * Empty array means the AC has no recorded parent — valid for V0.0.1 (the
   * service layer doesn't currently enforce a parent on create).
   */
  parents: Array<{ kind: ParentKind; id: string }>;
  /**
   * spec-578 dec-13: on a superseded AC, the decision that superseded it and the AC
   * that replaced it — derived on read from the accepted proposal, never stored
   * (spec-566 dec-2 keeps no successor pointer). `successorAcId` is null when the
   * proposal retired the AC without a replacement, or when no single successor can
   * be identified (the read refuses to guess). null on every live AC, and on a
   * superseded AC with no readable accepted proposal.
   */
  supersession: { byDecisionId: string; successorAcId: string | null } | null;
  /**
   * spec-583 dec-5 (t-8): on a criterion revised IN PLACE, the decision that changed
   * its statement and when (`statement_changed_at`). A revised criterion never left
   * the live set, so it is NOT a supersession and carries no successor — reporting it
   * through `supersession` would draw a self-loop on the map. null on a criterion that
   * was never revised, and on a superseded one (which reports `supersession`). null
   * also when the accepted proposal behind a revision is unreadable — logged with the
   * acId rather than failing the read, as for `supersession`.
   */
  revision: {
    byDecisionId: string;
    at: Date;
    /**
     * spec-583 dec-6 point 3 (ac-29): set when the deciding decision belongs to
     * ANOTHER Spec — the criterion reads "revised by <specHandle>/<decisionHandle>"
     * wherever its revised state is rendered. null for a same-Spec revision.
     */
    crossSpecCause: { specHandle: string; decisionHandle: string } | null;
  } | null;
  /** spec-579: the tasks recorded as serving this AC (task_satisfies_ac), and their seqs. */
  servedByTaskIds: string[];
  servedByTaskSeqs: number[];
}

interface BriefSlugs {
  namespace: string;
  memex: string;
  briefHandle: string;
}

/**
 * The slugs a canonical AC ref needs, plus the owning Spec's phase.
 *
 * spec-566 t-3 added `docStatus` to the SAME row rather than to a second query:
 * dec-9's guard needs the phase and dec-8's needs the ref, and both run on one
 * `ac(verb: "update")` call. One more column on a join that already happens costs nothing;
 * a second round trip on the write path would [per std-39].
 */
async function resolveBriefContext(
  briefId: string,
): Promise<{ slugs: BriefSlugs; docStatus: string }> {
  // The canonical ref uses the namespace + memex + spec HANDLE. The handle
  // (`spec-N` for Specs) lives on documents.handle. We pull all three in a
  // single join so the snapshot query doesn't need to hop the DB four times.
  const [row] = await db
    .select({
      namespace: namespaces.slug,
      memex: memexes.slug,
      briefHandle: documents.handle,
      docStatus: documents.status,
    })
    .from(documents)
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(documents.id, briefId))
    .limit(1);
  if (!row || !row.briefHandle) {
    throw new NotFoundError(`Spec ${briefId} not found or has no handle`);
  }
  return {
    slugs: {
      namespace: row.namespace,
      memex: row.memex,
      briefHandle: row.briefHandle,
    },
    docStatus: row.docStatus,
  };
}

async function resolveBriefSlugsForRef(briefId: string): Promise<BriefSlugs> {
  return (await resolveBriefContext(briefId)).slugs;
}

// Exported so the per-Spec aggregator (aggregateAcHealthForBriefs, b-66 t-2)
// can construct canonical refs identically to listAcsForBriefWithVerification.
// The board's health roll-up MUST share this builder — a hand-built ref that
// diverges by even a separator would silently break the test_events join and
// the card colour would lie relative to the AC tab.
export function buildAcRef(slugs: BriefSlugs, acSeq: number): string {
  return `${slugs.namespace}/${slugs.memex}/specs/${slugs.briefHandle}/acs/ac-${acSeq}`;
}

// Exported so the per-Spec aggregator (aggregateAcHealthForBriefs, b-66 t-2)
// derives state through the same helper as the AC tab. Card state can never
// disagree with tab state for the same AC — this is b-66 Scope AC-3 in code.
export function deriveVerificationState(
  tests: AcTestSnapshot[],
  daysSinceLastRun: number | null,
  // spec-188 dec-2: true when the AC carries a manual acceptance (accepted_at
  // set). Evidence wins — failing/erroring tests suppress the acceptance —
  // but absent contradicting evidence the acceptance presents, including over
  // verified/stale (passing tests "return" the AC to accepted, per dec-2).
  accepted = false,
): VerificationState {
  // ANY failing/erroring test wins — a partial pass is not verified, and
  // failing evidence suppresses a manual acceptance (spec-188 dec-2).
  const anyFailed = tests.some(
    (t) => t.latestStatus === "fail" || t.latestStatus === "error",
  );
  if (anyFailed) return "failing";
  if (accepted) return "accepted";
  if (tests.length === 0) return "untested";
  if (daysSinceLastRun !== null && daysSinceLastRun > STALE_THRESHOLD_DAYS) {
    return "stale";
  }
  return "verified";
}

/**
 * spec-583 dec-5 point 4 — the evidence that may speak for a criterion's CURRENT
 * statement.
 *
 * A criterion revised in place keeps its handle, so its tests keep reporting to it
 * — including passes recorded against the OLD statement. Those prove the old text,
 * not this one, so they are dropped. A fail or error counts whatever its date: a
 * test still tagged to the criterion and red is a live signal (typically that it
 * still asserts the old statement and must be rewritten), and spec-188 dec-2's
 * "failing evidence wins" holds across a revision too.
 *
 * Only the DERIVATION filters. Every surface still lists all of the criterion's
 * tests — the old green stays visible, it just no longer counts.
 */
function evidenceForCurrentStatement(
  tests: AcTestSnapshot[],
  statementChangedAt: Date | null,
): AcTestSnapshot[] {
  if (statementChangedAt === null) return tests;
  return tests.filter(
    (t) => t.latestStatus !== "pass" || t.latestRunAt > statementChangedAt,
  );
}

/**
 * The ONE derivation every AC surface goes through — the AC tab, the list path,
 * the per-Spec aggregator, phase assessment (via the list path) and the edit
 * guard [spec-566 dec-2, spec-583 dec-5 point 5]. Applying the revision filter at
 * each call site instead is how one surface ends up reading green while another
 * reads untested for the same criterion.
 */
function verificationStateForAc(
  ac: { acceptedAt: Date | null; statementChangedAt: Date | null },
  tests: AcTestSnapshot[],
  now: number = Date.now(),
): VerificationState {
  const counted = evidenceForCurrentStatement(tests, ac.statementChangedAt);
  const latestRunAt = counted.reduce<Date | null>(
    (acc, t) => (acc === null || t.latestRunAt > acc ? t.latestRunAt : acc),
    null,
  );
  const daysSinceLastRun =
    latestRunAt === null
      ? null
      : Math.floor((now - latestRunAt.getTime()) / (1000 * 60 * 60 * 24));
  return deriveVerificationState(counted, daysSinceLastRun, ac.acceptedAt !== null);
}

/**
 * Snapshot query for the AC tab: returns every AC for a Spec alongside its
 * latest test events and a derived verification_state.
 *
 * Ordering: by kind then seq, so the UI gets scope ACs before implementation
 * ACs and stable ordering within each kind. The kind split happens in the
 * caller (UI groups by `ac.kind`).
 */
export async function listAcsForBriefWithVerification(
  memexId: string,
  briefId: string,
): Promise<AcWithVerification[]> {
  // This read is on the Spec page's critical path, where each query is a round trip to
  // Cloud SQL, so the queries that do not need each other's answers go out together:
  // two waves where there were seven (pinned by routes/spec-page-load.perf.test.ts).
  const [, slugs, acRows] = await Promise.all([
    assertBriefInMemex(memexId, briefId),
    resolveBriefSlugsForRef(briefId),
    // spec-448 (gap closure, ac-18): exclude ACs a version cut left behind
    // (retired_at_version stamped) from the live AC-tab read — they still
    // render when viewing the version they were retired at (getVersionSnapshot).
    db.query.acs.findMany({
      where: and(eq(acs.memexId, memexId), eq(acs.briefId, briefId), isNull(acs.retiredAtVersion)),
      orderBy: [asc(acs.kind), asc(acs.seq)],
    }),
  ]);
  if (acRows.length === 0) return [];

  // Build the universe of subject_refs we care about, in one round-trip.
  const refByAcId = new Map(acRows.map((a) => [a.id, buildAcRef(slugs, a.seq)]));
  const allRefs = Array.from(refByAcId.values());
  const acIds = acRows.map((a) => a.id);

  const [summaryRows, proposalRows, parentLinks, servingByAcId] = await Promise.all([
    // spec-162: read the latest-per-(subject_ref, test_identifier) summary directly
    // instead of scanning the whole test_events history. One row per pair already,
    // so there's no latest-wins reduction to do in JS — the summary table did it,
    // making this O(active AC×test pairs), not O(history). Hidden events never
    // enter test_event_latest (the upsert skips them), so no hidden filter is
    // needed; test_identifier is stored as '' for the null case (dec-2).
    db
      .select({
        subjectRef: testEventLatest.subjectRef,
        testIdentifier: testEventLatest.testIdentifier,
        latestStatus: testEventLatest.latestStatus,
        latestRunAt: testEventLatest.latestRunAt,
        runCount: testEventLatest.runCount,
      })
      .from(testEventLatest)
      // spec-520 t-4 (ac-11): ONE bind parameter for the whole ref list.
      //
      // `IN (…)` binds one parameter PER REF, and each distinct COUNT is its own prepared
      // statement, plan-cache entry and pg_stat_statements row. That fragmentation is what
      // put 1,223 fingerprints — ~24.5% of the instance's 5,000 cap, which is 98.6% full and
      // already evicting — behind one logical read (issue-10).
      //
      // `= ANY($1::text[])` is one parameter however many refs there are, so ONE fingerprint.
      // Deliberately NOT rewritten to `memex_id = $1` alone like aggregateAcHealthForBriefs:
      // that read already touched every row of the tenant, so scoping it tenant-wide cost
      // nothing. This one serves a SINGLE Spec — tens of refs — and a tenant-wide read would
      // fetch ~148k rows for the largest Memex to filter down to a handful.
      //
      // memex_id is added alongside so tenancy is an explicit predicate rather than an
      // inference from ref-string uniqueness — the spec-396 posture, and what makes the
      // (memex_id, subject_ref) index usable here.
      .where(
        and(
          eq(testEventLatest.memexId, memexId),
          // sql.param() is load-bearing: a bare `${allRefs}` makes drizzle interpolate the
          // array as a LIST of parameters — the very fragmentation this is removing, and it
          // fails outright against `= ANY(…)`. sql.param binds it as ONE array parameter.
          sql`${testEventLatest.subjectRef} = ANY(${sql.param(allRefs)}::text[])`,
        ),
      ),

    // spec-566 t-2 (ac-7) + spec-578 dec-13: every supersession proposal on these
    // criteria, open AND resolved, in ONE query for the whole page [per std-39]. The
    // open ones say which criteria hold an unaccepted proposal (ac-7); the accepted
    // ones pair a superseded criterion with its successor (derivation below). Bounded
    // by the Spec's own ACs and served by doc_comments_ac_proposal_idx (0156 — the 0150
    // index was partial on OPEN proposals and could not serve this query; spec-578
    // issue-2, pinned by acs-proposals-index.spec-578). Queried here
    // rather than through the supersession service: that module imports the comment
    // writer, which would close an import cycle back onto this one.
    db
      .select({
        id: docComments.id,
        acId: docComments.acId,
        content: docComments.content,
        resolution: docComments.resolution,
        createdAt: docComments.createdAt,
        resolvedAt: docComments.resolvedAt,
        supersessionDecisionId: docComments.supersessionDecisionId,
      })
      .from(docComments)
      .where(
        and(
          eq(docComments.memexId, memexId),
          inArray(docComments.acId, acIds),
          eq(docComments.commentType, "plan_revision"),
        ),
      ),
    // Pull every parent link for our AC set in one query. The Decisions tab
    // uses these to find "the ACs hanging off this resolved decision" without
    // making the React layer fetch per-decision.
    db.query.acParentLinks.findMany({
      where: inArray(acParentLinks.acId, acIds),
    }),
    servingTasksByAc(acIds),
  ]);
  const openProposalByAcId = new Map<string | null, string>();
  for (const r of proposalRows) if (r.resolvedAt === null) openProposalByAcId.set(r.acId, r.id);
  const proposedAcIds = new Set(openProposalByAcId.keys());

  const parentsByAcId = new Map<
    string,
    Array<{ kind: ParentKind; id: string }>
  >();
  for (const link of parentLinks) {
    const list = parentsByAcId.get(link.acId) ?? [];
    list.push({
      kind: link.parentKind as ParentKind,
      id: link.parentId,
    });
    parentsByAcId.set(link.acId, list);
  }

  const supersessionByAcId = deriveSupersessions(acRows, parentsByAcId, proposalRows);
  const revisionByAcId = deriveRevisions(acRows, proposalRows);
  // spec-583 t-13 (ac-29): the deciding decisions' own Spec, so a revision filed from
  // another Spec can say which. One read for the page, only when something is revised.
  const causeIds = [...new Set([...revisionByAcId.values()].map((r) => r.byDecisionId))];
  const causeById = new Map(
    (causeIds.length
      ? await db
          .select({ id: decisions.id, seq: decisions.seq, docId: decisions.docId, handle: documents.handle })
          .from(decisions)
          .innerJoin(documents, eq(documents.id, decisions.docId))
          .where(and(eq(decisions.memexId, memexId), inArray(decisions.id, causeIds)))
      : []
    ).map((c) => [c.id, c]),
  );

  // Bucket the summary rows per subject_ref. One row per (subject_ref, test_identifier)
  // pair already, so this is a straight push — no latest-wins reduction. '' maps
  // back to null to preserve the AcTestSnapshot shape the prior reduce produced.
  const testsByRef = new Map<string, AcTestSnapshot[]>();
  for (const row of summaryRows) {
    const list = testsByRef.get(row.subjectRef) ?? [];
    list.push({
      testIdentifier: row.testIdentifier === "" ? null : row.testIdentifier,
      latestStatus: row.latestStatus as "pass" | "fail" | "error",
      latestRunAt: row.latestRunAt,
      runCount: row.runCount,
    });
    testsByRef.set(row.subjectRef, list);
  }

  const now = Date.now();
  return acRows.map((ac) => {
    const ref = refByAcId.get(ac.id)!;
    const tests = testsByRef.get(ref) ?? [];
    const latestRunAt = tests.reduce<Date | null>(
      (acc, t) =>
        acc === null || t.latestRunAt > acc ? t.latestRunAt : acc,
      null,
    );
    const daysSinceLastRun =
      latestRunAt === null
        ? null
        : Math.floor((now - latestRunAt.getTime()) / (1000 * 60 * 60 * 24));
    return {
      ac,
      canonicalRef: ref,
      tests,
      verificationState: verificationStateForAc(ac, tests, now),
      // `daysSinceLastRun` stays computed over ALL of the criterion's tests, not the
      // revision-filtered set the verdict uses [spec-583 t-3]. It answers "when did
      // this criterion's tests last run" — a fact that a revision does not change —
      // so a revised criterion can read "untested · ran 2 days ago" truthfully. The
      // "· revised" qualifier (t-4) is what tells the reader why those runs no
      // longer count.
      supersessionProposed: proposedAcIds.has(ac.id),
      openProposalCommentId: openProposalByAcId.get(ac.id) ?? null,
      daysSinceLastRun,
      parents: parentsByAcId.get(ac.id) ?? [],
      supersession: supersessionByAcId.get(ac.id) ?? null,
      revision: withCrossSpecCause(revisionByAcId.get(ac.id) ?? null, causeById, briefId),
      servedByTaskIds: servingByAcId.get(ac.id)?.ids ?? [],
      servedByTaskSeqs: servingByAcId.get(ac.id)?.seqs ?? [],
    };
  });
}

// The accept creates the successor inside the same transaction that resolves the
// proposal, but the successor's created_at comes from the database clock and the
// proposal's resolved_at from the application clock. This tolerance absorbs skew
// between the two; it does not widen the window enough to admit a later AC.
const SUCCESSOR_CLOCK_TOLERANCE_MS = 5_000;

/**
 * spec-578 dec-13: pair each superseded AC with the decision that superseded it and
 * the AC that replaced it, from its accepted proposal. The successor is the one AC,
 * other than the superseded one, that hangs off the proposal's decision and was
 * created while the proposal was open (filed → accepted). Several such ACs are
 * narrowed by the proposal's replacement text; if that still leaves anything but
 * exactly one, the successor is null. A wrong link would be worse than none.
 */
function deriveSupersessions(
  acRows: Array<{ id: string; status: string; statement: string; createdAt: Date }>,
  parentsByAcId: Map<string, Array<{ kind: ParentKind; id: string }>>,
  proposalRows: Array<{
    acId: string | null;
    content: string;
    resolution: string | null;
    createdAt: Date;
    resolvedAt: Date | null;
  }>,
): Map<string, { byDecisionId: string; successorAcId: string | null }> {
  const out = new Map<string, { byDecisionId: string; successorAcId: string | null }>();
  for (const ac of acRows) {
    if (ac.status !== "superseded") continue;
    const accepted = proposalRows
      .filter((r) => r.acId === ac.id && r.resolution === "accepted" && r.resolvedAt !== null)
      .sort((a, b) => b.resolvedAt!.getTime() - a.resolvedAt!.getTime())[0];
    if (!accepted) continue;
    const proposal = parseAcSupersessionBody(accepted.content);
    if (!proposal) {
      console.warn("[acs] unreadable accepted supersession proposal", { acId: ac.id });
      continue;
    }
    let successorAcId: string | null = null;
    if (proposal.after !== null) {
      const openedAt = accepted.createdAt.getTime();
      const closedAt = accepted.resolvedAt!.getTime() + SUCCESSOR_CLOCK_TOLERANCE_MS;
      const inWindow = acRows.filter(
        (c) =>
          c.id !== ac.id &&
          c.createdAt.getTime() >= openedAt &&
          c.createdAt.getTime() <= closedAt &&
          (parentsByAcId.get(c.id) ?? []).some(
            (p) => p.kind === "decision" && p.id === proposal.decisionId,
          ),
      );
      const candidates =
        inWindow.length > 1 ? inWindow.filter((c) => c.statement === proposal.after) : inWindow;
      successorAcId = candidates.length === 1 ? candidates[0].id : null;
    }
    out.set(ac.id, { byDecisionId: proposal.decisionId, successorAcId });
  }
  return out;
}

/** Attach the cross-Spec cause to a revision when its deciding decision lives elsewhere. */
function withCrossSpecCause(
  revision: { byDecisionId: string; at: Date } | null,
  causeById: Map<string, { seq: number; docId: string; handle: string }>,
  briefId: string,
): AcWithVerification["revision"] {
  if (!revision) return null;
  const cause = causeById.get(revision.byDecisionId);
  return {
    ...revision,
    crossSpecCause:
      cause && cause.docId !== briefId ? { specHandle: cause.handle, decisionHandle: `dec-${cause.seq}` } : null,
  };
}

/**
 * spec-583 t-8 — the revision a live criterion carries, read from the same proposal
 * rows the supersession pairing uses (no extra query). A criterion counts as revised
 * when it is still `active` and has `statement_changed_at`; the deciding decision is
 * the CAUSE COLUMN (`supersession_decision_id`, 0161) of its latest accepted proposal,
 * never parsed from the body [std-32]. An unreadable body therefore cannot make a
 * revised criterion lose its cause on one surface while another still shows it revised
 * (PR #866 review — the t-4 trap). An active criterion's latest accepted proposal is
 * always the revision: an accepted retire-only proposal leaves it superseded. The time
 * is the column, not the comment's resolvedAt: it is the instant verification keys on,
 * so the two can never disagree.
 */
function deriveRevisions(
  acRows: Array<{ id: string; status: string; statementChangedAt: Date | null }>,
  proposalRows: Array<{ acId: string | null; resolution: string | null; resolvedAt: Date | null; supersessionDecisionId: string | null }>,
): Map<string, { byDecisionId: string; at: Date }> {
  const out = new Map<string, { byDecisionId: string; at: Date }>();
  for (const ac of acRows) {
    if (ac.status !== "active" || ac.statementChangedAt === null) continue;
    const latest = proposalRows
      .filter((r) => r.acId === ac.id && r.resolution === "accepted" && r.resolvedAt !== null)
      .sort((a, b) => b.resolvedAt!.getTime() - a.resolvedAt!.getTime())[0];
    if (!latest?.supersessionDecisionId) {
      console.warn("[acs] revised criterion with no recorded cause on its accepted proposal", { acId: ac.id });
      continue;
    }
    out.set(ac.id, { byDecisionId: latest.supersessionDecisionId, at: ac.statementChangedAt });
  }
  return out;
}

// ══════════════════════════════════════════════════════════════════════
// Manual verification acceptance (spec-188 dec-1/dec-2)
// ══════════════════════════════════════════════════════════════════════
//
// The audited human override for ACs that can't be exercised by a digital
// test. These set/clear the *verification* overlay (accepted_by/accepted_at on
// the acs row); the only lifecycle *status* move here is spec-600's admission of
// a proposed criterion on acceptance, journalled in the same transaction.
//
// Evidence wins: the overlay is suppressed by failing test evidence in
// deriveVerificationState, never auto-deleted. Un-accept nulls both columns.

/**
 * Record a manual acceptance on an AC. `actor` is a display snapshot
 * (user.name ?? email) — same posture as test_events.actor. Re-accepting an
 * already-accepted AC refreshes actor + timestamp (idempotent in effect).
 */
export async function setAcAcceptance(
  memexId: string,
  acId: string,
  actor: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Ac>> {
  if (!actor.trim()) {
    throw new ValidationError("actor is required to accept an AC");
  }
  const ac = await getAc(memexId, acId); // tenancy check
  return mutate(
    ctx,
    { memexId, docId: ac.briefId, entity: "ac", action: "updated" },
    async () => {
      const actorCols = await resolveActorColumns(ctx);
      return db.transaction(async (tx) => {
        // spec-600 dec-1: "I certify it holds" implies "it is part of the Spec" —
        // a PROPOSED criterion is admitted (→ active) by this same act, so it can
        // never end accepted-but-proposed. The row is locked and its status read
        // inside the transaction, so a concurrent status change can't be
        // overwritten. Every other status is left as it is.
        const [current] = await tx
          .select({ status: acs.status })
          .from(acs)
          .where(and(eq(acs.id, acId), eq(acs.memexId, memexId)))
          .for("update");
        const admits = current?.status === "proposed";
        const [row] = await tx
          .update(acs)
          .set({
            acceptedBy: actor.trim(),
            acceptedAt: new Date(),
            ...(admits ? { status: "active" } : {}),
            updatedAt: new Date(),
            ...actorCols,
          })
          .where(and(eq(acs.id, acId), eq(acs.memexId, memexId)))
          .returning();
        // The admission is a status change, so it is journalled in the same
        // transaction — the alignment replay reads `from_status` from here, and
        // without the row an admitted criterion reads as active since creation,
        // rewriting the past (spec-566 t-6).
        if (admits) {
          await recordLifecycleEvent(
            {
              memexId,
              briefId: ac.briefId,
              acId,
              kind: "ac_status_changed",
              reason: "Admitted into the Spec by a hand acceptance (spec-600 dec-1).",
              fromStatus: "proposed",
              toStatus: "active",
              actorUserId: actorCols.actorUserId,
              actorName: actorCols.actorName,
              channel: ctx.channel ?? "server",
            },
            tx,
          );
        }
        return row;
      });
    },
  );
}

/**
 * Revoke a manual acceptance — nulls accepted_by/accepted_at, restoring the
 * purely test-derived verification state. Never touches `status`: a criterion
 * an acceptance admitted stays in the Spec (spec-600 dec-1). No-op-shaped if not accepted
 * (throws ConflictError so the UI can't silently un-accept nothing).
 */
export async function clearAcAcceptance(
  memexId: string,
  acId: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Ac>> {
  const ac = await getAc(memexId, acId); // tenancy check
  if (ac.acceptedAt === null) {
    throw new ConflictError(`AC ${acId} has no acceptance to revoke`);
  }
  return mutate(
    ctx,
    { memexId, docId: ac.briefId, entity: "ac", action: "updated" },
    async () => {
      const [row] = await db
        .update(acs)
        // spec-391: clearing the acceptance also clears the reviewed-verification
        // rationale — the reason is meaningless without the sign-off it explains.
        .set({
          acceptedBy: null,
          acceptedAt: null,
          reviewedReason: null,
          updatedAt: new Date(),
          ...(await resolveActorColumns(ctx)),
        })
        .where(and(eq(acs.id, acId), eq(acs.memexId, memexId)))
        .returning();
      return row;
    },
  );
}

// ══════════════════════════════════════════════════════════════════════
// Reviewed-verification sign-off (spec-391 dec-2)
// ══════════════════════════════════════════════════════════════════════
//
// The first-class reviewed-verification AC class — dec-2's escape hatch for the
// hard verify→done AC gate. A config/prose/Dashboard AC that cannot carry an
// automated test (Stripe settings, Apple notarization, policy ACs) is given a
// named, dated, REASONED human sign-off so it satisfies the gate (it derives to
// the `accepted` verification state) instead of permanently wedging the spec.
//
// This is an EXTENSION of spec-188's manual acceptance: it sets the same
// accepted_by/accepted_at overlay AND a reviewed_reason explaining why the AC
// can't be tested. The distinction from a bare setAcAcceptance is the recorded
// rationale — the gate and the audit can name it. Evidence still wins: a
// failing test suppresses the accepted state in deriveVerificationState.
//
// Like setAcAcceptance, this threads the caller's RequestCtx so
// actor_user_id/actor_name/channel are stamped per std-32 — a sign-off is a
// load-bearing human attribution, not an anonymous overlay write.

/**
 * Record a reviewed-verification sign-off on an AC: sets accepted_by +
 * accepted_at + reviewed_reason together. `actor` is the display snapshot
 * (user.name ?? email); `reason` explains why this AC cannot carry an automated
 * test. Both are required. Re-signing refreshes actor + timestamp + reason
 * (idempotent in effect). The activity contract columns are stamped from `ctx`.
 */
export async function setAcReviewedVerification(
  memexId: string,
  acId: string,
  actor: string,
  reason: string,
  ctx: RequestCtx = {},
): Promise<Mutated<Ac>> {
  if (!actor.trim()) {
    throw new ValidationError("actor is required to sign off an AC");
  }
  if (!reason.trim()) {
    throw new ValidationError(
      "a reason is required for a reviewed-verification sign-off (why this AC cannot carry an automated test)",
    );
  }
  const ac = await getAc(memexId, acId); // tenancy check
  return mutate(
    ctx,
    { memexId, docId: ac.briefId, entity: "ac", action: "updated" },
    async () => {
      const [row] = await db
        .update(acs)
        .set({
          acceptedBy: actor.trim(),
          acceptedAt: new Date(),
          reviewedReason: reason.trim(),
          updatedAt: new Date(),
          // std-32: stamp WHO + HOW from the request context on the sign-off.
          ...(await resolveActorColumns(ctx)),
        })
        .where(and(eq(acs.id, acId), eq(acs.memexId, memexId)))
        .returning();
      return row;
    },
  );
}

// ══════════════════════════════════════════════════════════════════════
// Test-event matrix (b-96) — per-AC history view + discontinue
// ══════════════════════════════════════════════════════════════════════
//
// The verification view aggregates per `test_identifier` into a single latest
// status. That hides orphans: a `test_identifier` whose tagged source has been
// renamed or deleted in the codebase keeps its last `fail` emission forever
// and shows up indistinguishable from an active failing test.
//
// The matrix surfaces every distinct `test_identifier` for an AC alongside
// the full emission timeline so a human can recognise "I renamed that test;
// the old row is junk" and discontinue it. Discontinue is a hard delete of
// the matching rows in `test_events`; there is no soft-delete state, no
// `discontinued_at` column, no audit log on this table. Re-emission produces
// a fresh row with new history — the data IS the state.

export interface TestEventEmission {
  status: "pass" | "fail" | "error";
  emittedAt: Date;
  /**
   * Actor — WHO emitted this event (spec-115 dec-6, spec-122 activity
   * contract). Top-level sibling of metadata. Null when the emission did
   * not include actor (pre-v0.1.0 wire format or a helper with no env-var
   * actor available).
   */
  actor?: string | null;
  /**
   * Extensible metadata bag (spec-115 v0.1.0). When the test posted
   * metadata with its emission, it lands here on the matrix view so the
   * admin UI tooltip can surface it. Null/undefined when no metadata was
   * posted (the common case for pre-v0.1.0 emissions).
   */
  metadata?: Record<string, string> | null;
}

export interface TestMatrixRow {
  /** test_identifier as emitted by the helper, or empty string when null. */
  testIdentifier: string;
  /** Retained emissions for this (subject_ref, test_identifier), newest-first. */
  emissions: TestEventEmission[];
  /**
   * spec-520 dec-9 (ac-42): the pair's last known state, carried forward from
   * test_event_latest when NO emission for it survives in the log. Null whenever
   * `emissions` is non-empty.
   *
   * ⚠ DELIBERATELY NOT AN ENTRY IN `emissions`. It is not a run inside the retention
   * window and must never be laid out on the matrix's shared time axis as though it were —
   * it would be positioned months off the axis and would claim evidence the log no longer
   * holds. Consumers render it as "last known", not as a cell.
   */
  carriedForward: { status: "pass" | "fail" | "error"; emittedAt: Date } | null;
}

/**
 * spec-520 t-12: the matrix shows at most this many emissions PER TEST.
 *
 * This is the bound spec-398's retention trim was providing by accident. Until now the
 * matrix had no LIMIT of its own and was survivable only because the trim capped each
 * (subject_ref, test_identifier) pair at RETENTION_KEEP=10 — a display bound nobody chose,
 * enforced by a deletion policy. t-12 deletes that trim in favour of a time window, under
 * which a busy pair keeps roughly an order of magnitude more rows (~2.68M emissions/day
 * across the fleet, spec-520 c-12). Without this the AC tab degrades on the day that
 * migration ships, with nothing in its diff to explain why.
 *
 * Ten preserves exactly what users see today. It is a display choice now, so changing it
 * is a decision about the UI rather than a side effect of a retention policy.
 */
export const MATRIX_EMISSIONS_PER_TEST = 10;

/**
 * Read the recent test-event history for one AC, grouped by `test_identifier`,
 * each row's emissions newest-first by `created_at` and capped at
 * MATRIX_EMISSIONS_PER_TEST per test.
 *
 * No server-side run-batching, no `run_id`-aware grouping, no inferred
 * "didn't run" cells (b-96 dec-11). One column entry per `test_events` row.
 */
export async function listTestMatrixForAc(
  memexId: string,
  acId: string,
): Promise<TestMatrixRow[]> {
  const ac = await getAc(memexId, acId); // tenancy check; 404 via NotFoundError
  const slugs = await resolveBriefSlugsForRef(ac.briefId);
  const subjectRef = buildAcRef(slugs, ac.seq);

  // spec-115 v0.1.0: hidden events are excluded from the matrix view too —
  // the matrix is the per-AC verification timeline that drives the badge.
  // Hidden audit history is in the DB but not surfaced in v0.1.0.
  //
  // The cap is PER TEST, via row_number() — not a plain LIMIT. A global limit would
  // starve whichever test_identifier sorted later, dropping an entire matrix ROW rather
  // than trimming a long one, and which row vanished would depend on how the AC's tests
  // happened to be named. The window orders by (created_at DESC, id DESC), the same
  // deterministic tiebreak the retention index uses, so a pair emitting several times
  // within one timestamp still cuts at a stable point.
  const events = (await db.execute(sql`
    SELECT id, subject_ref, test_identifier, status, created_at, actor, metadata, commit_sha
    FROM (
      SELECT te.*,
             row_number() OVER (
               PARTITION BY COALESCE(te.test_identifier, '')
               ORDER BY te.created_at DESC, te.id DESC
             ) AS rn
      FROM test_events te
      WHERE te.subject_ref = ${subjectRef} AND te.hidden = false
    ) ranked
    WHERE rn <= ${MATRIX_EMISSIONS_PER_TEST}
    ORDER BY created_at DESC, id DESC
  `)) as unknown as Array<{
    test_identifier: string | null;
    status: string;
    // ⚠ db.execute hands back RAW driver values, so a timestamptz arrives as a string
    // here — unlike the query-builder reads elsewhere in this file, which map it to a
    // Date. Typing it Date and trusting that is how a `.getTime is not a function`
    // reaches production through a green suite.
    created_at: Date | string;
    actor: string | null;
    metadata: Record<string, unknown> | null;
    commit_sha: string | null;
  }>;

  const byTestIdentifier = new Map<string, TestEventEmission[]>();
  for (const ev of events) {
    const key = ev.test_identifier ?? "";
    const list = byTestIdentifier.get(key) ?? [];
    list.push({
      status: ev.status as "pass" | "fail" | "error",
      emittedAt: ev.created_at instanceof Date ? ev.created_at : new Date(ev.created_at),
      actor: ev.actor ?? null,
      metadata: (ev.metadata as TestEventEmission["metadata"]) ?? null,
    });
    byTestIdentifier.set(key, list);
  }

  // spec-520 dec-9 (ac-42): a pair whose emissions have all left the retention window is
  // absent from the query above entirely — not an empty row, NO row. Under a time window
  // that is the majority case: measured on prod 2026-08-30, 196,978 of 243,339 pairs had
  // not run in three days. The badge would still read "Verified" (it comes from
  // test_event_latest, which retention never touches) above a blank grid.
  //
  // So pairs are enumerated from the summary too, and a dark one carries its last known
  // state. A second small indexed read rather than a wider join: this one is keyed on the
  // test_event_latest PK's leading column, and merging two small maps in JS is far easier
  // to follow than the four-CTE query that would fuse them.
  const summary = await db
    .select({
      testIdentifier: testEventLatest.testIdentifier,
      latestStatus: testEventLatest.latestStatus,
      latestRunAt: testEventLatest.latestRunAt,
    })
    .from(testEventLatest)
    .where(eq(testEventLatest.subjectRef, subjectRef));

  const rows: TestMatrixRow[] = Array.from(byTestIdentifier.entries()).map(
    ([testIdentifier, emissions]) => ({ testIdentifier, emissions, carriedForward: null }),
  );
  for (const pair of summary) {
    if (byTestIdentifier.has(pair.testIdentifier)) continue;
    rows.push({
      testIdentifier: pair.testIdentifier,
      emissions: [],
      carriedForward: {
        status: pair.latestStatus as "pass" | "fail" | "error",
        emittedAt: pair.latestRunAt,
      },
    });
  }

  // Stable row ordering across reads — emissions already DESC from the query.
  return rows.sort((a, b) => a.testIdentifier.localeCompare(b.testIdentifier));
}

// ──────────────────────────────────────────────────────────────────────
// Agent-facing test-event digest (spec-127 dec-2) — the ref-keyed read tool
// ──────────────────────────────────────────────────────────────────────
//
// listTestMatrixForAc EXCLUDES hidden rows (it drives the human badge timeline).
// The agent surface needs MORE: it must show which identifiers currently PIN the
// AC red (candidates for discontinue) AND which are already retired/hidden
// (candidates for restore). So this read sees every emission — hidden and not —
// and collapses to one digest row per test_identifier, computing the
// verdict-relevant view (latest NON-hidden status) alongside a `hidden` flag.

export interface TestEventDigestRow {
  /** test_identifier as emitted, or "" for the null bucket. */
  testIdentifier: string;
  /**
   * Status of the latest NON-hidden emission — what the verdict actually sees
   * (the verdict reads test_event_latest, which excludes hidden; spec-162).
   * null when every emission for the pair is hidden (fully retired).
   */
  latestStatus: "pass" | "fail" | "error" | null;
  /** created_at of the latest non-hidden emission, or null when fully retired. */
  latestRunAt: Date | null;
  /** commit_sha of the latest non-hidden emission (best-effort, often null). */
  lastCommit: string | null;
  /** Total emissions recorded (hidden + visible) — the audit depth. */
  count: number;
  /** No non-hidden emission remains — currently retired / invisible to the badge. */
  hidden: boolean;
  /** Latest non-hidden emission is fail/error — this identifier pins the AC red. */
  pinning: boolean;
  /**
   * spec-520 dec-9 (ac-42): true when NO emission for this pair survives in the log and
   * `latestStatus` therefore comes from test_event_latest rather than from a retained row.
   * `count` is 0 in that case — an honest audit depth, not a missing verdict.
   */
  carriedForward: boolean;
}

export async function listTestEventDigestForAc(
  memexId: string,
  acId: string,
): Promise<TestEventDigestRow[]> {
  const ac = await getAc(memexId, acId); // tenancy check; 404 via NotFoundError
  const slugs = await resolveBriefSlugsForRef(ac.briefId);
  const subjectRef = buildAcRef(slugs, ac.seq);

  // spec-520 t-12: an AGGREGATE, not a full-history fetch.
  //
  // This used to read every test_events row for the AC into Node and derive the digest in
  // JS — `count` was `evs.length`. It had no LIMIT and was survivable only because
  // spec-398's trim capped each pair at 10; t-12 removes that trim, and a busy pair then
  // carries roughly an order of magnitude more rows.
  //
  // ⚠ AND IT MUST NOT SIMPLY TAKE THE MATRIX'S BOUND. `count` is documented as the audit
  // depth — hidden AND visible. Capping this read would quietly redefine a number the UI
  // shows as "the last N", which is a subtler defect than the unbounded read it would be
  // fixing. Counting in the database keeps the number exact at any table size and reads no
  // row the digest does not use.
  const rows = (await db.execute(sql`
    WITH totals AS (
      SELECT COALESCE(test_identifier, '') AS tid, count(*)::int AS n
      FROM test_events
      WHERE subject_ref = ${subjectRef}
      GROUP BY 1
    ),
    -- spec-520 dec-9 (ac-42): the durable index of pairs. A pair whose rows have all left
    -- the window has no entry in totals and would vanish from the digest entirely.
    summary AS (
      SELECT test_identifier AS tid, latest_status, latest_run_at
      FROM test_event_latest
      WHERE subject_ref = ${subjectRef}
    ),
    -- ⚠ UNION, NOT a switch to the summary alone. Hidden emissions never reach
    -- test_event_latest (applyEmissionToSummary returns early on hidden), so a fully
    -- retired pair has rows here and NO summary row. Reading only the summary would repair
    -- dark pairs by silently dropping retired ones.
    pairs AS (
      SELECT tid FROM totals
      UNION
      SELECT tid FROM summary
    ),
    -- The newest row of ANY visibility, for the commit-sha fallback the JS version had.
    newest_any AS (
      SELECT DISTINCT ON (COALESCE(test_identifier, ''))
             COALESCE(test_identifier, '') AS tid, commit_sha
      FROM test_events
      WHERE subject_ref = ${subjectRef}
      ORDER BY COALESCE(test_identifier, ''), created_at DESC, id DESC
    ),
    -- The verdict view: the latest NON-hidden emission. Absent for a fully retired pair,
    -- which is exactly what the hidden flag reports.
    latest_visible AS (
      SELECT DISTINCT ON (COALESCE(test_identifier, ''))
             COALESCE(test_identifier, '') AS tid, status, created_at, commit_sha
      FROM test_events
      WHERE subject_ref = ${subjectRef} AND hidden = false
      ORDER BY COALESCE(test_identifier, ''), created_at DESC, id DESC
    )
    SELECT p.tid                                     AS test_identifier,
           COALESCE(t.n, 0)                          AS count,
           COALESCE(lv.status, s.latest_status)      AS latest_status,
           COALESCE(lv.created_at, s.latest_run_at)  AS latest_run_at,
           COALESCE(lv.commit_sha, na.commit_sha)    AS last_commit,
           -- Carried forward exactly when the log holds no visible row for the pair but
           -- the summary knows its state. A hidden-only pair satisfies neither side and
           -- stays reported as retired, which is what it is.
           (lv.status IS NULL AND s.latest_status IS NOT NULL) AS carried_forward
    FROM pairs p
    LEFT JOIN totals         t  ON t.tid  = p.tid
    LEFT JOIN summary        s  ON s.tid  = p.tid
    LEFT JOIN latest_visible lv ON lv.tid = p.tid
    LEFT JOIN newest_any     na ON na.tid = p.tid
    ORDER BY p.tid ASC
  `)) as unknown as Array<{
    test_identifier: string;
    count: number;
    latest_status: "pass" | "fail" | "error" | null;
    // Raw driver value — see the note on the matrix read above.
    latest_run_at: Date | string | null;
    carried_forward: boolean;
    last_commit: string | null;
  }>;

  return rows.map((r) => ({
    testIdentifier: r.test_identifier,
    latestStatus: r.latest_status,
    latestRunAt:
      r.latest_run_at == null
        ? null
        : r.latest_run_at instanceof Date
          ? r.latest_run_at
          : new Date(r.latest_run_at),
    lastCommit: r.last_commit,
    count: Number(r.count),
    hidden: r.latest_status === null,
    pinning: r.latest_status === "fail" || r.latest_status === "error",
    carriedForward: r.carried_forward === true,
  }));
}

/**
 * Hard-delete every `test_events` row matching `(subjectRef, testIdentifier)` for
 * the AC. Writes no audit record (b-96 dec-14): no admin_actions row, no
 * auto-comment, no `discontinued_at` column. The deletion leaves no trace
 * beyond the rows removed.
 *
 * Emits an `ac:updated` change so the AC's verification state and the
 * matrix view re-render across all subscribed surfaces (std-8).
 */
export async function discontinueTestEventsForAc(
  memexId: string,
  acId: string,
  testIdentifier: string,
  // spec-566 t-4 (ac-5). Mandatory, and supplied by the ACTOR — the server does
  // not invent one [spec-127 dec-1]. Before this, the only trace a retirement
  // left was an `activity_log` row reading "ac updated": no identifier, no
  // reason, no commit, deleted after PULSE_RETENTION_DAYS, and written
  // best-effort by a function that swallows its own failures. Unnamed, expiring,
  // best-effort — which is a narrower gap than "nothing is recorded", and still
  // not a record.
  reason: string,
  ctx: RequestCtx = {},
): Promise<Mutated<{ deleted: number }>> {
  // Validation HOISTED above the write it protects [per std-53] — a guarded
  // validation is an accepted invalid input, and here that would mean evidence
  // deleted with the refusal arriving afterwards.
  if (!reason?.trim()) {
    throw new ValidationError(
      "A retirement needs a stated reason — it hard-deletes evidence, and the record of why is the only thing left behind. Say what happened to the test (renamed, deleted, moved) so the next reader does not have to guess.",
    );
  }

  const ac = await getAc(memexId, acId); // tenancy check; 404 via NotFoundError
  const slugs = await resolveBriefSlugsForRef(ac.briefId);
  const subjectRef = buildAcRef(slugs, ac.seq);

  // Resolved before the transaction opens (an indexed users lookup), so the tx
  // carries no extra round trip — the idiom standard-accept.ts uses. This is what
  // makes the retirement attributable: WHO retired it and HOW [per std-32].
  const actor = await resolveActorColumns(ctx);

  return mutate(
    ctx,
    { memexId, docId: ac.briefId, entity: "ac", action: "updated" },
    // spec-162 dec-1 / ac-7: hard-delete the log rows AND drop the summary row
    // for this pair in one transaction, so a discontinued test disappears from
    // the badge immediately with no stale 'latest' left behind.
    async () => {
      return db.transaction(async (tx) => {
        const rows = await tx
          .delete(testEvents)
          .where(
            and(
              eq(testEvents.subjectRef, subjectRef),
              eq(testEvents.testIdentifier, testIdentifier),
            ),
          )
          // spec-566 t-4: take the commit back out of the rows on their way out.
          // ac-5 asks the tombstone to say "against which commit", and the only
          // honest answer is the commit the retired EVIDENCE carried (spec-528
          // made it a column) — the server has no idea what the retirer's HEAD is,
          // and claiming it would be fiction.
          .returning({ id: testEvents.id, commitSha: testEvents.commitSha, createdAt: testEvents.createdAt });
        await removeSummaryForPair(tx, subjectRef, testIdentifier);

        // The receipt, written through the CALLER's transaction so it and the
        // deletion commit together (t-1 ac-16). If this throws, the delete above
        // rolls back and the evidence is still there — the property that separates
        // this journal from `persistEvent`, which swallows its failures by design.
        //
        // spec-358 dec-1 is untouched: the rows still go. What survives is the ACT.
        const newest = rows.reduce<{ commitSha: string | null; createdAt: Date } | null>(
          (acc, r) => (acc === null || r.createdAt > acc.createdAt ? r : acc),
          null,
        );
        await recordLifecycleEvent(
          {
            memexId,
            briefId: ac.briefId,
            acId: ac.id,
            kind: "test_retired",
            reason: reason.trim(),
            testIdentifier,
            subjectRef,
            commitSha: newest?.commitSha ?? null,
            actorUserId: actor.actorUserId ?? null,
            actorName: actor.actorName ?? null,
            channel: ctx.channel ?? "server",
          },
          tx,
        );

        return { deleted: rows.length };
      });
    },
  );
}

// ══════════════════════════════════════════════════════════════════════
// Orphan retirement is HARD-DELETE only (spec-358 dec-1)
// ══════════════════════════════════════════════════════════════════════
//
// The soft-hide / restore pair (spec-127) was the last writer of
// `test_events.hidden`. spec-358 removes it: orphan retirement now goes
// through `discontinueTestEventsForAc` above (hard delete), the same thing the
// UI `DeleteTestEventsButton` and the MCP `ac_discontinue_events` tool do.
// Nothing writes `hidden=true` anymore — the column is frozen at its current
// contents (dec-2) and every reader that excludes historical hidden rows is
// kept. The only thing given up is reversibility/audit of an orphan retirement
// (a thin safety net for a test that no longer exists).

// ══════════════════════════════════════════════════════════════════════
// Per-Spec decision → implementation-AC coverage
// ══════════════════════════════════════════════════════════════════════
//
// Powers two surfaces:
//   1. The `list_acs` aggregate header — surfaces "K resolved decisions · M
//      with implementation ACs" so the gap is visible on every list call.
//   2. The `assess_spec({target:'build'})` rubric — a resolved decision with
//      zero implementation ACs is a hold-flavoured signal.
//
// Both surfaces derive identically — a resolved decision's children are
// counted as implementation ACs only when the child AC's own status is
// `active`. Proposed / rejected / superseded children don't satisfy the rule.
// See guidance topic `decisions-need-acs` for the discipline.

export interface DecisionImplAcCount {
  decisionId: string;
  decisionHandle: string;
  decisionTitle: string;
  implementationAcCount: number;
}

/**
 * For every `resolved` decision on a Spec, count its child `active`
 * implementation ACs (linked via `ac_parent_links` with parent_kind='decision')
 * that belong to that same Spec.
 *
 * Returns one row per resolved decision (count=0 included). Order matches
 * the decision's `seq`, ascending.
 */
export async function listResolvedDecisionImplAcCoverage(
  memexId: string,
  briefId: string,
): Promise<DecisionImplAcCount[]> {
  const resolvedDecisions = await db
    .select({ id: decisions.id, seq: decisions.seq, title: decisions.title })
    .from(decisions)
    .where(
      and(
        eq(decisions.memexId, memexId),
        eq(decisions.docId, briefId),
        eq(decisions.status, "resolved"),
      ),
    )
    .orderBy(asc(decisions.seq));
  if (resolvedDecisions.length === 0) return [];

  const decisionIds = resolvedDecisions.map((d) => d.id);
  const linkRows = await db
    .select({ decisionId: acParentLinks.parentId, acId: acs.id })
    .from(acParentLinks)
    .innerJoin(acs, eq(acs.id, acParentLinks.acId))
    .where(
      and(
        eq(acParentLinks.parentKind, "decision"),
        inArray(acParentLinks.parentId, decisionIds),
        // spec-583 dec-6 point 4: only the decision's OWN Spec's criteria count. A
        // cross-Spec accept links another Spec's criterion under this decision (the
        // traversal needs that link), but it must not make the decision look covered
        // by a criterion this Spec does not own.
        eq(acs.briefId, briefId),
        eq(acs.kind, "implementation"),
        eq(acs.status, "active"),
      ),
    );
  const countByDecisionId = new Map<string, number>();
  for (const row of linkRows) {
    countByDecisionId.set(
      row.decisionId,
      (countByDecisionId.get(row.decisionId) ?? 0) + 1,
    );
  }
  return resolvedDecisions.map((d) => ({
    decisionId: d.id,
    decisionHandle: `dec-${d.seq}`,
    decisionTitle: d.title,
    implementationAcCount: countByDecisionId.get(d.id) ?? 0,
  }));
}

// ══════════════════════════════════════════════════════════════════════
// AC health roll-up — the per-Spec six-number summary for the board (b-66)
// ══════════════════════════════════════════════════════════════════════
//
// Aggregator for the Specs board. Returns one AcHealth per Spec id in
// `briefIds`, using the SAME `deriveVerificationState` + `STALE_THRESHOLD_DAYS`
// + `buildAcRef` helpers as `listAcsForBriefWithVerification`. This is
// b-66 Scope AC-3 in code: card state and AC tab state cannot disagree
// because they share the derivation.
//
// Budget: two queries regardless of Spec count.
//   Q1 — every active AC for the Spec set, joined with namespace/memex/doc
//        slugs so each row carries enough to compute its canonical ref.
//   Q2 — every test_events row whose subject_ref is in the universe Q1 produced.
// Aggregation, latest-per-test reduction, and state derivation all happen
// in JS — same shape as `listAcsForBriefWithVerification`, scaled to N
// Specs in a single round-trip pair.
//
// Specs in `briefIds` that have ZERO active ACs DO appear in the returned
// map, with `totalActive: 0` (and every other count 0). The caller chooses
// whether to attach the field or omit it; `listDocs` omits it so the wire
// shape matches the absence-of-signal rule (b-66 Scope AC-4) by default.

export interface AcHealth {
  totalActive: number;
  /** Active ACs with ≥1 tagged test event (any status). */
  covered: number;
  /** Verified by `deriveVerificationState` — all tests pass, none stale. */
  verified: number;
  /** Any tagged test latest-status is 'fail' or 'error'. Failing wins
   *  over stale/verified when computing this Spec's dominant state. */
  failing: number;
  /** All tagged tests pass but the most recent run is older than
   *  STALE_THRESHOLD_DAYS. */
  stale: number;
  /** No tagged test events ever — the silent-no-emit case. */
  untested: number;
  /** Manually accepted (spec-188 dec-1) with no failing evidence. Counts
   *  toward the verified percentage in UI metrics but is tallied separately
   *  so surfaces can keep the human-vs-test distinction visible. */
  accepted: number;
  /** spec-566 dec-2 — criteria retired by an accepted supersession. NOT part of
   *  `totalActive` and never in any percentage: the maths stays about the live
   *  set, and this rides beside it so a Spec cannot reach 100% by retiring what
   *  it could not satisfy. Zero for every Spec that has never superseded one. */
  superseded: number;
  /** spec-566 dec-7 — times this Spec's done-gate was overridden. dec-7 keeps the
   *  override from becoming the normal path with exactly one device: it is
   *  counted and shown. Outside every percentage, like `superseded`. */
  overrides: number;
  /** spec-566 dec-9 — times this closed Spec was reopened. Same terms as the
   *  other two: outside the maths, rendered beside it. A reopen that nobody
   *  counts is the quiet route around dec-9's freeze. */
  reopens: number;
  /** spec-583 dec-5 point 7 — live criteria revised in place and not re-proven
   *  since (no pass after the change, or a red test). Unlike `superseded` these
   *  stay IN the maths — they read untested or failing there — and this count says
   *  why. Clears per criterion once a pass after the change lands. */
  revised: number;
}

const EMPTY_HEALTH: AcHealth = {
  totalActive: 0,
  covered: 0,
  verified: 0,
  failing: 0,
  stale: 0,
  untested: 0,
  accepted: 0,
  superseded: 0,
  overrides: 0,
  reopens: 0,
  revised: 0,
};

export async function aggregateAcHealthForBriefs(
  memexId: string,
  briefIds: readonly string[],
  // spec-610 t-1 (ac-8): reports how many test_event_latest rows (and roughly how many
  // bytes of them) this read pulled into Node — the cost dec-3 is decided on.
  timing?: Pick<ListTiming, "add" | "record">,
): Promise<Map<string, AcHealth>> {
  // spec-610 t-1 review M1: the read splits into prep (the AC/supersession queries), the
  // test_event_latest fetch, and the synchronous bucketing + deriveVerificationState —
  // s-5 names that last one as unmeasured, so it gets its own number.
  const startedAt = performance.now();
  const result = new Map<string, AcHealth>();
  // Seed every requested Spec with the empty payload up-front so the
  // caller can iterate the input list and always find a value. Callers
  // distinguishing "Spec had no active ACs" from "Spec not aggregated"
  // can compare against this constant.
  for (const id of briefIds) result.set(id, { ...EMPTY_HEALTH });
  if (briefIds.length === 0) return result;

  // Q0 — spec-566 dec-2: the superseded tally, counted BESIDE the maths.
  //
  // A separate aggregate rather than a widened Q1 filter, deliberately. Q1's
  // rows become canonical AC refs that drive the test_event_latest join; letting
  // a superseded AC into that set would put its retired evidence back into
  // `covered` / `verified`, which is the exact arithmetic dec-2 rejects. This
  // asks a narrower question and cannot contaminate the answer to the other one.
  //
  // Cost [std-39]: one extra round-trip per listDocs page, a COUNT over the same
  // (memex_id, brief_id) slice Q1 already reads, returning at most one row per
  // Spec on the page. It runs BEFORE Q1's early return so a Spec whose criteria
  // were ALL superseded still reports its count instead of looking untouched.
  const supersededRows = await db
    .select({ briefId: acs.briefId, n: sql<number>`count(*)::int` })
    .from(acs)
    .where(
      and(
        eq(acs.memexId, memexId),
        eq(acs.status, "superseded"),
        inArray(acs.briefId, briefIds as string[]),
      ),
    )
    .groupBy(acs.briefId);
  for (const row of supersededRows) {
    const entry = result.get(row.briefId);
    if (entry) entry.superseded = row.n;
  }

  // spec-566 dec-7 (ac-22) — the override tally, beside the maths for the same
  // reason the superseded one is. Same shape, same early-return placement: a
  // Spec whose criteria are all retired still reports how many times its gate
  // was waved through.
  const overrideCounts = await countGateOverridesForBriefs(memexId, briefIds);
  for (const [briefId, n] of overrideCounts) {
    const entry = result.get(briefId);
    if (entry) entry.overrides = n;
  }

  // spec-566 dec-9 (t-8) — and the reopen tally, on the same terms.
  const reopenCounts = await countReopensForBriefs(memexId, briefIds);
  for (const [briefId, n] of reopenCounts) {
    const entry = result.get(briefId);
    if (entry) entry.reopens = n;
  }

  // Q1 — active ACs + their canonical-ref slug components in one join.
  // Tenancy is double-locked (memexId on acs AND briefId in the set) so
  // a stray cross-tenant id can't return rows.
  const acRows = await db
    .select({
      acId: acs.id,
      briefId: acs.briefId,
      seq: acs.seq,
      acceptedAt: acs.acceptedAt,
      statementChangedAt: acs.statementChangedAt,
      namespace: namespaces.slug,
      memex: memexes.slug,
      briefHandle: documents.handle,
    })
    .from(acs)
    .innerJoin(documents, eq(acs.briefId, documents.id))
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(
      and(
        eq(acs.memexId, memexId),
        eq(acs.status, "active"),
        inArray(acs.briefId, briefIds as string[]),
      ),
    );
  if (acRows.length === 0) return result;

  // Materialise the canonical ref per AC up-front via buildAcRef — never
  // hand-stitch the path. Any divergence here from listAcsForBriefWithVerification
  // would silently break the test_events join and the card colour would lie.
  const refsByAcId = new Map<string, string>();
  const briefByAcRef = new Map<string, string>();
  for (const row of acRows) {
    if (!row.briefHandle) continue;
    const ref = buildAcRef(
      {
        namespace: row.namespace,
        memex: row.memex,
        briefHandle: row.briefHandle,
      },
      row.seq,
    );
    refsByAcId.set(row.acId, ref);
    briefByAcRef.set(ref, row.briefId);
  }
  const allRefs = Array.from(refsByAcId.values());
  if (allRefs.length === 0) return result;

  // Q2 — ONE ROW PER CRITERION, reduced in Postgres (spec-676 dec-1).
  //
  // test_event_latest holds one row per (criterion, test name). This read asks the database
  // for four facts per criterion and nothing else: how many tests report to it, how many of
  // those are not passing, the newest run among the ones not passing, and the newest passing
  // run. No test name crosses to Node, and the rows returned are bounded by the criteria
  // that have evidence, not by how many tests report to them.
  //
  // WHY (spec-676). Until 2026-12-10 this selected every per-test row of the Memex and
  // bucketed them here. Nothing caps the tests per criterion: one tenant had grown to
  // 243,411 rows (about 300 characters of strings each) on 3,674 criteria, mostly test names
  // that embedded a per-worktree path and never reported again. One board read then held
  // 100-190 MB of heap, against a heap of about 256 MB, and on that day the prod API
  // crash-looped on "JavaScript heap out of memory" for 3 h 19 min, for every tenant.
  // Measured read-only on prod for that tenant: this GROUP BY returns 3,674 rows in 78 ms
  // (the per-test read took 88.7 ms in the database; the saving is all in what crosses to
  // Node), and deriving state from the four numbers matched the per-test derivation for all
  // 5,745 active criteria, with 0 mismatches.
  //
  // WHY FOUR NUMBERS ARE ENOUGH. verificationStateForAc asks only: is any test failing or
  // erroring; which runs may speak for the current statement (a pass must be newer than
  // the statement's last change, a failure counts whatever its date); and how old the
  // newest of those is. Passes are interchangeable for all three, so the newest pass stands
  // for every pass: if it is too old to count, so is each older one. Likewise the newest
  // failure for every failure. latest_status is constrained to 'pass' | 'fail' | 'error'
  // (test_event_latest_status_valid), so "not 'pass'" is exactly "fail or error".
  //
  // SUPERSEDES spec-520 dec-1's tenant-wide PER-TEST fetch, and keeps its goal: `memex_id`
  // is still the ONLY bind parameter, so this is one prepared statement and one
  // pg_stat_statements row whatever the number of criteria (it had been one fingerprint per
  // distinct ref count, 1,223 of them, when it bound `subject_ref IN (…)`). The plan is
  // still a scan of the tenant's rows; that was never the cost. Criteria outside the
  // requested Specs come back too, one short row each, and are dropped below.
  //
  // Guarded by `make check-test-event-latest-reads` (the class: per-test rows scoped by
  // memex_id only), acs-health-bounded-read.spec-676 (rows fetched) and
  // acs-health-small-heap.spec-676 (250,800 rows under a 256 MB heap).
  const fetchStart = performance.now();
  timing?.record("acHealthPrep", fetchStart - startedAt);
  const summaryRows = await db
    .select({
      subjectRef: testEventLatest.subjectRef,
      testCount: sql<number>`count(*)::int`,
      failingCount: sql<number>`(count(*) filter (where ${testEventLatest.latestStatus} <> 'pass'))::int`,
      newestFailingRunAt: sql<Date | null>`max(${testEventLatest.latestRunAt}) filter (where ${testEventLatest.latestStatus} <> 'pass')`.mapWith(
        testEventLatest.latestRunAt,
      ),
      newestPassingRunAt: sql<Date | null>`max(${testEventLatest.latestRunAt}) filter (where ${testEventLatest.latestStatus} = 'pass')`.mapWith(
        testEventLatest.latestRunAt,
      ),
    })
    .from(testEventLatest)
    .where(eq(testEventLatest.memexId, memexId))
    .groupBy(testEventLatest.subjectRef);
  timing?.record("acHealthFetch", performance.now() - fetchStart);
  if (timing) {
    // Approximate decoded size: the ref string plus the two counts and two timestamps. A
    // proxy for what Node allocates per read, not the wire bytes.
    let bytes = 0;
    for (const r of summaryRows) bytes += r.subjectRef.length + 24;
    timing.add("acHealthRows", summaryRows.length);
    timing.add("acHealthBytes", bytes);
  }
  const deriveStart = performance.now();

  // Keep the summaries for the criteria asked about; the read is tenant-wide, so rows for
  // criteria on other Specs are skipped here.
  const wantedRefs = new Set(allRefs);
  const summaryByRef = new Map<string, (typeof summaryRows)[number]>();
  for (const row of summaryRows) {
    if (wantedRefs.has(row.subjectRef)) summaryByRef.set(row.subjectRef, row);
  }

  const now = Date.now();
  // Tally per Spec. Each criterion's summary becomes at most TWO stand-in snapshots (its
  // newest failure, its newest pass) and goes through the same verificationStateForAc the
  // AC tab uses, so card and tab agree by construction: failing-wins, manual acceptance,
  // the revised-statement filter and the stale threshold are applied there and nowhere
  // else. A stand-in is not a real test: its name is null and its run count is the number
  // of tests it stands for.
  for (const row of acRows) {
    const ref = refsByAcId.get(row.acId);
    if (!ref) continue;
    const summary = summaryByRef.get(ref);
    const tests: AcTestSnapshot[] = [];
    if (summary && summary.failingCount > 0 && summary.newestFailingRunAt) {
      tests.push({
        testIdentifier: null,
        latestStatus: "fail",
        latestRunAt: summary.newestFailingRunAt,
        runCount: summary.failingCount,
      });
    }
    if (summary?.newestPassingRunAt) {
      tests.push({
        testIdentifier: null,
        latestStatus: "pass",
        latestRunAt: summary.newestPassingRunAt,
        runCount: summary.testCount - summary.failingCount,
      });
    }
    const state = verificationStateForAc(row, tests, now);

    const health = result.get(row.briefId);
    if (!health) continue;
    health.totalActive += 1;
    // Covered is "any test reports to it", counted before the revision filter.
    if ((summary?.testCount ?? 0) > 0) health.covered += 1;
    switch (state) {
      case "verified":
        health.verified += 1;
        break;
      case "failing":
        health.failing += 1;
        break;
      case "stale":
        health.stale += 1;
        break;
      case "untested":
        health.untested += 1;
        break;
      case "accepted":
        health.accepted += 1;
        break;
    }
    // spec-583 dec-5 point 7 — read off the SAME derived verdict, so the count can
    // never disagree with the state the criterion shows.
    if (row.statementChangedAt !== null && (state === "untested" || state === "failing")) {
      health.revised += 1;
    }
  }
  timing?.record("acHealthDerive", performance.now() - deriveStart);
  return result;
}

// ══════════════════════════════════════════════════════════════════════
// Alignment-history view — the 30-day sparkline data
// ══════════════════════════════════════════════════════════════════════

export interface AlignmentDay {
  /** ISO date string (YYYY-MM-DD), the day this snapshot describes. */
  date: string;
  /** Count of ACs with a latest-pass on this day (and not failing). */
  verified: number;
  /** Count of ACs in scope this day (active + had a relevant emission). */
  total: number;
  /** Same as listAcsForBriefWithVerification, broken down by kind. */
  kind: "scope" | "implementation";
  /**
   * False for days that predate the per-day rollup's first row for this Memex — days we
   * CANNOT measure, because the per-day past was destroyed by retention and cannot be
   * reconstructed. Their `verified: 0` is an absence of measurement, not a measured
   * absence, and ac-5 requires the chart say so rather than let a truncated past read as
   * data. Callers must render an unmeasured span distinctly; the span shrinks on its own
   * as history accumulates and eventually disappears.
   */
  measured: boolean;
}

/**
 * For each of the last `days` days × each AC `kind`, compute (verified, total)
 * where:
 *   - total  = ACs that were ACTIVE ON THAT DAY — created on or before it, and
 *              holding status 'active' as of end-of-day, reconstructed from the
 *              lifecycle journal rather than projected from today's status
 *   - verified = ACs that were GREEN as of end-of-day: on the most recent day the AC ran
 *                at all (≤ this day), every one of its tests passed
 *
 * spec-566 t-6 — THE HISTORY NO LONGER REWRITES ITSELF. This used to build its AC
 * set with `status = 'active'` (today's value) and said so in its own caveat: "An
 * AC currently `rejected` or `superseded` is excluded from the total even on days
 * when it was active." So superseding one criterion did not merely change today's
 * number, it redrew the whole trend — a Spec that genuinely stood at 10 of 11 last
 * Tuesday was shown as having stood at 10 of 10. The caveat closed with "backfilling
 * true historical status would need a status-event log we don't have"; spec-566 t-1
 * built it, and this reads it.
 *
 * The reconstruction: an AC's status at end-of-day D is the `from_status` of the
 * EARLIEST transition recorded after D, or — when no transition follows D — its
 * status today. Walking backwards from the present needs only the transitions that
 * exist, so a Spec that has never superseded anything produces the same SQL it
 * always did (plus a constant status filter) and the same numbers.
 *
 * Still not reconstructed, and deliberately: `accepted_at` is today's value, not
 * replayed across un-accept cycles (the pre-existing spec-188 caveat).
 *
 * SQL fans days out via generate_series and, per (day × AC), reads the per-day ROLLUP —
 * not the raw log. Bounded by the AC set in the Spec, which is small (rarely >100), so
 * this stays cheap even at 90 days.
 *
 * COST, against the implementation this replaces [std-39]. The day × AC fan-out is
 * unchanged, and so is the one correlated read per cell against `test_run_daily` that
 * dominates it. Added: ONE extra round-trip fetching this Spec's `ac_status_changed`
 * rows (indexed by `ac_id`, and a Spec accumulates these at the rate a human retires
 * criteria — tens per year, not thousands per day), inlined as a CTE of literals. The
 * per-cell lookup against it is a scan of a handful of in-memory rows, not an index
 * probe on a table. The AC set itself grows by the superseded and proposed criteria
 * that were previously filtered out in SQL — for a Spec with no supersessions that is
 * zero extra rows, and the `transitions` CTE and its subquery are omitted from the
 * statement entirely, so the SQL such a Spec runs is byte-identical to before apart
 * from a constant `= 'active'` comparison.
 */
export async function listAcAlignmentOverTime(
  memexId: string,
  briefId: string,
  days = 30,
): Promise<AlignmentDay[]> {
  await assertBriefInMemex(memexId, briefId);
  const slugs = await resolveBriefSlugsForRef(briefId);

  // spec-566 t-6: NO status filter. The set is every criterion the Spec has ever
  // held, and which of them counted on a given day is decided per-day below. The
  // old `eq(acs.status, "active")` here is the whole defect — it projected today's
  // status backwards over thirty days of history.
  const acRows = await db.query.acs.findMany({
    where: and(eq(acs.memexId, memexId), eq(acs.briefId, briefId)),
  });
  if (acRows.length === 0) return [];

  // The transitions to replay. One round-trip for the whole Spec; a criterion's
  // status changes when a human accepts a supersession, so these are counted in
  // tens per Spec at most.
  const transitionRows = await db
    .select({
      acId: specLifecycleEvents.acId,
      at: specLifecycleEvents.createdAt,
      fromStatus: specLifecycleEvents.fromStatus,
    })
    .from(specLifecycleEvents)
    .where(
      and(
        eq(specLifecycleEvents.memexId, memexId),
        eq(specLifecycleEvents.briefId, briefId),
        eq(specLifecycleEvents.kind, "ac_status_changed"),
      ),
    );
  const replayable = transitionRows.filter((t) => t.acId !== null && t.fromStatus !== null);

  // Build ac_set as an inline VALUES list — avoids passing JS arrays through
  // unnest(...::text[]) (postgres-js doesn't auto-cast TS arrays to Postgres
  // arrays in parameter binding). Each row is parameterised, so this is still
  // SQL-injection-safe.
  const acSetValues = sql.join(
    acRows.map(
      (a) =>
        sql`(${a.id}::uuid, ${buildAcRef(slugs, a.seq)}, ${a.kind}, ${a.createdAt.toISOString()}::timestamptz, ${
          a.acceptedAt ? a.acceptedAt.toISOString() : null
        }::timestamptz, ${a.status}, ${
          a.statementChangedAt ? a.statementChangedAt.toISOString() : null
        }::timestamptz)`,
    ),
    sql`, `,
  );

  // The status this criterion held at END of day `s.day`: the `from_status` of the
  // earliest transition recorded AFTER that day, or today's status when none
  // follows it.
  //
  // A Spec with no transitions omits both the CTE and this subquery, so its
  // statement stays exactly what it was before spec-566 — the common case pays
  // nothing for a feature it does not use.
  const transitionsCte = replayable.length
    ? sql`, transitions(ac_id, at, from_status) AS (
      VALUES ${sql.join(
        replayable.map(
          (t) => sql`(${t.acId}::uuid, ${t.at.toISOString()}::timestamptz, ${t.fromStatus})`,
        ),
        sql`, `,
      )}
    )`
    : sql``;
  const statusOnDay = replayable.length
    ? sql`COALESCE(
          (
            SELECT t.from_status FROM transitions t
            WHERE t.ac_id = a.ac_id AND t.at >= s.day + INTERVAL '1 day'
            ORDER BY t.at ASC
            LIMIT 1
          ),
          a.status_today
        )`
    : sql`a.status_today`;

  // spec-520 t-11 (ac-24): per (day × AC), read the per-day ROLLUP — not the raw log.
  //
  // THE DEFECT THIS CLOSES. This carried a correlated
  //   SELECT te.status FROM test_events te
  //   WHERE te.subject_ref = a.subject_ref AND te.created_at < day+1
  //   ORDER BY te.created_at DESC LIMIT 1
  // against a table the retention trim caps at RETENTION_KEEP=10 rows per (subject_ref,
  // test_identifier). For a BUSY AC those ten rows are all from the last few hours, so
  // every older day found nothing and read as "never verified". Same bias as testRunVolume
  // and it runs the same direction: the more an AC is tested, the less of its history the
  // chart could see (prod 2026-08-18 — 65,708 pairs sitting at exactly the cap).
  //
  // AND THE DERIVATION IS NOW HONEST. "Latest single event" answered with whichever row
  // happened to write last, so one passing test masked a sibling that went red in the same
  // minute. The rollup keeps per-test counts, so green is what it should always have
  // meant: on the most recent day the AC ran at all, EVERY one of its tests passed. That
  // is the property t-11 names, and it was not answerable before this table existed.
  //
  // SCOPED BY memex_id. The old read filtered on subject_ref alone — tenancy carried by a
  // string, the spec-396 leak pattern (a real cross-org bleed of ~1.5M rows across 137
  // memexes) this Spec closes elsewhere.
  //
  // ⚠ HISTORY STARTS AT THE ROLLUP'S FIRST ROW. Unlike testRunVolume — which begins its
  // series at min(day) and so cannot show a fabricated past — this query generates a FIXED
  // `days`-long window, so it necessarily emits days it cannot measure. `measured` marks
  // them (ac-5); rendering them as a plain zero would let a deleted past read as measured
  // absence, which is the specific misreading ac-5 forbids.
  const rows = (await db.execute(sql`
    WITH ac_set(ac_id, subject_ref, kind, created_at, accepted_at, status_today, statement_changed_at) AS (
      VALUES ${acSetValues}
    )${transitionsCte},
    series AS (
      SELECT generate_series(
        date_trunc('day', now()) - (${days - 1} || ' days')::interval,
        date_trunc('day', now()),
        '1 day'::interval
      )::date AS day
    ),
    coverage AS (
      SELECT min(day) AS first_day FROM test_run_daily WHERE memex_id = ${memexId}
    ),
    daily AS (
      SELECT
        s.day,
        a.kind,
        a.subject_ref,
        a.created_at,
        a.accepted_at,
        -- spec-566 t-6: the status this criterion HELD on this day, not the one
        -- it holds now.
        ${statusOnDay} AS status_on_day,
        (
          -- The most recent day this AC ran at or before s.day, collapsed across all of
          -- its tests. NULL when it had not run by then — distinct from FALSE (ran, and
          -- something was red), and the two are treated differently below.
          SELECT sum(r.fail_count) = 0
             AND sum(r.error_count) = 0
             AND sum(r.pass_count) > 0
          FROM test_run_daily r
          WHERE r.memex_id = ${memexId}
            AND r.subject_ref = a.subject_ref
            AND r.day <= s.day
            -- spec-583 dec-5 point 4, at day granularity: on and after the day a
            -- criterion was revised in place, only runs from that day on speak for
            -- its CURRENT statement. Days before the revision read exactly as they
            -- always did (ac-17). Limit: the rollup is per day, so on the revision
            -- day itself a pass from earlier that day still counts — the badge,
            -- which reads exact timestamps, does not share that blind spot.
            -- The revision's day is its UTC date, like r.day (utcDayFor): a bare
            -- ::date would cast in the session TimeZone and move it across midnight.
            AND (
              a.statement_changed_at IS NULL
              OR s.day < (a.statement_changed_at AT TIME ZONE 'UTC')::date
              OR r.day >= (a.statement_changed_at AT TIME ZONE 'UTC')::date
            )
          GROUP BY r.day
          ORDER BY r.day DESC
          LIMIT 1
        ) AS green
      FROM series s
      CROSS JOIN ac_set a
    )
    SELECT
      day::text AS date,
      kind,
      COUNT(*) FILTER (
        WHERE created_at <= day + INTERVAL '1 day'
          AND status_on_day = 'active'
      ) AS total,
      -- Gate verified on AC existence too — otherwise history predating the AC's
      -- createdAt yields verified > total, which is nonsense.
      --
      -- spec-188 dec-1/dec-2: a manual acceptance counts as verified from the day it was
      -- recorded, with the same evidence-wins precedence as deriveVerificationState — a
      -- red latest day suppresses it. green IS NOT FALSE is the precise form: an AC that
      -- has never run (NULL) keeps its acceptance, one whose tests are red loses it.
      -- (V0.0.1 caveat: accepted_at is TODAY's value, not reconstructed across un-accept
      -- cycles.)
      COUNT(*) FILTER (
        WHERE created_at <= day + INTERVAL '1 day'
          AND status_on_day = 'active'
          AND (
            green
            OR (
              accepted_at IS NOT NULL
              AND accepted_at < day + INTERVAL '1 day'
              AND green IS NOT FALSE
            )
          )
      ) AS verified,
      -- An expression on day, which is already grouped. A Memex with no rollup rows at
      -- all has first_day NULL, so every day is unmeasured — the strongest form of the
      -- same statement, and the one a naive "is there a row for this day" flag would miss
      -- by having nothing to report.
      (
        (SELECT first_day FROM coverage) IS NOT NULL
        AND day >= (SELECT first_day FROM coverage)
      ) AS measured
    FROM daily
    GROUP BY day, kind
    ORDER BY day ASC, kind ASC
  `)) as unknown as Array<{
    date: string;
    kind: "scope" | "implementation";
    total: string | number;
    verified: string | number;
    measured: boolean;
  }>;

  return rows.map((r) => ({
    date: r.date,
    kind: r.kind,
    total: Number(r.total),
    verified: Number(r.verified),
    measured: r.measured === true,
  }));
}

// ══════════════════════════════════════════════════════════════════════
// CI-emission audit — "stale = local-only" (spec-391 dec-4, ac-10)
// ══════════════════════════════════════════════════════════════════════
//
// A VERIFIED AC whose proof came from a laptop, not CI, is weak verification:
// the deploy signal can't trust a green that only ever ran on someone's machine.
// This audit flags any verified AC whose LATEST emission lacks CI provenance.
//
// CI-originated (dec-4) = the latest non-hidden emission has a non-null
// top-level `run_id` OR a `run_id`/`run_url` key in `metadata` (the helper
// auto-populates these only in CI: GitHub Actions / GitLab / BuildKite /
// CircleCI; a laptop run sets none). run_id is the sharpest discriminator;
// metadata is the fallback for hand-rolled emitters. Read-only — NEVER blocks a
// transition (it informs; the deploy block is dec-1/dec-3's untested/failing
// gate, not provenance).
//
// "non-hidden": test_events.hidden is frozen-false post spec-358, but we keep
// the filter so the audit reads what the badge reads.

/** True when an emission carries a CI run marker (dec-4). */
export function emissionIsCiOriginated(ev: {
  runId: string | null;
  metadata: Record<string, string> | null | undefined;
}): boolean {
  if (ev.runId != null && ev.runId.trim() !== "") return true;
  const md = ev.metadata ?? {};
  const runId = md["run_id"];
  const runUrl = md["run_url"];
  return (
    (typeof runId === "string" && runId.trim() !== "") ||
    (typeof runUrl === "string" && runUrl.trim() !== "")
  );
}

export interface CiEmissionAuditRow {
  /** `ac-N` handle of a VERIFIED AC whose latest emission is local-only. */
  handle: string;
}

/**
 * For every VERIFIED active AC on the spec, inspect its latest non-hidden
 * emission and flag the ones lacking CI provenance ("local-only"). Returns one
 * row per flagged AC (empty when every verified AC's proof came from CI). Pure
 * read; the caller decides how to surface it.
 */
export async function auditCiEmissionForBrief(
  memexId: string,
  briefId: string,
): Promise<CiEmissionAuditRow[]> {
  const rows = await listAcsForBriefWithVerification(memexId, briefId);
  const verified = rows.filter(
    (r) => r.ac.status === "active" && r.verificationState === "verified",
  );
  if (verified.length === 0) return [];

  const out: CiEmissionAuditRow[] = [];
  for (const r of verified) {
    // spec-520 dec-8 option A: provenance now comes from the SUMMARY, not the raw log.
    //
    // This reads the latest emission of an AC that is ALREADY verified, so the row can be
    // arbitrarily old. Retention keeps 10 rows per pair today, which for a rarely-run test
    // spans months — but t-12 replaces that with a short TIME window, at which point the raw
    // row is gone and `if (!latest) continue` would report "no local-only ACs". That is a
    // FALSE NEGATIVE on a provenance audit, and it reaches assess_spec's phase rubric, so it
    // would tell a reader the evidence is stronger than it is at a phase decision.
    //
    // test_event_latest holds one row per (subject_ref, test_identifier); the newest overall
    // is the greatest latest_run_at, and 0137 carries that emission's run id and metadata
    // beside it.
    const [latest] = await db
      .select({
        runId: testEventLatest.latestRunId,
        metadata: testEventLatest.latestMetadata,
        runAt: testEventLatest.latestRunAt,
      })
      .from(testEventLatest)
      .where(eq(testEventLatest.subjectRef, r.canonicalRef))
      .orderBy(desc(testEventLatest.latestRunAt))
      .limit(1);
    // A verified AC always has ≥1 passing emission; defensively skip if none.
    if (!latest) continue;
    // ⚠ NULL metadata means "never observed", NOT "not CI". Rows written before 0137 carry
    // no provenance and nothing can recover it — the raw rows that knew are exactly the ones
    // retention deletes. Judging them would report every pre-existing AC as laptop-verified:
    // a FALSE POSITIVE, the mirror of the false negative above, and just as misleading at a
    // phase decision. From 0137 on the writer stores `{}` rather than null when an emission
    // carries no metadata, so NULL here means one thing only, and UNKNOWN skips — exactly
    // what a missing row does today.
    if (latest.metadata == null) continue;
    if (!emissionIsCiOriginated({ runId: latest.runId, metadata: latest.metadata })) {
      out.push({ handle: `ac-${r.ac.seq}` });
    }
  }
  return out;
}
