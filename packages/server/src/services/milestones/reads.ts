// spec-590 t-7 — milestone reads: the ranked list (S13), one milestone with its progress
// facts (S12), and its bounded history (dec-9 point 5).
//
// Read-only: nothing here writes, so nothing goes through mutate() (std-8). Every
// public read runs under the named Memex's tenant context itself (std-36), so it is
// correct under the restricted runtime role whatever context the caller holds.
//
// WHAT THIS MODULE EXPORTS, AND WHY (std-51). The three reads and their result types,
// for the MCP (t-12), REST (t-13) and UI (t-15/t-16) surfaces; the history bounds those
// surfaces describe; and the done-before-start SQL predicate, which t-6's Start uses to
// build the original plan by the same rule these reads count by. The words — status
// text, fact strings, the original-plan line, the Plan warning, Start's blocker lines —
// live in text.ts (pure, UTC), which this module calls and every surface renders from.
//
// WHEN A SPEC WAS DONE. `documents.status_changed_at` is stamped by updateDocStatus,
// the only writer of a Spec's status, on every phase move; for a Spec whose status is
// `done` it is therefore the moment it (last) entered Done — analytics' cycle time
// reads it the same way. A Spec Done before the milestone's started_at (or Done at all
// while the milestone is in Plan) is "Done before this milestone started, not counted"
// (dec-2): shown, but left out of the Specs-done fact on both sides of n/N. The rule is
// ONE SQL predicate (specDoneBeforeStartSql), compared in the database at timestamptz
// precision, so the list and the page can never disagree within a millisecond (ac-19).
//
// SCOPE IS A SET DIFFERENCE, NOT A REPLAY OF HISTORY. "+a / −d against the original
// plan" compares the counted member Specs NOW with the Specs the original plan recorded.
// So a Spec that was Done before Start and is later reopened counts as +1, and a planned
// Spec later archived counts as −1 — neither writes a spec_joined / spec_left event.
// Scope therefore need not equal the count of scope-change events in the history.
//
// COST (std-39, spec-538). The list is ONE statement whatever the number of milestones
// (LATERAL aggregates through document_tags (memex_id, tag_id); never a query per
// milestone, cl-5). A milestone read is a fixed six statements, run one after another
// in one transaction on ONE pooled connection, so a page read never takes the pool; its
// history is the latest 10 plus a count, and the rest pages through
// listMilestoneHistory at a bounded page size and a capped page number.
//
// SPEC-591 (t-6). Sign off and Done read more, never per row:
//   - every AC carries its covering Specs and live evidence notes (dec-7) from correlated
//     subqueries inside the SAME AC statement, keyed by the AC (milestone_ac_specs'
//     unique (milestone_ac_id, spec_id), milestone_ac_evidence's milestone_ac_id index),
//     so Plan and In progress keep their six statements; soft-deleted notes are left out;
//   - Sign off and Done add their stage reads (stage-reads.ts) in the same transaction,
//     and, after it, the leftovers' pauses and the covering Specs' AC state (once per
//     distinct covering Spec, never per AC; dec-2);
//   - the Done record is the milestones row's done_record, read with the head (dec-10);
//   - the listing takes a stage: Priorities (no stage) leaves Done out, `done` lists Done
//     milestones newest first with their counts read from done_record in SQL, and every
//     listing, an empty one included, is ONE statement carrying the count of Done
//     milestones for the Done tab and the MCP pointer line.

import { and, asc, desc, eq, isNull, ne, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  compareBoardOrder,
  MILESTONE_HISTORY_PAGE_SIZE_MAX,
  MILESTONE_STAGES,
  type DoneRecord,
  type SpecPhase,
} from "@memex/shared";
import { db, runWithMemexId, type Db } from "../../db/connection.js";
import {
  docSections,
  documentTags,
  documents,
  milestoneAcs,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  tags,
  users,
  type MilestoneEventKind,
  type MilestoneOriginalPlan,
  type MilestoneReference,
  type MilestoneStage,
} from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { doneRecordColumn } from "./done-record.js";
import {
  doneView,
  readCoveringVerification,
  readLeftoverPauses,
  readStageParts,
  signOffView,
  timeView,
  type MilestoneDoneView,
  type MilestoneSignOffView,
  type MilestoneTimeView,
  type StageMember,
} from "./stage-reads.js";
import {
  DONE_BEFORE_START_TEXT,
  NO_EVIDENCE_TEXT,
  acceptanceLabel,
  coveringSpecText,
  daysEarly,
  daysToTarget,
  doneSummaryTexts,
  evidenceNoteText,
  exceptionText,
  formatDaysToTarget,
  formatInstantDate,
  formatOriginalPlan,
  formatPlanWarning,
  formatScope,
  formatSpecsBreakdown,
  formatTargetLabel,
  milestoneStartBlockers,
  milestoneStatusText,
  type CoveringVerification,
  type MilestoneAcAcceptanceKind,
} from "./text.js";

export type {
  MilestoneDoneView,
  MilestoneLeftoverSpec,
  MilestoneOutOfScopeSpec,
  MilestoneSignOffIssue,
  MilestoneSignOffView,
  MilestoneSinceDone,
  MilestoneTimeView,
} from "./stage-reads.js";
export type { CoveringVerification, DoneRecordRows, MilestoneAcAcceptanceKind } from "./text.js";

// ── constants ───────────────────────────────────────────────────────────────

/** dec-9 point 5: a milestone read carries this many of the newest history events. */
export const MILESTONE_HISTORY_LATEST = 10;
/** The largest page of listMilestoneHistory; a larger pageSize is capped to it. Declared in
 *  @memex/shared (std-50), where the milestone page reads it too; re-exported for the server. */
