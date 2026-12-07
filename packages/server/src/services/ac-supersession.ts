// spec-566 t-2 (dec-1 option C) — the supersession verb.
//
// This Spec exists because rewriting an acceptance criterion is cheaper than
// satisfying it: one untraced `ac(verb: "update")` call and the red badge is green. The
// verb here is the price. It does NOT change the criterion — it files a proposal
// that a human accepts, in the same queue standards proposals already use.
//
// ── What propose must NOT do, and why every line below is shaped by it ──
//
// If proposing moved the statement, or moved the badge, the cost would be back to
// zero and this whole Spec would be decoration. So propose writes exactly ONE row:
// a `plan_revision` comment on the criterion. The criterion's statement, status
// and verification verdict are untouched (ac-7).
//
// ── The "before" text is READ, never supplied (ac-8) ──
//
// Same guard spec-530 built for clauses: the server reads the live statement
// itself, so the accept can tell whether it moved underneath the proposal. A
// caller that could supply the "before" could forge agreement with a criterion it
// never read, and the staleness check would be comparing the proposal against
// itself. Supplying it is REFUSED rather than ignored — a silently dropped
// argument leaves the caller believing a guard ran.
//
// ── Where the proposal lives, and why the split (t-2's design point) ──
//
// The proposal is a comment targeting the criterion through `doc_comments.ac_id`
// (migration 0150). That column exists because ac-20's done-gate must NAME the
// criteria holding an unaccepted proposal — that is a QUERY, and a field a gate
// filters on is a column, not a line in a payload [per std-32]. The superseding
// DECISION is deliberately the other way round: it rides the payload, because
// nothing queries proposals BY decision — the accept addresses a proposal by its
// own id and reads the payload it already has in hand. If a reader ever needs
// "every proposal under decision X", that is the moment to promote it to a column,
// not before.

import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { acs, acParentLinks, decisions, docComments, documents } from "../db/schema.js";
import type { DocComment } from "../db/schema.js";
// Type-only, so it is erased at runtime and closes no import cycle back onto the
// AC service (which queries this module's proposals directly for the same reason).
import type { Ac } from "./acs.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "./mutate.js";
import { resolveActorColumns } from "./actor.js";
import { addAcComment, prepareAcCommentRow } from "./comments.js";
import { withSeqRetry } from "./shared/sequence.js";
import { recordLifecycleEvent } from "./lifecycle-journal.js";
import {
  buildProposalBody,
  parseAcSupersessionBody,
  type AcSupersessionProposal,
} from "./ac-supersession-body.js";

export interface ProposeAcSupersessionInput {
  memexId: string;
  acId: string;
  /**
   * The superseding decision — MANDATORY [dec-6]. Resolved from a canonical
   * `…/specs/spec-N/decisions/dec-M` ref at the MCP boundary [per std-10]; this
   * layer takes the resolved id.
   */
  decisionId: string;
  /** The replacement text, rewritten in place on accept [spec-583 dec-5]. Omit to retire the criterion with no replacement. */
  proposedStatement?: string | null;
  rationale?: string;
  /** spec-669 dec-8: the one-line reason the Inbox row shows (required by the tool's propose verb). */
  reason?: string | null;
  authorName?: string;
}

/**
 * The open (unaccepted) supersession proposal on a criterion, or null.
 *
 * One at a time, by construction — `proposeAcSupersession` refuses a second while
 * one is open. That is what lets ac-20's refusal name a single criterion and a
 * single clearing call rather than an ambiguous list.
 */
export async function findOpenAcProposal(
  memexId: string,
  acId: string,
): Promise<DocComment | null> {
  const row = await db.query.docComments.findFirst({
    where: and(
      eq(docComments.memexId, memexId),
      eq(docComments.acId, acId),
      eq(docComments.commentType, "plan_revision"),
      isNull(docComments.resolvedAt),
    ),
  });
  return row ?? null;
}

