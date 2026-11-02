// spec-590 t-9 — `milestone order` (S10; mirrors spec-455 dec-3): re-order a
// milestone's Specs within the board places they already hold. The same function backs
// the milestone page's Order of work drag, its row ⋯ menu (Move to top / up / down) and
// the MCP verb; every surface computes the new list itself and sends all of it.
//
// THE LIST. It must name exactly the milestone's members that are not Done — the live
// (non-archived) Specs carrying its bound tag, minus Done ones, which are date-ordered
// and ignore the board key (spec-455 dec-2) — each once. Anything else (missing, extra,
// duplicate, Done, unknown) is a ValidationError that names what is wrong and shows the
// current list in board order, so the caller can resend. There is no version check:
// last write wins.
//
// THE KEYS. The members' board keys, sorted by bytes (they are already ascending in
// board order), are handed out in the new order: the i-th Spec of the list takes the
// i-th key. No key is minted, so the set of keys in the Memex never changes, and no
// Spec leaves the slots the milestone already occupies: outsiders — including one
// interleaved between two members — and Done members keep their keys and their places.
// Only Specs whose key actually changes are written, and only they get spec-455's
// placed_* columns stamped (std-32), from the ctx's actor and channel.
//
// TIES (accepted, never refused). spec-455 allows two Specs to share a key (concurrent
// placements into one gap, its dec-1). Handing tied keys out in a new order still gives
// a tie, which the board orders by id, so the order of Specs WITHIN a tied run may not
// be the one asked for. Separating them would mean minting keys, which this write
// promises never to do (ac-34), and could not be done at all where an outsider shares
// the key without moving that outsider. So the tie is kept, the write is never refused
// for it, and the result's `order` reports the order the board actually shows; the
// next board placement into that gap separates the tie (spec-455 dec-4).
//
// BUS (std-8). ONE `spec_placement / updated` key, Memex-scoped, no docId, with the
// moved handles in its payload, however many Specs move — the board and the milestone
// page reload on it, and the shared non-timeline list keeps it out of the feed. A list
// that changes nothing writes nothing and emits nothing (silent mutate, as archiveDoc's
// idempotent path), decided from a read before the transaction; if a concurrent write
// makes the move a no-op between that read and the transaction, the reply says moved: []
// and the one event still goes out, as rankMilestone's does.
//
// TENANCY (std-7, std-36). Runs under the named Memex's RLS context, and every statement
// also filters on memex_id. The Milestones switch is checked first. An absent or other
// Memex's milestone is the same `Milestone ms-N not found`; an archived one is refused as
// archived (MILESTONE_ARCHIVED_CODE, spec-599 ac-17).
//
// LOCKS (std-39 cl-2, cl-8). Inside the transaction, in this order: the Memex's tag-scope
// advisory lock SHARED, then the milestone row (FOR NO KEY UPDATE, spec-591: Mark done
// holds it while it freezes the record), then the member Spec rows FOR NO KEY UPDATE in
// ONE statement ordered by id, BEFORE the membership and keys are re-read and re-checked,
// so the plan is computed from rows nobody else can move until commit. pause.ts's
// lockAndReplan takes the same order.
// Why it cannot form a cycle:
//   - placeSpecs locks its rows FOR NO KEY UPDATE too (spec-590 t-24), also in one
//     statement ordered by id; the mode conflicts with itself, so they queue, always in
//     the same order — no cycle.
//   - the tag-scope lock comes FIRST (spec-603 t-3, spec-591 issue-10). Start and Mark
//     done take it EXCLUSIVE and then the milestone row; the tag path holds ONE Spec row
//     and then takes it SHARED. When this write took the milestone row first and the lock
//     not at all, "order holds M and waits for a Spec row; the tag path holds that row and
//     waits for the lock; Mark done holds the lock and waits for M" was a cycle. Taking it
//     shared first, this write never holds M while an exclusive holder wants M, and the
//     tag path's shared request is compatible with this write's. A shared request queued
//     behind a waiting exclusive one is a soft edge Postgres's deadlock check reorders,
//     not a deadlock (pinned in order-deadlock.spec-603.integration.test.ts, both
//     interleavings).
//   - createMilestone holds the lock EXCLUSIVE and its FK checks take KEY SHARE on Specs,
//     which FOR NO KEY UPDATE does not block. That is why the mode is NO KEY UPDATE, not
//     FOR UPDATE (and why t-24 moved placeSpecs to it as well).
//   - a phase change or any other single-row writer holds one row — no cycle.
//   - spec-455's compaction (0165, board_key_compact, run by a Spec insert's trigger)
//     never waits: it TRIES the Memex's advisory lock and takes the Spec rows NOWAIT, so
//     it cannot sit in a cycle. While this write holds member rows, a compaction is
//     refused (55P03) and deferred to a later insert; while a compaction holds them, this
//     write's row-lock statement queues — holding nothing yet — until it commits.
// SPEC-455's PER-MEMEX LOCK (board_key_lock_id) is deliberately NOT taken here. placeSpecs
// needs it because it reads the whole board, plans NEW keys between neighbours it never
// locks, and only then locks the rows it writes, so a compaction committed in between
// would leave its keys planned from an order that no longer exists. This write mints no
// key: it reads the keys it writes only AFTER locking exactly those rows (READ COMMITTED,
// a fresh snapshot per statement), so a compaction either commits before that read — and
// the keys handed out are the compacted ones — or is deferred until this commits. The
// outer preview read may be stale; it decides only whether to write at all. Pinned by
// "a compaction that commits while the order waits…" in order.spec-590.integration.test.ts,
// which goes red if the plan is taken from the preview.
// The re-check is exact only for changes that take a member's row lock: going Done or
// being archived update the row itself, and a tag REMOVE must lock the Spec row too —
// t-8 makes removeTagFromDoc take lockSpecRow, and the two ship together. A Spec JOINING
// takes only its own row, which this write has not locked; a join committed before the
// re-read shows up in it and refuses the list, and one committed after leaves the new
// member at its own key, after the milestone's others (t-8's join placement).
// The UPDATE changes board_key and placed_* only (no column of a unique index), so it
// needs no stronger lock than the one already held.
//
// COST (std-39). Outside the transaction: the switch, one milestone lookup by handle,
// one member read through document_tags_memex_tag_idx. Inside: one row-lock SELECT
// over the members, the same two reads again, and one UPDATE over a VALUES list of the
// moved rows. Everything is bounded by the milestone's own size.