export { MILESTONE_HISTORY_PAGE_SIZE_MAX };
const HISTORY_PAGE_SIZE_DEFAULT = 25;
// The largest page number honoured: (page − 1) × pageSize stays far inside a safe
// integer (and a bigint OFFSET); a larger page is capped to it and reads as empty.
const HISTORY_PAGE_MAX = 1_000_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── the done-before-start rule (dec-2), in SQL ──────────────────────────────

/**
 * dec-2's rule as one SQL predicate: a member Spec is "Done before this milestone
 * started" when it is Done and entered Done (status_changed_at) before `startedAt`, or
 * when `startedAt` is NULL (the milestone has not started). Both reads use it, and
 * t-6's Start must build the original plan with it, so all three agree to the
 * microsecond.
 *
 * `spec` is the Spec's status and status_changed_at — the `documents` table itself, or
 * aliased columns (`sql.raw('s.status')`). `startedAt` must be a timestamptz SQL
 * expression: a column (`milestones.startedAt`), `sql\`now()\``, or
 * `sql\`${date}::timestamptz\``; a bare JS value would compare at millisecond precision
 * and leave `IS NULL` untyped.
 */
export function specDoneBeforeStartSql(
  spec: { status: SQLWrapper; statusChangedAt: SQLWrapper },
  startedAt: SQLWrapper,
): SQL<boolean> {
  return sql<boolean>`(${spec.status} = 'done' AND (${startedAt} IS NULL OR ${spec.statusChangedAt} < ${startedAt}))`;
}

/** The complement: a member Spec that counts toward the milestone (and its original plan). */
export function specCountedSql(
  spec: { status: SQLWrapper; statusChangedAt: SQLWrapper },
  startedAt: SQLWrapper,
): SQL<boolean> {
  return sql<boolean>`(NOT ${specDoneBeforeStartSql(spec, startedAt)})`;
}

// ── result shapes ───────────────────────────────────────────────────────────

export interface MilestonePerson {
  userId: string;
  name: string | null;
  avatarLabel: string | null;
  avatarColor: string | null;
}

export interface MilestoneTagRef {
  id: string;
  scope: string | null;
  value: string;
}

/** Member Specs by phase (archived Specs and non-Spec documents excluded). */
export interface MilestonePhaseCounts {
  draft: number;
  specify: number;
  build: number;
  verify: number;
  done: number;
  total: number;
}

/** The "n/N done" pair, with the Specs Done before Start taken out of both sides. */
export interface MilestoneSpecsDone {
  done: number;
  total: number;
  doneEarlier: number;
}

/**
 * spec-591 (dec-10): a Done milestone's row on the Done tab, its counts read from its
 * done_record in the listing's one statement, and the words the row shows.
 */
export interface MilestoneDoneSummary {
  /** "24 Oct 2026". */
  doneDateText: string;
  planned: number;
  delivered: number;
  wontDo: number;
  moved: number;
  archivedElsewhere: number;
  /** Milestone ACs accepted with an exception. */
  exceptions: number;
  reopenCount: number;
  elapsedDays: number;
  activeDays: number;
  /** Whole days from the done date to the target: positive early, negative late. */
  daysEarly: number;
  /** "3 days early" / "2 days late" / "On target". */
  targetText: string;
  /** "Planned n · delivered n · n won't do · n moved" (" · n archived elsewhere" when any). */
  summaryText: string;
  /** "2 exceptions", or null when there are none. */
  exceptionsText: string | null;
  /** "reopened once" / "reopened 2×", or null. */
  reopenedText: string | null;
}

export interface MilestoneListItem {
  id: string;
  handle: string;
  title: string;
  /**
   * 1-based position in this listing: the priority position in Priorities (no stage) and
   * within a stage filter's rank order; for `stage: 'done'`, newest first.
   */
  position: number;
  rankKey: string;
  stage: MilestoneStage;
  /** Calendar date, `YYYY-MM-DD`, read in GMT (dec-6). */
  targetDate: string | null;
  /** "Due 30 Oct" / "No date". */
  targetLabel: string;
  startedAt: Date | null;
  owner: MilestonePerson | null;
  assignees: MilestonePerson[];
  tag: MilestoneTagRef;
  specCounts: MilestonePhaseCounts;
  specsDone: MilestoneSpecsDone;
  /**
   * In progress and Sign off: days to target / Due today / Overdue; Plan: Ready to start /
   * No Specs yet / Needs a target date; Done: "Done 24 Oct 2026".
   */
  statusText: string;
  /** spec-591: the current completion while Done; null otherwise. */
  doneAt: Date | null;
  /** spec-591: the Done tab row's counts and words while Done; null otherwise. */
  done: MilestoneDoneSummary | null;
}

/** The listing options: a stage filter (dec-10) and the clock. */
export interface MilestoneListOptions extends MilestoneReadOptions {
  /** One of the four stages. Absent: Priorities, every milestone not Done, in rank order. */
  stage?: MilestoneStage;
}

/** A listing, with the count of Done milestones the Done tab and the MCP pointer line show. */
export interface MilestoneList {
  /** The stage asked for; null for Priorities. */
  stage: MilestoneStage | null;
  items: MilestoneListItem[];
  /** Live (not archived) Done milestones in the Memex, whatever the listing. */
  doneCount: number;
}

export interface MilestoneSection {
  id: string;
  seq: number;
  position: number;
  sectionType: string;
  title: string | null;
  description: string | null;
  content: string;
}

/** spec-591 dec-2 / dec-7: a Spec linked as covering a milestone AC, with its AC state. */
export interface MilestoneAcCoveringSpec {
  id: string;
  handle: string;
  title: string;
  phase: SpecPhase;
  /** False once the Spec no longer carries the milestone's tag, or is archived: "left the milestone". */
  member: boolean;
  /** The Spec's AC state from the existing per-Spec verification; null once it has left. */
  verification: CoveringVerification | null;
  /** "From Specs: spec-395 · Done · 14 of 14 ACs verified" (failing named) / "… · left the milestone". */
  text: string;
}