/** ac-8: the criterion's current text is read by the server, never supplied. */
function refuseSuppliedCurrentText(input: object): void {
  const raw = input as unknown as Record<string, unknown>;
  for (const forbidden of ["before", "beforeStatement", "currentStatement", "statement"]) {
    if (raw[forbidden] !== undefined) {
      throw new ValidationError(
        `A supersession proposal must not carry the criterion's current text (\`${forbidden}\`). ` +
          "The server reads the live statement itself — that is what lets the accept detect the criterion moving underneath the proposal. Re-send without it.",
      );
    }
  }
}

/**
 * File a supersession proposal against a criterion. Changes nothing about the
 * criterion itself — see the header.
 */
export async function proposeAcSupersession(
  input: ProposeAcSupersessionInput,
  ctx: RequestCtx = {},
): Promise<Mutated<{ ac: Ac; comment: DocComment }>> {
  // ── Validation, HOISTED above the write it protects [per std-53] ──

  // ac-8. Checked on the raw object rather than the typed field set, because the
  // whole point is a caller sending something the contract does not have. Refused
  // with the reason, not dropped: a silently ignored "before" leaves the caller
  // believing the staleness guard compared against text they chose.
  refuseSuppliedCurrentText(input);

  // dec-6: the decision ref is mandatory, and it is the ONLY pointer. The changed
  // criterion becomes a child of this decision (spec-566 ac-33), so a second
  // pointer that could disagree never exists.
  if (!input.decisionId?.trim()) {
    throw new ValidationError(
      "A supersession must name the decision it is made under — pass the superseding decision's canonical ref (…/specs/spec-N/decisions/dec-M). Reversing a criterion without a recorded reason is the quiet path this verb exists to close.",
    );
  }

  const ac = await db.query.acs.findFirst({
    where: and(eq(acs.id, input.acId), eq(acs.memexId, input.memexId)),
  });
  // std-7: a criterion in another memex is indistinguishable from one that does
  // not exist. Not found, never "not yours".
  if (!ac) throw new NotFoundError(`AC ${input.acId} not found`);

  if (ac.status === "superseded") {
    throw new ValidationError(
      "That criterion is already superseded. Propose against the criterion that replaced it, or reopen the question on a new decision.",
    );
  }

  const decision = await db.query.decisions.findFirst({
    where: and(eq(decisions.id, input.decisionId), eq(decisions.memexId, input.memexId)),
  });
  // std-7: a decision in another memex is indistinguishable from one that does not
  // exist — the message names nothing about where it might live.
  if (!decision) throw new NotFoundError(`Decision ${input.decisionId} not found`);

  if (decision.docId !== ac.briefId) {
    // spec-583 dec-6 point 2 — a decision on another Spec may supersede this
    // criterion, but only once it is settled: an open or candidate decision is a
    // question, not a cause. Hoisted above the write [per std-53]. The criterion's
    // Spec may be closed: it is not changing on its OWN authority, so dec-3's door
    // does not apply, and the proposal does not reopen it (issue-2).
    if (decision.status !== "resolved") {
      // A deleted or rejected decision cannot be resolved, so "resolve it first"
      // would be wrong advice there.
      const next =
        decision.status === "open" || decision.status === "candidate"
          ? "Resolve it first, then propose."
          : "Name a resolved decision instead.";
      throw new ValidationError(
        `A decision on another Spec can supersede this criterion only once it is resolved, and dec-${decision.seq} is ${decision.status}. ${next} Nothing was written.`,
      );
    }
  } else {
    // spec-583 dec-3 point 1 — the propose half of the closed-Spec door, for a
    // Spec changing its own criterion. Hoisted above the write [per std-53].
    const owning = await db.query.documents.findFirst({
      where: and(eq(documents.id, ac.briefId), eq(documents.memexId, input.memexId)),
      columns: { status: true },
    });
    if (owning?.status === "done") throw closedSpecRefusal();
  }

  // One open proposal per criterion. Two would make ac-20's refusal ambiguous
  // about which call clears the gate, and would let someone accept a stale
  // proposal while a fresher one sat unread.
  const existing = await findOpenAcProposal(input.memexId, input.acId);
  if (existing) {
    throw new ValidationError(
      `That criterion already holds an unaccepted supersession proposal (c-${existing.seq}). Accept or reject it before filing another.`,
    );
  }

  const after = input.proposedStatement?.trim();
  if (input.proposedStatement !== undefined && input.proposedStatement !== null && !after) {
    throw new ValidationError(
      "A proposed replacement cannot be blank. Omit it entirely to retire the criterion with no replacement.",
    );
  }

  const body = buildProposalBody(
    {
      // Read from the live row — never from the caller (ac-8).
      before: ac.statement,
      after: after ?? null,
      decisionId: decision.id,
    },
    input.rationale,
  );

  // Two emits, mirroring the propose path spec-530 built for standards: the
  // comment create fires from inside addAcComment for anything subscribed to the
  // Spec, and `ac updated` fires here so the coverage surfaces re-read and show
  // the pending proposal (ac-7's visible half).
  return mutate(
    ctx,
    { memexId: input.memexId, docId: ac.briefId, entity: "ac", action: "updated" },
    async () => {
      const comment = await addAcComment(
        input.memexId,
        ac.id,
        input.authorName ?? "Memex agent",
        body,
        // The cause as a column, so the done-gate of the decision's Spec can find
        // this proposal when it sits on another Spec [spec-583 t-11, std-32].
        {
          type: "plan_revision",
          source: "agent",
          supersessionDecisionId: decision.id,
          reason: input.reason ?? null,
        },
        ctx,
      );
      return { ac, comment };
    },
  );
}

