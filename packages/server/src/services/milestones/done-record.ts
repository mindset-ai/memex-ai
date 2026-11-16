// spec-591 t-2 — the Done record (dec-10) and a milestone's time (dec-9).
//
// THE RECORD is a snapshot, built once in the Mark done transaction from the milestone's
// history (milestone_events) and its current rows, and written to milestones.done_record
// with done_at. It is never rewritten: a later Spec reopen, restore or leave changes
// nothing in it (the "Since Done" read flags those). Reopen clears it; the copy in the
// `stage_changed → done` history row is how an earlier completion stays readable.
//
// THE COLUMN is typed `object` at the db-schema boundary (schema.ts cannot import
// @memex/shared). `doneRecordColumn` is the ONE typed accessor: every read and write of
// done_record in this module goes through it, as a DoneRecord.
//
// TIME (dec-9) is worked out per read from the milestone's few stage_changed rows: elapsed
// is Start → until (the current Done, or now for a live read); active is elapsed less every
// interval spent Done before a reopen; the reopen count is the done → sign_off moves.
// spec-592 dec-3 (i): paused time is dead time too. Active is elapsed less the UNION of the
// Done intervals and the pause intervals (the milestone's `paused` / `unpaused` rows; an
// open pause runs to `until`), so a stretch both Done and paused counts once, and the
// paused days are reported beside it. Nothing is stored but the frozen record's copy.
//
// Cost (std-39): a handful of small queries, each keyed by the milestone or its member
// Specs (indexed), run once per Mark done. None is per row of anything.

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DoneRecord, DoneRecordSpec } from "@memex/shared";
import {
  documentTags,
  documents,
  issues,
  milestoneAcEvidence,
  milestoneAcSpecs,
  milestoneAcs,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  users,
  type MilestoneOriginalPlan,
} from "../../db/schema.js";
import { actorName } from "../actor.js";
import { specDoneBeforeStartSql } from "./done-before-start.js";
import type { LockedMilestone, Tx } from "./write-context.js";

const DAY_MS = 86_400_000;

// ── the typed accessor ──────────────────────────────────────────────────────

/** The one way this module reads or writes milestones.done_record (typed `object` in schema.ts). */
export const doneRecordColumn = {
  read(value: object | null | undefined): DoneRecord | null {
    return (value ?? null) as DoneRecord | null;
  },
  write(record: DoneRecord): object {
    return record;
  },
} as const;

// ── time ────────────────────────────────────────────────────────────────────

/** One stage move as its stage_changed row records it. */
export interface StageMove {
  readonly from: string;
  readonly to: string;
  readonly at: Date;
  /** The move's reason (always set on a backward move, dec-9); absent on a synthetic move. */
  readonly reason?: string | null;
  /** Who made it (the std-32 display snapshot). */
  readonly by?: string | null;
}

/**
 * spec-592 dec-3: one stretch a milestone spent paused, from the `paused` row that opened
 * it to the `unpaused` row that ended it; `end` is null while the pause is open.
 */
export interface PauseInterval {
  readonly start: Date;
  readonly end: Date | null;
}

/** A stretch of time in epoch ms, `end >= start`. */
type Span = readonly [start: number, end: number];

/**
 * dec-9: elapsed (Start → `until`), active and the reopen count, in whole days. `until` is
 * the current Done for the record, or now for a live read; a milestone that is Done now
 * stops at its current Done ("Elapsed is Start → the current Done"), whatever `until` says.
 * Moves and pauses may arrive in any order. `pauses` is required, so no caller can leave
 * paused time out by omission (pass `[]` only where there truly are none).
 *
 * spec-592 dec-3 (i): active is elapsed less the UNION of every interval spent Done before
 * a reopen and every pause (an open pause runs to `until`; time paused before Start is
 * outside elapsed), so an overlap is subtracted once. `pausedDays` is the whole days
 * paused within elapsed, present only when there is at least one: with no pauses the
 * result is spec-591's, key for key (byte-identical in a frozen record).
 */
