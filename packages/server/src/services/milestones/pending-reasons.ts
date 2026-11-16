// spec-593 t-1 (dec-4) — what still needs a reason: the scope changes of a started
// milestone that nobody has explained yet. DERIVED ON READ from milestone_events and never
// stored as a flag or a count (std-55 cl-6 posture): a new write path cannot leave a stale
// count behind, and giving a reason (scope-reason.ts) or putting a Spec back is all it
// takes to clear one.
//
// THE RULE (dec-4), per (milestone, Spec), over the milestone's scope rows recorded after
// its started_at, and only while it is In progress or at Sign off:
//   - spec_joined / spec_restored put the Spec IN; spec_left / spec_archived take it OUT.
//   - Take the run of reason-less rows since the Spec's last row that has a reason (or
//     since Start). Membership before the run is the last reasoned row's direction; with
//     none since Start it is the opposite of the run's first row (the state that row
//     changed). If the run ends where it began, nothing is pending: a leave and a rejoin,
//     a join and a leave, an archive and a restore cancel.
//   - Otherwise the run's LATEST row is the one pending change: at most one per Spec per
//     milestone. The earlier rows stay in the history, not pending.
//   - The join side of a move (a spec_joined with a spec_left for the same Spec at the
//     same created_at on another milestone: done-record.ts's pairing, one tag write) takes
//     part in the rule but is never reported: a move asks once, on the milestone it left.
//     Only when that leave itself asks, though (the milestone it left had started, and the
//     leave came after): a move out of a milestone still in Plan asks as a join here.
//   - Only spec_left, spec_joined and spec_archived are ever reported, the kinds a reason
//     can be added to (0176). A spec_restored takes part in the rule but never asks.
//   - A row with a reason never asks: "Move here" always carries one, and a move to
//     another Memex keeps spec-591's fixed "moved to another Memex" (dec-4, option a).
// NEED EDITS (spec-608 dec-4). A need_edited row (need-edits.ts: a section of the need
// added, edited, retitled, deleted, restored or split after Start) takes part per
// (milestone, section) instead of per Spec, keyed on to_value's sectionId: the section's
// LATEST need_edited row asks when it has no reason, so at most one is pending per section,
// the latest edit nobody has explained; a reason on it clears the section, and a later
// edit asks again. A need_edited row with a reason never asks. Edits have no direction,
// so nothing cancels.
// Before Start nothing asks (that is planning; Start records the original plan), and at
// Done it stops; an archived milestone asks nothing, on every read alike. Owner and
// assignee changes are not scope rows, so they never ask (dec-7).
//
// ONE SQL, THREE USES. scopeRowsSql is the per-milestone input, a json array the rule runs
// over in application code. It is the column the Milestones list carries in its ONE
// statement (list-reads.ts, in the slim "count" projection: std-39, the list only counts)
// and getMilestone's head read carries (reads.ts), the way pauseEventSql is: so the list
// and the page agree, and neither costs another statement.
// readPendingReasons (a batch of milestones: t-3's needsReason history filter and
// per-event `pending`) and readPendingForSpec (one Spec: t-4's `spec update` hint) run it
// standalone, one statement each.
//
// COST (std-39 cl-18, cl-24; ac-27). Per milestone asked about, one index range probe of
// milestone_events_milestone_id_created_at_idx (milestone_id = m AND created_at >
// started_at, the scope kinds filtered), gated off entirely in Plan and Done by an
// outer-only qual; per JOIN row only, the move pairing probes milestone_events_spec_id_idx
// (spec_id, then created_at filtered) and the left milestone's key (did it start?), or,
// for a hard-deleted Spec's rows only, an index probe at the row's exact created_at. It
// reads one milestone's rows since Start: tens to hundreds a year, never the table or the
// Memex. The EXPLAIN pin is
// pending-reasons-index.spec-593.integration.test.ts. The set is small and must be derived
// whole to be right (a cancelled pair can straddle any page), so a needsReason page is an
// in-memory slice of it.
//
// The switch (std-55 cl-11): the standalone reads return nothing while Milestones is off
// (the memexes row joined in the same statement); the list and the page are gated by
// their callers (REST / MCP), as every other part of them is. Read-only: nothing here
// writes (std-8). Every read runs under the named Memex's tenant context (std-36).