// ══════════════════════════════════════════════════════════════════════
// Transaction-scoped AC writes (spec-566 t-2)
// ══════════════════════════════════════════════════════════════════════
//
// `createAc` in acs.ts opens its own `mutate()`, which is
// right for a standalone act and wrong for accepting a supersession: that accept
// rewrites (or retires) one criterion, links it to the deciding decision, writes the
// lifecycle journal row and resolves the proposal, and a partial apply would leave a
// criterion changed with no record of why, or a proposal open over a change that
// already landed. So the accept runs ONE transaction and
// calls these, exactly as `standard-accept.ts` calls `clauses.ts`'s `…Tx` family.
//
// They live HERE, private to their one caller, rather than in acs.ts: a
// single-consumer symbol belongs in its consumer [per std-51], and keeping the
// writes inside this module's mutate() callback is also what keeps acs.ts OFF the
// mutate-coverage allowlist — that allowlist is file-granular, so an exemption on a
// service that big would blunt the std-8 guard for every future writer in it.
// They take the caller's `tx`;
// neither emits — the enclosing `mutate()` owns the bus contract [per std-8].

type AcTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Retire a criterion: `active` → `superseded`, statement untouched.
 *
 * The statement is deliberately NOT a parameter. ac-1 requires the original
 * "preserved verbatim"; a function that could write it is a function that will
 * eventually be asked to.
 */
async function supersedeAcTx(
  tx: AcTx,
  memexId: string,
  acId: string,
  expected: { statement: string },
): Promise<Ac> {
  const [row] = await tx
    .update(acs)
    .set({ status: "superseded", updatedAt: new Date() })
    .where(and(eq(acs.id, acId), eq(acs.memexId, memexId), ...stillAsProposed(expected)))
    .returning();
  if (!row) throw movedUnderneath();
  return row;
}

/**
 * The write-side half of the staleness guard [spec-583 t-2 review MEDIUM-1].
 *
 * The accept reads the criterion and checks `statement === before` BEFORE its
 * transaction opens, so on its own that check cannot stop a writer that lands in
 * between — an `update_ac`, or a second accept of the same proposal. Putting the
 * same condition on the UPDATE closes the window: under READ COMMITTED a second
 * writer blocks on the row lock, re-evaluates this WHERE against the committed row,
 * matches nothing, and the transaction rolls back with nothing written.
 */
function stillAsProposed(expected: { statement: string }) {
  return [eq(acs.statement, expected.statement), eq(acs.status, "active")];
}

/**
 * spec-583 dec-3 — the same two-step `update_ac` gives on a closed Spec
 * (spec-566 dec-9): a closed Spec's record of what was accepted changes only after
 * a reopen ON THE RECORD, and the reopen alone does not apply anything.
 */