export function computeMilestoneTime(
  startedAt: Date,
  moves: readonly StageMove[],
  asOf: Date,
  pauses: readonly PauseInterval[],
): DoneRecord["time"] {
  const ordered = [...moves].sort((a, b) => a.at.getTime() - b.at.getTime());
  const last = ordered[ordered.length - 1];
  const until = (last?.to === "done" && last.at.getTime() < asOf.getTime() ? last.at : asOf).getTime();
  const { done, reopenCount } = doneSpans(ordered, until);
  const paused = pauseSpans(pauses, startedAt.getTime(), until);
  const elapsedMs = Math.max(0, until - startedAt.getTime());
  const activeMs = Math.max(0, elapsedMs - unionMs([...done, ...paused]));
  const time = { elapsedDays: Math.floor(elapsedMs / DAY_MS), activeDays: Math.floor(activeMs / DAY_MS), reopenCount };
  const pausedDays = Math.floor(unionMs(paused) / DAY_MS);
  return pausedDays > 0 ? { ...time, pausedDays } : time;
}

/** dec-9: each stretch spent Done before a reopen (or to `until`), and the reopens. Moves in time order. */
function doneSpans(ordered: readonly StageMove[], until: number): { done: Span[]; reopenCount: number } {
  const done: Span[] = [];
  let doneSince: number | null = null;
  let reopenCount = 0;
  for (const m of ordered) {
    const t = Math.min(m.at.getTime(), until);
    if (m.to === "done") doneSince = t;
    if (m.from === "done") {
      if (doneSince !== null) done.push([doneSince, t]);
      doneSince = null;
      if (m.to === "sign_off") reopenCount += 1;
    }
  }
  if (doneSince !== null) done.push([doneSince, until]);
  return { done, reopenCount };
}

/** Each pause clipped to Start → `until` (an open one runs to `until`); empty stretches dropped. */
function pauseSpans(pauses: readonly PauseInterval[], startedAt: number, until: number): Span[] {
  return pauses.flatMap((p): Span[] => {
    const start = Math.max(p.start.getTime(), startedAt);
    const end = Math.min(p.end?.getTime() ?? until, until);
    return end > start ? [[start, end]] : [];
  });
}

/** The length of the union of the spans: overlaps counted once. */
function unionMs(spans: readonly Span[]): number {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let reach = -Infinity;
  for (const [start, end] of sorted) {
    const from = Math.max(start, reach);
    if (end > from) total += end - from;
    reach = Math.max(reach, end);
  }
  return total;
}

type Reader = Pick<Tx, "select">;

/** spec-592 dec-3: a `paused` / `unpaused` row as pauseIntervalsOf folds it. */
export interface PauseRow {
  readonly kind: string;
  readonly at: Date;
}

/**
 * spec-592 dec-3: a milestone's pauses, oldest first, folded from its `paused` / `unpaused`
 * rows in time order. A pause opens at the first `paused` row while none is open (its
 * created_at is documents.paused_at, which a re-pause keeps) and ends at the next
 * `unpaused` row. A `paused` row inside an open pause (a re-pause, or dec-6's "Pause them")
 * opens nothing new; an `unpaused` row with no open pause ends nothing; any other kind is
 * skipped. The last pause has `end: null` while the milestone is still paused. Pure: the
 * time reader here and the burn-up (t-6) fold the rows their own query read.
 */
export function pauseIntervalsOf(rows: readonly PauseRow[]): PauseInterval[] {
  const intervals: PauseInterval[] = [];
  let open: Date | null = null;
  for (const r of rows) {
    if (r.kind === "paused" && open === null) open = r.at;
    else if (r.kind === "unpaused" && open !== null) {
      intervals.push({ start: open, end: r.at });
      open = null;
    }
  }
  return open !== null ? [...intervals, { start: open, end: null }] : intervals;
}