import { sql, type SQL } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";

/**
 * The changes that can be pending: the kinds a reason can be added to later (0176), and
 * spec-608's need_edited (0178).
 */
export type PendingChangeKind = "spec_joined" | "spec_left" | "spec_archived" | "need_edited";

/** The need section a need_edited change names, as recorded (its title at the edit). */
export interface PendingSection {
  id: string;
  title: string;
}

/** One scope change that still needs a reason. */
export interface PendingChange {
  /**
   * The milestone_events row. For marking history events `pending` (t-3) and for the
   * reason write (t-4); never shown over MCP, which names a change by its Spec (std-10).
   */
  eventId: string;
  milestoneId: string;
  kind: PendingChangeKind;
  /** Null once the Spec's documents row is deleted (SET NULL); the handle still reads. Null for a need edit. */
  specId: string | null;
  /** "" for a need edit, which names a section instead. */
  specHandle: string;
  /** spec-608: the section a need_edited change names; null for a Spec's change. */
  section: PendingSection | null;
  /** The scope change's own actor snapshot and channel (std-32). */
  actorName: string | null;
  channel: string;
  createdAt: Date;
}

/** The kinds a Spec's own change can be pending as: every kind but a need edit. */
export type SpecChangeKind = Exclude<PendingChangeKind, "need_edited">;

/** A pending change of a Spec (never a need edit, which names no Spec). */
export type SpecPendingChange = PendingChange & { kind: SpecChangeKind; section: null };

/** One milestone where a Spec has a pending change (readPendingForSpec). */
export interface PendingForSpec {
  milestoneId: string;
  milestoneHandle: string;
  change: SpecPendingChange;
}

const isSpecChange = (c: PendingChange): c is SpecPendingChange => c.kind !== "need_edited";

/**
 * One scope row as the rule needs it: the slim projection the Milestones list counts over
 * (std-39: the list ships only what the count needs, never each row's who and how).
 */
export interface ScopeRuleRow {
  id: string;
  kind: "spec_joined" | "spec_restored" | "spec_left" | "spec_archived" | "need_edited";
  specId: string | null;
  specHandle: string | null;
  /** spec-608: a need_edited row's section (to_value's sectionId); null on a Spec's row. */
  sectionId: string | null;
  hasReason: boolean;
  /** The join side of a move whose leave asks (see MOVE_JOIN). */
  moveJoin: boolean;
  /** json's ISO timestamp (microsecond precision). */
  createdAt: string;
}

/** One scope row as scopeRowsSql's full projection aggregates it, oldest first. */
export interface ScopeRow extends ScopeRuleRow {
  actorName: string | null;
  channel: string;
  /** spec-608: a need_edited row's section title as recorded; null on a Spec's row. */
  sectionTitle: string | null;
}

