// spec-592 t-3 — pausing and unpausing a milestone (dec-3, dec-5, dec-6).
//
// A pause sits BESIDE the stage and moves nothing: no stage, rank or membership changes,
// and Start, Mark done and the backward moves ignore it (dec-5 §3). It gates no agent
// call either (the workable gate checks Specs only); only the Specs paused with it stop
// agents, through their own spec-589 pauses.
//
// ── Where it lives (dec-3) ──
//
//   documents.paused_at   the milestone's own flag (0169, shared with Specs). A re-pause
//                         keeps the open pause's start (COALESCE), as for a Spec.
//   milestone_events      a `paused` / `unpaused` row per act: the reason (required by
//                         0175's CHECK), the std-32 columns, and to_value
//                         `{ specs: [handles] }` — the Specs paused (or unpaused) WITH it.
//                         The reads (list-reads.ts pauseEventSql) take who and why from the
//                         row that opened the current pause, and the unpause offer from the
//                         to_value.specs of every row since paused_at.
//
// `specs` names member Specs to pause (or unpause) in the SAME transaction, each an
// ordinary spec-589 pause through spec-pause.ts's in-transaction step: documents.paused_at
// plus a spec_lifecycle_events row (dec-5 §1). A Spec already paused (on pause) or not
// paused (on unpause) is skipped, not re-paused, and is left off the milestone's row, so a
// Spec paused separately is never offered back for the milestone's unpause. Nothing is
// paused by default: an agent that has not been told which Specs to pause passes none
// (the person's say, dec-5 §1).
//
// ── Validation first [std-53 cl-9] ──
//
// The reason and the shape of `specs` are checked before anything is read; then, from one
// plain read, the milestone (not found, Done or archived) and every named Spec (in this
// Memex, a live member, not Done). Any refusal is raised before the transaction opens, so a
// refused call writes nothing.
//
// ── The write: one transaction inside mutate() [std-8] ──
//
// Locks, in this fixed order [std-39 cl-2]:
//   1. the Memex's tag-scope advisory lock SHARED (tag-binding.ts lockTagScopeShared), as a
//      tag apply and the archive history hook take it. A pause therefore queues behind Start,
//      Mark done and createMilestone (which hold it EXCLUSIVE, then lock the milestones row
//      or a Spec's row) BEFORE it holds anything they want, and beside a tag apply (SHARED
//      too). Without it, "a tag apply holds a Spec row, waits for this lock; Start holds it,
//      waits for the milestones row; the pause holds that, waits for the Spec row" is a cycle;
//   2. the milestones row FOR NO KEY UPDATE (as lockMilestone);
//   3. the documents rows — the milestone's own and the named Specs' — FOR UPDATE, in ONE
//      statement ORDER BY id, the order placeSpecs, `milestone order` and 0165 lock documents
//      in, so no two of them can each hold a row the other wants. FOR UPDATE (not NO KEY), so
//      the spec-589 step that re-locks each Spec row never has to upgrade a lock.
// Outputs and to_value.specs are in numeric handle order (spec-2 before spec-10), sorted
// apart from the lock order. Then ONE clock_timestamp() for every row it writes: the
// milestone's paused_at, its event's created_at and each Spec's pause, so the read's
// "current pause" (rows at or after paused_at) starts at this row.
//
// The plan the bus keys were built from is re-derived under the locks. If a concurrent act
// changed it (a Spec paused meanwhile, the milestone unpaused or marked Done), the
// transaction is rolled back having written nothing and the act is planned again from a
// fresh read, so the events emitted always name exactly what changed.
//
// ── Why not lockMilestone ──
//
// write-context.ts's lockMilestone treats an archived milestone as absent. An unpause is
// never refused (dec-5 §3, ac-19), so a pause left on an archived milestone must still be
// clearable; this module therefore takes the same FOR NO KEY UPDATE lock on the same row
// without the archived filter, and refuses an archived pause itself, by name.
//
// ── Bus and usage events ──
//
// mutate() emits milestone/paused or milestone/unpaused (payload `{ specCount }` only:
// the payload becomes the usage event's props, which carry neither the handle nor the
// reason, std-35), plus document/updated for each Spec the act changed. An unpause of a
// milestone that is not paused emits no milestone event; with no Spec to unpause either,
// it is the spec-589 no-op shape: nothing written, nothing emitted.

