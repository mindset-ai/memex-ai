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
//   - every AC carries its covering Specs and newest live evidence notes (dec-7) from
//     correlated subqueries inside the SAME AC statement (ac-reads.ts), so Plan and In
//     progress keep their six statements while no AC is covered; when any is, the covering
//     Specs' AC state follows in the same transaction, a fixed four statements for all of
//     them (dec-2), and it is not read while Done;
//   - Sign off and Done add their stage reads (stage-reads.ts) in the same transaction,
//     and every member's own latest pause rides the members statement (t-22: the Spec
//     rows' Paused pill in every stage, a Sign off leftover's pause line), so a paused
//     member costs no statement (spec-592 ac-20);
//   - the Done record is the milestones row's done_record, read with the head (dec-10);
//   - the listing (list-reads.ts) takes a stage: Priorities (no stage) leaves Done out,
//     `done` lists Done milestones newest first with their counts read from done_record in
//     SQL, and every listing, an empty one included, is ONE statement carrying the count of
//     Done milestones for the Done tab and the MCP pointer line.
//
// SPEC-592 / SPEC-593 (the joint build's t-1). The detail inherits the list item's superset
// fields. The pause is a column of the head read (list-reads.ts's pauseEventSql, the SQL the
// list runs), so a paused read costs the same statements as an unpaused one; the Specs not
// yet paused come from the member rows already loaded (dec-6). spec-593 t-1: what still
// needs a reason (pending-reasons.ts) is a column of the same head read (scopeRowsSql, the
// SQL the list runs), so the count and the entries cost no statement of their own and agree
// with the list's count.
//
// SPEC-593 t-3 (Architecture §5). Each history event carries reasonAddedChannel (0176),
// `pending` and `specLinkable`:
//   - `pending` is the derived set's (dec-4), set in application code by toHistoryEvent,
//     never in SQL: the detail passes the pending entries its head read already derived; a
//     history page reads them first with readPendingReasons (one statement). The rule needs
//     the milestone's whole run since Start (a cancelled pair can straddle any page), so it is
//     never worked out from a page's rows;
//   - `specLinkable` is "the Spec is still a document in THIS Memex", a primary-key probe of
//     this Memex's own documents rows per returned event (historyColumns): it can only say
//     "not here" (moved away, or deleted), never what or where (std-7). An archived Spec is
//     still here, so it still links;
//   - `needsReason` pages the pending changes alone: an in-memory slice of the derived set,
//     which is small (at most one per Spec) and must be derived whole to be right.
//
// SPEC-608 t-3 (dec-2). A removed milestone AC is read by the same AC statement and carried
// apart (`removedAcs`); `acs`, ACs accepted and the Sign off view's Mark done count the
// active ACs only. No statement is added.

