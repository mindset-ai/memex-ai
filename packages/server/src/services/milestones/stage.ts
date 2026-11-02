// spec-591 t-2 — the milestone stage machine after Start (dec-9):
//
//   In progress ⇄ Sign off ⇄ Done
//
//   in_progress → sign_off   Move to Sign off                  milestone/signed_off
//   sign_off → in_progress   Back to In progress (reason)      milestone/updated
//   sign_off → done          Mark done (dec-6 conditions)      milestone/done
//   done → sign_off          Reopen (reason)                   milestone/reopened
//
// Every other move is refused, and no move ever returns to Plan: Start is its own act
// (lifecycle.ts) and the original plan is written once. Write access to the Memex is the
// only gate (dec-5): the server never checks the owner, and the history names who acted.
// These are people-only acts: no MCP verb reaches this (std-54), and `update` refuses a
// stage (update.ts).
//
// Each move is ONE transaction under the milestone's row lock (lockMilestone) that
// updates the milestones row and writes its `stage_changed` row (from / to stage, the
// reason on a backward move; std-32 columns from the RequestCtx), inside mutate() with
// the move's bus action (std-8). Input checks are hoisted above it (std-53).
//
// MARK DONE refuses unless every non-archived member Spec is Done and every milestone AC
// is accepted. Open issues and zero ACs never block (dec-6): getMarkDoneCheck returns them
// so the confirm dialog can warn first. In the same transaction it builds the Done record
// (done-record.ts), sets done_at and done_record with the stage, and copies the date and
// the record into the stage_changed row, where it survives a reopen (dec-10).
// It takes the Memex's tag-scope lock EXCLUSIVE before the milestone row lock, the order
// Start uses, so no tag apply is mid-flight while the membership is read: the record's
// Specs are the membership as committed. A member Spec's phase is read, not locked; a
// Spec reopened in the instant after the check is what "Since Done" exists to flag.
//
// REOPEN lands on Sign off, clears done_at and done_record, and keeps acceptances and
// settled leftovers. rank_key is untouched throughout, so a reopened milestone returns to
// its place in the ranked list.

import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import {
  MILESTONE_DONE_CODE,
  MILESTONE_NOT_READY_CODE,
  MILESTONE_STAGES,
  REOPEN_NEEDS_REASON_CODE,
  milestoneStageLabel,
  type DoneRecord,
  type MilestoneStage,
} from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestoneAcs, milestoneEvents, milestones } from "../../db/schema.js";
import { ConflictError, ValidationError } from "../../types/errors.js";
import type { ChangeAction } from "../bus.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { buildDoneRecord, doneRecordColumn, readOpenIssues } from "./done-record.js";
import { cleanMoveReason } from "./membership.js";
import { ISSUE_PHASES, readStageParts, signOffView } from "./stage-reads.js";
import { assertFromMilestonePage } from "./ac-write-context.js";
import { assertMilestonesEnabled } from "./switch.js";
import {
  markDoneHeldLines,
  markDoneSummaryLines,
  markDoneWarningLines,
  settledIssueLine,
  type MarkDoneWarningText,
} from "./text.js";
import { lockTagScopeExclusive } from "./tag-binding.js";
import { eventRow, lockMilestone, milestoneNotFound, resolveWriteActor, type LockedMilestone, type Tx } from "./write-context.js";

/** A move the machine allows: its bus action, and whether it needs a reason. */
interface AllowedMove {
  readonly action: ChangeAction;
  readonly needsReason: boolean;
}

const MOVES: Readonly<Record<string, AllowedMove>> = {
  "in_progress>sign_off": { action: "signed_off", needsReason: false },
  "sign_off>in_progress": { action: "updated", needsReason: true },
  "sign_off>done": { action: "done", needsReason: false },
  "done>sign_off": { action: "reopened", needsReason: true },
};

/** How many handles a refusal names before it counts the rest. */
const NAMED_MAX = 10;

export interface MilestoneStageChanged {
  readonly id: string;
  readonly handle: string;
  readonly from: MilestoneStage;
  readonly to: MilestoneStage;
  /** The stored reason (always set on a backward move), or null. */
  readonly reason: string | null;
  /** The completion date, set by Mark done; null after any other move. */
  readonly doneAt: Date | null;
  /** The frozen record Mark done wrote; null after any other move. */
  readonly doneRecord: DoneRecord | null;
}

function cleanTarget(to: unknown): MilestoneStage {
  if (typeof to !== "string" || !MILESTONE_STAGES.some((s) => s.key === to)) {
    throw new ValidationError(
      `'to' must be one of ${MILESTONE_STAGES.map((s) => s.key).join(", ")}`,
    );
  }
  return to as MilestoneStage;
}