/** Which projection scopeRowsSql builds: the full one, or the list's slim one for counting. */
export type ScopeRowsShape = "full" | "count";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The join side of a move: a spec_left for the same Spec at the same instant on another
// milestone (done-record.ts's pairing, one tag write), but ONLY a leave that asks, i.e. one
// recorded after that milestone had started. A move out of a milestone still in Plan is
// planning there, so its join is a plain join here and asks here: a move asks exactly once,
// on the milestone it left when that one asks (dec-4). Keyed on "had started", never on
// the other milestone's current stage, so its reaching Done does not flip this one.
//
// Paired by spec_id through milestone_events_spec_id_idx. Once the Spec's documents row is
// hard-deleted, spec_id is SET NULL on both rows, so the pair is matched on the spec_handle
// snapshot instead, among rows whose spec_id is also gone, through (memex_id, created_at):
// an equality on both columns. A live Spec that reuses the handle (nextSpecHandle is max +
// 1) has a spec_id, so it can never pair with a deleted one's rows.
const MOVE_JOIN = sql`
  CASE
    WHEN pr_e.kind <> 'spec_joined' THEN FALSE
    WHEN pr_e.spec_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM milestone_events pr_o
        JOIN milestones pr_om ON pr_om.document_id = pr_o.milestone_id AND pr_om.memex_id = pr_o.memex_id
       WHERE pr_o.spec_id = pr_e.spec_id
         AND pr_o.memex_id = pr_e.memex_id
         AND pr_o.created_at = pr_e.created_at
         AND pr_o.kind = 'spec_left'
         AND pr_o.milestone_id <> pr_e.milestone_id
         AND pr_om.started_at IS NOT NULL AND pr_o.created_at > pr_om.started_at)
    ELSE EXISTS (
      SELECT 1 FROM milestone_events pr_h
        JOIN milestones pr_hm ON pr_hm.document_id = pr_h.milestone_id AND pr_hm.memex_id = pr_h.memex_id
       WHERE pr_h.memex_id = pr_e.memex_id
         AND pr_h.created_at = pr_e.created_at
         AND pr_h.spec_id IS NULL
         AND pr_h.spec_handle = pr_e.spec_handle
         AND pr_h.kind = 'spec_left'
         AND pr_h.milestone_id <> pr_e.milestone_id
         AND pr_hm.started_at IS NOT NULL AND pr_h.created_at > pr_hm.started_at)
  END`;

const COUNT_FIELDS = sql`
  'id', pr_e.id,
  'kind', pr_e.kind,
  'specId', pr_e.spec_id,
  'specHandle', pr_e.spec_handle,
  'sectionId', CASE WHEN pr_e.kind = 'need_edited' THEN pr_e.to_value->>'sectionId' END,
  'hasReason', pr_e.reason IS NOT NULL,
  'moveJoin', ${MOVE_JOIN},
  'createdAt', pr_e.created_at`;

const FULL_FIELDS = sql`${COUNT_FIELDS},
  'actorName', pr_e.actor_name,
  'channel', pr_e.channel,
  'sectionTitle', CASE WHEN pr_e.kind = 'need_edited' THEN pr_e.to_value->>'title' END`;

/**
 * The input to the rule for ONE milestone: its scope rows since Start, as one json array
 * (oldest first; `[]` when there are none, or the milestone is archived, not In progress
 * or at Sign off, or not started). A scalar subquery over the caller's milestone columns,
 * so a listing runs it as a LATERAL per row and a single read as a column (see the
 * header). `specId` narrows it to one Spec's rows. `shape` "count" is the slim projection
 * (ScopeRuleRow) the list counts over; "full" (ScopeRow) adds who and how for the entries.
 * Aliases are prefixed so they never shadow the caller's.
 */
export function scopeRowsSql(
  m: { memexId: SQL; milestoneId: SQL; stage: SQL; startedAt: SQL; archivedAt: SQL; specId?: SQL },
  shape: ScopeRowsShape = "full",
): SQL {
  const forSpec = m.specId ? sql`AND pr_e.spec_id = ${m.specId}` : sql``;
  const fields = shape === "count" ? COUNT_FIELDS : FULL_FIELDS;
  return sql`
    SELECT coalesce(json_agg(json_build_object(${fields}) ORDER BY pr_e.created_at, pr_e.id), '[]'::json) AS scope_rows
      FROM milestone_events pr_e
     WHERE ${m.stage} IN ('in_progress', 'sign_off') AND ${m.startedAt} IS NOT NULL AND ${m.archivedAt} IS NULL
       AND pr_e.memex_id = ${m.memexId} AND pr_e.milestone_id = ${m.milestoneId}
       AND pr_e.created_at > ${m.startedAt}
       AND pr_e.kind IN ('spec_joined', 'spec_restored', 'spec_left', 'spec_archived', 'need_edited')
       ${forSpec}`;
}