import { and, asc, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { compareBoardOrder, MILESTONE_HISTORY_PAGE_SIZE_MAX, type SpecPhase } from "@memex/shared";
import { db, runWithMemexId, type Db } from "../../db/connection.js";
import {
  docSections,
  documentTags,
  documents,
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
import type { PauseInfo } from "../spec-pause.js";
import { readMilestoneAcs, type MilestoneAcView, type MilestoneAcsRead, type MilestoneRemovedAcView } from "./ac-reads.js";
import { specDoneBeforeStartSql } from "./done-before-start.js";
import { doneRecordColumn } from "./done-record.js";
import {
  doneView,
  readStageParts,
  signOffView,
  timeView,
  type MilestoneDoneView,
  type MilestoneSignOffView,
  type MilestoneTimeView,
  type StageMember,
} from "./stage-reads.js";
import { pauseEventSql, toMilestoneArchive, toMilestonePause, type MilestoneArchive, type PauseEvent } from "./list-reads.js";
import {
  pendingFromScopeRows,
  readPendingReasons,
  scopeRowsSql,
  type PendingChange,
  type ScopeRow,
} from "./pending-reasons.js";
import {
  DONE_BEFORE_START_TEXT,
  daysToTarget,
  formatDaysToTarget,
  formatOriginalPlan,
  formatPlanWarning,
  formatScope,
  formatSpecsBreakdown,
  formatTargetLabel,
  milestoneStartBlockers,
  milestoneStatusText,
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
import type {
  MilestoneListItem,
  MilestonePerson,
  MilestoneReadOptions,
  MilestoneSpecsDone,
  MilestoneTagRef,
} from "./list-reads.js";

// The listing is list-reads.ts's (spec-591 t-6 split it out); this module stays the one
// place the milestone reads are imported from.
export { getMilestoneList, listArchivedMilestones, listMilestones } from "./list-reads.js";
export type {
  ArchivedMilestoneItem,
  MilestoneArchive,
  MilestoneDoneSummary,
  MilestoneList,
  MilestoneListItem,
  MilestoneListOptions,
  MilestonePause,
  MilestonePerson,
  MilestonePhaseCounts,
  MilestoneReadOptions,
  MilestoneSpecsDone,
  MilestoneTagRef,
} from "./list-reads.js";
export type { CoveringVerification, DoneRecordRows, MilestoneAcAcceptanceKind } from "./text.js";
export type { PendingChange, PendingChangeKind } from "./pending-reasons.js";
export type {
  MilestoneAcCoveringSpec,
  MilestoneAcEvidenceNote,
  MilestoneAcView,
  MilestoneRemovedAcView,
} from "./ac-reads.js";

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
// One SQL predicate, in done-before-start.ts so the Done record (done-record.ts) reads it
// without importing this module; re-exported here, where its callers have always found it.
export { specCountedSql, specDoneBeforeStartSql } from "./done-before-start.js";

// ── result shapes ───────────────────────────────────────────────────────────

export interface MilestoneSection {
  id: string;
  seq: number;
  position: number;
  sectionType: string;
  title: string | null;
  description: string | null;
  content: string;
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
  /** spec-589: when the Spec's own pause began; null when not paused (the pause dialog's offer, spec-592). */
  pausedAt: Date | null;
  /**
   * spec-591 t-22: the Spec's own latest pause (spec-589's latestPauseByDoc) while it is
   * paused, for the row's Paused pill and the board's tooltip; null when not paused. Not
   * the milestone's own pause (spec-592's `paused`).
   */
  pause: PauseInfo | null;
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
  /** Specify (spec-664: draft is a flag, so a draft Spec counts in its phase). */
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
  /**
   * spec-593 dec-5 (0176): how that reason was added (rest_ui from the page, mcp from a
   * coding agent); null for a reason added before 0176, or none.
   */
  reasonAddedChannel: string | null;
  /**
   * spec-593 dec-4: this change still needs a reason (pending-reasons' derived set). At most
   * one per Spec per milestone; never the join side of a move, nor a row with a reason.
   */
  pending: boolean;
  /**
   * spec-593 dec-6: the Spec is still a document in this Memex (archived included), so the
   * entry may link to it; false when it was moved to another Memex or deleted, and for an
   * event that names no Spec.
   */
  specLinkable: boolean;
}

export interface MilestoneDetail extends Omit<MilestoneListItem, "position" | "specCounts" | "specsDone" | "done"> {
  archivedAt: Date | null;
  /**
   * spec-599 dec-4: while archived, who archived it, when and why, and the banner's line;
   * null while live. The rest of the read is the page at the stage it was archived in.
   */
  archived: MilestoneArchive | null;
  sections: MilestoneSection[];
  references: MilestoneReference[];
  /** spec-603 dec-1: what an update built on this read sends as expectedRevision. */
  revision: number;
  /** The active milestone ACs: every count, the Sign off view and Mark done read these only. */
  acs: MilestoneAcView[];
  /**
   * spec-608 dec-2: the removed milestone ACs, in seq order, apart from `acs` and counted
   * nowhere; the page's "Removed (n)" group, each with its words, who, when and why.
   */
  removedAcs: MilestoneRemovedAcView[];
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
  /**
   * spec-593 dec-4, dec-5: the changes still needing a reason, newest first, at most one
   * per Spec (pendingReasonCount is their count); [] in Plan and Done. MCP's "Needs a
   * reason" block renders them by Spec, never by eventId (std-10). The REST detail strips
   * them (spec-593 t-3): the page reads the count and each history event's `pending`.
   */
  pendingReasons: PendingChange[];
}

export interface MilestoneHistoryPage {
  events: MilestoneHistoryEvent[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  hasMore: boolean;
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
 * and In progress, the covering Specs' AC state when any AC is covered (a fixed four, not
 * read while Done; it never decides an acceptance, dec-2), and the stage's own reads in
 * Sign off and Done (stage-reads.ts). Nothing is read after it.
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
      const acs = await readMilestoneAcs(tx, { memexId, milestoneId, tagId: head.tag.id, stage: head.stage, now });
      const specRows = await readMemberSpecs(tx, memexId, milestoneId);
      const assignees = await readAssignees(tx, memexId, milestoneId);
      const history = await readLatestHistory(tx, memexId, milestoneId);
      const stage = await readStageParts(tx, memexId, { id: head.id, tagId: head.tag.id, stage: head.stage }, specRows);
      return { head, parts: { sections, acs, specRows, assignees, history, stage } };
    });
    if (!read) return null;
    return toDetail(read.head, read.parts, now);
  });
}

