// spec-590 t-7 — milestone reads: the ranked list (S13), one milestone with its progress
// facts (S12), and its bounded history (dec-9 point 5).
//
// Read-only: nothing here writes, so nothing goes through mutate() (std-8). Every
// public read runs under the named Memex's tenant context itself (std-36), so it is
// correct under the restricted runtime role whatever context the caller holds.
//
// THE WORDS LIVE HERE (ac-19). Status text, the fact strings, the original-plan line
// and the Plan warning are computed once, on the server, and every surface — the
// Milestones page, the milestone page, MCP and REST — renders them unchanged. The
// formatters are exported for that reason, and are pure (an injected `now`, UTC only),
// so the same milestone at the same moment reads identically in every time zone.
//
// WHEN A SPEC WAS DONE. `documents.status_changed_at` is stamped by updateDocStatus,
// the only writer of a Spec's status, on every phase move; for a Spec whose status is
// `done` it is therefore the moment it (last) entered Done — analytics' cycle time
// reads it the same way. A Spec Done before the milestone's started_at (or Done at all
// while the milestone is in Plan) is "Done before this milestone started, not counted"
// (dec-2): shown, but left out of the Specs-done fact on both sides of n/N.
//
// COST (std-39, spec-538). The list is ONE statement whatever the number of
// milestones: Spec counts are grouped through document_tags (memex_id, tag_id) and
// assignees through one aggregate, never a query per milestone (cl-5). A milestone read
// is a fixed handful of statements, and its history is the latest 10 plus a count;
// the rest pages through listMilestoneHistory at a bounded page size.

import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { compareBoardOrder, type SpecPhase } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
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

// ── constants and shapes ────────────────────────────────────────────────────

/** dec-2: how a member Spec that was Done before the milestone started reads. */
export const DONE_BEFORE_START_TEXT = "Done before this milestone started, not counted";
/** dec-9 point 5: a milestone read carries this many of the newest history events. */
export const MILESTONE_HISTORY_LATEST = 10;
/** The default and the largest page of listMilestoneHistory. */
export const MILESTONE_HISTORY_PAGE_SIZE_DEFAULT = 25;
export const MILESTONE_HISTORY_PAGE_SIZE_MAX = 50;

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