import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  MILESTONE_ARCHIVED_CODE,
  MILESTONE_DONE_CODE,
  MILESTONE_PAUSE_REASON_CODE,
  MILESTONE_PAUSE_SPECS_CODE,
  MILESTONE_PAUSE_SPECS_MAX,
} from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents, milestones, type MilestoneStage } from "../../db/schema.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { mutate, type ChangeKey, type Mutated } from "../mutate.js";
import {
  PAUSE_REASON_MAX_LENGTH,
  pauseSpecInTx,
  unpauseSpecInTx,
  type PauseCtx,
} from "../spec-pause.js";
import { assertMilestonesEnabled } from "./switch.js";
import { lockTagScopeShared } from "./tag-binding.js";
import { eventRow, milestoneNotFound, resolveWriteActor, type Tx, type WriteActor } from "./write-context.js";

// The cap and the refusal codes live in @memex/shared, beside MILESTONE_DONE_CODE, so the
// page and the MCP schema read the same values the service refuses with (std-50). The
// barrel re-exports them for the server's surfaces.
export { MILESTONE_ARCHIVED_CODE, MILESTONE_PAUSE_REASON_CODE, MILESTONE_PAUSE_SPECS_CODE, MILESTONE_PAUSE_SPECS_MAX };

const SPEC_HANDLE = /^spec-[1-9][0-9]{0,8}$/;
const MILESTONE_HANDLE = /^ms-[1-9][0-9]{0,8}$/;
/** How often a plan overtaken by a concurrent act is made again before giving up. */
const PLAN_ATTEMPTS = 3;

type Act = "pause" | "unpause";

/** What a pause or unpause takes. Both fields are checked here: callers pass them as received. */
export interface MilestonePauseInput {
  /** Required, 1–280 characters after trimming (PAUSE_REASON_MAX_LENGTH). */
  readonly reason?: unknown;
  /** Member Specs (spec-N) to pause or unpause with it; none when absent. */
  readonly specs?: unknown;
}

/** The milestone_events row an act wrote. */
export interface MilestonePauseEvent {
  readonly id: string;
  readonly kind: "paused" | "unpaused";
  readonly at: Date;
  readonly reason: string;
  /** Its to_value.specs: the Specs paused (or unpaused) with it, in handle order. */
  readonly specs: readonly string[];
}

/** What a pause or unpause did. */
export interface MilestonePauseAct {
  readonly id: string;
  readonly handle: string;
  /** documents.paused_at after the act: the open pause's start (a re-pause keeps it); null when not paused. */
  readonly pausedAt: Date | null;
  /** The row written; null when the milestone itself did not change (an unpause of one not paused). */
  readonly event: MilestonePauseEvent | null;
  /** The Specs this act paused (or unpaused), in handle order. */
  readonly specs: readonly string[];
  /** Named Specs left as they were: already paused (on pause) or not paused (on unpause). */
  readonly skipped: readonly string[];
  /**
   * After the act, while the milestone is paused: its member Specs (live, not Done) that
   * are not paused, in board order — dec-6's flag, and the list an agent shows the person
   * before naming any in `specs` (ac-17). [] when the milestone is not paused.
   */
  readonly unpausedSpecs: readonly string[];
}

// ── Validation, hoisted above every read and write [std-53] ─────────────────────

function cleanReason(raw: unknown, act: Act): string {
  const why = typeof raw === "string" ? raw.trim() : "";
  const what = act === "pause" ? "A milestone pause" : "Unpausing a milestone";
  if (!why) {
    throw new ValidationError(
      `${what} needs a reason. It goes on the milestone's record with your name, so the next person knows why.`,
      MILESTONE_PAUSE_REASON_CODE,
    );
  }
  if (why.length > PAUSE_REASON_MAX_LENGTH) {
    throw new ValidationError(
      `${act === "pause" ? "A milestone pause" : "An unpause"} reason must be ${PAUSE_REASON_MAX_LENGTH} characters or fewer (got ${why.length}).`,
      MILESTONE_PAUSE_REASON_CODE,
    );
  }
  return why;
}