/** What a milestone's time is worked out from: its stage moves and (spec-592 dec-3) its pauses. */
export interface MilestoneTimeRows {
  readonly moves: StageMove[];
  readonly pauses: PauseInterval[];
}

const TIME_KINDS = ["stage_changed", "paused", "unpaused"] as const;

/**
 * The milestone's stage moves, oldest first, with each move's reason and who made it, and
 * its pauses (pauseIntervalsOf), from ONE query over its stage_changed, paused and unpaused
 * rows (a handful; indexed by milestone), split in memory [per std-39]. The reads (t-6) name
 * a reopen's reason from the moves.
 */
export async function readStageMovesAndPauses(reader: Reader, milestoneId: string): Promise<MilestoneTimeRows> {
  const rows = await reader
    .select({
      kind: milestoneEvents.kind,
      from: milestoneEvents.fromValue,
      to: milestoneEvents.toValue,
      at: milestoneEvents.createdAt,
      reason: milestoneEvents.reason,
      by: milestoneEvents.actorName,
    })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, milestoneId), inArray(milestoneEvents.kind, [...TIME_KINDS])))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  return {
    moves: rows
      .filter((r) => r.kind === "stage_changed")
      .map((r) => ({ from: stageOf(r.from), to: stageOf(r.to), at: r.at, reason: r.reason, by: r.by })),
    pauses: pauseIntervalsOf(rows),
  };
}

function stageOf(value: unknown): string {
  const stage = (value as { stage?: unknown } | null)?.stage;
  return typeof stage === "string" ? stage : "";
}

// ── the record ──────────────────────────────────────────────────────────────

interface MemberRow {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly status: string;
  readonly archivedAt: Date | null;
  readonly archiveReason: string | null;
  readonly archivedByName: string | null;
  /** Archived before Start: never in the original plan, so not a change to it. */
  readonly archivedBeforeStart: boolean;
  /** spec-590 dec-2: Done before Start, so shown and never counted (the shared predicate). */
  readonly doneBeforeStart: boolean;
}

/** The milestone's started_at, read in SQL so comparisons keep its full precision. */
const startedAtOf = (milestoneId: string) =>
  sql`(SELECT ms.started_at FROM milestones ms WHERE ms.document_id = ${milestoneId}::uuid)`;

/** Every Spec carrying the milestone's tag now, archived ones included, by handle. */
async function readMembers(tx: Tx, memexId: string, m: Pick<LockedMilestone, "id" | "tagId">): Promise<MemberRow[]> {
  return tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      archivedAt: documents.archivedAt,
      archiveReason: documents.archiveReason,
      archivedByName: documents.archivedByName,
      archivedBeforeStart: sql<boolean>`coalesce(${documents.archivedAt} < ${startedAtOf(m.id)}, false)`,
      doneBeforeStart: specDoneBeforeStartSql(documents, startedAtOf(m.id)),
    })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(and(eq(documentTags.memexId, memexId), eq(documentTags.tagId, m.tagId), eq(documents.docType, "spec")))
    .orderBy(asc(documents.handle));
}

const specOf = (r: { id: string; handle: string; title: string }): DoneRecordSpec => ({
  id: r.id,
  handle: r.handle,
  title: r.title,
});

interface ArchiveEvent {
  readonly via: unknown;
  readonly reason: string | null;
  readonly by: string | null;
}

/**
 * Each archived member's latest `spec_archived` row here since Start (t-5's hook; its
 * to_value carries `via: 'wont_do' | 'archive'`). Won't do at sign-off is the archive whose
 * latest row says `via: 'wont_do'`; every other one was archived elsewhere. Only changes
 * after Start count, because the original plan is taken at Start: a member with no
 * spec_archived row since Start (every archive by any route writes one) is left out.
 */