/** Why `from → to` is not a move, in words a person can act on. */
function moveRefusal(handle: string, from: MilestoneStage, to: MilestoneStage): ValidationError | ConflictError {
  const label = milestoneStageLabel;
  if (to === "plan") {
    return new ValidationError(`No move returns a milestone to Plan: ${handle}'s original plan is recorded once.`);
  }
  if (from === "plan") {
    return new ValidationError(`${handle} is in Plan. Start it first; it then moves to Sign off from In progress.`);
  }
  if (from === to) {
    return from === "done"
      ? new ConflictError(`${handle} is already Done. Reopen the milestone to change this.`, MILESTONE_DONE_CODE)
      : new ValidationError(`${handle} is already in ${label(from)}.`);
  }
  const next = Object.keys(MOVES)
    .filter((k) => k.startsWith(`${from}>`))
    .map((k) => label(k.split(">")[1]));
  return new ValidationError(
    `${handle} can't move from ${label(from)} to ${label(to)}. From ${label(from)} it can move to ${next.join(" or ")}.`,
  );
}

function reasonRefusal(handle: string, from: MilestoneStage): ValidationError {
  const act = from === "done" ? `Reopening ${handle}` : `Moving ${handle} back to In progress`;
  return new ValidationError(`${act} needs a reason: say why, so the history explains it.`, REOPEN_NEEDS_REASON_CODE);
}

function named(handles: readonly string[]): string {
  const shown = handles.slice(0, NAMED_MAX).join(", ");
  return handles.length > NAMED_MAX ? `${shown} and ${handles.length - NAMED_MAX} more` : shown;
}

// ── Mark done's conditions ──────────────────────────────────────────────────

interface Readiness {
  readonly specsNotDone: Array<{ handle: string; title: string; status: string }>;
  readonly acsNotAccepted: Array<{ seq: number; statement: string }>;
  readonly liveSpecs: Array<{ id: string; handle: string; status: string }>;
  readonly acCount: number;
}

/** dec-6: what holds Mark done (live member Specs not Done, ACs not accepted), and what it reads to warn. */
async function readReadiness(
  reader: Pick<Tx, "select">,
  memexId: string,
  m: { id: string; tagId: string },
): Promise<Readiness> {
  const live = await reader
    .select({ id: documents.id, handle: documents.handle, title: documents.title, status: documents.status })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, m.tagId),
        eq(documents.docType, "spec"),
        isNull(documents.archivedAt),
      ),
    )
    .orderBy(asc(documents.handle));
  const acs = await reader
    .select({ seq: milestoneAcs.seq, statement: milestoneAcs.statement, acceptedAt: milestoneAcs.acceptedAt })
    .from(milestoneAcs)
    // spec-608 dec-2: a removed AC holds nothing, and is not an AC for the no-ACs warning.
    .where(and(eq(milestoneAcs.milestoneId, m.id), eq(milestoneAcs.memexId, memexId), eq(milestoneAcs.status, "active")))
    .orderBy(asc(milestoneAcs.seq));
  const byHandle = (a: { handle: string }, b: { handle: string }) =>
    a.handle.localeCompare(b.handle, "en", { numeric: true });
  return {
    specsNotDone: live
      .filter((s) => s.status !== "done")
      .map(({ handle, title, status }) => ({ handle, title, status }))
      .sort(byHandle),
    acsNotAccepted: acs.filter((a) => a.acceptedAt === null).map(({ seq, statement }) => ({ seq, statement })),
    liveSpecs: live.map(({ id, handle, status }) => ({ id, handle, status })),
    acCount: acs.length,
  };
}

function notReadyRefusal(handle: string, r: Readiness): ValidationError | null {
  const lines: string[] = [];
  if (r.specsNotDone.length > 0) {
    const n = r.specsNotDone.length;
    lines.push(`${n} Spec${n === 1 ? " is" : "s are"} not Done: ${named(r.specsNotDone.map((s) => s.handle))}`);
  }
  if (r.acsNotAccepted.length > 0) {
    const n = r.acsNotAccepted.length;
    lines.push(
      `${n} milestone AC${n === 1 ? " is" : "s are"} not accepted: ${named(r.acsNotAccepted.map((a) => `ac-${a.seq}`))}`,
    );
  }
  if (lines.length === 0) return null;
  return new ValidationError(
    `${handle} can't be marked done yet:\n${lines.map((l) => `- ${l}`).join("\n")}`,
    MILESTONE_NOT_READY_CODE,
  );
}