import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { compareBoardOrder } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestones } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import { lockTagScopeShared } from "./tag-binding.js";
import {
  assertNotDone,
  lockMilestone,
  milestoneArchived,
  milestoneNotFound,
  resolveWriteActor,
  type Tx,
} from "./write-context.js";

export interface MilestoneOrdered {
  /** The milestone's documents.id. */
  readonly id: string;
  readonly handle: string;
  /** The milestone's not-Done Specs in the board order they now hold. */
  readonly order: readonly string[];
  /** The Specs whose key changed (and whose placed_* were stamped), in the order given. */
  readonly moved: readonly string[];
}

interface Member {
  readonly id: string;
  readonly handle: string;
  readonly boardKey: string;
}

interface OrderState {
  readonly milestone: { readonly id: string; readonly handle: string };
  /** Members that are not Done, in board order. */
  readonly members: readonly Member[];
}

type Reader = Pick<Tx, "select">;

/** Input checks that need no database — hoisted above the write they protect (std-53). */
function validateList(specHandles: readonly string[]): void {
  if (!Array.isArray(specHandles)) {
    throw new ValidationError("A milestone order takes the full list of its Specs, by handle");
  }
  if (specHandles.some((h) => typeof h !== "string" || h.length === 0)) {
    throw new ValidationError("Every Spec in a milestone order must be named by handle");
  }
}