/** spec-591 dec-7: an evidence note that has not been removed (a removed one leaves the page). */
export interface MilestoneAcEvidenceNote {
  id: string;
  body: string;
  /** The author, the only person who may remove it (std-32 snapshot for the name). */
  authorUserId: string | null;
  authorName: string | null;
  createdAt: Date;
  /** "Added by <name>, <date>: <note>". */
  text: string;
}

export interface MilestoneAcView {
  id: string;
  seq: number;
  /** `ac-N`, per milestone. */
  handle: string;
  statement: string;
  status: string;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  /** The accepter's optional note. */
  note: string | null;
  /** spec-591 dec-7: set only on an AC accepted with an exception. */
  exception: string | null;
  /** spec-591: open, accepted, or accepted with an exception (from accepted_at and exception). */
  acceptance: MilestoneAcAcceptanceKind;
  /** The status pill: "Open" / "Accepted" / "Accepted with exception". */
  acceptanceLabel: string;
  /** spec-591: covering Specs, by handle. Never decides the acceptance (dec-2). */
  coveringSpecs: MilestoneAcCoveringSpec[];
  /** spec-591: live evidence notes, oldest first. */
  evidence: MilestoneAcEvidenceNote[];
  /** The evidence lines as shown: covering Specs, then notes, or "No evidence yet. The owner accepts it." */
  evidenceLines: string[];
  /** "Exception: <text>", or null. */
  exceptionText: string | null;
}

export interface MilestoneSpecView {
  id: string;
  handle: string;
  title: string;
  phase: SpecPhase;
  boardKey: string;
  doneBeforeStart: boolean;
  /** DONE_BEFORE_START_TEXT when doneBeforeStart, else null. */
  note: string | null;
}

export interface MilestoneOriginalPlanView extends MilestoneOriginalPlan {
  recordedAt: Date;
  specCount: number;
  acCount: number;
  /** "Original plan · recorded <date>, when the milestone started · N Specs · N ACs · target <date>". */
  text: string;
}

export interface MilestoneSpecsDoneFact extends MilestoneSpecsDone {
  inVerify: number;
  inBuild: number;
  /** Draft and specify. */
  notStarted: number;
  /** "n/N". */
  text: string;
  /** "x in Verify · y in Build · z not started · k done earlier, not counted" (zero parts omitted). */
  breakdown: string;
}

export interface MilestoneProgressFacts {
  specsDone: MilestoneSpecsDoneFact;
  acsAccepted: { accepted: number; total: number; text: string };
  /** Null until Start: there is no original plan to measure against. */
  scope: { specCount: number; joined: number; left: number; text: string } | null;
  target: {
    targetDate: string | null;
    daysToTarget: number | null;
    daysText: string | null;
    label: string;
  };
}

export interface MilestoneHistoryEvent {
  id: string;
  kind: MilestoneEventKind;
  milestoneHandle: string;
  specId: string | null;
  specHandle: string | null;
  fromValue: unknown;
  toValue: unknown;
  reason: string | null;
  actorUserId: string | null;
  actorName: string | null;
  channel: string;
  createdAt: Date;
  /**
   * dec-16 (t-25): who gave a reason-less scope change its reason later, and when. Null
   * when the reason came with the change, or there is none. The actor fields above stay
   * the scope change's own.
   */
  reasonAddedByName: string | null;
  reasonAddedAt: Date | null;
}

export interface MilestoneDetail extends Omit<MilestoneListItem, "position" | "specCounts" | "specsDone" | "done"> {
  archivedAt: Date | null;
  sections: MilestoneSection[];
  references: MilestoneReference[];
  acs: MilestoneAcView[];
  /** Board order: board_key by bytes, then id (compareBoardOrder). */
  specs: MilestoneSpecView[];
  originalPlan: MilestoneOriginalPlanView | null;
  facts: MilestoneProgressFacts;
  /** dec-2: Specs in Build or Verify while the milestone is in Plan; null otherwise. */
  planWarning: { count: number; text: string } | null;
  /** What Start still needs, one line each, Spec first. Empty when ready (or started). */
  startBlockers: string[];
  history: { events: MilestoneHistoryEvent[]; total: number; remaining: number };
  /** spec-591: the current completion while Done; null otherwise. */
  doneAt: Date | null;
  /** spec-591 dec-9: elapsed and active time and reopens, in Sign off and Done; null before. */
  time: MilestoneTimeView | null;
  /** spec-591: the Sign off view, in Sign off only. */
  signOff: MilestoneSignOffView | null;
  /** spec-591 dec-10: the frozen record and its words, in Done only. */
  done: MilestoneDoneView | null;
}

export interface MilestoneHistoryPage {
  events: MilestoneHistoryEvent[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  hasMore: boolean;
}

export interface MilestoneReadOptions {
  /** The clock the facts are computed at; defaults to the current time. */
  now?: Date;
}

function countSpecsDone(counts: MilestonePhaseCounts, doneEarlier: number): MilestoneSpecsDone {
  return { done: counts.done - doneEarlier, total: counts.total - doneEarlier, doneEarlier };
}

// ── the ranked list ─────────────────────────────────────────────────────────

interface DoneCounts {
  planned: number;
  delivered: number;
  wontDo: number;
  moved: number;
  archivedElsewhere: number;
  exceptions: number;
  reopenCount: number;
  elapsedDays: number;
  activeDays: number;
  targetDate: string | null;
}

interface ListRow {
  done_count: number;
  id: string | null;
  handle: string;
  title: string;
  rank_key: string;
  stage: MilestoneStage;
  target_date: string | null;
  started_at: Date | string | null;
  done_at: Date | string | null;
  done_counts: DoneCounts | null;
  tag_id: string;
  tag_scope: string | null;
  tag_value: string;
  owner: MilestonePerson | null;
  assignees: MilestonePerson[] | null;
  draft: number;
  specify: number;
  build: number;
  verify: number;
  done: number;
  total: number;
  done_earlier: number;
}

const toDate = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));