/** The confirm step's read for Mark done (dec-6): what holds it, and what it should warn about. */
export interface MarkDoneCheck {
  readonly handle: string;
  readonly stage: MilestoneStage;
  /** True when the milestone is in Sign off and nothing below holds Mark done. */
  readonly ready: boolean;
  /** Live (not archived) member Specs that are not Done; each holds Mark done. */
  readonly specsNotDone: ReadonlyArray<{ handle: string; title: string; status: string }>;
  /** Milestone ACs not yet accepted; each holds Mark done. */
  readonly acsNotAccepted: ReadonlyArray<{ seq: number; statement: string }>;
  /** dec-6: never block, but the confirm dialog warns first, naming them. */
  readonly warnings: {
    readonly openIssues: ReadonlyArray<{ issue: string; onSpec: string; title: string }>;
    readonly noAcs: boolean;
  };
  /** The dialog's summary lines (markDoneSummaryLines); empty outside Sign off. */
  readonly summary: string[];
  /** The warning Alert's words (markDoneWarningLines); null when there is nothing to warn about. */
  readonly warningText: MarkDoneWarningText | null;
  /** What holds Mark done, one line each (markDoneHeldLines); empty when ready. */
  readonly heldLines: string[];
}

/**
 * The confirm dialog's summary, from the Sign off view's own parts (stage-reads.ts), so it
 * counts exactly what the page shows. Only the members' phases matter to the issue rows.
 */
async function readMarkDoneSummary(
  tx: Tx,
  memexId: string,
  m: { id: string; tagId: string; stage: MilestoneStage },
  liveSpecs: Readiness["liveSpecs"],
): Promise<string[]> {
  if (m.stage !== "sign_off") return [];
  const members = liveSpecs.map((s) => ({ ...s, title: "", boardKey: null, pausedAt: null }));
  const parts = await readStageParts(tx, memexId, m, members);
  const acs = await tx
    .select({ acceptedAt: milestoneAcs.acceptedAt, exception: milestoneAcs.exception })
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.milestoneId, m.id), eq(milestoneAcs.memexId, memexId), eq(milestoneAcs.status, "active")));
  const view = signOffView(parts, members, acs, new Map(), new Date());
  const d = parts.signOff?.descoped;
  if (!view || !d) return [];
  return markDoneSummaryLines({
    specsDone: d.live.filter((s) => s.status === "done" && !s.doneBeforeStart).length,
    acs: acs.length,
    acsAccepted: acs.filter((a) => a.acceptedAt !== null).length,
    acsWithException: acs.filter((a) => a.acceptedAt !== null && a.exception !== null).length,
    wontDo: d.wontDo.length,
    moved: d.moved.length,
    removed: d.removed.length,
    archivedElsewhere: d.archivedElsewhere.length,
    settledIssues: view.issues.filter((i) => i.state !== "open").map(settledIssueLine),
  });
}

/**
 * Mark done's confirm read: whether it can go ahead, what holds it, and the dec-6
 * warnings (open issues on member Specs, no milestone ACs). A plain read: no lock and no
 * write. Not-found for an absent, archived or another Memex's milestone; the Milestones-off
 * refusal while the switch is off.
 */
export async function getMarkDoneCheck(memexId: string, handle: string): Promise<MarkDoneCheck> {
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    // One read-only transaction, so the summary, the warning and what holds Mark done are
    // one snapshot (and one pooled connection).
    return db.transaction(async (tx) => {
      const [m] = await tx
        .select({ id: milestones.documentId, handle: documents.handle, tagId: milestones.tagId, stage: milestones.stage })
        .from(milestones)
        .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
        .where(
          and(
            eq(milestones.memexId, memexId),
            eq(documents.docType, "milestone"),
            eq(documents.handle, handle),
            isNull(documents.archivedAt),
          ),
        );
      if (!m) throw milestoneNotFound(handle);
      const r = await readReadiness(tx, memexId, m);
      // The issues the Sign off view lists: only on Specs in Build, Verify or Done (ac-1), so
      // the confirm dialog's warning names exactly what the page's callout counts.
      const issueSpecs = r.liveSpecs.filter((s) => ISSUE_PHASES.includes(s.status));
      const openIssues = await readOpenIssues(tx, memexId, issueSpecs);
      const noAcs = r.acCount === 0;
      const check = { handle: m.handle, stage: m.stage, specsNotDone: r.specsNotDone, acsNotAccepted: r.acsNotAccepted };
      return {
        ...check,
        ready: m.stage === "sign_off" && r.specsNotDone.length === 0 && r.acsNotAccepted.length === 0,
        warnings: { openIssues, noAcs },
        summary: await readMarkDoneSummary(tx, memexId, m, r.liveSpecs),
        warningText: markDoneWarningLines(openIssues, noAcs),
        heldLines: markDoneHeldLines(check),
      };
    });
  });
}

// ── the move ────────────────────────────────────────────────────────────────

type Applied = Pick<MilestoneStageChanged, "doneAt" | "doneRecord">;

