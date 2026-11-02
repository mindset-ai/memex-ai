// spec-590 t-7, split out of reads.ts by spec-591 t-6 — the milestone listing: the
// Milestones page's Priorities and Done tabs and list({ of: 'milestones' }), by stage
// (dec-10). The shapes the listing and the one-milestone read share (people, the tag, the
// read options) live here too, so reads.ts imports from this file and never the reverse.
//
// COST (std-39, spec-538). Every listing, an empty one included, is ONE statement whatever
// the number of milestones (LATERAL aggregates through document_tags (memex_id, tag_id);
// never a query per milestone, cl-5), carrying the count of Done milestones. A Done row's
// counts are read from its done_record in SQL; the record itself never travels.
//
// SPEC-592 / SPEC-593 (the joint build's t-1). The list item is the superset both Specs
// read, designed once here [std-51 cl-2]: the pause (spec-592 dec-3, dec-6) rides the same
// one statement (read only when the milestone is paused, through a LATERAL range probe of
// milestone_events (milestone_id, created_at) over the current pause's rows), and the member Specs not yet paused come
// from the specs LATERAL the counts already run. pendingReasonCount is spec-593's (t-1,
// dec-4): pending-reasons.ts's scopeRowsSql rides the same one statement as a LATERAL
// (one range probe of milestone_events (milestone_id, created_at) per started milestone,
// gated off in Plan and Done), and its rule counts the result in application code; so the
// count for every milestone on the page is one batched read, never one per row.
//
// Read-only: nothing here writes (std-8). It runs under the named Memex's tenant context
// itself (std-36).

import { sql, type SQL } from "drizzle-orm";
import { MILESTONE_STAGES } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import type { MilestoneStage } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { specDoneBeforeStartSql } from "./done-before-start.js";
import { pendingCountFromScopeRows, scopeRowsSql, type ScopeRuleRow } from "./pending-reasons.js";
import {
  daysEarly,
  doneSummaryTexts,
  formatInstantDate,
  formatTargetLabel,
  milestoneArchiveText,
  milestonePauseText,
  milestoneStatusText,
  milestoneTimeText,
} from "./text.js";

// ── shared shapes ───────────────────────────────────────────────────────────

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
  /** dec-15: planned Specs removed by a plain tag removal. */
  removed: number;
  archivedElsewhere: number;
  /** Milestone ACs accepted with an exception. */
  exceptions: number;
  reopenCount: number;
  elapsedDays: number;
  activeDays: number;
  /** spec-592 dec-3: whole days paused, from the frozen record; 0 for a record without them. */
  pausedDays: number;
  /** Whole days from the done date to the target: positive early, negative late. */
  daysEarly: number;
  /** "3 days early" / "2 days late" / "On target". */
  targetText: string;
  /** The row's target line, from the frozen record: "Target 30 Oct 2026 · 2 days late" / "No target date". */
  targetLine: string;
  /** "Planned n · delivered n · n won't do · n moved" (" · n removed", " · n archived elsewhere" when any). */
  summaryText: string;
  /** "2 exceptions", or null when there are none. */
  exceptionsText: string | null;
  /** "reopened once" / "reopened 2×", or null. */
  reopenedText: string | null;
  /**
   * dec-9 (t-25, issue-7): the Done record's own time line, from the same counts and the
   * same writer (milestoneTimeText): "14 days, 11 active", then "· paused 3 days" (spec-592
   * dec-3) and "· reopened once" only when there are any.
   */
  timeText: string;
}

/**
 * spec-592 dec-3: a paused milestone's pause. Its state is the milestone's own
 * documents.paused_at; who, why and which Specs went with it come from its latest `paused`
 * event in milestone_events.
 */