async function latestArchiveEvents(
  tx: Tx,
  milestoneId: string,
  specIds: readonly string[],
): Promise<Map<string, ArchiveEvent>> {
  if (specIds.length === 0) return new Map();
  const rows = await tx
    .select({
      specId: milestoneEvents.specId,
      to: milestoneEvents.toValue,
      reason: milestoneEvents.reason,
      by: milestoneEvents.actorName,
    })
    .from(milestoneEvents)
    .where(
      and(
        eq(milestoneEvents.milestoneId, milestoneId),
        eq(milestoneEvents.kind, "spec_archived"),
        inArray(milestoneEvents.specId, [...specIds]),
        sql`${milestoneEvents.createdAt} >= ${startedAtOf(milestoneId)}`,
      ),
    )
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  const out = new Map<string, ArchiveEvent>();
  for (const r of rows) {
    if (r.specId) out.set(r.specId, { via: (r.to as { via?: unknown } | null)?.via, reason: r.reason, by: r.by });
  }
  return out;
}

function splitArchived(
  archived: readonly MemberRow[],
  events: ReadonlyMap<string, ArchiveEvent>,
): Pick<DoneRecord, "wontDo" | "archivedElsewhere"> {
  const wontDo: DoneRecord["wontDo"] = [];
  const archivedElsewhere: DoneRecord["archivedElsewhere"] = [];
  for (const s of archived) {
    const ev = events.get(s.id);
    const reason = ev?.reason ?? s.archiveReason;
    const by = ev?.by ?? s.archivedByName;
    if (ev?.via === "wont_do") wontDo.push({ ...specOf(s), reason: reason ?? "", by });
    else archivedElsewhere.push({ ...specOf(s), reason, by });
  }
  return { wontDo, archivedElsewhere };
}

/**
 * Specs that LEFT the milestone's scope since Start, no longer carrying the tag, whose
 * latest scope row here is a spec_left:
 * - MOVED to another milestone when that spec_left was made by the same tag write as a
 *   spec_joined on another milestone. A move ("Move here", or re-tagging within the
 *   milestone group) is one transaction in the tag service that writes both rows
 *   (recordScopeChange), and both take created_at = now(), the transaction's start time;
 *   so the pair is matched on Spec and created_at, in SQL, at full precision.
 * - REMOVED (dec-15) when it was a plain tag removal, a spec_left alone. Archived or not:
 *   the removal is what took it out of this milestone, so a Spec removed and then
 *   archived (or archived, then removed) is listed here, never dropped. An archived Spec
 *   that keeps the tag is a member, so it is in won't do or archived elsewhere instead.
 *   A Spec moved to another Memex is removed too (spec-591 dec-16): the move takes its tag
 *   off through the tag service, with the reason "moved to another Memex". Its documents
 *   row is now the other Memex's, so it is not joined here (nor visible, under RLS): it is
 *   named by the handle the spec_left row recorded and the title (and judged Done before
 *   Start by the status) its from_value kept; a row written before that falls back to the
 *   handle for the title.
 * Both are Specs in scope since Start (in the original plan, or added after Start).
 * The reason, and who removed it, are on the spec_left row. Only scope rows since Start
 * count: a Spec that left during Plan was never in the original plan, so it did not leave
 * it. A Spec that left and was added back is a member again, so it is in neither.
 */
// readLeft's aliases, for the shared done-before-start predicate: a Spec Done before Start
// was never counted, so leaving is not a move out of the plan (spec-590 dec-2).
// A Spec moved to another Memex has no documents row here: its spec_left row's from_value
// holds its status as it left (spec-591 dec-16), so Done before Start still excludes it.
const LEFT_SPEC = {
  status: sql.raw("COALESCE(d.status, e.from_value->>'status')"),
  statusChangedAt: sql.raw("COALESCE(d.status_changed_at, (e.from_value->>'statusChangedAt')::timestamptz)"),
};