interface DetailParts {
  sections: MilestoneSection[];
  acs: MilestoneAcsRead;
  specRows: MemberSpecRow[];
  assignees: MilestonePerson[];
  history: LatestHistoryRows;
  stage: Awaited<ReturnType<typeof readStageParts>>;
}

function toDetail(head: Head, parts: DetailParts, now: Date): MilestoneDetail {
  const specs = inBoardOrder(parts.specRows.map(toSpecView));
  // A Sign off leftover's pause line (dec-11) reads the same per-member pause.
  const pauses = new Map(parts.specRows.flatMap((r) => (r.pause ? [[r.id, r.pause] as const] : [])));
  // spec-608 dec-2: active ACs only, from here on; the removed ones are carried apart.
  const acs = parts.acs.acs;
  const facts = computeFacts(head, specs, acs, now);
  const counted = facts.specsDone.total;
  const doneRecord = doneRecordColumn.read(head.doneRecord);
  // Leftovers follow the board, as the Specs list does.
  const members = [...parts.specRows].sort((a, b) =>
    compareBoardOrder({ id: a.id, boardKey: a.boardKey ?? "" }, { id: b.id, boardKey: b.boardKey ?? "" }),
  );
  const paused = toMilestonePause(head.pausedAt, head.pauseEvent, now);
  const pendingReasons = pendingFromScopeRows(head.id, head.scopeRows);
  const pendingIds = new Set(pendingReasons.map((p) => p.eventId));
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
    archived: toMilestoneArchive(head.archivedAt, head.archivedByName, head.archiveReason, now),
    owner: head.owner,
    assignees: parts.assignees,
    tag: head.tag,
    statusText: milestoneStatusText(
      { stage: head.stage, countedSpecs: counted, targetDate: head.targetDate, doneAt: head.doneAt },
      now,
    ),
    sections: parts.sections,
    references: head.references,
    revision: head.revision,
    acs,
    removedAcs: parts.acs.removed,
    specs,
    originalPlan: toOriginalPlanView(head),
    facts,
    planWarning: planWarning(head.stage, specs),
    startBlockers:
      head.stage === "plan" ? milestoneStartBlockers({ countedSpecs: counted, targetDate: head.targetDate }) : [],
    history: latestHistory(parts.history, pendingIds),
    doneAt: head.doneAt,
    time: timeView(head.startedAt, parts.stage.moves, now, parts.stage.pauses),
    signOff: signOffView(parts.stage, members, acs, pauses, now),
    done: doneView({ ...head, doneRecord }, parts.stage),
    paused,
    // dec-6: in board order, as the list's; [] when the milestone is not paused.
    unpausedSpecs: paused ? specs.filter((s) => s.phase !== "done" && s.pausedAt === null).map((s) => s.handle) : [],
    pendingReasonCount: pendingReasons.length,
    pendingReasons,
  };
}