/** A timestamptz as an ISO string in UTC at full (microsecond) precision; a JS Date keeps only milliseconds. */
const isoUtc = (expr: SQL) => sql<string>`to_char(${expr} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Mark done: refuse unless ready, then write the stage, done_at, done_record and the row. */
async function applyMarkDone(tx: Tx, memexId: string, m: LockedMilestone, write: StageWrite): Promise<Applied> {
  const refusal = notReadyRefusal(m.handle, await readReadiness(tx, memexId, m));
  if (refusal) throw refusal;
  // done_at is set to now(), the transaction's start time, in SQL (as Start sets started_at),
  // so it equals the history row's created_at to the microsecond. The record carries the
  // same instant as an ISO string at full precision; the time arithmetic needs only ms.
  const [{ iso }] = (await tx.execute(sql`SELECT ${isoUtc(sql`now()`)} AS iso`)) as unknown as Array<{ iso: string }>;
  const record = await buildDoneRecord(tx, memexId, m, { at: new Date(iso), iso });
  const doneAt = await write.stage({ stage: "done", doneAt: sql`now()`, doneRecord: doneRecordColumn.write(record) });
  await write.event({ stage: "sign_off" }, { stage: "done", doneAt: record.doneAt, record });
  return { doneAt, doneRecord: record };
}

/** The two writes every move makes, bound to its milestone, actor and reason. */
interface StageWrite {
  /** Updates the milestones row; returns its done_at as written. */
  stage(set: { stage: MilestoneStage; doneAt?: SQL | null; doneRecord?: object | null }): Promise<Date | null>;
  event(from: Record<string, unknown>, to: Record<string, unknown>): Promise<void>;
}

/**
 * Move a started milestone along the machine above. `reason` is required (non-blank,
 * capped at MILESTONE_MOVE_REASON_MAX) on Back to In progress and Reopen, and stored when
 * given on a forward move. Throws ValidationError for a refused move (REOPEN_NEEDS_REASON_CODE
 * for a missing reason) or an archived milestone (MILESTONE_ARCHIVED_CODE, spec-599),
 * NotFoundError for an absent or another Memex's milestone, and the Milestones-off refusal
 * while the switch is off.
 */
export async function changeMilestoneStage(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  to: MilestoneStage,
  reason?: string,
): Promise<Mutated<MilestoneStageChanged>> {
  const target = cleanTarget(to);
  const why = cleanMoveReason(reason);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    // People only (dec-7, s-3): stage moves have no MCP path, and the service refuses any
    // channel but the milestone page's as well, before the transaction opens (std-53).
    assertFromMilestonePage(actor, "Moving a milestone between stages");
    return mutate(
      ctx,
      (r: MilestoneStageChanged) => ({
        memexId,
        docId: r.id,
        entity: "milestone",
        action: (MOVES[`${r.from}>${r.to}`] as AllowedMove).action,
        payload: { handle: r.handle, from: r.from, to: r.to },
      }),
      () =>
        db.transaction(async (tx): Promise<MilestoneStageChanged> => {
          if (target === "done") await lockTagScopeExclusive(tx, memexId);
          const m = await lockMilestone(tx, memexId, handle);
          const move = MOVES[`${m.stage}>${target}`];
          if (!move) throw moveRefusal(m.handle, m.stage, target);
          if (move.needsReason && why === null) throw reasonRefusal(m.handle, m.stage);

          const write: StageWrite = {
            stage: async (set) => {
              const [row] = await tx
                .update(milestones)
                .set(set)
                .where(and(eq(milestones.documentId, m.id), eq(milestones.memexId, memexId), eq(milestones.stage, m.stage)))
                .returning({ doneAt: milestones.doneAt });
              return row?.doneAt ?? null;
            },
            event: async (from, toValue) => {
              await tx.insert(milestoneEvents).values(eventRow(memexId, m, actor, "stage_changed", { from, to: toValue, reason: why }));
            },
          };
          const applied = await applyMove(tx, memexId, m, target, write);
          return { id: m.id, handle: m.handle, from: m.stage, to: target, reason: why, ...applied };
        }),
    );
  });
}

async function applyMove(
  tx: Tx,
  memexId: string,
  m: LockedMilestone,
  to: MilestoneStage,
  write: StageWrite,
): Promise<Applied> {
  if (to === "done") return applyMarkDone(tx, memexId, m, write);
  if (m.stage === "done") {
    // Reopen: the current completion is cleared; its record stays in its history row.
    const [prev] = await tx
      .select({ doneAt: isoUtc(sql`${milestones.doneAt}`) })
      .from(milestones)
      .where(and(eq(milestones.documentId, m.id), eq(milestones.memexId, memexId)));
    await write.stage({ stage: to, doneAt: null, doneRecord: null });
    await write.event({ stage: "done", doneAt: prev?.doneAt ?? null }, { stage: to });
    return { doneAt: null, doneRecord: null };
  }
  await write.stage({ stage: to });
  await write.event({ stage: m.stage }, { stage: to });
  return { doneAt: null, doneRecord: null };
}