function closedSpecRefusal(): ValidationError {
  return new ValidationError(
    "This Spec is closed, so its criteria are frozen — a closed Spec's record of what was accepted must not change after the fact, by edit or by supersession. Reopen the Spec first (the reopen is recorded with its reason), then change this criterion with ac_supersession(verb: 'propose'). Nothing was written.",
  );
}

/**
 * The accept half of the closed-Spec door [spec-583 dec-3 point 2], read INSIDE
 * the accept's transaction. A proposal can be filed while the Spec is open and the
 * Spec then closed through the done-gate override with the proposal still open, so
 * a propose-time check alone does not hold. `FOR SHARE` makes a concurrent close
 * wait for this transaction, and a close that committed first is seen here.
 */
async function assertOwningSpecOpenTx(tx: AcTx, memexId: string, briefId: string): Promise<void> {
  const rows = (await tx.execute(sql`
    SELECT status FROM documents WHERE id = ${briefId} AND memex_id = ${memexId} FOR SHARE
  `)) as unknown as Array<{ status: string }>;
  if (rows[0]?.status === "done") throw closedSpecRefusal();
}

function movedUnderneath(): ValidationError {
  return new ValidationError(
    "This criterion changed after the supersession was proposed (or the proposal was just applied by someone else), so applying it now would discard that change. Nothing was written. Re-read the criterion and re-propose against its current text if the change is still wanted.",
  );
}

/**
 * Rewrite the criterion's statement IN PLACE, under the same handle [spec-583 dec-5].
 *
 * Until spec-583 this minted a successor under a new handle, which forced every
 * tagged test to be retagged in code. Keeping the handle keeps the tests reporting
 * to the criterion they already name. What the successor used to provide
 * structurally is now provided explicitly:
 *
 *   • the verdict reset — `statement_changed_at` is stamped, and verification counts
 *     a pass only when it ran after it (acs.ts `evidenceForCurrentStatement`). The
 *     manual-acceptance overlay is cleared outright: a human signed off on the OLD
 *     statement, and their sign-off says nothing about the new one.
 *   • the prior statement — kept verbatim in the accepted proposal's body
 *     ({before, after, decisionId}); this row only ever holds the live text.
 *
 * The decision link is written by the caller (linkAcToDecisionTx), exactly as it
 * was for the superseded criterion before.
 */
async function reviseAcInPlaceTx(
  tx: AcTx,
  memexId: string,
  acId: string,
  statement: string,
  expected: { statement: string },
  actor: Awaited<ReturnType<typeof resolveActorColumns>>,
): Promise<Ac> {
  const now = new Date();
  const [row] = await tx
    .update(acs)
    .set({
      statement,
      statementChangedAt: now,
      acceptedAt: null,
      acceptedBy: null,
      reviewedReason: null,
      updatedAt: now,
      ...actor,
    })
    .where(and(eq(acs.id, acId), eq(acs.memexId, memexId), ...stillAsProposed(expected)))
    .returning();
  if (!row) throw movedUnderneath();
  return row;
}

/**
 * Record that the SUPERSEDED criterion also hangs off the superseding decision, so
 * the traversal has somewhere to start. Idempotent by intent: a criterion already
 * linked to that decision needs no second row.
 */
async function linkAcToDecisionTx(
  tx: AcTx,
  acId: string,
  decisionId: string,
): Promise<void> {
  const existing = await tx
    .select({ acId: acParentLinks.acId })
    .from(acParentLinks)
    .where(
      and(
        eq(acParentLinks.acId, acId),
        eq(acParentLinks.parentKind, "decision"),
        eq(acParentLinks.parentId, decisionId),
      ),
    );
  if (existing.length > 0) return;
  await tx.insert(acParentLinks).values({ acId, parentKind: "decision", parentId: decisionId });
}


// The per-doc seq constraint the comment insert retries on, as comments.ts names it.
const DOC_COMMENTS_SEQ_CONSTRAINT = "doc_comments_doc_seq_unique";

