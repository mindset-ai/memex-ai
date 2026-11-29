// spec-510 t-3 (dec-1, dec-3): emit a static guidance block in full on first
// sight, a one-line pointer thereafter.
//
// THE PROBLEM. `toNudge` re-emits the same blocks on every verbose response.
// Measured on this Scaffold: 10,748 chars in build, 13,058 in specify. The agent
// needs them once; receiving them repeatedly fills the context it was going to
// use for the work.
//
// PAYLOAD HEADROOM — spec-538 t-16 (dec-11, dec-12). Since spec-538 the guidance
// is also RESERVED out of the response budget, and the body is budgeted before
// the seat makes its suppression decision (the choke point runs the handler
// first). Until t-16 that reservation was the FULL projection, so a suppressed
// read kept ~10,700 chars reserved for a footer that emits a pointer, and the
// cadence freed wire bytes but no headroom (spec-510 issue-7).
//
// t-16 closes it with a READ, not a reordering (dec-11 option 2):
// `peekCadence` below predicts, without writing, which blocks the seat will
// suppress, and the estimator reserves only what will be emitted. A prediction
// can be wrong (a refresh threshold crossed by a parallel call between peek and
// claim, or a reaped row), so the seat carries the guarantee: given the room
// left under the declared ceiling, `composeCadencedGuidance` emits the full
// blocks only if they fit, and otherwise claims nothing and emits the pointer
// (dec-12 A). The ceiling never depends on the prediction being right.
//
// WHERE THIS SITS, AND WHY NOT IN `packages/shared`. Suppressing a block is
// *deciding not to send it*, not *composing text* (dec-1). The decision needs a
// session; a session is request scope; `packages/shared` must stay free of
// request scope so the Scaffold serializes across the server↔React boundary
// [per std-15]. So the projector (`toNudgeBlocks`) stays pure and the decision
// lives here, on the server, driven by the claim store t-1 built.
//
// WHY NOT IN `agent/handlers/` NEXT TO THE SEAT. That directory is scanned as one
// text blob by `guidance-authoring-confined.regression.test.ts`, which pins where
// footer prose may be authored. This module authors none — it selects blocks and
// appends a pointer that comes from the Scaffold — but putting it there would
// make it part of a guard it has no business participating in.
//
// THE POINTER PROSE IS SCAFFOLD DATA (`CADENCE_POINTER`), never a literal here
// [per std-15, spec-219 dec-5].

import { cadenceDeferPointer, cadencePointer, type GuidanceBlock } from "@memex/shared";
import {
  claimEach,
  claimOnce,
  readSessionClaims,
  recordGuidanceBytes,
  type SessionClaimsView,
} from "./session-claims.js";

/** Per-domain debug log [per std-14], same shape as activity-log / comms-log. */
function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.error("[guidance-cadence]", ...args);
}

// No flag. The cadence was gated by a rollout flag (spec-510 dec-6) until it had
// held in production; issue-9 retired it on that evidence (12 days ON, s-18).
// There is no live switch any more. A revert of that retirement is NOT a clean
// retreat on its own: it restores code that reads the old env vars, so what it
// does depends on whether they are still set — see PR #788's deploy notes.

/**
 * How many guidance bytes a session must receive, SINCE A GIVEN BLOCK was last
 * shown in full, before that block is shown in full again (dec-3).
 *
 * BYTES, not elapsed time and not call count. The failure this guards is that
 * the agent's context was compacted and it FORGOT a block it was shown, and
 * compaction is driven by transcript volume. Time is wrong because an idle
 * session has forgotten nothing. Call count is wrong because per-call variance
 * is extreme — one measured `get_doc` returned 92,070 chars, worth ~300
 * `ac(verb: "create")` calls.
 *
 * Deliberately GENEROUS on first release: re-showing guidance costs bytes, but
 * never re-showing it costs an agent that has silently lost its steering. The
 * asymmetry says start high and tighten with dogfood evidence (t-9), not the
 * other way round. ~12 build-phase footers' worth.
 */
export const CADENCE_REFRESH_BYTES = 400_000;