export interface MilestonePause {
  /** When the pause began: documents.paused_at (a re-pause keeps the first start, dec-3). */
  at: Date;
  /** The latest `paused` event's actor_name snapshot (std-32); null when none is recorded. */
  byName: string | null;
  /** That event's reason (always set on a recorded pause, 0175); null when none is recorded. */
  reason: string | null;
  /**
   * The server-written line every surface shows: "Paused 14 Oct by <name>: <reason>"
   * (milestonePauseText; the year only outside the reader's year). It always starts
   * "Paused ", so a surface whose pill already says Paused may show the rest beside it.
   */
  text: string;
  /**
   * The handles paused WITH it (that event's to_value.specs) that are still paused, in the
   * event's order: what the unpause dialog offers to unpause too (spec-592 ac-18).
   */
  specs: string[];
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
  /** spec-592 dec-3: the pause while the milestone is paused; null otherwise. */
  paused: MilestonePause | null;
  /**
   * spec-592 dec-6: while paused, the member Specs (not archived) that are not Done and not
   * paused, in board order: a Spec that joined after the pause, or one left unticked, is
   * named, never paused by side effect. [] when the milestone is not paused.
   */
  unpausedSpecs: string[];
  /**
   * spec-593 dec-4: how many scope changes still need a reason (pending-reasons.ts's rule,
   * at most one per Spec). 0 in Plan and Done, and before Start.
   */
  pendingReasonCount: number;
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
  /** spec-599 t-4: archived milestones in the Memex, whatever the listing (the Archived tab's n). */
  archivedCount: number;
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
  removed: number;
  archivedElsewhere: number;
  exceptions: number;
  reopenCount: number;
  elapsedDays: number;
  activeDays: number;
  pausedDays: number;
  targetDate: string | null;
}

interface ListRow {
  done_count: number;
  archived_count: number;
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
  paused_at: Date | string | null;
  pause_event: PauseEvent | null;
  unpaused_specs: string[] | null;
  scope_rows: ScopeRuleRow[] | null;
}