/** `specs` as distinct spec-N handles, first mention first; [] when absent. */
function cleanSpecs(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ValidationError("'specs' must be a list of Spec handles (spec-N).", MILESTONE_PAUSE_SPECS_CODE);
  }
  if (raw.length > MILESTONE_PAUSE_SPECS_MAX) {
    throw new ValidationError(
      `'specs' names at most ${MILESTONE_PAUSE_SPECS_MAX} Specs (got ${raw.length}).`,
      MILESTONE_PAUSE_SPECS_CODE,
    );
  }
  // A constant message: the caller's input is not echoed back.
  if (raw.some((h) => typeof h !== "string" || !SPEC_HANDLE.test(h))) {
    throw new ValidationError("Name each Spec in 'specs' by its handle, spec-N.", MILESTONE_PAUSE_SPECS_CODE);
  }
  return [...new Set(raw as string[])];
}

// ── The reads a plan is made from (plain, then again under the locks) ───────────

interface MilestoneState {
  readonly id: string;
  readonly handle: string;
  readonly tagId: string;
  readonly stage: MilestoneStage;
  readonly archived: boolean;
  readonly pausedAt: Date | null;
}

interface NamedSpec {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly archived: boolean;
  readonly paused: boolean;
  readonly member: boolean;
}

type Reader = Pick<Tx, "select">;

/**
 * The milestone `handle` names in this Memex, archived or not. With `lock`, its milestones
 * row is locked FOR NO KEY UPDATE; its documents row is locked by lockDocumentRows.
 */
async function readMilestone(reader: Reader, memexId: string, handle: string, lock = false): Promise<MilestoneState> {
  if (!MILESTONE_HANDLE.test(handle)) throw milestoneNotFound(handle);
  const base = reader
    .select({ id: milestones.documentId, handle: documents.handle, tagId: milestones.tagId, stage: milestones.stage })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .where(and(eq(milestones.memexId, memexId), eq(documents.docType, "milestone"), eq(documents.handle, handle)));
  // The milestones row first, FOR NO KEY UPDATE as every milestone write takes it.
  const [head] = lock ? await base.for("no key update", { of: milestones }) : await base;
  if (!head) throw milestoneNotFound(handle);
  const [row] = await reader
    .select({ archivedAt: documents.archivedAt, pausedAt: documents.pausedAt })
    .from(documents)
    .where(and(eq(documents.id, head.id), eq(documents.memexId, memexId)));
  if (!row) throw milestoneNotFound(handle);
  return { ...head, archived: row.archivedAt !== null, pausedAt: row.pausedAt };
}

/** The named Specs of this Memex, in numeric handle order (spec-2 before spec-10). */
async function readNamedSpecs(
  reader: Reader,
  memexId: string,
  tagId: string,
  handles: readonly string[],
): Promise<NamedSpec[]> {
  if (handles.length === 0) return [];
  const query = reader
    .select({
      id: documents.id,
      handle: documents.handle,
      status: documents.status,
      archived: sql<boolean>`${documents.archivedAt} IS NOT NULL`,
      paused: sql<boolean>`${documents.pausedAt} IS NOT NULL`,
      // Qualified by hand: inside a subquery, Drizzle's bare column names would bind to dt.
      member: sql<boolean>`EXISTS (SELECT 1 FROM document_tags dt
                                    WHERE dt.memex_id = "documents"."memex_id"
                                      AND dt.tag_id = ${tagId}::uuid
                                      AND dt.document_id = "documents"."id")`,
    })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, "spec"), inArray(documents.handle, [...handles])))
    // The order outputs and to_value.specs take: length first, so spec-N sorts by number.
    // Locking is lockDocumentRows' job, in id order.
    .orderBy(sql`char_length(${documents.handle})`, sql`${documents.handle} COLLATE "C"`);
  return query;
}

/**
 * Lock the milestone's documents row and the named Specs' rows FOR UPDATE in one statement,
 * ORDER BY id: the order every multi-row documents lock takes (placeSpecs, `milestone order`,
 * 0165), so this lock and theirs queue rather than cross.
 */