/**
 * ⚠ RE-DERIVED, NOT SCALED (spec-510 t-13, ac-27). It was 120,000 when the
 * counter measured `footer.length`; it now measures the WHOLE response, which is
 * a different and much larger quantity, so carrying the old number forward would
 * have made the backstop fire several times sooner than anyone intended — in the
 * opposite direction from the defect it was raised for.
 *
 * WHAT THE NUMBER IS ANCHORED TO. The thing being guarded is context compaction:
 * an agent forgets a block because its window turned over. A window is ~200k
 * tokens, call it ~800k characters. 400,000 is therefore "about half a window of
 * transcript since you last saw this block" — a quantity that means something
 * about the failure, rather than a multiple of a footer.
 *
 * WHAT IT IS NOT. It is not measured against a distribution of real response
 * sizes, because there is not one to hand: the evidence is a single outlier
 * (`get_doc` at 92,070 chars) plus the footer sizes this Spec measured. Under
 * the old counter 120,000 was "~12 build footers"; 400,000 is ~4 of those large
 * reads, or ~20 modest ones. The VARIANCE is the point — it is now proportional
 * to what actually fills the window instead of to how many times a tool was
 * called.
 *
 * STILL DELIBERATELY GENEROUS, for the reason the old comment gave and which has
 * not changed: re-showing guidance costs bytes, never re-showing it costs an
 * agent that has silently lost its steering. The asymmetry says start high and
 * tighten on dogfood evidence (t-9), not the other way round. This is the first
 * number the dogfood measurement should revisit.
 */

export interface CadencedGuidance {
  /** The composed guidance for this response — full blocks, then one pointer. */
  text: string;
  /** How many blocks were replaced by the pointer. Diagnostics only. */
  suppressed: number;
}

/**
 * Apply the cadence to one response's guidance blocks.
 *
 * Returns `undefined` when the cadence must not apply — the surface has no key
 * (a stateless MCP path, an unbound chat, the first call of a conversation). The caller then composes exactly as it did before this Spec,
 * which is why "no key" is a safe state rather than an error: the fallback is
 * today's behaviour.
 *
 * EVERY block here is suppressible. "Static" in the Spec's prose reads like a
 * subset and is not: this is the whole of `toNudge`'s output — the phase
 * guidance, `about-spec`, the mutation / standards / code-grounding protocols,
 * the classify-and-consult tripwire. The DYNAMIC half — the per-phase counts and
 * the handoff — is composed separately and never passes through here, which is
 * what keeps ac-2's promise that the state line is never suppressed.
 *
 * ONE pointer for the whole suppressed set, not one per block: a dozen pointers
 * would cost more than the prose they replace. Per-block byte markers still
 * govern WHICH blocks return, so a block whose threshold has passed rejoins the
 * full set on that response while its siblings stay behind the same pointer.
 */
export async function composeCadencedGuidance(
  cadenceKey: string | undefined,
  blocks: readonly GuidanceBlock[],
  // spec-510 t-13 (dec-12 A): the pointer names a PHASE-SCOPED recovery topic,
  // so the phase has to reach here. It is not optional — a pointer that guessed
  // a phase would send the agent to the wrong document, which is a quieter
  // version of the defect dec-12 exists to fix.
  phase: string,
  // spec-538 dec-12 A: the chars left for this guidance under the declared
  // ceiling, computed by the seat from the body already rendered. Undefined
  // (callers that bypass the choke point) keeps the behaviour before dec-12.
  room?: number,
): Promise<CadencedGuidance | undefined> {
  if (!cadenceKey) return undefined;
  if (blocks.length === 0) return { text: "", suppressed: 0 };

  // FIT-OR-DEFER, decided BEFORE any claim. If the full blocks would push the
  // response over the ceiling, the response would not be delivered at all and
  // the refresh would destroy itself (ac-19). So emit the pointer and claim
  // NOTHING: every block stays due and returns on the next call with room.
  // Claiming and then hiding would mark the blocks as seen, which cancels the
  // safety net instead of delaying it. The DEFER line, not `cadencePointer`:
  // these blocks may never have been shown to this session.
  if (room !== undefined && fullLength(blocks) > room) {
    return { text: cadenceDeferPointer(phase), suppressed: blocks.length };
  }

  // A STORE THAT CANNOT ANSWER IS "the cadence does not apply" (PR #740 review,
  // M-3). This is fifteen round trips on a verbose build read, and the seat's
  // own catch is not a safety net for them: it returns a footer with no
  // guidance, no handoff, no AC nag, no activity and no state line. So one pool
  // timeout on one upsert would turn a response that should carry guidance IN
  // FULL into one carrying none — the inverse of this function's contract, and
  // worse than the behaviour before this Spec.
  //
  // Guarded HERE rather than at the seat [per std-51]: this function already
  // owns "must not apply" and signals it with undefined, so the failure folds
  // into the path that already has coverage instead of growing a second one. A
  // wider catch at the seat would also swallow failures that should be loud.
  //
  // ALL-OR-NOTHING, deliberately. Catching per block would emit the blocks that
  // happened to claim plus a pointer standing in for the one that failed — a
  // response indistinguishable from a correct cadence that has silently dropped
  // a block this session has never seen.
  try {
    const shown: string[] = [];
    let suppressed = 0;
    for (const block of blocks) {
      // Claimed = "this session has not seen it, or has not seen it for
      // CADENCE_REFRESH_BYTES" → emit in full. Otherwise it stays behind the
      // pointer. The claim is per block, so a block first seen mid-session is not
      // instantly due for a refresh.
      // NO USER IN THE KEY, under the rule stated at `claimOnce` in
      // session-claims.ts (dec-14): a claim whose loss is cheap and RECOVERABLE
      // is scoped to the session alone. The worst case for two users sharing a
      // session id is a pointer instead of the prose — and since dec-12 that
      // pointer names a projection which genuinely returns it.
      //
      // ⚠ That is a dependency, not a preference. When this line was written the
      // recovery path did not work, and the user belonged in the key. If it ever
      // stops working again, this key takes the user back.
      const granted = await claimBlock(cadenceKey, block);
      if (granted) shown.push(block.text);
      else suppressed++;
    }

    if (suppressed > 0) shown.push(cadencePointer(phase));
    return { text: shown.join("\n\n"), suppressed };
  } catch (err) {
    // The ERROR OBJECT, never a stringified message — a silent degrade is
    // forbidden [per std-53, std-50, std-14], and the stack is the only thing
    // that says which of the claims failed.
    log("claim store unavailable — emitting guidance in full:", err);
    return undefined;
  }
}