/** A stage filter's value: one of the four stages, or a ValidationError naming them. */
function cleanStage(stage: unknown): MilestoneStage | null {
  if (stage === undefined || stage === null) return null;
  if (typeof stage !== "string" || !MILESTONE_STAGES.some((s) => s.key === stage)) {
    throw new ValidationError(`stage must be one of ${MILESTONE_STAGES.map((s) => s.key).join(", ")}`);
  }
  return stage as MilestoneStage;
}

/**
 * The Milestones page and list({ of: 'milestones' }): the milestones of the Memex that
 * are not archived, by stage (dec-10), each with stage, target, owner, assignees, Spec
 * counts by phase and the status text, and the count of Done milestones.
 *   - No stage: Priorities, every milestone NOT Done, in priority order (rank_key by bytes,
 *     then id).
 *   - plan | in_progress | sign_off: that stage only, in priority order.
 *   - done: Done milestones, newest first by done_at, each with its Done tab counts read
 *     from its done_record.
 * ONE statement, however many milestones, an empty listing included (ac-28, std-39). A
 * stage outside the four is a ValidationError.
 */
export async function getMilestoneList(memexId: string, opts: MilestoneListOptions = {}): Promise<MilestoneList> {
  const stage = cleanStage(opts.stage);
  const now = opts.now ?? new Date();
  const rows = await runWithMemexId(
    memexId,
    async () => (await db.execute(listStatement(memexId, stage))) as unknown as ListRow[],
  );
  // The Done count comes on every row, and on a lone all-null row when the listing is empty.
  const items = rows.filter((r) => r.id !== null).map((r, i) => toListItem(r, i + 1, now));
  return { stage, items, doneCount: rows[0]?.done_count ?? 0 };
}

/** Priorities, or one stage (getMilestoneList's items): the list the spec-590 surfaces read. */
export async function listMilestones(memexId: string, opts: MilestoneListOptions = {}): Promise<MilestoneListItem[]> {
  return (await getMilestoneList(memexId, opts)).items;
}

// The list's aliases, for the shared done-before-start predicate.
const LIST_SPEC = { status: sql.raw("s.status"), statusChangedAt: sql.raw("s.status_changed_at") };
const LIST_STARTED_AT = sql.raw("m.started_at");

// A Done milestone's Done tab counts, read from its done_record in SQL so the listing never
// carries the record itself (a few KB each) or reads anything per row. A record missing a
// key reads as zero.
const DONE_COUNTS = sql.raw(`
  CASE WHEN m.done_record IS NULL THEN NULL ELSE json_build_object(
    'planned', coalesce(jsonb_array_length(m.done_record->'originalPlan'->'specs'), 0),
    'delivered', coalesce(jsonb_array_length(m.done_record->'delivered'), 0),
    'wontDo', coalesce(jsonb_array_length(m.done_record->'wontDo'), 0),
    'moved', coalesce(jsonb_array_length(m.done_record->'moved'), 0),
    'archivedElsewhere', coalesce(jsonb_array_length(m.done_record->'archivedElsewhere'), 0),
    'exceptions', (SELECT count(*)::int FROM jsonb_array_elements(
                      CASE WHEN jsonb_typeof(m.done_record->'acs') = 'array' THEN m.done_record->'acs' ELSE '[]'::jsonb END) a
                    WHERE a->>'exception' IS NOT NULL),
    'reopenCount', coalesce((m.done_record->'time'->>'reopenCount')::int, 0),
    'elapsedDays', coalesce((m.done_record->'time'->>'elapsedDays')::int, 0),
    'activeDays', coalesce((m.done_record->'time'->>'activeDays')::int, 0),
    'targetDate', m.done_record->>'targetDate'
  ) END`);

function stageWhere(stage: MilestoneStage | null): SQL {
  return stage === null ? sql`m.stage <> 'done'` : sql`m.stage = ${stage}`;
}

function stageOrder(stage: MilestoneStage | null): SQL {
  return stage === "done" ? sql`l.done_at DESC, l.id` : sql`l.rank_key COLLATE "C", l.id`;
}

// One statement. Each milestone's Spec counts and assignees come from a LATERAL
// aggregate keyed on that milestone's own tag and id, so the links are reached through
// document_tags (memex_id, tag_id) and the assignees through milestone_assignees' PK
// (milestone_id, …) — never a scan of either table across the Memex or across tenants.
// A lateral aggregate is a parameterised index probe inside the same statement, not a
// query per milestone (std-39 cl-5): the round-trip count is one at any size. Every
// join repeats the memex_id equality, so no row of another Memex can be joined in even
// if an id were ever shared (defence in depth behind RLS). rank_key is COLLATE "C";
// the ORDER BY says so explicitly.
//
// spec-591: the listing hangs off a one-row count of the Memex's Done milestones, LEFT
// JOINed, so the count arrives on every row and, when the listing is empty, on one
// all-null row: one statement either way.
function listStatement(memexId: string, stage: MilestoneStage | null) {
  return sql`
    SELECT c.done_count, l.*
      FROM (SELECT count(*)::int AS done_count
              FROM milestones dm
              JOIN documents dd ON dd.id = dm.document_id AND dd.memex_id = dm.memex_id
             WHERE dm.memex_id = ${memexId}::uuid AND dm.stage = 'done' AND dd.archived_at IS NULL) c
      LEFT JOIN LATERAL (
    SELECT d.id, d.handle, d.title, m.rank_key, m.stage, m.target_date::text AS target_date,
           m.started_at, m.done_at, ${DONE_COUNTS} AS done_counts,
           t.id AS tag_id, t.scope AS tag_scope, t.value AS tag_value,
           CASE WHEN o.id IS NULL THEN NULL ELSE
             json_build_object('userId', o.id, 'name', o.name,
                               'avatarLabel', o.avatar_label, 'avatarColor', o.avatar_color)
           END AS owner,
           people.assignees,
           specs.draft, specs.specify, specs.build, specs.verify, specs.done, specs.total,
           specs.done_earlier
      FROM milestones m
      JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
      JOIN tags t ON t.id = m.tag_id AND t.memex_id = m.memex_id
      LEFT JOIN users o ON o.id = m.owner_user_id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE s.status = 'draft')::int AS draft,
               count(*) FILTER (WHERE s.status = 'specify')::int AS specify,
               count(*) FILTER (WHERE s.status = 'build')::int AS build,
               count(*) FILTER (WHERE s.status = 'verify')::int AS verify,
               count(*) FILTER (WHERE s.status = 'done')::int AS done,
               count(*) FILTER (WHERE ${specDoneBeforeStartSql(LIST_SPEC, LIST_STARTED_AT)})::int AS done_earlier
          FROM document_tags dt
          JOIN documents s ON s.id = dt.document_id AND s.memex_id = dt.memex_id
         WHERE dt.memex_id = m.memex_id AND dt.tag_id = m.tag_id
           AND s.doc_type = 'spec' AND s.archived_at IS NULL
      ) specs
      CROSS JOIN LATERAL (
        SELECT json_agg(json_build_object('userId', u.id, 'name', u.name,
                                          'avatarLabel', u.avatar_label, 'avatarColor', u.avatar_color)
                        ORDER BY a.added_at, u.id) AS assignees
          FROM milestone_assignees a
          JOIN users u ON u.id = a.user_id
         WHERE a.milestone_id = m.document_id AND a.memex_id = m.memex_id
      ) people
     WHERE m.memex_id = ${memexId}::uuid AND d.archived_at IS NULL AND ${stageWhere(stage)}
      ) l ON TRUE
     ORDER BY ${stageOrder(stage)}`;
}