async function lockDocumentRows(tx: Tx, memexId: string, milestoneId: string, handles: readonly string[]): Promise<void> {
  const named =
    handles.length > 0
      ? sql`OR (doc_type = 'spec' AND handle IN (${sql.join(handles.map((h) => sql`${h}`), sql`, `)}))`
      : sql``;
  await tx.execute(sql`
    SELECT id FROM documents
     WHERE memex_id = ${memexId}::uuid AND (id = ${milestoneId}::uuid ${named})
     ORDER BY id
       FOR UPDATE`);
}

// ── The plan ─────────────────────────────────────────────────────────────────

interface Plan {
  /** Whether the milestone itself changes (always on a pause: a re-pause writes a new row). */
  readonly milestoneChanges: boolean;
  /** The Specs the act changes, in handle order. */
  readonly act: readonly NamedSpec[];
  /** Named Specs left as they are. */
  readonly skipped: readonly string[];
}

/** Why the milestone can't take this act, or null. Unpause is never refused (dec-5 §3). */
function milestoneRefusal(m: MilestoneState, act: Act): Error | null {
  if (act === "unpause") return null;
  if (m.archived) {
    // spec-603 t-8 (spec-592 issue-4): a milestone has no restore (archive-guard.ts), so the
    // refusal says why and asks nothing a person cannot do.
    return new ValidationError(
      `${m.handle} is archived, so it can't be paused: an archived milestone is kept as it was.`,
      MILESTONE_ARCHIVED_CODE,
    );
  }
  if (m.stage === "done") {
    return new ConflictError(`${m.handle} is Done, so it can't be paused. Reopen it first.`, MILESTONE_DONE_CODE);
  }
  return null;
}

/** Why each named Spec can't go with the milestone, one line each; a handle not in this Memex is not found. */
function specRefusal(m: MilestoneState, handles: readonly string[], named: readonly NamedSpec[], act: Act): Error | null {
  const byHandle = new Map(named.map((s) => [s.handle, s]));
  const missing = handles.find((h) => !byHandle.has(h));
  // std-7: another Memex's Spec, or none, is the same plain not-found.
  if (missing) return new NotFoundError(`Spec ${missing} not found`);
  const lines = named.flatMap((s) => {
    if (s.archived) return [`${s.handle} is archived, so it isn't counted in ${m.handle}`];
    if (!s.member) return [`${s.handle} is not in ${m.handle}`];
    if (s.status === "done") return [`${s.handle} is Done; Done Specs are not ${act === "pause" ? "paused" : "unpaused"} with a milestone`];
    return [];
  });
  if (lines.length === 0) return null;
  const verb = act === "pause" ? "paused" : "unpaused";
  return new ValidationError(
    `Nothing was ${verb}. Each Spec named must be a live member of ${m.handle} and not Done:\n${lines.map((l) => `- ${l}`).join("\n")}`,
    MILESTONE_PAUSE_SPECS_CODE,
  );
}

function makePlan(m: MilestoneState, handles: readonly string[], named: readonly NamedSpec[], act: Act): Plan {
  const refusal = milestoneRefusal(m, act) ?? specRefusal(m, handles, named, act);
  if (refusal) throw refusal;
  const changes = (s: NamedSpec) => (act === "pause" ? !s.paused : s.paused);
  return {
    milestoneChanges: act === "pause" || m.pausedAt !== null,
    act: named.filter(changes),
    skipped: named.filter((s) => !changes(s)).map((s) => s.handle),
  };
}

function samePlan(a: Plan, b: Plan): boolean {
  const ids = (p: Plan) => p.act.map((s) => s.id).join(",");
  return a.milestoneChanges === b.milestoneChanges && ids(a) === ids(b) && a.skipped.join(",") === b.skipped.join(",");
}

/** Thrown inside the transaction when a concurrent act overtook the plan; it rolls back and is planned again. */
class PlanOvertaken extends Error {
  constructor() {
    super("the plan was overtaken by a concurrent act");
  }
}

// ── The bus keys [std-8] ─────────────────────────────────────────────────────