/** A block's claim: its key and refresh rule, for every cadenced block alike. */
function claimBlock(cadenceKey: string, block: GuidanceBlock): Promise<boolean> {
  return claimOnce(cadenceKey, `block:${block.id}`, { bytes: CADENCE_REFRESH_BYTES });
}

/**
 * spec-598 dec-5: ONE static block that sits outside the phase projection
 * (`about-milestone`), under the same claim and refresh rule as the blocks above,
 * with `pointer` (Scaffold prose, passed by the seat) standing in once this
 * session has seen it. No key, or a store that cannot answer, shows the block in
 * full — composeCadencedGuidance's fallback. No room check: the one block is far
 * inside the seat allowance the response budget already reserves (spec-538).
 */
export async function composeCadencedBlock(
  cadenceKey: string | undefined,
  block: GuidanceBlock,
  pointer: string,
): Promise<string> {
  if (!cadenceKey) return block.text;
  try {
    return (await claimBlock(cadenceKey, block)) ? block.text : pointer;
  } catch (err) {
    log("claim store unavailable — emitting the block in full:", err);
    return block.text;
  }
}

/** One rationed line of a response: shown in full once per session, `pointer` after. */
export interface RationedLine {
  /** The claim's subject, e.g. `essence:${docId}:${phase}`. Claimed as `block:${id}`. */
  id: string;
  text: string;
  /** What stands in once the session has seen `text`. Undefined: nothing does. */
  pointer?: string;
}

/**
 * spec-656: ration several lines of ONE response under the spec-510 rule
 * (full on first sight, `pointer` after, back in full past CADENCE_REFRESH_BYTES),
 * claimed in ONE upsert (`claimEach`) rather than one per line [per std-39].
 *
 * Returns what to emit for each id (the text, the pointer, or undefined). No key,
 * or a store that cannot answer, emits every line in full — composeCadencedBlock's
 * fallback, with the error object logged [per std-53, std-14].
 */
export async function composeRationedLines(
  cadenceKey: string | undefined,
  lines: readonly RationedLine[],
): Promise<Map<string, string | undefined>> {
  const full = new Map(lines.map((l) => [l.id, l.text] as [string, string | undefined]));
  if (!cadenceKey || lines.length === 0) return full;
  let granted: Set<string>;
  try {
    granted = await claimEach(cadenceKey, lines.map((l) => rationedClaimKey(l.id)), {
      bytes: CADENCE_REFRESH_BYTES,
    });
  } catch (err) {
    log("claim store unavailable — emitting the rationed lines in full:", err);
    return full;
  }
  return new Map(
    lines.map((l) => [l.id, granted.has(rationedClaimKey(l.id)) ? l.text : l.pointer] as [string, string | undefined]),
  );
}