export interface MilestoneListItem {
  id: string;
  handle: string;
  title: string;
  /** 1-based priority position in the ranked list. */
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
  /** In progress: days to target / Due today / Overdue; Plan: Ready to start / No Specs yet / Needs a target date. */
  statusText: string;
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

export interface MilestoneAcView {
  id: string;
  seq: number;
  /** `ac-N`, per milestone. */
  handle: string;
  statement: string;
  status: string;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  note: string | null;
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
}

export interface MilestoneDetail extends Omit<MilestoneListItem, "position" | "specCounts" | "specsDone"> {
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

// ── pure formatters (the words every surface renders, ac-19) ────────────────

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Midnight UTC of a `YYYY-MM-DD` calendar date, as epoch ms.
function calendarDateMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function utcTodayMs(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/** Whole UTC calendar days from `now`'s UTC date to the target date; negative once past (dec-6). */
export function daysToTarget(targetDate: string, now: Date): number {
  return Math.round((calendarDateMs(targetDate) - utcTodayMs(now)) / DAY_MS);
}

export function formatDaysToTarget(days: number): string {
  if (days === 0) return "Due today";
  if (days > 0) return `${plural(days, "day", "days")} to target`;
  return `Overdue by ${plural(-days, "day", "days")}`;
}

function formatCalendarDate(date: string, withYear: boolean): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} ${MONTHS[m! - 1]}${withYear ? ` ${y}` : ""}`;
}

/** "Due 30 Oct" (the year only when it is not `now`'s UTC year) or "No date". */
export function formatTargetLabel(targetDate: string | null, now: Date): string {
  if (!targetDate) return "No date";
  const sameYear = Number(targetDate.slice(0, 4)) === now.getUTCFullYear();
  return `Due ${formatCalendarDate(targetDate, !sameYear)}`;
}

interface StatusInput {
  stage: MilestoneStage;
  /** Member Specs that count toward the milestone (Done-before-start excluded). */
  countedSpecs: number;
  targetDate: string | null;
}

/** Start needs a counted Spec and a target: one line per missing condition, Spec first. */
export function milestoneStartBlockers(input: Omit<StatusInput, "stage">): string[] {
  return [
    ...(input.countedSpecs > 0 ? [] : ["Add at least one Spec"]),
    ...(input.targetDate ? [] : ["Set a target date"]),
  ];
}

/**
 * The one-line status. In progress: days to target. In Plan: the first thing Start
 * still needs, in the Start box's order (Spec first), or "Ready to start". A Plan
 * milestone missing both reads "No Specs yet": the list has room for one line, and the
 * missing Spec is the first line the Start box shows.
 */
export function milestoneStatusText(input: StatusInput, now: Date): string {
  if (input.stage !== "plan") {
    // A started milestone always has a target (milestones_target_date_once_started).
    return input.targetDate ? formatDaysToTarget(daysToTarget(input.targetDate, now)) : "No target date";
  }
  if (input.countedSpecs === 0) return "No Specs yet";
  if (!input.targetDate) return "Needs a target date";
  return "Ready to start";
}

export function formatSpecsBreakdown(parts: {
  inVerify: number;
  inBuild: number;
  notStarted: number;
  doneEarlier: number;
}): string {
  return [
    parts.inVerify > 0 ? `${parts.inVerify} in Verify` : null,
    parts.inBuild > 0 ? `${parts.inBuild} in Build` : null,
    parts.notStarted > 0 ? `${parts.notStarted} not started` : null,
    parts.doneEarlier > 0 ? `${parts.doneEarlier} done earlier, not counted` : null,
  ]
    .filter((p): p is string => p !== null)
    .join(" · ");
}

export function formatScope(joined: number, left: number): string {
  if (joined === 0 && left === 0) return "Same as the original plan";
  return `+${joined} / −${left} against the original plan`;
}

function formatInstantDate(at: Date): string {
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** dec-1: the original plan is never shown bare. Dates are UTC. */
export function formatOriginalPlan(plan: {
  recordedAt: Date;
  specCount: number;
  acCount: number;
  targetDate: string;
}): string {
  return [
    `Original plan · recorded ${formatInstantDate(plan.recordedAt)}, when the milestone started`,
    plural(plan.specCount, "Spec", "Specs"),
    plural(plan.acCount, "AC", "ACs"),
    `target ${formatCalendarDate(plan.targetDate, true)}`,
  ].join(" · ");
}

/** dec-2: the Plan warning names the count and points at Start milestone. */
export function formatPlanWarning(count: number): string {
  const subject = count === 1 ? "1 Spec is" : `${count} Specs are`;
  return `${subject} already in Build or Verify while this milestone is in Plan. Start milestone to record the plan.`;
}

/** dec-2: Done before started_at, or Done at all while the milestone has not started. */
function isDoneBeforeStart(phase: string, doneAt: Date, startedAt: Date | null): boolean {
  return phase === "done" && (startedAt === null || doneAt.getTime() < startedAt.getTime());
}

function countSpecsDone(counts: MilestonePhaseCounts, doneEarlier: number): MilestoneSpecsDone {
  return { done: counts.done - doneEarlier, total: counts.total - doneEarlier, doneEarlier };
}

// ── the ranked list ─────────────────────────────────────────────────────────

interface ListRow {
  id: string;
  handle: string;
  title: string;
  rank_key: string;
  stage: MilestoneStage;
  target_date: string | null;
  started_at: Date | string | null;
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

/**
 * The Milestones page and list({ of: 'milestones' }): every milestone in the Memex that
 * is not archived, in priority order (rank_key by bytes, then id), with stage, target,
 * owner, assignees, Spec counts by phase and the status text. ONE statement, however
 * many milestones (ac-28).
 */
export async function listMilestones(
  memexId: string,
  opts: MilestoneReadOptions = {},
): Promise<MilestoneListItem[]> {
  const now = opts.now ?? new Date();
  const rows = await runWithMemexId(memexId, async () => (await db.execute(listStatement(memexId))) as unknown as ListRow[]);
  return rows.map((r, i) => toListItem(r, i + 1, now));
}

// One statement. Each milestone's Spec counts and assignees come from a LATERAL
// aggregate keyed on that milestone's own tag and id, so the links are reached through
// document_tags (memex_id, tag_id) and the assignees through milestone_assignees' PK
// (milestone_id, …) — never a scan of either table across the Memex or across tenants.
// A lateral aggregate is a parameterised index probe inside the same statement, not a
// query per milestone (std-39 cl-5): the round-trip count is one at any size.
// rank_key is COLLATE "C"; the ORDER BY says so explicitly.
function listStatement(memexId: string) {
  return sql`
    SELECT d.id, d.handle, d.title, m.rank_key, m.stage, m.target_date::text AS target_date,
           m.started_at, t.id AS tag_id, t.scope AS tag_scope, t.value AS tag_value,
           CASE WHEN o.id IS NULL THEN NULL ELSE
             json_build_object('userId', o.id, 'name', o.name,
                               'avatarLabel', o.avatar_label, 'avatarColor', o.avatar_color)
           END AS owner,
           people.assignees,
           specs.draft, specs.specify, specs.build, specs.verify, specs.done, specs.total,
           specs.done_earlier
      FROM milestones m
      JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
      JOIN tags t ON t.id = m.tag_id
      LEFT JOIN users o ON o.id = m.owner_user_id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE s.status = 'draft')::int AS draft,
               count(*) FILTER (WHERE s.status = 'specify')::int AS specify,
               count(*) FILTER (WHERE s.status = 'build')::int AS build,
               count(*) FILTER (WHERE s.status = 'verify')::int AS verify,
               count(*) FILTER (WHERE s.status = 'done')::int AS done,
               count(*) FILTER (
                 WHERE s.status = 'done' AND (m.started_at IS NULL OR s.status_changed_at < m.started_at)
               )::int AS done_earlier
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
     WHERE m.memex_id = ${memexId}::uuid AND d.archived_at IS NULL
     ORDER BY m.rank_key COLLATE "C", m.document_id`;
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
  return {
    id: r.id,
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
      { stage: r.stage, countedSpecs: specsDone.total, targetDate: r.target_date },
      now,
    ),
  };
}

// ── one milestone ───────────────────────────────────────────────────────────

/**
 * One milestone (the page, `get ms-N`): the need's sections and references, the
 * milestone ACs, the member Specs in board order, the original plan, the progress
 * facts, the Plan warning, what Start still needs, and the latest 10 history events
 * with the count of the rest. Null when the id is not a milestone of this Memex.
 * Archived milestones are returned (with archivedAt); the caller decides how to show
 * them. The Milestones switch is the caller's check (t-12 / t-13), not this module's.
 */
export async function getMilestone(
  memexId: string,
  milestoneId: string,
  opts: MilestoneReadOptions = {},
): Promise<MilestoneDetail | null> {
  const now = opts.now ?? new Date();
  return runWithMemexId(memexId, async () => {
    const head = await readHead(memexId, milestoneId);
    if (!head) return null;
    const [sections, acs, specRows, assignees, history] = await Promise.all([
      readSections(memexId, milestoneId),
      readAcs(memexId, milestoneId),
      readMemberSpecs(memexId, head.tag.id),
      readAssignees(memexId, milestoneId),
      readLatestHistory(memexId, milestoneId),
    ]);
    const specs = inBoardOrder(specRows.map((s) => toSpecView(s, head.startedAt)));
    const facts = computeFacts(head, specs, acs, now);
    const counted = facts.specsDone.total;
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
      assignees,
      tag: head.tag,
      statusText: milestoneStatusText({ stage: head.stage, countedSpecs: counted, targetDate: head.targetDate }, now),
      sections,
      references: head.references,
      acs,
      specs,
      originalPlan: toOriginalPlanView(head),
      facts,
      planWarning: planWarning(head.stage, specs),
      startBlockers:
        head.stage === "plan" ? milestoneStartBlockers({ countedSpecs: counted, targetDate: head.targetDate }) : [],
      history,
    };
  });
}

// The milestone row with its document, bound tag and owner. Drizzle returns the nested
// owner as null when the left join finds no user.
async function readHead(memexId: string, milestoneId: string) {
  const [row] = await db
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
      tag: { id: tags.id, scope: tags.scope, value: tags.value },
      owner: { userId: users.id, name: users.name, avatarLabel: users.avatarLabel, avatarColor: users.avatarColor },
    })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .innerJoin(tags, eq(tags.id, milestones.tagId))
    .leftJoin(users, eq(users.id, milestones.ownerUserId))
    .where(and(eq(milestones.memexId, memexId), eq(milestones.documentId, milestoneId)))
    .limit(1);
  return row ?? null;
}

type Head = NonNullable<Awaited<ReturnType<typeof readHead>>>;

async function readSections(memexId: string, milestoneId: string): Promise<MilestoneSection[]> {
  return db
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

async function readAcs(memexId: string, milestoneId: string): Promise<MilestoneAcView[]> {
  const rows = await db
    .select({
      id: milestoneAcs.id,
      seq: milestoneAcs.seq,
      statement: milestoneAcs.statement,
      status: milestoneAcs.status,
      acceptedBy: milestoneAcs.acceptedBy,
      acceptedAt: milestoneAcs.acceptedAt,
      note: milestoneAcs.note,
    })
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.memexId, memexId), eq(milestoneAcs.milestoneId, milestoneId)))
    .orderBy(asc(milestoneAcs.seq));
  return rows.map((r) => ({ ...r, handle: `ac-${r.seq}` }));
}

interface MemberSpecRow {
  id: string;
  handle: string;
  title: string;
  status: string;
  boardKey: string | null;
  statusChangedAt: Date;
}

// The milestone's Specs: the documents carrying its bound tag (archived Specs and other
// doc types excluded), through document_tags (memex_id, tag_id).
async function readMemberSpecs(memexId: string, tagId: string): Promise<MemberSpecRow[]> {
  return db
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      boardKey: documents.boardKey,
      statusChangedAt: documents.statusChangedAt,
    })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, tagId),
        eq(documents.docType, "spec"),
        sql`${documents.archivedAt} IS NULL`,
      ),
    );
}

async function readAssignees(memexId: string, milestoneId: string): Promise<MilestonePerson[]> {
  return db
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

const historyColumns = {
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
};

const historyWhere = (memexId: string, milestoneId: string) =>
  and(eq(milestoneEvents.memexId, memexId), eq(milestoneEvents.milestoneId, milestoneId));

// The latest 10, with the full count from the same statement (the window runs before
// LIMIT), through milestone_events (milestone_id, created_at).
async function readLatestHistory(memexId: string, milestoneId: string): Promise<MilestoneDetail["history"]> {
  const rows = await db
    .select({ ...historyColumns, total: sql<number>`count(*) OVER ()::int` })
    .from(milestoneEvents)
    .where(historyWhere(memexId, milestoneId))
    .orderBy(desc(milestoneEvents.createdAt), desc(milestoneEvents.id))
    .limit(MILESTONE_HISTORY_LATEST);
  const total = rows[0]?.total ?? 0;
  const events = rows.map(({ total: _total, ...event }) => event);
  return { events, total, remaining: Math.max(0, total - events.length) };
}

function toSpecView(row: MemberSpecRow, startedAt: Date | null): MilestoneSpecView {
  const doneBeforeStart = isDoneBeforeStart(row.status, row.statusChangedAt, startedAt);
  return {
    id: row.id,
    handle: row.handle,
    title: row.title,
    phase: row.status as SpecPhase,
    // documents_spec_has_board_key makes every Spec's key non-null.
    boardKey: row.boardKey ?? "",
    doneBeforeStart,
    note: doneBeforeStart ? DONE_BEFORE_START_TEXT : null,
  };
}

function computeFacts(
  head: Head,
  specs: MilestoneSpecView[],
  acs: MilestoneAcView[],
  now: Date,
): MilestoneProgressFacts {
  return {
    specsDone: specsDoneFact(specs),
    acsAccepted: acsAcceptedFact(acs),
    scope: scopeFact(head.originalPlan, specs),
    target: {
      targetDate: head.targetDate,
      daysToTarget: head.targetDate ? daysToTarget(head.targetDate, now) : null,
      daysText: head.targetDate ? formatDaysToTarget(daysToTarget(head.targetDate, now)) : null,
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

// Scope: the counted member Specs now, against the Specs the original plan recorded.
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
  if (!Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive whole number`);
  }
}