function keysFor(memexId: string, m: MilestoneState, plan: Plan, act: Act): ChangeKey[] {
  const action = act === "pause" ? "paused" : "unpaused";
  const milestoneKey: ChangeKey[] = plan.milestoneChanges
    ? [{ memexId, docId: m.id, entity: "milestone", action, narrative: `${action} ${m.handle}`, payload: { specCount: plan.act.length } }]
    : [];
  return [
    ...milestoneKey,
    ...plan.act.map(
      (s): ChangeKey => ({
        memexId,
        docId: s.id,
        entity: "document",
        action: "updated",
        narrative: `${action} ${s.handle} with ${m.handle}`,
        payload: { paused: act === "pause" },
      }),
    ),
  ];
}

// ── The transaction ──────────────────────────────────────────────────────────

/** Member Specs (live, not Done) not paused, in board order: dec-6's flag. */
async function readUnpausedMembers(tx: Tx, memexId: string, tagId: string): Promise<string[]> {
  const rows = await tx
    .select({ handle: documents.handle })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, tagId),
        eq(documents.docType, "spec"),
        sql`${documents.archivedAt} IS NULL`,
        sql`${documents.status} <> 'done'`,
        sql`${documents.pausedAt} IS NULL`,
      ),
    )
    // Board order, as the list read's unpaused_specs (board_key by bytes, then id).
    .orderBy(sql`${documents.boardKey} COLLATE "C"`, asc(documents.id));
  return rows.map((r) => r.handle);
}

interface Attempt {
  readonly memexId: string;
  readonly handle: string;
  readonly handles: readonly string[];
  readonly why: string;
  readonly act: Act;
  readonly actor: WriteActor;
}

/**
 * The locks, in the header's order (the tag-scope lock SHARED, the milestones row, then the
 * documents rows by id); then the plan made again from what they hold, and the act's one
 * timestamp. Throws PlanOvertaken when it is not the plan the keys were built from — a
 * refusal under the locks included, so the fresh read words it.
 */
async function lockAndReplan(tx: Tx, a: Attempt, planned: Plan): Promise<{ m: MilestoneState; at: SQL }> {
  await lockTagScopeShared(tx, a.memexId);
  const head = await readMilestone(tx, a.memexId, a.handle, true);
  await lockDocumentRows(tx, a.memexId, head.id, a.handles);
  // Read again under the locks: the documents values above were read before their lock.
  const m = await readMilestone(tx, a.memexId, a.handle);
  const named = await readNamedSpecs(tx, a.memexId, m.tagId, a.handles);
  let plan: Plan;
  try {
    plan = makePlan(m, a.handles, named, a.act);
  } catch {
    throw new PlanOvertaken();
  }
  if (!samePlan(plan, planned)) throw new PlanOvertaken();
  const [stamp] = (await tx.execute(sql`SELECT clock_timestamp()::text AS at`)) as unknown as Array<{ at: string }>;
  return { m, at: sql`${stamp!.at}::timestamptz` };
}