/** A rationed line's claim key — the same `block:` kind as every cadenced block. */
function rationedClaimKey(id: string): string {
  return `block:${id}`;
}

/** The blocks as they are emitted when none is suppressed (same join as above). */
function fullLength(blocks: readonly GuidanceBlock[]): number {
  return blocks.map((b) => b.text).join("\n\n").length;
}

export interface CadencePrediction {
  /** Ids of the blocks the seat is predicted to replace with the pointer. */
  suppressedIds: ReadonlySet<string>;
}

/**
 * Predict, WITHOUT WRITING, which blocks the seat will suppress for this
 * session — spec-538 t-16 (dec-11 option 2).
 *
 * The response budget is allocated before the seat runs, so it needs to know
 * what the footer will cost [per std-50 — the value is read, not defaulted].
 * This mirrors `claimOnce`'s grant rule for the byte backstop: a block is
 * suppressed only if the session holds a claim for it AND fewer than
 * CADENCE_REFRESH_BYTES of guidance have flowed since that claim.
 *
 * ERRS TOWARD RESERVING on every doubt (dec-11 condition 4): no key returns
 * undefined (the caller reserves in full); no row, or a block the row has never
 * seen, is predicted EMITTED; a failed read returns undefined and logs the
 * original error object [per std-14]. A wrong prediction in the other direction
 * is what the seat's fit-or-defer gate absorbs.
 *
 * READ-ONLY (dec-11 condition 3, ac-38): claiming stays exclusively at the
 * seat. A peek that wrote would consume claims on responses whose handler then
 * fails.
 */
export async function peekCadence(
  cadenceKey: string | undefined,
  blocks: readonly GuidanceBlock[],
): Promise<CadencePrediction | undefined> {
  if (!cadenceKey) return undefined;
  let view: SessionClaimsView;
  try {
    view = await readSessionClaims(cadenceKey);
  } catch (err) {
    log("peek failed — reserving guidance in full:", err);
    return undefined;
  }
  const suppressedIds = new Set(
    blocks.filter((b) => isFresh(view, `block:${b.id}`)).map((b) => b.id),
  );
  return { suppressedIds };
}

/** `claimOnce`'s byte-backstop rule, read-side: held and not yet due. */
function isFresh(view: SessionClaimsView, claimKey: string): boolean {
  const claim = view.claims[claimKey];
  if (!claim) return false;
  return view.guidanceBytes - Number(claim.bytes) <= CADENCE_REFRESH_BYTES;
}

/**
 * Record what this response actually emitted, so the byte thresholds above
 * measure real volume.
 *
 * ⚠ CALL ORDER IS PART OF THE CONTRACT and getting it wrong is silent. Claim
 * FIRST, record AFTER: a claim granted during this response stamps the total as
 * it stood BEFORE this response, so "bytes since you were last shown this"
 * counts from just before the response that carried it — which is what dec-3
 * describes. Recording first would include the current response in every marker
 * and push every threshold one response late.
 *
 * Never throws and is never awaited for correctness: a failed byte record costs
 * a slightly stale threshold, never a broken tool call.
 */
export async function recordCadenceBytes(
  cadenceKey: string | undefined,
  bytes: number,
): Promise<void> {
  // No key means no claim was made either, so a counter recorded here would
  // never be read against anything.
  if (!cadenceKey || bytes <= 0) return;
  try {
    await recordGuidanceBytes(cadenceKey, bytes);
  } catch (err) {
    // Swallowed deliberately — a guidance-bookkeeping failure must not take down
    // a tool response — but NEVER silently.
    //
    // ⚠ THE COST IS NOT "a threshold that fires slightly late", which is what
    // this comment used to say (PR #740 round-2, M-12). One miss is late. A
    // PERSISTENT failure means `guidance_bytes` never grows, so the backstop's
    // `guidance_bytes - marker > CADENCE_REFRESH_BYTES` can never become true:
    // suppression turns permanent for every session on this instance, and an
    // agent whose context has been trimmed never gets its guidance back.
    //
    // Nothing else can report that. The claim upserts keep succeeding, the tool
    // call succeeds, the response looks correct. This log line is the only
    // evidence the safety net has stopped advancing — so it carries the error
    // OBJECT [per std-53, std-50, std-14], exactly as the claim path above does.
    log("byte record failed — the volume backstop will run stale:", err);
  }
}