/** The current pause's `paused` rows, as pauseEventSql folds them (who and why: the opening row). */
export interface PauseEvent {
  byName: string | null;
  reason: string | null;
  specs: string[];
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
  // The counts come on every row, and on a lone all-null row when the listing is empty.
  const items = rows.filter((r) => r.id !== null).map((r, i) => toListItem(r, i + 1, now));
  return { stage, items, doneCount: rows[0]?.done_count ?? 0, archivedCount: rows[0]?.archived_count ?? 0 };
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
// key reads as zero: spec-592's pausedDays is absent from a record frozen before it, and
// from any record of a milestone never paused (dec-3).
const DONE_COUNTS = sql.raw(`
  CASE WHEN m.done_record IS NULL THEN NULL ELSE json_build_object(
    'planned', coalesce(jsonb_array_length(m.done_record->'originalPlan'->'specs'), 0),
    'delivered', coalesce(jsonb_array_length(m.done_record->'delivered'), 0),
    'wontDo', coalesce(jsonb_array_length(m.done_record->'wontDo'), 0),
    'moved', coalesce(jsonb_array_length(m.done_record->'moved'), 0),
    'removed', coalesce(jsonb_array_length(m.done_record->'removed'), 0),
    'archivedElsewhere', coalesce(jsonb_array_length(m.done_record->'archivedElsewhere'), 0),
    'exceptions', (SELECT count(*)::int FROM jsonb_array_elements(
                      CASE WHEN jsonb_typeof(m.done_record->'acs') = 'array' THEN m.done_record->'acs' ELSE '[]'::jsonb END) a
                    WHERE a->>'exception' IS NOT NULL),
    'reopenCount', coalesce((m.done_record->'time'->>'reopenCount')::int, 0),
    'elapsedDays', coalesce((m.done_record->'time'->>'elapsedDays')::int, 0),
    'activeDays', coalesce((m.done_record->'time'->>'activeDays')::int, 0),
    'pausedDays', coalesce((m.done_record->'time'->>'pausedDays')::int, 0),
    'targetDate', m.done_record->>'targetDate'
  ) END`);

/**
 * spec-592 dec-3, dec-6: the CURRENT pause, as one json value, or NULL when the milestone is
 * not paused (`pausedAt` NULL: an outer-only qual, so Postgres gates the probe with a
 * one-time filter and an unpaused milestone reads nothing) or the pause has no `paused` row.
 *
 * The current pause is every `paused` row at or after documents.paused_at: the row that
 * opened it (written with the same timestamp as paused_at, which a re-pause keeps) and any
 * later one in it, such as dec-6's "Pause them". Rows before paused_at belong to an earlier
 * pause that has ended.
 *   - byName / reason: the row that OPENED the pause, the earliest. The pill line names the
 *     person who did the act [std-32]; a later re-pause shows in the history, not there.
 *   - specs: the to_value.specs of every row of the pause, first seen first, each once,
 *     resolved within the same Memex (documents (memex_id, handle)) and kept only while it
 *     is what the unpause will accept: a Spec, not archived, not Done, still paused, and
 *     still a member (document_tags (memex_id, tag_id)).
 * One range probe of milestone_events (milestone_id, created_at) [std-39]. The list runs it
 * in a LATERAL inside its one statement, getMilestone as a column of its head read: one
 * SQL, so the list and the page agree.
 */
export function pauseEventSql(m: { memexId: SQL; milestoneId: SQL; tagId: SQL; pausedAt: SQL }): SQL {
  return sql`
    SELECT CASE WHEN p.rows = 0 THEN NULL ELSE json_build_object(
             'byName', p.by_name,
             'reason', p.reason,
             'specs', coalesce((
               SELECT json_agg(u.handle ORDER BY u.seen)
                 FROM (SELECT x.handle, min(x.ord) AS seen
                         FROM unnest(p.handles) WITH ORDINALITY AS x(handle, ord)
                        GROUP BY x.handle) u
                 JOIN documents ps ON ps.memex_id = ${m.memexId} AND ps.handle = u.handle
                WHERE ps.doc_type = 'spec' AND ps.archived_at IS NULL AND ps.status <> 'done'
                  AND ps.paused_at IS NOT NULL
                  AND EXISTS (SELECT 1 FROM document_tags pt
                               WHERE pt.memex_id = ps.memex_id AND pt.tag_id = ${m.tagId}
                                 AND pt.document_id = ps.id)
             ), '[]'::json)
           ) END AS pause_event
      FROM (SELECT count(*)::int AS rows,
                   (array_agg(e.actor_name ORDER BY e.created_at, e.id))[1] AS by_name,
                   (array_agg(e.reason ORDER BY e.created_at, e.id))[1] AS reason,
                   array_agg(h.handle ORDER BY e.created_at, e.id, h.ord) FILTER (WHERE h.handle IS NOT NULL) AS handles
              FROM milestone_events e
              LEFT JOIN LATERAL jsonb_array_elements_text(
                     CASE WHEN jsonb_typeof(e.to_value->'specs') = 'array' THEN e.to_value->'specs' ELSE '[]'::jsonb END
                   ) WITH ORDINALITY AS h(handle, ord) ON TRUE
             WHERE ${m.pausedAt} IS NOT NULL
               AND e.memex_id = ${m.memexId} AND e.milestone_id = ${m.milestoneId}
               AND e.created_at >= ${m.pausedAt} AND e.kind = 'paused') p`;
}

/**
 * spec-599 dec-4: an archived milestone's archive, read from its documents row (archived_at,
 * archived_by_name, archive_reason), and the line the banner and the Archived row show.
 */
export interface MilestoneArchive {
  at: Date;
  byName: string | null;
  reason: string | null;
  /** "Archived 14 Oct by <name>: <reason>" (milestoneArchiveText). */
  text: string;
}

/** spec-599: the archive a milestone read carries, or null when it is live. */
export function toMilestoneArchive(
  archivedAt: Date | null,
  byName: string | null,
  reason: string | null,
  now: Date,
): MilestoneArchive | null {
  if (!archivedAt) return null;
  return { at: archivedAt, byName, reason, text: milestoneArchiveText({ at: archivedAt, byName, reason }, now) };
}

/** spec-592 dec-3: the pause a list item and a milestone read carry, or null when not paused. */
export function toMilestonePause(pausedAt: Date | null, event: PauseEvent | null, now: Date): MilestonePause | null {
  if (!pausedAt) return null;
  const byName = event?.byName ?? null;
  const reason = event?.reason ?? null;
  return {
    at: pausedAt,
    byName,
    reason,
    text: milestonePauseText({ at: pausedAt, byName, reason }, now),
    specs: event?.specs ?? [],
  };
}

const LIST_PAUSE = pauseEventSql({
  memexId: sql.raw("m.memex_id"),
  milestoneId: sql.raw("m.document_id"),
  tagId: sql.raw("m.tag_id"),
  pausedAt: sql.raw("d.paused_at"),
});

// spec-593 dec-4: the milestone's scope rows since Start, the rule's input (pending-reasons.ts),
// in the slim "count" projection: the list only counts, so it never ships each row's who
// and how (std-39).
const LIST_SCOPE_ROWS = scopeRowsSql(
  {
    memexId: sql.raw("m.memex_id"),
    milestoneId: sql.raw("m.document_id"),
    stage: sql.raw("m.stage"),
    startedAt: sql.raw("m.started_at"),
    archivedAt: sql.raw("d.archived_at"),
  },
  "count",
);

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
//
// spec-599 t-4: the same one-row aggregate also counts the archived milestones (the Archived
// tab's n), with FILTERs over one pass. The pass is this Memex's milestones rows (reached
// by milestones_memex_id_rank_key_idx's memex_id prefix) joined to their documents by PK:
// a count, never the archived rows themselves, so the page still reads in one statement
// however large the archive grows (std-39).
function listStatement(memexId: string, stage: MilestoneStage | null) {
  return sql`
    SELECT c.done_count, c.archived_count, l.*
      FROM (SELECT (count(*) FILTER (WHERE dm.stage = 'done' AND dd.archived_at IS NULL))::int AS done_count,
                   (count(*) FILTER (WHERE dd.archived_at IS NOT NULL))::int AS archived_count
              FROM milestones dm
              JOIN documents dd ON dd.id = dm.document_id AND dd.memex_id = dm.memex_id
             WHERE dm.memex_id = ${memexId}::uuid) c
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
           specs.done_earlier, specs.unpaused_specs,
           d.paused_at, pz.pause_event, sr.scope_rows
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
               count(*) FILTER (WHERE ${specDoneBeforeStartSql(LIST_SPEC, LIST_STARTED_AT)})::int AS done_earlier,
               -- spec-592 dec-6: board order (board_key by bytes, then id: compareBoardOrder).
               json_agg(s.handle ORDER BY s.board_key COLLATE "C", s.id)
                 FILTER (WHERE s.status <> 'done' AND s.paused_at IS NULL) AS unpaused_specs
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
      LEFT JOIN LATERAL (${LIST_PAUSE}) pz ON TRUE
      LEFT JOIN LATERAL (${LIST_SCOPE_ROWS}) sr ON TRUE
     WHERE m.memex_id = ${memexId}::uuid AND d.archived_at IS NULL AND ${stageWhere(stage)}
      ) l ON TRUE
     ORDER BY ${stageOrder(stage)}`;
}

function toDoneSummary(counts: DoneCounts | null, doneAt: Date | null): MilestoneDoneSummary | null {
  if (!counts || !doneAt) return null;
  const early = counts.targetDate ? daysEarly(counts.targetDate, doneAt) : 0;
  const { targetDate, ...n } = counts;
  return {
    doneDateText: formatInstantDate(doneAt),
    ...n,
    daysEarly: early,
    ...doneSummaryTexts({ ...n, daysEarly: early, targetDate }),
    // The record's timeline row writes this line from record.time; the counts read the same
    // keys, pausedDays 0 standing for an absent one, which the writer leaves out either way.
    timeText: milestoneTimeText(n),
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
  const paused = toMilestonePause(toDate(r.paused_at), r.pause_event, now);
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
    paused,
    unpausedSpecs: paused ? (r.unpaused_specs ?? []) : [],
    pendingReasonCount: pendingCountFromScopeRows(r.scope_rows),
  };
}

// ── the Archived view (spec-599 dec-4) ──────────────────────────────────────

/** One row of the Milestones page's Archived tab, and of list({ of: 'milestones', archived: true }). */
export interface ArchivedMilestoneItem {
  id: string;
  handle: string;
  title: string;
  /** The stage it was archived in (the row's stage pips). */
  stage: MilestoneStage;
  owner: MilestonePerson | null;
  tag: MilestoneTagRef;
  /** Live (not archived) Specs carrying its tag, as the Priorities row counts them. */
  specCount: number;
  archive: MilestoneArchive;
}

interface ArchivedRow {
  id: string;
  handle: string;
  title: string;
  stage: MilestoneStage;
  owner: MilestonePerson | null;
  tag_id: string;
  tag_scope: string | null;
  tag_value: string;
  spec_count: number;
  archived_at: Date | string;
  archived_by_name: string | null;
  archive_reason: string | null;
}

/**
 * The archived milestones of the Memex, newest archive first (then id), each with its stage,
 * owner, tag, Spec count and archive (who, when, why). The live listings above leave them
 * out; this is the only listing that shows them. ONE statement, the Spec count a LATERAL
 * count through document_tags (memex_id, tag_id), as the live listing's (std-39 cl-5).
 * Runs under the named Memex's tenant context itself (std-36).
 */
export async function listArchivedMilestones(
  memexId: string,
  opts: MilestoneReadOptions = {},
): Promise<ArchivedMilestoneItem[]> {
  const now = opts.now ?? new Date();
  const rows = await runWithMemexId(
    memexId,
    async () => (await db.execute(archivedStatement(memexId))) as unknown as ArchivedRow[],
  );
  return rows.map((r) => {
    const archivedAt = toDate(r.archived_at) as Date;
    return {
      id: r.id,
      handle: r.handle,
      title: r.title,
      stage: r.stage,
      owner: r.owner,
      tag: { id: r.tag_id, scope: r.tag_scope, value: r.tag_value },
      specCount: r.spec_count,
      archive: toMilestoneArchive(archivedAt, r.archived_by_name, r.archive_reason, now) as MilestoneArchive,
    };
  });
}

function archivedStatement(memexId: string) {
  return sql`
    SELECT d.id, d.handle, d.title, m.stage,
           CASE WHEN o.id IS NULL THEN NULL ELSE
             json_build_object('userId', o.id, 'name', o.name,
                               'avatarLabel', o.avatar_label, 'avatarColor', o.avatar_color)
           END AS owner,
           t.id AS tag_id, t.scope AS tag_scope, t.value AS tag_value,
           specs.spec_count, d.archived_at, d.archived_by_name, d.archive_reason
      FROM milestones m
      JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
      JOIN tags t ON t.id = m.tag_id AND t.memex_id = m.memex_id
      LEFT JOIN users o ON o.id = m.owner_user_id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS spec_count
          FROM document_tags dt
          JOIN documents s ON s.id = dt.document_id AND s.memex_id = dt.memex_id
         WHERE dt.memex_id = m.memex_id AND dt.tag_id = m.tag_id
           AND s.doc_type = 'spec' AND s.archived_at IS NULL
      ) specs
     WHERE m.memex_id = ${memexId}::uuid AND d.doc_type = 'milestone' AND d.archived_at IS NOT NULL
     ORDER BY d.archived_at DESC, d.id`;
}
