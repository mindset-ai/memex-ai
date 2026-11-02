// spec-592 t-6 (dec-1, dec-4; ac-13) — a milestone's burn-up, derived on each read and never
// stored (std-55 cl-6). ONE function, readBurnup, which the REST route
// (GET /milestones/:handle/burnup, the page's chart) and the MCP view
// (get({ ref, view: 'burnup' })) both call, so the chart and an agent read the same numbers.
// The rules live in burnup-series.ts, pure; this file reads the rows it needs.
//
// THE READ (std-39). Three statements, one after another in ONE transaction on one pooled
// connection, under the named Memex's tenant context (std-36):
//   1. the milestone row with its document (stage, started_at, target, done_at, original plan);
//   2. ONE milestone_events query, on milestone_events_milestone_id_created_at_idx: the scope
//      kinds (spec_joined, spec_left, spec_archived, spec_restored), spec_phase_changed and
//      stage_changed at or after started_at — compared in SQL at timestamptz precision — plus
//      the milestone's paused / unpaused rows whatever their date (a handful; a pause opened in
//      Plan is still open at Start), and its archived / restored rows likewise (spec-599 ac-19:
//      the Archived line and tile, derived here, never stored), ordered by (created_at, id). stage_changed is read beside
//      the kinds dec-4 names for the time header's active days (Done-to-reopen intervals are
//      dead time, dec-9), in the same statement, so it costs no query of its own;
//   3. the Specs the series can mention — the original plan's, those the rows name, and the
//      current members (document_tags_memex_tag_idx) — as ONE id array probed through
//      documents_pkey, with whether each is a member now and done-before-start.ts's predicate
//      against this milestone's own started_at, decided in SQL.
// Nothing here writes, so nothing goes through mutate() (std-8). Each statement is an index
// probe keyed by this milestone (pinned by EXPLAIN in burnup.spec-592.integration): the cost
// grows with this milestone's own rows (~4 per member Spec) and Specs, never with the rest
// of the Memex.
//
// Not started (Plan): there is no original plan and no Start, so there is no burn-up; the read
// is refused with a sentence both surfaces show. The Milestones switch is the callers' check
// (std-55 cl-11), as for every milestone read.

import { and, eq, gte, inArray, or, sql } from "drizzle-orm";
import { db, runWithMemexId, type Db } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents, milestones } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { specDoneBeforeStartSql } from "./done-before-start.js";
import {
  BURNUP_EVENT_KINDS,
  buildBurnup,
  type BurnupEventRow,
  type BurnupSpecRow,
  type MilestoneBurnup,
} from "./burnup-series.js";

export type {
  BurnupArchived,
  BurnupChange,
  BurnupChangeDay,
  BurnupChangeKind,
  BurnupCounts,
  BurnupDrop,
  BurnupDropSpec,
  BurnupPause,
  BurnupPoint,
  BurnupSegment,
  BurnupSpecRef,
  BurnupSpecTimeline,
  MilestoneBurnup,
} from "./burnup-series.js";

// Read whatever their date: the pause rows (a pause opened in Plan is still open at Start)
// and spec-599's archive / restore rows (an archive is the milestone's, at any stage).
const ANY_DATE = ["paused", "unpaused", "archived", "restored"] as const;
const SCOPE_AND_PHASE = BURNUP_EVENT_KINDS.filter((k) => !(ANY_DATE as readonly string[]).includes(k));

/** The sentence a burn-up read of a milestone not started gets, on the page and over MCP. */
function burnupNotStartedText(handle: string): string {
  return `${handle} has not started: its burn-up begins when it starts.`;
}

/**
 * The burn-up of `milestone` (dec-4): one point per day from Start, the marks, the change
 * days, the pauses and each Spec's phase timeline. `now` defaults to the clock. Throws
 * NotFoundError when the milestone is not this Memex's, and ValidationError while it is in
 * Plan (not started).
 */