// The milestone row with its document, bound tag and owner. Drizzle returns the nested
// owner as null when the left join finds no user. done_at and done_record are the current
// completion (dec-10): the Done record is this one row. spec-592: the milestone's own
// paused_at and, only while it is set, its current pause (pauseEventSql, the list's SQL) as
// a column of this same statement. spec-593: its scope rows since Start, the input to
// what still needs a reason (scopeRowsSql), as one more column.
async function readHead(tx: Db, memexId: string, milestoneId: string) {
  const [row] = await tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      archivedAt: documents.archivedAt,
      archivedByName: documents.archivedByName,
      archiveReason: documents.archiveReason,
      rankKey: milestones.rankKey,
      stage: milestones.stage,
      targetDate: milestones.targetDate,
      startedAt: milestones.startedAt,
      originalPlan: milestones.originalPlan,
      references: milestones.references,
      revision: milestones.revision,
      doneAt: milestones.doneAt,
      doneRecord: milestones.doneRecord,
      pausedAt: documents.pausedAt,
      pauseEvent: sql<PauseEvent | null>`(${pauseEventSql({
        memexId: sql`${milestones.memexId}`,
        milestoneId: sql`${milestones.documentId}`,
        tagId: sql`${milestones.tagId}`,
        pausedAt: sql`${documents.pausedAt}`,
      })})`,
      scopeRows: sql<ScopeRow[] | null>`(${scopeRowsSql({
        memexId: sql`${milestones.memexId}`,
        milestoneId: sql`${milestones.documentId}`,
        stage: sql`${milestones.stage}`,
        startedAt: sql`${milestones.startedAt}`,
        archivedAt: sql`${documents.archivedAt}`,
      })})`,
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

type MemberSpecRow = StageMember & { doneBeforeStart: boolean; pause: PauseInfo | null };

/** The json the members statement's pause column carries (`at` as an ISO string). */
interface PauseJson {
  byName: string | null;
  at: string;
  reason: string;
}

// spec-591 t-22: a member's own latest pause, as one json value, or NULL when it is not
// paused. `paused_at` IS NULL is an outer-only qual, so Postgres gates the probe and an
// unpaused member reads nothing; a paused one is one probe of
// spec_lifecycle_events_brief_id_created_at_idx (0149), the row latestPauseByDoc would pick
// (latest created_at, id breaking a tie). A column of the members statement, so pausing
// costs the read no statement (spec-592 ac-20, std-39).
const memberPauseSql = sql<PauseJson | null>`(
  SELECT json_build_object('byName', sle.actor_name, 'at', sle.created_at, 'reason', sle.reason)
    FROM spec_lifecycle_events sle
   WHERE ${documents.pausedAt} IS NOT NULL
     AND sle.memex_id = ${documents.memexId} AND sle.brief_id = ${documents.id} AND sle.kind = 'paused'
   ORDER BY sle.created_at DESC, sle.id DESC
   LIMIT 1)`;

function toPauseInfo(json: PauseJson | null): PauseInfo | null {
  return json ? { byName: json.byName, at: new Date(json.at), reason: json.reason } : null;
}

// The milestone's Specs: the documents carrying its bound tag (archived Specs and other
// doc types excluded), through document_tags (memex_id, tag_id), with done-before-start
// decided by the shared predicate against the milestone's own started_at, and the Spec's
// own pause (spec-589): paused_at and, while it is set, its latest `paused` row (t-22).
async function readMemberSpecs(tx: Db, memexId: string, milestoneId: string): Promise<MemberSpecRow[]> {
  const rows = await tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      boardKey: documents.boardKey,
      pausedAt: documents.pausedAt,
      doneBeforeStart: specDoneBeforeStartSql(documents, milestones.startedAt),
      pause: memberPauseSql,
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
  return rows.map((row) => ({ ...row, pause: toPauseInfo(row.pause) }));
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
  reasonAddedChannel: milestoneEvents.reasonAddedChannel,
  // spec-593 t-3: the Spec is still a document in THIS Memex, from this Memex's own
  // documents rows (one primary-key probe per returned row; under RLS, the same tenant's).
  // A Spec moved to another Memex keeps its id there, so the memex_id equality is what makes
  // it "not here"; a deleted one's spec_id is NULL. A scalar subquery, so t-25's UPDATE ...
  // RETURNING carries it too. The outer columns are written table-qualified on purpose:
  // Drizzle renders a single-table select's columns unqualified, and an unqualified
  // memex_id inside the subquery would bind to sl_d's own (always true).
  specLinkable: sql<boolean>`EXISTS (SELECT 1 FROM documents sl_d WHERE sl_d.id = milestone_events.spec_id AND sl_d.memex_id = milestone_events.memex_id)`,
};

/**
 * A history row as every read returns it. `pending` is spec-593's, derived in application
 * code (pending-reasons, dec-4) rather than selected, so it is set here from the milestone's
 * pending event ids. None passed means not pending: t-25's write passes none, because the
 * row it returns has just been given its reason. Every history read and that write map
 * their rows through this one function.
 */
export function toHistoryEvent(row: HistoryRow, pendingIds?: ReadonlySet<string>): MilestoneHistoryEvent {
  // The pending set is read in its own statement, a moment before the rows: a row that has
  // gained a reason since is never shown as pending (no Add reason that would 409).
  return { ...row, pending: row.reason === null && (pendingIds?.has(row.id) ?? false) };
}

type HistoryRow = Omit<MilestoneHistoryEvent, "pending">;

/** The detail's latest history as read, before `pending` is set from the head's derived set. */
interface LatestHistoryRows {
  rows: HistoryRow[];
  total: number;
}

function latestHistory(read: LatestHistoryRows, pendingIds: ReadonlySet<string>): MilestoneDetail["history"] {
  const events = read.rows.map((row) => toHistoryEvent(row, pendingIds));
  return { events, total: read.total, remaining: Math.max(0, read.total - events.length) };
}

// spec-592 dec-4 (ac-15): spec_phase_changed rows are burn-up data, not deliberate acts,
// so the history and its counts leave them out; the burn-up view is their one reader.
const historyWhere = (memexId: string, milestoneId: string) =>
  and(
    eq(milestoneEvents.memexId, memexId),
    eq(milestoneEvents.milestoneId, milestoneId),
    ne(milestoneEvents.kind, "spec_phase_changed"),
  );

// The latest 10, with the full count from the same statement (the window runs before
// LIMIT), through milestone_events (milestone_id, created_at).
async function readLatestHistory(tx: Db, memexId: string, milestoneId: string): Promise<LatestHistoryRows> {
  const rows = await tx
    .select({ ...historyColumns, total: sql<number>`count(*) OVER ()::int` })
    .from(milestoneEvents)
    .where(historyWhere(memexId, milestoneId))
    .orderBy(desc(milestoneEvents.createdAt), desc(milestoneEvents.id))
    .limit(MILESTONE_HISTORY_LATEST);
  return { rows: rows.map(({ total: _total, ...event }) => event), total: rows[0]?.total ?? 0 };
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
    pausedAt: row.pausedAt,
    pause: row.pausedAt ? row.pause : null,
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
    notStarted: inPhase("specify"),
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

/** listMilestoneHistory's paging, and spec-593's filter. */
export interface MilestoneHistoryQuery {
  page?: number;
  pageSize?: number;
  /** spec-593 dec-4: only the changes still needing a reason, paged the same way. */
  needsReason?: boolean;
}

/**
 * A milestone's history, newest first, one page at a time (get view 'history'). Pages
 * are 1-based; the page size defaults to 25 and is capped at 50, and the page number is
 * capped at 1,000,000 so the OFFSET stays bounded. A page past the end is empty. An id
 * that is not a UUID, or a milestone of another Memex, has no history here (an empty
 * page, not an error).
 *
 * spec-593 t-3: every event carries `pending`, from the milestone's derived set
 * (readPendingReasons: one statement, read first, never while the page's transaction holds
 * a connection). With `needsReason`, the page is a slice of the pending changes alone, in
 * the history's own order, and total / pageCount / hasMore count that set. Otherwise the
 * page and its count run one after another on one connection, as before.
 */
export async function listMilestoneHistory(
  memexId: string,
  milestoneId: string,
  query: MilestoneHistoryQuery = {},
): Promise<MilestoneHistoryPage> {
  const requestedPage = query.page ?? 1;
  const requestedSize = query.pageSize ?? HISTORY_PAGE_SIZE_DEFAULT;
  assertPositiveInteger("page", requestedPage);
  assertPositiveInteger("pageSize", requestedSize);
  const page = Math.min(requestedPage, HISTORY_PAGE_MAX);
  const pageSize = Math.min(requestedSize, MILESTONE_HISTORY_PAGE_SIZE_MAX);
  if (!UUID.test(milestoneId)) return toHistoryPage([], 0, page, pageSize);
  const pending = (await readPendingReasons(memexId, [milestoneId])).get(milestoneId) ?? [];
  const pendingIds = new Set(pending.map((p) => p.eventId));
  if (query.needsReason) return pendingHistoryPage(memexId, milestoneId, pendingIds, page, pageSize);
  return runWithMemexId(memexId, () =>
    db.transaction(async (tx) => {
      const rows = await tx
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
      const events = rows.map((row) => toHistoryEvent(row, pendingIds));
      return toHistoryPage(events, counted?.total ?? 0, page, pageSize);
    }),
  );
}

/**
 * The pending changes' own history rows, in the history's order (created_at, then id, both
 * descending: the database's microsecond order, not a millisecond Date's), sliced in memory.
 * One statement by primary key over the derived set, at most one row per Spec (std-39).
 */
async function pendingHistoryPage(
  memexId: string,
  milestoneId: string,
  pendingIds: ReadonlySet<string>,
  page: number,
  pageSize: number,
): Promise<MilestoneHistoryPage> {
  if (pendingIds.size === 0) return toHistoryPage([], 0, page, pageSize);
  const rows = await runWithMemexId(memexId, () =>
    db
      .select(historyColumns)
      .from(milestoneEvents)
      .where(and(historyWhere(memexId, milestoneId), inArray(milestoneEvents.id, [...pendingIds])))
      .orderBy(desc(milestoneEvents.createdAt), desc(milestoneEvents.id)),
  );
  const stillPending = rows.filter((row) => row.reason === null);
  const events = stillPending.slice((page - 1) * pageSize, page * pageSize).map((row) => toHistoryEvent(row, pendingIds));
  return toHistoryPage(events, stillPending.length, page, pageSize);
}

function toHistoryPage(
  events: MilestoneHistoryEvent[],
  total: number,
  page: number,
  pageSize: number,
): MilestoneHistoryPage {
  const pageCount = Math.ceil(total / pageSize);
  return { events, page, pageSize, total, pageCount, hasMore: page < pageCount };
}
