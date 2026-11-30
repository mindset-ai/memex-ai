// spec-664 t-1 (dec-1, dec-3) — marking a Spec as draft, and ready again.
//
// Draft is a FLAG beside the phase, like a draft pull request on GitHub: a person (or
// an agent a person asked) marks a Spec in any phase as draft, and marks it ready again.
// Neither act moves the phase. dec-3: it is a label only — it is shown, filterable and
// on the record, and it gates nothing, so no other module reads it to decide anything.
//
// ── Where the state lives ──
//
//   documents.draft_at / draft_by_user_id / draft_by_name / draft_channel
//     the flag and WHO / WHEN / HOW set it [std-32], set together on `markSpecDraft`
//     and cleared together on `markSpecReady` (CHECK documents_draft_attribution_together).
//   activity_log
//     each act is one mutate() [std-8], so its document/updated event (with a purpose-
//     built narrative and `{ draft }` payload) reaches every open page and the feed.
//
// ── Idempotent, and silent when nothing changes ──
//
// Marking a draft Spec draft, or a ready one ready, writes nothing and emits nothing
// (the restoreDoc / unpause shape [std-8 §5]); the result says so with `changed: false`,
// so a caller can answer "already a draft" instead of claiming an act. The check runs
// again under the row lock, so a race between two people ends in one act, not two.
//
// ── What this module does NOT do ──
//
// Authorise. Marking a Spec draft or ready is an ordinary Spec edit: org membership
// [std-4], enforced where the call arrives (REST `requireMemexId`, the MCP / in-app
// agent write gate). The service scopes every read and write to the named Memex, so a
// document outside it is a NotFoundError [std-7], never a write.
//
// And it never runs as a side effect [ac-11]: only the two acts below write draft_*.

import { and, eq, sql } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, type Doc } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { resolveActorColumns } from "./actor.js";
import { mutate, type ChangeKey, type Mutated, type RequestCtx } from "./mutate.js";

/**
 * The ctx both acts take: a RequestCtx whose channel is REQUIRED [std-32] — the flag's
 * draft_channel column is NOT NULL while the flag is set, so a caller that has not
 * threaded its surface fails to compile rather than being recorded under a default.
 */
export type DraftCtx = RequestCtx & { readonly channel: NonNullable<RequestCtx["channel"]> };

/** What a mark-draft or mark-ready did. */
export interface DraftActResult {
  /** The Spec row after the act (unchanged when `changed` is false). */
  readonly doc: Doc;
  /** False when the Spec already was what the call asked for: nothing was written. */
  readonly changed: boolean;
}

type DraftAct = "draft" | "ready";

/**
 * The Spec an act targets, read within the named Memex. Another Memex's document, or one
 * that does not exist, is a NotFoundError [std-7]. Only Specs carry the flag.
 */
async function findSpec(memexId: string, docId: string, act: DraftAct): Promise<Doc> {
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.memexId, memexId)),
  });
  if (!doc) throw new NotFoundError(`Document ${docId} not found`);
  if (doc.docType !== "spec") {
    // No Spec handle in this text: it reaches agents in arbitrary codebases [per std-22].
    throw new ValidationError(
      `Only a Spec can be marked ${act === "draft" ? "as draft" : "ready"}; ${doc.handle} is a ${doc.docType}.`,
    );
  }
  return doc;
}

/** The one bus key each act emits: the Spec changed [std-8]. */
function draftKey(memexId: string, doc: Doc, draft: boolean): ChangeKey {
  return {
    memexId,
    docId: doc.id,
    entity: "document",
    action: "updated",
    narrative: draft ? `marked ${doc.handle} as draft` : `marked ${doc.handle} as ready`,
    payload: { draft },
  };
}

/** The no-op: the Spec already is what the call asks for. Nothing written, nothing emitted. */
function noOp(ctx: DraftCtx, memexId: string, doc: Doc, draft: boolean): Promise<Mutated<DraftActResult>> {
  // silent: nothing is written, so there is no change for any subscriber to see [std-8 §5].
  return mutate(ctx, draftKey(memexId, doc, draft), async () => ({ doc, changed: false }), { silent: true });
}

/**
 * Thrown inside the transaction when the Spec turned out, under the lock, to already be
 * what the call asks for (a competing act committed first). Caught outside mutate(), so
 * the act becomes the same silent no-op as the pre-check path. Never escapes this module.
 */
class AlreadyThere extends Error {
  constructor(readonly doc: Doc) {
    super("draft flag already in the requested state");
  }
}

async function setFlag(
  memexId: string,
  docId: string,
  act: DraftAct,
  ctx: DraftCtx,
): Promise<Mutated<DraftActResult>> {
  const wantDraft = act === "draft";
  return runWithMemexId(memexId, async () => {
    const doc = await findSpec(memexId, docId, act);
    if ((doc.draftAt != null) === wantDraft) return noOp(ctx, memexId, doc, wantDraft);
    if (wantDraft && doc.archivedAt) {
      throw new ValidationError(`${doc.handle} is archived, so it can't be marked as draft. Restore it first.`);
    }
    // WHO, resolved before the transaction opens (one users lookup) [std-32].
    const actor = wantDraft ? await resolveActorColumns(ctx) : null;
    try {
      return await mutate(ctx, draftKey(memexId, doc, wantDraft), () =>
        db.transaction(async (tx) => {
          // Lock first, then re-check: the flag is what the call asks for only if no
          // competing act committed while this one waited for the row.
          const [locked] = await tx
            .select()
            .from(documents)
            .where(and(eq(documents.id, doc.id), eq(documents.memexId, memexId)))
            .for("update");
          if (!locked) throw new NotFoundError(`Document ${docId} not found`);
          if ((locked.draftAt != null) === wantDraft) throw new AlreadyThere(locked);
          const [row] = await tx
            .update(documents)
            .set(
              wantDraft
                ? {
                    draftAt: sql`clock_timestamp()`,
                    draftByUserId: actor!.actorUserId,
                    draftByName: actor!.actorName,
                    draftChannel: ctx.channel,
                  }
                : { draftAt: null, draftByUserId: null, draftByName: null, draftChannel: null },
            )
            .where(and(eq(documents.id, doc.id), eq(documents.memexId, memexId)))
            .returning();
          return { doc: row!, changed: true };
        }),
      );
    } catch (err) {
      // The transaction rolled back having written nothing; answer as the no-op it was.
      if (err instanceof AlreadyThere) return noOp(ctx, memexId, err.doc, wantDraft);
      throw err;
    }
  });
}

/**
 * Mark a Spec as draft (ac-2, ac-6). Any phase; the phase never moves. Records who, when
 * and through which surface. A Spec that is already a draft is left alone (`changed:
 * false`, nothing written). An archived Spec is refused.
 */
export function markSpecDraft(memexId: string, docId: string, ctx: DraftCtx): Promise<Mutated<DraftActResult>> {
  return setFlag(memexId, docId, "draft", ctx);
}

/**
 * Mark a Spec as ready (ac-2, ac-6): clear the draft flag and its attribution. The phase
 * never moves. A Spec that is not a draft is left alone (`changed: false`). An archived
 * Spec CAN be marked ready, so a flag left on it can still be cleared.
 */
export function markSpecReady(memexId: string, docId: string, ctx: DraftCtx): Promise<Mutated<DraftActResult>> {
  return setFlag(memexId, docId, "ready", ctx);
}