export async function readBurnup(
  memexId: string,
  milestone: { readonly id: string },
  opts: { now?: Date } = {},
): Promise<MilestoneBurnup> {
  const now = opts.now ?? new Date();
  const read = await runWithMemexId(memexId, () =>
    db.transaction(async (tx) => {
      const head = await readBurnupHead(tx, memexId, milestone.id);
      if (!head || !head.startedAt || !head.originalPlan) return { head, events: [], specs: [] };
      const events = await readBurnupEvents(tx, memexId, milestone.id);
      const planIds = head.originalPlan.specs.map((s) => s.id);
      const named = events.map((e) => e.specId).filter((id): id is string => id !== null);
      const specs = await readBurnupSpecs(tx, memexId, { id: milestone.id, tagId: head.tagId }, [...new Set([...planIds, ...named])]);
      return { head, events, specs };
    }),
  );
  const { head } = read;
  if (!head) throw new NotFoundError("Milestone not found");
  if (!head.startedAt || !head.originalPlan) throw new ValidationError(burnupNotStartedText(head.handle));
  return buildBurnup({
    milestone: { ...head, startedAt: head.startedAt, originalPlan: head.originalPlan },
    specs: read.specs,
    events: read.events,
    now,
  });
}

async function readBurnupHead(tx: Db, memexId: string, milestoneId: string) {
  const [row] = await tx
    .select({
      handle: documents.handle,
      stage: milestones.stage,
      startedAt: milestones.startedAt,
      targetDate: milestones.targetDate,
      doneAt: milestones.doneAt,
      originalPlan: milestones.originalPlan,
      tagId: milestones.tagId,
    })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .where(and(eq(milestones.memexId, memexId), eq(milestones.documentId, milestoneId)))
    .limit(1);
  return row ?? null;
}

/** This milestone's started_at, read in SQL so the comparisons keep its full precision. */
const startedAtOf = (memexId: string, milestoneId: string) =>
  sql`(SELECT ms.started_at FROM milestones ms WHERE ms.memex_id = ${memexId}::uuid AND ms.document_id = ${milestoneId}::uuid)`;

async function readBurnupEvents(tx: Db, memexId: string, milestoneId: string): Promise<BurnupEventRow[]> {
  const rows = await tx
    .select({
      id: milestoneEvents.id,
      kind: milestoneEvents.kind,
      specId: milestoneEvents.specId,
      specHandle: milestoneEvents.specHandle,
      fromValue: milestoneEvents.fromValue,
      toValue: milestoneEvents.toValue,
      reason: milestoneEvents.reason,
      actorName: milestoneEvents.actorName,
      createdAt: milestoneEvents.createdAt,
    })
    .from(milestoneEvents)
    .where(
      and(
        eq(milestoneEvents.memexId, memexId),
        eq(milestoneEvents.milestoneId, milestoneId),
        or(
          and(
            inArray(milestoneEvents.kind, SCOPE_AND_PHASE),
            gte(milestoneEvents.createdAt, startedAtOf(memexId, milestoneId)),
          ),
          inArray(milestoneEvents.kind, [...ANY_DATE]),
        ),
      ),
    )
    .orderBy(milestoneEvents.createdAt, milestoneEvents.id);
  return rows as BurnupEventRow[];
}

async function readBurnupSpecs(
  tx: Db,
  memexId: string,
  milestone: { id: string; tagId: string },
  ids: readonly string[],
): Promise<BurnupSpecRow[]> {
  const tagged = sql`EXISTS (SELECT 1 FROM ${documentTags} WHERE ${documentTags.memexId} = ${documents.memexId} AND ${documentTags.tagId} = ${milestone.tagId}::uuid AND ${documentTags.docId} = ${documents.id})`;
  // ONE id array, probed through documents_pkey: the ids the plan and the rows name, plus the
  // current members from document_tags (memex_id, tag_id). An `id IN (…) OR id IN (subquery)`
  // here planned as a hashed SubPlan inside the OR — a scan of every document in the Memex.
  // spec-603 t-8 (spec-592 issue-3): ONE bind for the whole array (sql.param), so the
  // statement text is the same whatever the size — one pg_stat_statements fingerprint, as
  // spec-520 issue-10 did for acs.ts. A bare `${ids}` would bind one parameter per id.
  const named = sql`${sql.param([...ids])}::uuid[]`;
  const memberIds = sql`ARRAY(SELECT ${documentTags.docId} FROM ${documentTags} WHERE ${documentTags.memexId} = ${memexId}::uuid AND ${documentTags.tagId} = ${milestone.tagId}::uuid)`;
  return tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      member: sql<boolean>`(${documents.archivedAt} IS NULL AND ${tagged})`,
      doneBeforeStart: specDoneBeforeStartSql(documents, startedAtOf(memexId, milestone.id)),
    })
    .from(documents)
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, "spec"),
        sql`${documents.id} = ANY(${named} || ${memberIds})`,
      ),
    );
}