export interface AcceptAcSupersessionResult {
  /**
   * What the accept did [spec-583 dec-5]:
   *   • `revised` — the proposal carried a replacement, now the criterion's statement
   *     under the SAME handle;
   *   • `superseded` — a retire-only proposal; the criterion left the live set with
   *     its statement untouched.
   */
  outcome: "revised" | "superseded";
  /** The criterion, as it reads after the accept. */
  criterion: Ac;
  /** The now-resolved proposal comment. */
  comment: DocComment;
}

/**
 * Apply a supersession proposal and resolve it, in ONE transaction.
 *
 * Verb-for-verb the shape `services/standard-accept.ts` established, deliberately:
 * dec-1 put AC supersessions in the same human-accept queue as standards
 * proposals, and two resolution behaviours in one inbox is the inconsistency a
 * reviewer trips over. Every read and every check happens BEFORE anything is
 * written, so a mismatch refuses the whole thing rather than half-applying it.
 *
 * Takes the proposal's id and NOTHING else. The proposal already carries what will
 * be applied, so there is no argument through which a caller could apply something
 * other than what the human reviewed.
 */
export async function acceptAcSupersession(
  memexId: string,
  commentId: string,
  ctx: RequestCtx = {},
): Promise<Mutated<AcceptAcSupersessionResult>> {
  const comment = await db.query.docComments.findFirst({
    where: and(eq(docComments.id, commentId), eq(docComments.memexId, memexId)),
  });
  // std-7: a proposal in another memex is indistinguishable from one that does not
  // exist. Not found, never "not yours".
  if (!comment) throw new NotFoundError(`Proposal ${commentId} not found`);

  if (comment.commentType !== "plan_revision") {
    throw new ValidationError(
      `That comment is a ${comment.commentType}, not a proposal. Only a plan_revision carries a supersession to apply.`,
    );
  }
  if (comment.resolvedAt) {
    throw new ValidationError(
      "That proposal is already resolved — nothing to apply. Re-propose against the current criterion if the supersession is still wanted.",
    );
  }
  if (!comment.acId) {
    throw new ValidationError(
      "That proposal is not anchored to an acceptance criterion, so it has no target.",
    );
  }

  const proposal = parseAcSupersessionBody(comment.content);
  if (!proposal) {
    throw new ValidationError(
      "That proposal's body carries no readable supersession — it cannot be applied. Re-propose it.",
    );
  }

  const ac = await db.query.acs.findFirst({
    where: and(eq(acs.id, comment.acId), eq(acs.memexId, memexId)),
  });
  if (!ac) throw new NotFoundError(`AC ${comment.acId} not found`);
  if (ac.status === "superseded") {
    throw new ValidationError(
      "That criterion has already been superseded. Nothing left to apply — reject this proposal to clear it.",
    );
  }

  // ── The staleness guard [spec-530 dec-3], before anything is written ──
  // A proposal is a stale read by nature: authored at T0, accepted at T1, possibly
  // after the criterion moved. Applying blind at T1 would discard that change
  // silently — the exact failure class this Spec exists to close. EXACT compare,
  // whitespace included: "close enough" reopens the silent-overwrite class, and a
  // false refusal costs one re-proposal.
  if (ac.statement !== proposal.before) {
    throw new ValidationError(
      `This criterion changed after the supersession was proposed, so applying it would discard that change. ` +
        `It now reads:\n\n${ac.statement}\n\nRe-propose against the current criterion.`,
    );
  }

  // The superseding decision must still be there: the changed criterion hangs off
  // it, and the traversal from decision to change has no start without it.
  const decision = await db.query.decisions.findFirst({
    where: and(eq(decisions.id, proposal.decisionId), eq(decisions.memexId, memexId)),
  });
  if (!decision) {
    throw new ValidationError(
      "The decision this supersession was made under no longer exists. Re-propose it under a live decision — a supersession with no recorded reason is the quiet path this verb exists to close.",
    );
  }

  // spec-583 dec-6 — a proposal filed under another Spec's decision. Both checks are
  // hoisted above the write [per std-53].
  const crossSpec = decision.docId !== ac.briefId;
  if (crossSpec) {
    // Point 2: the decision must be resolved when the change is MADE, not only when
    // it was filed — a decision reopened since no longer authorises it.
    if (decision.status !== "resolved") {
      throw new ValidationError(
        `This proposal was filed under dec-${decision.seq} of another Spec, which is now ${decision.status}. A decision on another Spec can change this criterion only while it is resolved. Nothing was written.`,
      );
    }
    // Point 5 (the per-Spec role check) is gone: spec-651 removed per-Spec
    // roles, so anyone in the Memex may accept, as on a same-Spec proposal (std-4).
  }

  // Resolved before the transaction opens (an indexed users lookup), so the tx
  // carries no extra round trip — the idiom standard-accept.ts uses. This is what
  // makes the supersession attributable: WHO accepted it and HOW [per std-32].
  const actor = await resolveActorColumns(ctx);

  return mutate(
    ctx,
    // One criterion changes either way, and nothing is created [spec-583 dec-5]:
    // a revision rewrites the row, a retirement flips its status.
    [
      { memexId, docId: ac.briefId, entity: "ac", action: "updated" },
      { memexId, docId: ac.briefId, entity: "comment", action: "updated" },
    ],
    async () =>
      db.transaction((tx) =>
        applyProposalTx(tx, { memexId, ac, decision, comment, proposal, crossSpec, actor, ctx }),
      ),
  );
}