/** The live milestone and its not-Done members in board order; not-found, or archived (ac-17). */
async function readOrder(reader: Reader, memexId: string, handle: string): Promise<OrderState> {
  const [milestone] = await reader
    .select({
      id: milestones.documentId,
      handle: documents.handle,
      tagId: milestones.tagId,
      stage: milestones.stage,
      archivedAt: documents.archivedAt,
    })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .where(and(eq(milestones.memexId, memexId), eq(documents.docType, "milestone"), eq(documents.handle, handle)));
  if (!milestone) throw milestoneNotFound(handle);
  // spec-599 ac-17: an archived milestone's order of work is read-only, said as such.
  if (milestone.archivedAt !== null) throw milestoneArchived(milestone.handle);
  // spec-591 dec-9: a Done milestone's order of work is part of its record. Checked on
  // both reads, the no-op preview and the one under the Spec locks.
  assertNotDone(milestone, "the order of its Specs");
  const rows = await reader
    .select({ id: documents.id, handle: documents.handle, boardKey: documents.boardKey })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, milestone.tagId),
        eq(documents.docType, "spec"),
        isNull(documents.archivedAt),
        ne(documents.status, "done"),
      ),
    );
  // documents_spec_has_board_key: every Spec holds a key.
  const members = rows.map((r) => ({ ...r, boardKey: r.boardKey as string })).sort(compareBoardOrder);
  return { milestone: { id: milestone.id, handle: milestone.handle }, members };
}

/** Most handles one refusal line echoes back from the caller's list, before "+N more". */
const ECHO_LIMIT = 20;
/** Longest echoed handle; a longer string is cut and marked. */
const ECHO_HANDLE_MAX = 80;

/**
 * A caller-supplied handle made safe to echo: control characters (newlines included)
 * removed, so no input can forge a line of the refusal, and cut to a sane length.
 */
function echoed(handle: string): string {
  const clean = handle.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  return clean.length > ECHO_HANDLE_MAX ? `${clean.slice(0, ECHO_HANDLE_MAX)}…` : clean;
}

/** At most ECHO_LIMIT echoed handles, then a count of the rest. */
function echoList(caller: readonly string[]): string {
  const shown = caller.slice(0, ECHO_LIMIT).map(echoed);
  const rest = caller.length - shown.length;
  return [...shown, ...(rest > 0 ? [`+${rest} more`] : [])].join(", ");
}

/**
 * The refusal for a list that is not exactly the members, naming what is wrong. The
 * missing and current lists are the milestone's own handles; anything taken from the
 * caller's list is bounded and sanitised (echoList). The list's own length is bounded
 * by the surfaces (t-12, t-13).
 */
function listRefusal(state: OrderState, specHandles: readonly string[]): ValidationError | null {
  const memberHandles = new Set(state.members.map((m) => m.handle));
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const h of specHandles) (seen.has(h) ? twice : seen).add(h);
  const missing = state.members.filter((m) => !seen.has(m.handle)).map((m) => m.handle);
  const extra = [...seen].filter((h) => !memberHandles.has(h));
  if (missing.length === 0 && extra.length === 0 && twice.size === 0) return null;

  const ms = state.milestone.handle;
  const lines = [
    `The order for ${ms} must name each of its ${state.members.length} Specs that are not Done, exactly once.`,
    ...(missing.length ? [`Missing: ${missing.join(", ")}`] : []),
    ...(extra.length ? [`Not in ${ms}'s order of work (not a member, archived, or Done): ${echoList(extra)}`] : []),
    ...(twice.size ? [`Named more than once: ${echoList([...twice])}`] : []),
    `Current order: ${state.members.length ? state.members.map((m) => m.handle).join(", ") : "(none)"}`,
  ];
  return new ValidationError(lines.join("\n"));
}

/**
 * The held keys, in the new order: the i-th Spec of the list takes the i-th key. Returns
 * the Specs whose key changes, and the board order the members then hold.
 */
function planOrder(state: OrderState, specHandles: readonly string[]): { moves: Member[]; order: string[] } {
  const byHandle = new Map(state.members.map((m) => [m.handle, m]));
  const keys = state.members.map((m) => m.boardKey);
  const assigned = specHandles.map((h, i) => ({ ...(byHandle.get(h) as Member), boardKey: keys[i] }));
  const moves = assigned.filter((a) => a.boardKey !== byHandle.get(a.handle)?.boardKey);
  const order = [...assigned].sort(compareBoardOrder).map((a) => a.handle);
  return { moves, order };
}