function toDoneSummary(counts: DoneCounts | null, doneAt: Date | null): MilestoneDoneSummary | null {
  if (!counts || !doneAt) return null;
  const early = counts.targetDate ? daysEarly(counts.targetDate, doneAt) : 0;
  const { targetDate: _target, ...n } = counts;
  return {
    doneDateText: formatInstantDate(doneAt),
    ...n,
    daysEarly: early,
    ...doneSummaryTexts({ ...n, daysEarly: early }),
  };
}

function toListItem(r: ListRow, position: number, now: Date): MilestoneListItem {
  const specCounts: MilestonePhaseCounts = {
    draft: r.draft,
    specify: r.specify,
    build: r.build,
    verify: r.verify,
    done: r.done,
    total: r.total,
  };
  const specsDone = countSpecsDone(specCounts, r.done_earlier);
  const doneAt = toDate(r.done_at);
  return {
    id: r.id as string,
    handle: r.handle,
    title: r.title,
    position,
    rankKey: r.rank_key,
    stage: r.stage,
    targetDate: r.target_date,
    targetLabel: formatTargetLabel(r.target_date, now),
    startedAt: toDate(r.started_at),
    owner: r.owner,
    assignees: r.assignees ?? [],
    tag: { id: r.tag_id, scope: r.tag_scope, value: r.tag_value },
    specCounts,
    specsDone,
    statusText: milestoneStatusText(
      { stage: r.stage, countedSpecs: specsDone.total, targetDate: r.target_date, doneAt },
      now,
    ),
    doneAt,
    done: toDoneSummary(r.done_counts, doneAt),
  };
}

// ── one milestone ───────────────────────────────────────────────────────────

/**
 * One milestone (the page, `get ms-N`): the need's sections and references, the
 * milestone ACs with their covering Specs and evidence, the member Specs in board order,
 * the original plan, the progress facts, the Plan warning, what Start still needs, and
 * the latest 10 history events with the count of the rest. In Sign off it adds the Sign
 * off view (signOff) and the time; when Done, the frozen record and its words (done) and
 * the time. Null when the id is not a milestone of this Memex, including an id that is
 * not a UUID at all. Archived milestones are returned (with archivedAt); the caller
 * decides how to show them. The Milestones switch is the caller's check (t-12 / t-13),
 * not this module's.
 *
 * The reads run one after another in ONE transaction, so a page read holds one pooled
 * connection (never the pool) and sees one consistent snapshot: spec-590's six in Plan
 * and In progress, plus the stage's own in Sign off and Done (stage-reads.ts). After it,
 * still one statement at a time, come the paused leftovers' pauses and the covering
 * Specs' AC state (once per distinct covering Spec, never per AC; dec-2), which no state
 * of theirs lets decide an acceptance.
 */
export async function getMilestone(
  memexId: string,
  milestoneId: string,
  opts: MilestoneReadOptions = {},
): Promise<MilestoneDetail | null> {
  if (!UUID.test(milestoneId)) return null;
  const now = opts.now ?? new Date();
  return runWithMemexId(memexId, async () => {
    const read = await db.transaction(async (tx) => {
      const head = await readHead(tx, memexId, milestoneId);
      if (!head) return null;
      const sections = await readSections(tx, memexId, milestoneId);
      const acs = await readAcs(tx, memexId, milestoneId, head.tag.id);
      const specRows = await readMemberSpecs(tx, memexId, milestoneId);
      const assignees = await readAssignees(tx, memexId, milestoneId);
      const history = await readLatestHistory(tx, memexId, milestoneId);
      const stage = await readStageParts(tx, memexId, { id: head.id, tagId: head.tag.id, stage: head.stage }, specRows);
      return { head, parts: { sections, acs, specRows, assignees, history, stage } };
    });
    if (!read) return null;
    const pauses = await readLeftoverPauses(memexId, read.head.stage, read.parts.specRows);
    const covering = read.parts.acs.flatMap((a) => (a.covers ?? []).filter((c) => c.member).map((c) => c.id));
    const verification = await readCoveringVerification(memexId, covering);
    return toDetail(read.head, { ...read.parts, pauses, verification }, now);
  });
}