/**
 * The accept's writes, shared by `acceptAcSupersession` and spec-657's
 * `applyAcSupersession` so the two leave the same records [per std-32]: the
 * criterion revised (or retired), linked to the decision, journalled, and the
 * proposal resolved 'accepted' — all through the caller's `tx`, inside the caller's
 * mutate(). Every check that can refuse without the row lock has already run.
 */
async function applyProposalTx(
  tx: AcTx,
  args: {
    memexId: string;
    ac: Ac;
    decision: { id: string; seq: number; title: string };
    comment: { id: string; seq: number };
    proposal: AcSupersessionProposal;
    crossSpec: boolean;
    actor: Awaited<ReturnType<typeof resolveActorColumns>>;
    ctx: RequestCtx;
  },
): Promise<AcceptAcSupersessionResult> {
  const { memexId, ac, decision, comment, proposal, crossSpec, actor, ctx } = args;
  const replacement = proposal.after;
  // dec-3's door is for a Spec changing its OWN criterion. A cross-Spec change
  // is not the closed Spec acting on itself, so it applies and the Spec stays
  // closed (dec-6, issue-2).
  if (!crossSpec) await assertOwningSpecOpenTx(tx, memexId, ac.briefId);
  const expected = { statement: proposal.before };
  const criterion = replacement
    ? await reviseAcInPlaceTx(tx, memexId, ac.id, replacement, expected, actor)
    : await supersedeAcTx(tx, memexId, ac.id, expected);

  // The change is reachable from the decision that made it [spec-566 ac-33]:
  // the criterion hangs off that decision as a child, so no pointer stored on
  // the criterion itself could ever disagree with the traversal.
  await linkAcToDecisionTx(tx, ac.id, decision.id);

  // The journal, inside this transaction and through the same `tx`, so the
  // record and the act commit together — an accept whose record failed must
  // not stand. A revision is not a status change, so it has its own kind.
  await recordLifecycleEvent(
    replacement
      ? {
          memexId,
          briefId: ac.briefId,
          acId: ac.id,
          kind: "ac_statement_revised",
          reason: `Revised in place under dec-${decision.seq} ("${decision.title}") by accepting proposal c-${comment.seq}.`,
          actorUserId: actor.actorUserId ?? null,
          actorName: actor.actorName ?? null,
          channel: ctx.channel ?? "server",
        }
      : {
          memexId,
          briefId: ac.briefId,
          acId: ac.id,
          kind: "ac_status_changed",
          reason: `Superseded under dec-${decision.seq} ("${decision.title}") by accepting proposal c-${comment.seq}.`,
          fromStatus: ac.status,
          toStatus: "superseded",
          actorUserId: actor.actorUserId ?? null,
          actorName: actor.actorName ?? null,
          channel: ctx.channel ?? "server",
        },
    tx,
  );

  // Resolving the proposal is part of the SAME transaction — there is no
  // window in which the criterion is superseded and the proposal still open,
  // or the reverse.
  // Conditioned on still being open, for the same reason as the criterion
  // write: a proposal resolved by a concurrent accept or reject must not be
  // resolved twice. No row back → throw, which rolls the whole accept back.
  const [updatedComment] = await tx
    .update(docComments)
    .set({ resolvedAt: new Date(), resolution: "accepted" })
    .where(
      and(
        eq(docComments.id, comment.id),
        eq(docComments.memexId, memexId),
        isNull(docComments.resolvedAt),
      ),
    )
    .returning();
  if (!updatedComment) {
    throw new ValidationError(
      "That proposal was already resolved by someone else while this accept was running. Nothing was written.",
    );
  }

  return {
    outcome: replacement ? ("revised" as const) : ("superseded" as const),
    criterion,
    comment: updatedComment,
  };
}