// ── the rule (dec-4), in application code ───────────────────────────────────

type Direction = "in" | "out";

type SpecKind = Exclude<ScopeRuleRow["kind"], "need_edited">;

const DIRECTION: Record<SpecKind, Direction> = {
  spec_joined: "in",
  spec_restored: "in",
  spec_left: "out",
  spec_archived: "out",
};

const ASKS: ReadonlySet<ScopeRuleRow["kind"]> = new Set(["spec_joined", "spec_left", "spec_archived"]);

const opposite = (d: Direction): Direction => (d === "in" ? "out" : "in");

const isNeedEdit = (r: ScopeRuleRow): boolean => r.kind === "need_edited";

/** One section's need_edited rows on one milestone, oldest first: the latest, unless it has a reason. */
function pendingOfSection<R extends ScopeRuleRow>(rows: readonly R[]): R | null {
  const latest = rows.at(-1);
  return latest && !latest.hasReason ? latest : null;
}

const direction = (r: ScopeRuleRow): Direction => DIRECTION[r.kind as SpecKind];

/** One Spec's rows on one milestone, oldest first: its one pending row, or null. */
function pendingOfSpec<R extends ScopeRuleRow>(rows: readonly R[]): R | null {
  const lastReasoned = rows.map((r) => r.hasReason).lastIndexOf(true);
  const run = rows.slice(lastReasoned + 1);
  const latest = run.at(-1);
  if (!latest) return null;
  const before = lastReasoned >= 0 ? direction(rows[lastReasoned]) : opposite(direction(run[0]));
  if (direction(latest) === before) return null;
  if (!ASKS.has(latest.kind) || latest.moveJoin) return null;
  return latest;
}

/** A Spec's rows group by Spec; a need edit's by section (never with a Spec's: its spec_id is null). */
const groupKey = (r: ScopeRuleRow): string =>
  isNeedEdit(r) ? `section:${r.sectionId ?? ""}` : (r.specId ?? `handle:${r.specHandle ?? ""}`);

function groupRows<R extends ScopeRuleRow>(rows: readonly R[]): R[][] {
  const groups = new Map<string, R[]>();
  for (const r of rows) groups.set(groupKey(r), [...(groups.get(groupKey(r)) ?? []), r]);
  return [...groups.values()];
}

function toPendingChange(milestoneId: string, r: ScopeRow): PendingChange {
  return {
    eventId: r.id,
    milestoneId,
    kind: r.kind as PendingChangeKind,
    specId: r.specId,
    specHandle: r.specHandle ?? "",
    section: isNeedEdit(r) ? { id: r.sectionId ?? "", title: r.sectionTitle ?? "" } : null,
    actorName: r.actorName,
    channel: r.channel,
    createdAt: new Date(r.createdAt),
  };
}

const newestFirst = (a: PendingChange, b: PendingChange): number =>
  b.createdAt.getTime() - a.createdAt.getTime() || (a.eventId < b.eventId ? 1 : a.eventId > b.eventId ? -1 : 0);

/** The rule over one milestone's rows: each Spec's and each need section's one pending row, in no order. */
function pendingRows<R extends ScopeRuleRow>(rows: readonly R[] | null): R[] {
  if (!rows || rows.length === 0) return [];
  return groupRows(rows)
    .map((group) => (isNeedEdit(group[0]) ? pendingOfSection(group) : pendingOfSpec(group)))
    .filter((r): r is R => r !== null);
}

/**
 * The rule over one milestone's scopeRowsSql value (the "full" shape): its pending
 * changes, newest first, at most one per Spec and one per need section. A null or empty
 * input (Plan, Done, not started, archived) is none.
 */
export function pendingFromScopeRows(milestoneId: string, rows: readonly ScopeRow[] | null): PendingChange[] {
  return pendingRows(rows)
    .map((r) => toPendingChange(milestoneId, r))
    .sort(newestFirst);
}