interface DetailParts {
  sections: MilestoneSection[];
  acs: AcRow[];
  specRows: MemberSpecRow[];
  assignees: MilestonePerson[];
  history: MilestoneDetail["history"];
  stage: Awaited<ReturnType<typeof readStageParts>>;
  pauses: Awaited<ReturnType<typeof readLeftoverPauses>>;
  verification: ReadonlyMap<string, CoveringVerification>;
}

function toDetail(head: Head, parts: DetailParts, now: Date): MilestoneDetail {
  const specs = inBoardOrder(parts.specRows.map(toSpecView));
  const acs = parts.acs.map((a) => toAcView(a, parts.verification, now));
  const facts = computeFacts(head, specs, acs, now);
  const counted = facts.specsDone.total;
  const doneRecord = doneRecordColumn.read(head.doneRecord);
  // Leftovers follow the board, as the Specs list does.
  const members = [...parts.specRows].sort((a, b) =>
    compareBoardOrder({ id: a.id, boardKey: a.boardKey ?? "" }, { id: b.id, boardKey: b.boardKey ?? "" }),
  );
  return {
    id: head.id,
    handle: head.handle,
    title: head.title,
    rankKey: head.rankKey,
    stage: head.stage,
    targetDate: head.targetDate,
    targetLabel: facts.target.label,
    startedAt: head.startedAt,
    archivedAt: head.archivedAt,
    owner: head.owner,
    assignees: parts.assignees,
    tag: head.tag,
    statusText: milestoneStatusText(
      { stage: head.stage, countedSpecs: counted, targetDate: head.targetDate, doneAt: head.doneAt },
      now,
    ),
    sections: parts.sections,
    references: head.references,
    acs,
    specs,
    originalPlan: toOriginalPlanView(head),
    facts,
    planWarning: planWarning(head.stage, specs),
    startBlockers:
      head.stage === "plan" ? milestoneStartBlockers({ countedSpecs: counted, targetDate: head.targetDate }) : [],
    history: parts.history,
    doneAt: head.doneAt,
    time: timeView(head.startedAt, parts.stage.moves, now),
    signOff: signOffView(parts.stage, members, acs, parts.pauses, now),
    done: doneView({ ...head, doneRecord }, parts.stage),
  };
}

// The milestone row with its document, bound tag and owner. Drizzle returns the nested
// owner as null when the left join finds no user. done_at and done_record are the current
// completion (dec-10): the Done record is this one row.
async function readHead(tx: Db, memexId: string, milestoneId: string) {
  const [row] = await tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      archivedAt: documents.archivedAt,
      rankKey: milestones.rankKey,
      stage: milestones.stage,
      targetDate: milestones.targetDate,
      startedAt: milestones.startedAt,
      originalPlan: milestones.originalPlan,
      references: milestones.references,
      doneAt: milestones.doneAt,
      doneRecord: milestones.doneRecord,
      tag: { id: tags.id, scope: tags.scope, value: tags.value },
      owner: { userId: users.id, name: users.name, avatarLabel: users.avatarLabel, avatarColor: users.avatarColor },
    })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .innerJoin(tags, and(eq(tags.id, milestones.tagId), eq(tags.memexId, milestones.memexId)))
    .leftJoin(users, eq(users.id, milestones.ownerUserId))
    .where(and(eq(milestones.memexId, memexId), eq(milestones.documentId, milestoneId)))
    .limit(1);
  return row ?? null;
}

type Head = NonNullable<Awaited<ReturnType<typeof readHead>>>;

async function readSections(tx: Db, memexId: string, milestoneId: string): Promise<MilestoneSection[]> {
  return tx
    .select({
      id: docSections.id,
      seq: docSections.seq,
      position: docSections.position,
      sectionType: docSections.sectionType,
      title: docSections.title,
      description: docSections.description,
      content: docSections.content,
    })
    .from(docSections)
    .where(
      and(eq(docSections.memexId, memexId), eq(docSections.docId, milestoneId), ne(docSections.status, "deleted")),
    )
    .orderBy(asc(docSections.position), asc(docSections.seq));
}

interface CoverRow {
  id: string;
  handle: string;
  title: string;
  phase: string;
  member: boolean;
}

interface NoteRow {
  id: string;
  body: string;
  authorUserId: string | null;
  authorName: string | null;
  createdAt: string;
}

interface AcRow {
  id: string;
  seq: number;
  statement: string;
  status: string;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  note: string | null;
  exception: string | null;
  covers: CoverRow[] | null;
  notes: NoteRow[] | null;
}

// The milestone's ACs, each with its covering Specs and its live evidence notes (spec-591
// dec-7), in ONE statement: two correlated subqueries per AC row, keyed by the AC through
// milestone_ac_specs (milestone_ac_id, spec_id) and milestone_ac_evidence (milestone_ac_id),
// each repeating the memex_id equality. A covering Spec is a member while it carries the
// milestone's tag and is not archived; otherwise it has left the milestone, and keeps its
// link (dec-7). A removed note (removed_at set) is left out: it leaves the page and stays
// in the audit trail.
// The outer row's columns, qualified: Drizzle writes a one-table select's columns bare, which
// a correlated subquery joining tables of its own would read as ambiguous.
const AC_ID = sql.raw(`"milestone_acs"."id"`);
const AC_MEMEX = sql.raw(`"milestone_acs"."memex_id"`);