// ══════════════════════════════════════════════════════════════════════
// apply — propose and accept in one call (spec-657 dec-1)
// ══════════════════════════════════════════════════════════════════════
//
// The price spec-566 sets is a decision the caller names and a record of the
// before and after, not a second round trip. For a SAME-Spec rewording the
// decision need not be resolved and the same caller may accept at once, so the
// honest path was already decision → propose → accept; apply is the last two in
// one call. It never writes its own decision — a self-authorising rewrite would
// make the decision boilerplate and remove the cost this module exists to impose.
// Cross-Spec changes keep propose then accept (spec-583 dec-6).

export type ApplyAcSupersessionInput = ProposeAcSupersessionInput;

/**
 * Propose and accept a same-Spec supersession in ONE transaction. Every check
 * propose and accept make runs first [per std-53]; the transaction then writes the
 * same records the two calls would: the plan_revision comment, the criterion
 * revised (or retired), its decision link, the journal row, the comment accepted.
 */
export async function applyAcSupersession(
  input: ApplyAcSupersessionInput,
  ctx: RequestCtx = {},
): Promise<Mutated<AcceptAcSupersessionResult>> {
  // ── Validation, HOISTED above the write it protects [per std-53] ──
  refuseSuppliedCurrentText(input);
  if (!input.decisionId?.trim()) {
    throw new ValidationError(
      "A supersession must name the decision it is made under — pass the superseding decision's canonical ref (…/specs/spec-N/decisions/dec-M). apply never records one for you: reversing a criterion without a reason someone chose to record is the quiet path this verb exists to close. Nothing was written.",
    );
  }

  const ac = await db.query.acs.findFirst({
    where: and(eq(acs.id, input.acId), eq(acs.memexId, input.memexId)),
  });
  // std-7: not found, never "not yours".
  if (!ac) throw new NotFoundError(`AC ${input.acId} not found`);
  if (ac.status === "superseded") {
    throw new ValidationError(
      "That criterion is already superseded. Change the criterion that replaced it, or reopen the question on a new decision. Nothing was written.",
    );
  }

  const decision = await db.query.decisions.findFirst({
    where: and(eq(decisions.id, input.decisionId), eq(decisions.memexId, input.memexId)),
  });
  if (!decision) throw new NotFoundError(`Decision ${input.decisionId} not found`);

  if (decision.docId !== ac.briefId) {
    throw new ValidationError(
      `apply changes a criterion only under a decision on the same Spec, and dec-${decision.seq} belongs to another Spec. ` +
        "For a cross-Spec change, resolve that decision, then call ac_supersession(verb: 'propose') and ac_supersession(verb: 'accept'). Nothing was written.",
    );
  }
  // A deleted or rejected decision authorises nothing: it is the record of a
  // question someone withdrew, not a reason.
  if (decision.status === "deleted" || decision.status === "rejected") {
    throw new ValidationError(
      `dec-${decision.seq} is ${decision.status}, so it cannot authorise this change. Name a live decision on this Spec. Nothing was written.`,
    );
  }

  const owning = await db.query.documents.findFirst({
    where: and(eq(documents.id, ac.briefId), eq(documents.memexId, input.memexId)),
    columns: { status: true },
  });
  if (owning?.status === "done") throw closedSpecRefusal();

  const existing = await findOpenAcProposal(input.memexId, input.acId);
  if (existing) {
    throw new ValidationError(
      `That criterion already holds an unaccepted supersession proposal (c-${existing.seq}). Accept or reject it before changing the criterion again. Nothing was written.`,
    );
  }

  const after = input.proposedStatement?.trim();
  if (input.proposedStatement !== undefined && input.proposedStatement !== null && !after) {
    throw new ValidationError(
      "A proposed replacement cannot be blank. Omit it entirely to retire the criterion with no replacement.",
    );
  }

  const proposal: AcSupersessionProposal = {
    // Read from the live row — never from the caller (ac-8).
    before: ac.statement,
    after: after ?? null,
    decisionId: decision.id,
  };
  const body = buildProposalBody(proposal, input.rationale);
  // The comment row, built by the same normalisation addAcComment uses, so the
  // applied proposal is the record a propose leaves. Builds; writes nothing.
  const row = await prepareAcCommentRow(input.memexId, ac.id, input.authorName ?? "Memex agent", body, {
    type: "plan_revision",
    source: "agent",
    supersessionDecisionId: decision.id,
    reason: input.reason ?? null,
  });
  const actor = await resolveActorColumns(ctx);

  return mutate(
    ctx,
    [
      { memexId: input.memexId, docId: ac.briefId, entity: "ac", action: "updated" },
      { memexId: input.memexId, docId: ac.briefId, entity: "comment", action: "created", payload: { commentType: "plan_revision" } },
    ],
    async () =>
      withSeqRetry(
        () =>
          db.transaction(async (tx) => {
            const [{ maxSeq }] = await tx
              .select({ maxSeq: sql<number>`coalesce(max(${docComments.seq}), 0)` })
              .from(docComments)
              .where(eq(docComments.docId, row.docId));
            const [comment] = await tx
              .insert(docComments)
              .values({ ...row, seq: Number(maxSeq) + 1 })
              .returning();
            return applyProposalTx(tx, {
              memexId: input.memexId,
              ac,
              decision,
              comment: comment!,
              proposal,
              crossSpec: false,
              actor,
              ctx,
            });
          }),
        DOC_COMMENTS_SEQ_CONSTRAINT,
      ),
  );
}