/** One attempt: the plain read and its plan, then the transaction that writes exactly that plan. */
async function attemptAct(ctx: PauseCtx, a: Attempt): Promise<Mutated<MilestonePauseAct>> {
  const { memexId, act, why, actor } = a;
  const seen = await readMilestone(db, memexId, a.handle);
  const plan = makePlan(seen, a.handles, await readNamedSpecs(db, memexId, seen.tagId, a.handles), act);
  if (!plan.milestoneChanges && plan.act.length === 0) return noOp(ctx, memexId, seen, plan);
  const acted = plan.act.map((s) => s.handle);
  const kind = act === "pause" ? "paused" : "unpaused";
  return mutate(ctx, keysFor(memexId, seen, plan, act), () =>
    db.transaction(async (tx): Promise<MilestonePauseAct> => {
      const { m, at } = await lockAndReplan(tx, a, plan);
      let pausedAt = m.pausedAt;
      let event: MilestonePauseEvent | null = null;
      if (plan.milestoneChanges) {
        // COALESCE keeps an open pause's start; a first pause's paused_at IS its row's time.
        const [doc] = await tx
          .update(documents)
          .set({ pausedAt: act === "pause" ? sql`COALESCE(${documents.pausedAt}, ${at})` : null })
          .where(and(eq(documents.id, m.id), eq(documents.memexId, memexId)))
          .returning({ pausedAt: documents.pausedAt });
        pausedAt = doc!.pausedAt;
      }
      // Each an ordinary spec-589 pause, in handle order, at the same one time (dec-5 §1).
      for (const s of plan.act) {
        const step = { memexId, docId: s.id, reason: why, actor, at };
        await (act === "pause" ? pauseSpecInTx(tx, step) : unpauseSpecInTx(tx, step));
      }
      if (plan.milestoneChanges) {
        const [row] = await tx
          .insert(milestoneEvents)
          .values({ ...eventRow(memexId, m, actor, kind, { to: { specs: acted }, reason: why }), createdAt: at })
          .returning({ id: milestoneEvents.id, createdAt: milestoneEvents.createdAt });
        event = { id: row!.id, kind, at: row!.createdAt, reason: why, specs: acted };
      }
      const unpausedSpecs = pausedAt ? await readUnpausedMembers(tx, memexId, m.tagId) : [];
      return { id: m.id, handle: m.handle, pausedAt, event, specs: acted, skipped: plan.skipped, unpausedSpecs };
    }),
  );
}

/** The spec-589 no-op shape: nothing written, nothing emitted. */
function noOp(ctx: PauseCtx, memexId: string, m: MilestoneState, plan: Plan): Promise<Mutated<MilestonePauseAct>> {
  const result: MilestonePauseAct = {
    id: m.id,
    handle: m.handle,
    pausedAt: null,
    event: null,
    specs: [],
    skipped: plan.skipped,
    unpausedSpecs: [],
  };
  // silent: nothing is written — the milestone and its Specs already are what the call
  // asks for, so there is no change for any subscriber to see [std-8 §5, as unpauseSpec].
  return mutate(
    ctx,
    { memexId, docId: m.id, entity: "milestone", action: "unpaused", narrative: `unpaused ${m.handle}` },
    async () => result,
    { silent: true },
  );
}

async function runAct(
  memexId: string,
  handle: string,
  input: MilestonePauseInput,
  ctx: PauseCtx,
  act: Act,
): Promise<Mutated<MilestonePauseAct>> {
  const why = cleanReason(input.reason, act);
  const handles = cleanSpecs(input.specs);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await attemptAct(ctx, { memexId, handle, handles, why, act, actor });
      } catch (err) {
        // Rolled back having written nothing; plan again from what is there now.
        if (!(err instanceof PlanOvertaken)) throw err;
        if (attempt >= PLAN_ATTEMPTS) {
          throw new ConflictError(`${handle} kept changing while this ${act} was being made, so nothing was written. Try again.`);
        }
      }
    }
  });
}

// ── The two acts ─────────────────────────────────────────────────────────────

/**
 * Pause a milestone, with a reason, and optionally the member Specs named in `specs`
 * (dec-3, dec-5). Refused on a Done milestone ("Reopen it first", 409 MILESTONE_DONE_CODE)
 * and an archived one ("kept as it was", 400 MILESTONE_ARCHIVED_CODE). Pausing a paused
 * milestone keeps its paused_at and writes a new `paused` row (dec-6's "Pause them").
 */
export async function pauseMilestone(
  memexId: string,
  handle: string,
  input: MilestonePauseInput,
  ctx: PauseCtx,
): Promise<Mutated<MilestonePauseAct>> {
  return runAct(memexId, handle, input, ctx, "pause");
}

/**
 * End a milestone's pause, with a reason, and optionally unpause the member Specs named in
 * `specs` (dec-5). Never refused for the milestone's state (Done and archived included).
 * On a milestone that is not paused, the named Specs that are paused are still unpaused;
 * with none, nothing is written or emitted.
 */
export async function unpauseMilestone(
  memexId: string,
  handle: string,
  input: MilestonePauseInput,
  ctx: PauseCtx,
): Promise<Mutated<MilestonePauseAct>> {
  return runAct(memexId, handle, input, ctx, "unpause");
}