async function readAcs(tx: Db, memexId: string, milestoneId: string, tagId: string): Promise<AcRow[]> {
  const covers = sql<CoverRow[] | null>`(
    SELECT json_agg(json_build_object(
             'id', s.id, 'handle', s.handle, 'title', s.title, 'phase', s.status,
             'member', s.archived_at IS NULL AND EXISTS (
               SELECT 1 FROM document_tags dt
                WHERE dt.memex_id = l.memex_id AND dt.document_id = s.id AND dt.tag_id = ${tagId}::uuid))
           ORDER BY s.handle)
      FROM milestone_ac_specs l
      JOIN documents s ON s.id = l.spec_id AND s.memex_id = l.memex_id
     WHERE l.milestone_ac_id = ${AC_ID} AND l.memex_id = ${AC_MEMEX})`;
  const notes = sql<NoteRow[] | null>`(
    SELECT json_agg(json_build_object(
             'id', e.id, 'body', e.body, 'authorUserId', e.actor_user_id,
             'authorName', e.actor_name, 'createdAt', e.created_at)
           ORDER BY e.created_at, e.id)
      FROM milestone_ac_evidence e
     WHERE e.milestone_ac_id = ${AC_ID} AND e.memex_id = ${AC_MEMEX}
       AND e.removed_at IS NULL)`;
  return tx
    .select({
      id: milestoneAcs.id,
      seq: milestoneAcs.seq,
      statement: milestoneAcs.statement,
      status: milestoneAcs.status,
      acceptedBy: milestoneAcs.acceptedBy,
      acceptedAt: milestoneAcs.acceptedAt,
      note: milestoneAcs.note,
      exception: milestoneAcs.exception,
      covers,
      notes,
    })
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.memexId, memexId), eq(milestoneAcs.milestoneId, milestoneId)))
    .orderBy(asc(milestoneAcs.seq));
}

const byHandle = (a: { handle: string }, b: { handle: string }) =>
  a.handle.localeCompare(b.handle, "en", { numeric: true });

function toAcView(r: AcRow, verification: ReadonlyMap<string, CoveringVerification>, now: Date): MilestoneAcView {
  const coveringSpecs = [...(r.covers ?? [])].sort(byHandle).map((c): MilestoneAcCoveringSpec => {
    const v = c.member ? (verification.get(c.id) ?? null) : null;
    const view = { ...c, phase: c.phase as SpecPhase, verification: v };
    return { ...view, text: coveringSpecText(view) };
  });
  const evidence = (r.notes ?? []).map((n): MilestoneAcEvidenceNote => {
    const note = { ...n, createdAt: new Date(n.createdAt) };
    return { ...note, text: evidenceNoteText(note, now) };
  });
  const lines = [...coveringSpecs.map((c) => c.text), ...evidence.map((e) => e.text)];
  const acceptance: MilestoneAcAcceptanceKind =
    r.acceptedAt === null ? "open" : r.exception ? "accepted_with_exception" : "accepted";
  const { covers: _covers, notes: _notes, ...ac } = r;
  return {
    ...ac,
    handle: `ac-${r.seq}`,
    acceptance,
    acceptanceLabel: acceptanceLabel(acceptance),
    coveringSpecs,
    evidence,
    evidenceLines: lines.length > 0 ? lines : [NO_EVIDENCE_TEXT],
    exceptionText: exceptionText(r.exception),
  };
}

type MemberSpecRow = StageMember & { doneBeforeStart: boolean };

// The milestone's Specs: the documents carrying its bound tag (archived Specs and other
// doc types excluded), through document_tags (memex_id, tag_id), with done-before-start
// decided by the shared predicate against the milestone's own started_at, and the pause
// (spec-589) a Sign off leftover shows.
async function readMemberSpecs(tx: Db, memexId: string, milestoneId: string): Promise<MemberSpecRow[]> {
  return tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      boardKey: documents.boardKey,
      pausedAt: documents.pausedAt,
      doneBeforeStart: specDoneBeforeStartSql(documents, milestones.startedAt),
    })
    .from(milestones)
    .innerJoin(
      documentTags,
      and(eq(documentTags.memexId, milestones.memexId), eq(documentTags.tagId, milestones.tagId)),
    )
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, milestones.memexId)))
    .where(
      and(
        eq(milestones.memexId, memexId),
        eq(milestones.documentId, milestoneId),
        eq(documents.docType, "spec"),
        isNull(documents.archivedAt),
      ),
    );
}

async function readAssignees(tx: Db, memexId: string, milestoneId: string): Promise<MilestonePerson[]> {
  return tx
    .select({
      userId: users.id,
      name: users.name,
      avatarLabel: users.avatarLabel,
      avatarColor: users.avatarColor,
    })
    .from(milestoneAssignees)
    .innerJoin(users, eq(users.id, milestoneAssignees.userId))
    .where(and(eq(milestoneAssignees.memexId, memexId), eq(milestoneAssignees.milestoneId, milestoneId)))
    .orderBy(asc(milestoneAssignees.addedAt), asc(users.id));
}

/** The history row as every read returns it; t-25's add-a-reason write returns the same shape. */
export const historyColumns = {
  id: milestoneEvents.id,
  kind: milestoneEvents.kind,
  milestoneHandle: milestoneEvents.milestoneHandle,
  specId: milestoneEvents.specId,
  specHandle: milestoneEvents.specHandle,
  fromValue: milestoneEvents.fromValue,
  toValue: milestoneEvents.toValue,
  reason: milestoneEvents.reason,
  actorUserId: milestoneEvents.actorUserId,
  actorName: milestoneEvents.actorName,
  channel: milestoneEvents.channel,
  createdAt: milestoneEvents.createdAt,
  reasonAddedByName: milestoneEvents.reasonAddedByName,
  reasonAddedAt: milestoneEvents.reasonAddedAt,
};

const historyWhere = (memexId: string, milestoneId: string) =>
  and(eq(milestoneEvents.memexId, memexId), eq(milestoneEvents.milestoneId, milestoneId));

// The latest 10, with the full count from the same statement (the window runs before
// LIMIT), through milestone_events (milestone_id, created_at).
async function readLatestHistory(tx: Db, memexId: string, milestoneId: string): Promise<MilestoneDetail["history"]> {
  const rows = await tx
    .select({ ...historyColumns, total: sql<number>`count(*) OVER ()::int` })
    .from(milestoneEvents)
    .where(historyWhere(memexId, milestoneId))
    .orderBy(desc(milestoneEvents.createdAt), desc(milestoneEvents.id))
    .limit(MILESTONE_HISTORY_LATEST);
  const total = rows[0]?.total ?? 0;
  const events = rows.map(({ total: _total, ...event }) => event);
  return { events, total, remaining: Math.max(0, total - events.length) };
}