/**
 * A milestone's history, newest first, one page at a time (get view 'history'). Pages
 * are 1-based; the page size defaults to 25 and is capped at 50. A page past the end is
 * empty. A milestone of another Memex has no history here.
 */
export async function listMilestoneHistory(
  memexId: string,
  milestoneId: string,
  paging: { page?: number; pageSize?: number } = {},
): Promise<MilestoneHistoryPage> {
  const page = paging.page ?? 1;
  const requested = paging.pageSize ?? MILESTONE_HISTORY_PAGE_SIZE_DEFAULT;
  assertPositiveInteger("page", page);
  assertPositiveInteger("pageSize", requested);
  const pageSize = Math.min(requested, MILESTONE_HISTORY_PAGE_SIZE_MAX);
  return runWithMemexId(memexId, async () => {
    const [events, [counted]] = await Promise.all([
      db
        .select(historyColumns)
        .from(milestoneEvents)
        .where(historyWhere(memexId, milestoneId))
        .orderBy(desc(milestoneEvents.createdAt), desc(milestoneEvents.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(milestoneEvents)
        .where(historyWhere(memexId, milestoneId)),
    ]);
    const total = counted?.total ?? 0;
    const pageCount = Math.ceil(total / pageSize);
    return { events, page, pageSize, total, pageCount, hasMore: page < pageCount };
  });
}