/**
 * Decline a supersession proposal. The criterion is untouched; only the proposal
 * closes, with `resolution: 'rejected'` — the same vocabulary the standards accept
 * path uses, so one inbox has one set of outcomes.
 */
export async function rejectAcSupersession(
  memexId: string,
  commentId: string,
  ctx: RequestCtx = {},
): Promise<Mutated<DocComment>> {
  const comment = await db.query.docComments.findFirst({
    where: and(eq(docComments.id, commentId), eq(docComments.memexId, memexId)),
  });
  if (!comment) throw new NotFoundError(`Proposal ${commentId} not found`);
  if (comment.commentType !== "plan_revision" || !comment.acId) {
    throw new ValidationError(
      "That comment is not a supersession proposal on an acceptance criterion.",
    );
  }
  if (comment.resolvedAt) {
    throw new ValidationError("That proposal is already resolved — nothing to reject.");
  }

  return mutate(
    ctx,
    { memexId, docId: comment.docId, entity: "comment", action: "updated" },
    async () => {
      // Conditioned on still being open, like the accept's resolve [spec-583 t-2
      // review]. The pre-check above runs before this write, so a concurrent accept
      // can commit in between; without the condition this would overwrite an
      // ACCEPTED proposal to 'rejected' — and under dec-5 that proposal is the only
      // record of the criterion's prior statement.
      const [row] = await db
        .update(docComments)
        .set({ resolvedAt: new Date(), resolution: "rejected" })
        .where(
          and(
            eq(docComments.id, comment.id),
            eq(docComments.memexId, memexId),
            isNull(docComments.resolvedAt),
          ),
        )
        .returning();
      if (!row) {
        throw new ValidationError(
          "That proposal was resolved by someone else while this reject was running — nothing to reject. Re-read the criterion to see what landed.",
        );
      }
      return row;
    },
  );
}