function toSpecView(row: MemberSpecRow): MilestoneSpecView {
  return {
    id: row.id,
    handle: row.handle,
    title: row.title,
    phase: row.status as SpecPhase,
    // documents_spec_has_board_key makes every Spec's key non-null.
    boardKey: row.boardKey ?? "",
    doneBeforeStart: row.doneBeforeStart,
    note: row.doneBeforeStart ? DONE_BEFORE_START_TEXT : null,
  };
}

function computeFacts(
  head: Head,
  specs: MilestoneSpecView[],
  acs: MilestoneAcView[],
  now: Date,
): MilestoneProgressFacts {
  const days = head.targetDate ? daysToTarget(head.targetDate, now) : null;
  return {
    specsDone: specsDoneFact(specs),
    acsAccepted: acsAcceptedFact(acs),
    scope: scopeFact(head.originalPlan, specs),
    target: {
      targetDate: head.targetDate,
      daysToTarget: days,
      daysText: days === null ? null : formatDaysToTarget(days),
      label: formatTargetLabel(head.targetDate, now),
    },
  };
}

function specsDoneFact(specs: MilestoneSpecView[]): MilestoneSpecsDoneFact {
  const counted = specs.filter((s) => !s.doneBeforeStart);
  const inPhase = (...phases: SpecPhase[]) => counted.filter((s) => phases.includes(s.phase)).length;
  const done = inPhase("done");
  const parts = {
    inVerify: inPhase("verify"),
    inBuild: inPhase("build"),
    notStarted: inPhase("draft", "specify"),
    doneEarlier: specs.length - counted.length,
  };
  return {
    done,
    total: counted.length,
    ...parts,
    text: `${done}/${counted.length}`,
    breakdown: formatSpecsBreakdown(parts),
  };
}

function acsAcceptedFact(acs: MilestoneAcView[]): MilestoneProgressFacts["acsAccepted"] {
  const accepted = acs.filter((a) => a.acceptedAt !== null).length;
  return { accepted, total: acs.length, text: `${accepted}/${acs.length}` };
}

// Scope: the counted member Specs now, against the Specs the original plan recorded —
// a set difference (see the header), not a count of scope-change events.
function scopeFact(plan: MilestoneOriginalPlan | null, specs: MilestoneSpecView[]): MilestoneProgressFacts["scope"] {
  if (!plan) return null;
  const now = new Set(specs.filter((s) => !s.doneBeforeStart).map((s) => s.id));
  const planned = new Set(plan.specs.map((s) => s.id));
  const joined = [...now].filter((id) => !planned.has(id)).length;
  const left = [...planned].filter((id) => !now.has(id)).length;
  return { specCount: now.size, joined, left, text: formatScope(joined, left) };
}

function toOriginalPlanView(head: Head): MilestoneOriginalPlanView | null {
  if (!head.originalPlan || !head.startedAt) return null;
  const view = {
    recordedAt: head.startedAt,
    specCount: head.originalPlan.specs.length,
    acCount: head.originalPlan.acs.length,
    targetDate: head.originalPlan.targetDate,
  };
  return { ...head.originalPlan, ...view, text: formatOriginalPlan(view) };
}

function planWarning(stage: MilestoneStage, specs: MilestoneSpecView[]): MilestoneDetail["planWarning"] {
  if (stage !== "plan") return null;
  const count = specs.filter((s) => s.phase === "build" || s.phase === "verify").length;
  return count > 0 ? { count, text: formatPlanWarning(count) } : null;
}

// Board order, by the shared comparator: board_key by bytes, then id (spec-455).
function inBoardOrder(specs: MilestoneSpecView[]): MilestoneSpecView[] {
  return [...specs].sort(compareBoardOrder);
}

// ── history pages ───────────────────────────────────────────────────────────

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive whole number`);
  }
}

/**
 * A milestone's history, newest first, one page at a time (get view 'history'). Pages
 * are 1-based; the page size defaults to 25 and is capped at 50, and the page number is
 * capped at 1,000,000 so the OFFSET stays bounded. A page past the end is empty. An id
 * that is not a UUID, or a milestone of another Memex, has no history here (an empty
 * page, not an error). The two statements run one after another on one connection.
 */
export async function listMilestoneHistory(
  memexId: string,
  milestoneId: string,
  paging: { page?: number; pageSize?: number } = {},
): Promise<MilestoneHistoryPage> {
  const requestedPage = paging.page ?? 1;
  const requestedSize = paging.pageSize ?? HISTORY_PAGE_SIZE_DEFAULT;
  assertPositiveInteger("page", requestedPage);
  assertPositiveInteger("pageSize", requestedSize);
  const page = Math.min(requestedPage, HISTORY_PAGE_MAX);
  const pageSize = Math.min(requestedSize, MILESTONE_HISTORY_PAGE_SIZE_MAX);
  if (!UUID.test(milestoneId)) return { events: [], page, pageSize, total: 0, pageCount: 0, hasMore: false };
  return runWithMemexId(memexId, () =>
    db.transaction(async (tx) => {
      const events = await tx
        .select(historyColumns)
        .from(milestoneEvents)
        .where(historyWhere(memexId, milestoneId))
        .orderBy(desc(milestoneEvents.createdAt), desc(milestoneEvents.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      const [counted] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(milestoneEvents)
        .where(historyWhere(memexId, milestoneId));
      const total = counted?.total ?? 0;
      const pageCount = Math.ceil(total / pageSize);
      return { events, page, pageSize, total, pageCount, hasMore: page < pageCount };
    }),
  );
}