function narrativeOf(ms: string, moved: readonly string[]): string {
  const what = moved.length <= 3 ? moved.join(", ") : `${moved.length} Specs`;
  return `reordered ${what} in ${ms}`;
}

/**
 * Re-order a milestone's not-Done Specs within the board places they already hold.
 * `specHandles` is the full new list. Throws ValidationError for a list that is not
 * exactly those Specs (showing the current list) or an archived milestone (spec-599),
 * NotFoundError for a milestone that is absent or another Memex's, and the Milestones-off
 * refusal while the switch is off. Never refuses because of keys.
 */
export async function reorderMilestoneSpecs(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  specHandles: readonly string[],
): Promise<Mutated<MilestoneOrdered>> {
  validateList(specHandles);
  const list = [...specHandles];
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const key = (r: MilestoneOrdered) => ({
      memexId,
      entity: "spec_placement" as const,
      action: "updated" as const,
      payload: { handles: [...r.moved] },
      narrative: narrativeOf(r.handle, r.moved),
    });

    // The common no-op (a drop where it already sits) is answered from a plain read,
    // with no lock, no write and no bus event.
    const seen = await readOrder(db, memexId, handle);
    const refused = listRefusal(seen, list);
    if (refused) throw refused;
    const preview = planOrder(seen, list);
    if (preview.moves.length === 0) {
      const unchanged: MilestoneOrdered = { ...seen.milestone, order: preview.order, moved: [] };
      return mutate(ctx, key, async () => unchanged, { silent: true });
    }

    const actor = await resolveWriteActor(ctx);
    return mutate(ctx, key, () =>
      db.transaction(async (tx): Promise<MilestoneOrdered> => {
        // Lock order (see LOCKS above): the tag-scope lock SHARED, the milestone row, then
        // the Spec rows. The milestone row (spec-591): Mark done holds it FOR NO KEY UPDATE
        // while it checks and freezes the record, so an order can't land between that check
        // and its commit; and a Done milestone is refused under the lock.
        await lockTagScopeShared(tx, memexId);
        assertNotDone(await lockMilestone(tx, memexId, handle), "the order of its Specs");
        // Lock the members as read, in id order, then re-read under the locks: the list
        // was checked against `seen`, so if membership has changed since, the re-check
        // below refuses with the list as it now stands.
        await tx.execute(sql`
          SELECT id FROM documents
           WHERE id IN (${sql.join(seen.members.map((m) => sql`${m.id}::uuid`), sql`, `)})
             AND memex_id = ${memexId}::uuid
           ORDER BY id
             FOR NO KEY UPDATE
        `);
        const state = await readOrder(tx, memexId, handle);
        const refusal = listRefusal(state, list);
        if (refusal) throw refusal;
        const plan = planOrder(state, list);
        if (plan.moves.length > 0) {
          const values = sql.join(
            plan.moves.map((m) => sql`(${m.id}::uuid, ${m.boardKey}::text)`),
            sql`, `,
          );
          const written = (await tx.execute(sql`
            UPDATE documents AS d
               SET board_key         = v.board_key,
                   placed_by_user_id = ${actor.actorUserId}::uuid,
                   placed_by_name    = ${actor.actorName}::text,
                   placed_at         = now(),
                   placed_channel    = ${actor.channel}::text
              FROM (VALUES ${values}) AS v(id, board_key)
             WHERE d.id = v.id
               AND d.memex_id = ${memexId}::uuid
               AND d.doc_type = 'spec'
            RETURNING d.id
          `)) as unknown as Array<{ id: string }>;
          // The rows are locked and were just re-read, so this cannot fall short; if it
          // ever does, roll the whole order back rather than leave it half applied.
          if (written.length !== plan.moves.length) {
            throw new Error(
              `milestone order for ${state.milestone.handle} wrote ${written.length} of ${plan.moves.length} Specs; rolled back`,
            );
          }
        }
        return { ...state.milestone, order: plan.order, moved: plan.moves.map((m) => m.handle) };
      }),
    );
  });
}