// A Spec moved FROM the plan only if it was in scope after Start: in the original plan, or
// joined here after Start. A Spec that was Done before Start (so never in the plan) and is
// reopened elsewhere after leaving no longer meets the Done-before-Start predicate on its
// current status; this keeps it out of "moved" all the same (spec-590 dec-2).
const inScopeSinceStart = (milestoneId: string) => sql`(
         e.spec_id::text IN (
           SELECT p->>'id' FROM milestones pm, jsonb_array_elements(pm.original_plan->'specs') p
            WHERE pm.document_id = ${milestoneId}::uuid)
         OR EXISTS (
           SELECT 1 FROM milestone_events jn
            WHERE jn.memex_id = e.memex_id AND jn.milestone_id = e.milestone_id
              AND jn.kind = 'spec_joined' AND jn.spec_id = e.spec_id
              AND jn.created_at >= ${startedAtOf(milestoneId)}))`;

async function readLeft(
  tx: Tx,
  memexId: string,
  milestoneId: string,
  memberIds: readonly string[],
): Promise<Pick<DoneRecord, "moved" | "removed">> {
  const notMember =
    memberIds.length === 0
      ? sql`TRUE`
      : sql`e.spec_id NOT IN (${sql.join(memberIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
  const rows = (await tx.execute(sql`
    SELECT DISTINCT ON (e.spec_id)
           e.spec_id AS "specId", e.kind, e.reason, e.actor_name AS "by",
           COALESCE(d.handle, e.spec_handle) AS handle,
           COALESCE(d.title, e.from_value->>'title', e.spec_handle) AS title,
           j.milestone_handle AS "toMilestone"
      FROM milestone_events e
      LEFT JOIN documents d ON d.id = e.spec_id AND d.memex_id = e.memex_id
      LEFT JOIN LATERAL (
            SELECT o.milestone_handle
              FROM milestone_events o
             WHERE o.memex_id = e.memex_id
               AND o.kind = 'spec_joined'
               AND o.spec_id = e.spec_id
               AND o.created_at = e.created_at
               AND o.milestone_id IS DISTINCT FROM e.milestone_id
             ORDER BY o.id DESC
             LIMIT 1
           ) j ON TRUE
     WHERE e.memex_id = ${memexId}::uuid
       AND e.milestone_id = ${milestoneId}::uuid
       AND e.kind IN ('spec_joined', 'spec_left')
       AND e.spec_id IS NOT NULL
       AND e.created_at >= ${startedAtOf(milestoneId)}
       AND ${notMember}
       AND NOT COALESCE(${specDoneBeforeStartSql(LEFT_SPEC, startedAtOf(milestoneId))}, FALSE)
       AND ${inScopeSinceStart(milestoneId)}
     ORDER BY e.spec_id, e.created_at DESC, e.id DESC`)) as unknown as Array<{
    specId: string;
    kind: string;
    reason: string | null;
    by: string | null;
    handle: string;
    title: string;
    toMilestone: string | null;
  }>;
  const left = rows
    .filter((r) => r.kind === "spec_left")
    .sort((a, b) => a.handle.localeCompare(b.handle, "en", { numeric: true }));
  const spec = (r: (typeof left)[number]) => specOf({ id: r.specId, handle: r.handle, title: r.title });
  return {
    moved: left
      .filter((r) => r.toMilestone !== null)
      .map((r) => ({ ...spec(r), toMilestone: r.toMilestone as string, reason: r.reason })),
    removed: left
      .filter((r) => r.toMilestone === null)
      .map((r) => ({ ...spec(r), reason: r.reason, by: r.by })),
  };
}

/** An issue on a member Spec, as the sign-off read lists it. */
export interface IssueOnSpec {
  readonly id: string;
  readonly issue: string;
  readonly onSpec: string;
  readonly title: string;
  readonly type: string;
  readonly status: string;
}

/**
 * The issues on the given Specs (retired ones excluded), in Spec then issue order: every
 * open one, plus exactly the `settled` ones named (`issue-N` on a Spec handle), whatever
 * their status now. ONE query; the settled pairs bound it, so no closed issue the
 * milestone never settled is read (std-39).
 */
export async function readIssuesOnSpecs(
  reader: Reader,
  memexId: string,
  specs: ReadonlyArray<{ id: string; handle: string }>,
  settled: ReadonlyArray<{ issue: string; onSpec: string }> = [],
): Promise<IssueOnSpec[]> {
  if (specs.length === 0) return [];
  const handleOf = new Map(specs.map((s) => [s.id, s.handle]));
  const idOf = new Map(specs.map((s) => [s.handle, s.id]));
  const pairs = settled.flatMap((p) => {
    const docId = idOf.get(p.onSpec);
    const seq = Number(p.issue.replace(/^issue-/, ""));
    return docId && Number.isSafeInteger(seq) ? [sql`(${docId}::uuid, ${seq}::int)`] : [];
  });
  const named = pairs.length > 0 ? sql`(${issues.docId}, ${issues.seq}) IN (${sql.join(pairs, sql`, `)})` : sql`FALSE`;
  const rows = await reader
    .select({
      id: issues.id,
      seq: issues.seq,
      docId: issues.docId,
      title: issues.title,
      type: issues.type,
      status: issues.status,
    })
    .from(issues)
    .where(
      and(
        eq(issues.memexId, memexId),
        inArray(issues.docId, [...handleOf.keys()]),
        sql`(${issues.status} = 'open' OR ${named})`,
        isNull(issues.retiredAtVersion),
      ),
    )
    .orderBy(asc(issues.docId), asc(issues.seq));
  return rows
    .map((r) => ({
      id: r.id,
      issue: `issue-${r.seq}`,
      onSpec: handleOf.get(r.docId) as string,
      title: r.title,
      type: r.type,
      status: r.status,
    }))
    .sort(
      (a, b) =>
        a.onSpec.localeCompare(b.onSpec, "en", { numeric: true }) || a.issue.localeCompare(b.issue, "en", { numeric: true }),
    );
}

/** Open issues on the given Specs, as `issue-N on spec-M` (retired ones excluded). */
export async function readOpenIssues(
  reader: Reader,
  memexId: string,
  specs: ReadonlyArray<{ id: string; handle: string }>,
): Promise<Array<{ issue: string; onSpec: string; title: string }>> {
  const rows = await readIssuesOnSpecs(reader, memexId, specs);
  return rows.map(({ issue, onSpec, title }) => ({ issue, onSpec, title }));
}

/** A settled issue as its history row records it, a new Spec's destination milestone included. */
export type SettledIssue = DoneRecord["issues"]["settled"][number];

/** t-4's issue_settled rows here, the latest per issue (`onSpec/issue`), oldest first. */
export async function readSettledRows(reader: Reader, milestoneId: string): Promise<SettledIssue[]> {
  const rows = await reader
    .select({ spec: milestoneEvents.specHandle, to: milestoneEvents.toValue, reason: milestoneEvents.reason })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, milestoneId), eq(milestoneEvents.kind, "issue_settled")))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  const latest = new Map<string, SettledIssue>();
  for (const r of rows) {
    const to = (r.to ?? {}) as { issue?: unknown; action?: unknown; task?: unknown; spec?: unknown; milestone?: unknown };
    if (typeof to.issue !== "string" || !isSettleAction(to.action)) continue;
    const onSpec = r.spec ?? "";
    latest.set(`${onSpec}/${to.issue}`, {
      issue: to.issue,
      onSpec,
      action: to.action,
      reason: r.reason,
      task: typeof to.task === "string" ? to.task : null,
      spec: typeof to.spec === "string" ? to.spec : null,
      milestone: to.action === "spec" && typeof to.milestone === "string" ? to.milestone : null,
    });
  }
  return [...latest.values()];
}

/** The settled rows whose issue is not open again (an issue open again reads as open). */
export function stillSettled<T extends { issue: string; onSpec: string }>(
  settled: readonly T[],
  open: ReadonlyArray<{ issue: string; onSpec: string }>,
): T[] {
  const stillOpen = new Set(open.map((o) => `${o.onSpec}/${o.issue}`));
  return settled.filter((s) => !stillOpen.has(`${s.onSpec}/${s.issue}`));
}

/** The record's settled issues: the latest row per issue, not open again, in the record's shape. */
async function readSettledIssues(
  tx: Tx,
  milestoneId: string,
  open: ReadonlyArray<{ issue: string; onSpec: string }>,
): Promise<SettledIssue[]> {
  return stillSettled(await readSettledRows(tx, milestoneId), open);
}

function isSettleAction(v: unknown): v is SettledIssue["action"] {
  return v === "wont_fix" || v === "task" || v === "spec";
}

/**
 * Each active milestone AC with its acceptance, covering Specs and live evidence count, and
 * (spec-608 dec-2) each removed one apart, with its words, who removed it, when and why. One
 * statement reads both; the evidence reads are for the active ones only.
 */
async function readAcs(tx: Tx, memexId: string, milestoneId: string): Promise<Pick<DoneRecord, "acs" | "removedAcs">> {
  const rows = await tx
    .select()
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.milestoneId, milestoneId), eq(milestoneAcs.memexId, memexId)))
    .orderBy(asc(milestoneAcs.seq));
  const removedAcs = rows
    .filter((a) => a.status === "removed")
    .map((a) => ({
      seq: a.seq,
      statement: a.statement,
      // milestone_acs_removal_matches_status: a removed row always carries removed_at.
      removedAt: (a.removedAt as Date).toISOString(),
      removedBy: a.removedByName,
      reason: a.removalReason,
    }));
  const acs = rows.filter((a) => a.status !== "removed");
  if (acs.length === 0) return { acs: [], removedAcs };
  const ids = acs.map((a) => a.id);
  const covers = await tx
    .select({ acId: milestoneAcSpecs.milestoneAcId, handle: documents.handle })
    .from(milestoneAcSpecs)
    .innerJoin(documents, and(eq(documents.id, milestoneAcSpecs.specId), eq(documents.memexId, milestoneAcSpecs.memexId)))
    .where(inArray(milestoneAcSpecs.milestoneAcId, ids));
  const notes = await tx
    .select({ acId: milestoneAcEvidence.milestoneAcId, n: sql<number>`count(*)::int` })
    .from(milestoneAcEvidence)
    .where(and(inArray(milestoneAcEvidence.milestoneAcId, ids), isNull(milestoneAcEvidence.removedAt)))
    .groupBy(milestoneAcEvidence.milestoneAcId);
  const notesOf = new Map(notes.map((n) => [n.acId, n.n]));
  const active = acs.map((a) => ({
    seq: a.seq,
    statement: a.statement,
    acceptedBy: a.acceptedBy,
    // Mark done refuses an unaccepted AC, so accepted_at is set for every AC here.
    acceptedAt: (a.acceptedAt as Date).toISOString(),
    note: a.note,
    exception: a.exception,
    coveringSpecs: covers
      .filter((c) => c.acId === a.id)
      .map((c) => c.handle)
      .sort((x, y) => x.localeCompare(y, "en", { numeric: true })),
    evidenceNotes: notesOf.get(a.id) ?? 0,
  }));
  return { acs: active, removedAcs };
}

/** The owner's and assignees' display names (std-32 snapshots), and the original plan. */
async function readPeopleAndPlan(tx: Tx, milestoneId: string) {
  const [row] = await tx
    .select({ plan: milestones.originalPlan, name: users.name, email: users.email })
    .from(milestones)
    .leftJoin(users, eq(users.id, milestones.ownerUserId))
    .where(eq(milestones.documentId, milestoneId));
  const assignees = await tx
    .select({ name: users.name, email: users.email })
    .from(milestoneAssignees)
    .innerJoin(users, eq(users.id, milestoneAssignees.userId))
    .where(eq(milestoneAssignees.milestoneId, milestoneId))
    .orderBy(asc(milestoneAssignees.addedAt), asc(milestoneAssignees.userId));
  return {
    originalPlan: row.plan as MilestoneOriginalPlan,
    owner: row.email !== null ? actorName({ name: row.name, email: row.email }) : null,
    assignees: assignees.map((a) => actorName(a)),
  };
}

/** What has left the milestone's scope since Start, and the live members it still has. */
export interface Descoped
  extends Pick<DoneRecord, "wontDo" | "archivedElsewhere" | "moved" | "removed" | "doneBeforeStart"> {
  /** Every Spec carrying the tag and not archived, by handle. */
  readonly live: ReadonlyArray<{ id: string; handle: string; title: string; status: string; doneBeforeStart: boolean }>;
}

/**
 * The Done record's scope buckets, read once for the record AND for sign-off's Out of
 * scope list (t-6), so the two can never disagree: won't do and archived elsewhere (each
 * member archived since Start, told apart by its latest spec_archived row), moved (a
 * spec_left paired with a spec_joined elsewhere) and removed (a plain spec_left, dec-15;
 * the same rows as moved). Up to three queries, none per Spec.
 */
export async function readDescoped(
  tx: Tx,
  memexId: string,
  m: Pick<LockedMilestone, "id" | "tagId">,
): Promise<Descoped> {
  const members = await readMembers(tx, memexId, m);
  const live = members.filter((s) => s.archivedAt === null);
  // A Spec Done before Start was never counted (spec-590 dec-2): archiving it is not a
  // change to the plan, so it is in no archived bucket.
  const archivedSinceStart = members.filter((s) => s.archivedAt !== null && !s.archivedBeforeStart && !s.doneBeforeStart);
  const archiveEvents = await latestArchiveEvents(tx, m.id, archivedSinceStart.map((s) => s.id));
  const archived = archivedSinceStart.filter((s) => archiveEvents.has(s.id));
  return {
    live,
    doneBeforeStart: live.filter((s) => s.doneBeforeStart).map(specOf),
    ...splitArchived(archived, archiveEvents),
    ...(await readLeft(tx, memexId, m.id, members.map((s) => s.id))),
  };
}

/**
 * Build the Done record for `m` at `doneAt`, inside the Mark done transaction (after its
 * locks and its readiness check). Read-only; the caller writes it with done_at and the
 * stage, and copies it into the stage_changed row.
 */
export async function buildDoneRecord(
  tx: Tx,
  memexId: string,
  m: LockedMilestone,
  doneAt: { readonly at: Date; readonly iso: string },
): Promise<DoneRecord> {
  const startedAt = m.startedAt as Date;
  const { live, wontDo, archivedElsewhere, moved, removed, doneBeforeStart } = await readDescoped(tx, memexId, m);
  const open = await readOpenIssues(tx, memexId, live);
  const { originalPlan, owner, assignees } = await readPeopleAndPlan(tx, m.id);
  // spec-592 dec-3: a pause still open at Mark done runs to this Done.
  const { moves, pauses } = await readStageMovesAndPauses(tx, m.id);
  return {
    doneAt: doneAt.iso,
    originalPlan,
    // Counted live members only: a Spec Done before Start is shown in its own bucket.
    delivered: live.filter((s) => !s.doneBeforeStart).map(specOf),
    doneBeforeStart,
    wontDo,
    moved,
    removed,
    archivedElsewhere,
    issues: {
      settled: await readSettledIssues(tx, m.id, open),
      open: open.map(({ issue, onSpec }) => ({ issue, onSpec })),
    },
    ...(await readAcs(tx, memexId, m.id)),
    owner,
    assignees,
    targetDate: m.targetDate as string,
    time: computeMilestoneTime(startedAt, [...moves, { from: "sign_off", to: "done", at: doneAt.at }], doneAt.at, pauses),
  };
}