/** How many changes are pending over one milestone's scopeRowsSql value (either shape). */
export function pendingCountFromScopeRows(rows: readonly ScopeRuleRow[] | null): number {
  return pendingRows(rows).length;
}

// ── standalone reads ────────────────────────────────────────────────────────

const OWN = {
  memexId: sql.raw("m.memex_id"),
  milestoneId: sql.raw("m.document_id"),
  stage: sql.raw("m.stage"),
  startedAt: sql.raw("m.started_at"),
  archivedAt: sql.raw("d.archived_at"),
};

/**
 * The pending changes of each of `milestoneIds` in this Memex, in ONE statement however
 * many are asked about: never call it once per milestone (std-39 cl-5). Keyed by milestone
 * id; a milestone of this Memex is present (with [] when nothing is pending, or it is not
 * In progress or at Sign off, or it is archived), an id that is not one, or not a UUID, is
 * absent. Empty while Milestones is switched off (std-55 cl-11). Each list newest first.
 */
export async function readPendingReasons(
  memexId: string,
  milestoneIds: readonly string[],
): Promise<Map<string, PendingChange[]>> {
  const ids = [...new Set(milestoneIds.filter((id) => UUID.test(id)))];
  if (ids.length === 0) return new Map();
  const rows = await runWithMemexId(
    memexId,
    async () =>
      (await db.execute(sql`
        SELECT m.document_id AS milestone_id, sr.scope_rows
          FROM milestones m
          JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
          JOIN memexes mx ON mx.id = m.memex_id AND mx.milestones_enabled
          CROSS JOIN LATERAL (${scopeRowsSql(OWN)}) sr
         WHERE m.memex_id = ${memexId}::uuid
           AND m.document_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as Array<{
        milestone_id: string;
        scope_rows: ScopeRow[] | null;
      }>,
  );
  return new Map(rows.map((r) => [r.milestone_id, pendingFromScopeRows(r.milestone_id, r.scope_rows)]));
}

/**
 * The milestones where one Spec has a pending change, one statement: for the `spec update`
 * hint after its tag writes commit (t-4, dec-5). Only live (not archived) milestones In
 * progress or at Sign off that the Spec has a scope row on; in milestone handle order. []
 * for a Spec with none, a junk id, or while Milestones is switched off (std-55 cl-11).
 */
export async function readPendingForSpec(memexId: string, specId: string): Promise<PendingForSpec[]> {
  if (!UUID.test(specId)) return [];
  const rows = await runWithMemexId(
    memexId,
    async () =>
      (await db.execute(sql`
        SELECT m.document_id AS milestone_id, d.handle AS milestone_handle, sr.scope_rows
          FROM milestones m
          JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
          JOIN memexes mx ON mx.id = m.memex_id AND mx.milestones_enabled
          CROSS JOIN LATERAL (${scopeRowsSql({ ...OWN, specId: sql`${specId}::uuid` })}) sr
         WHERE m.memex_id = ${memexId}::uuid
           AND m.stage IN ('in_progress', 'sign_off')
           AND m.document_id IN (
                 SELECT ps.milestone_id FROM milestone_events ps
                  WHERE ps.spec_id = ${specId}::uuid AND ps.memex_id = ${memexId}::uuid)`)) as unknown as Array<{
        milestone_id: string;
        milestone_handle: string;
        scope_rows: ScopeRow[] | null;
      }>,
  );
  return rows
    .flatMap((r) =>
      // The rows are narrowed to this Spec's (spec_id), so no need edit is among them.
      pendingFromScopeRows(r.milestone_id, r.scope_rows).filter(isSpecChange).map((change) => ({
        milestoneId: r.milestone_id,
        milestoneHandle: r.milestone_handle,
        change,
      })),
    )
    .sort((a, b) => a.milestoneHandle.localeCompare(b.milestoneHandle, "en", { numeric: true }));
}
