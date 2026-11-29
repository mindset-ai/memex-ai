// spec-464: the agent tool seam — auto-assignment + presence (NO phase advancement).
//
// spec-464 dec-1 REMOVED traffic-driven phase advancement. A Spec's phase now
// changes ONLY via an explicit spec(verb: update) call or a human web-UI
// move — no tool call moves a Spec as a side effect. The former spec-189
// mechanism (the tool's `trafficClass` feeding `nextPhaseForTraffic`) is gone;
// instead, ahead-of-phase agent calls are REFUSED at the tool seam
// (runToolWithSpecTraffic → enforcePhaseGate, dec-2), driven by `homePhase` on
// the @memex/shared manifest. See the "Phase advancement: REMOVED" note in the
// body for the full arc (spec-327/342/295 → spec-464).
//
// Agent tool traffic (channels 'mcp' and 'in_app_agent' — dec-5; never
// 'rest_ui', where the human is present with full phase controls) is observed
// AFTER each successful tool call and still drives two automatic behaviours:
//
//   1. Presence heartbeat — every agent call touching a Spec marks the actor
//      present (spec-255), so Pulse's "active now" reflects in-app agents too.
//   2. Auto-assignment — any mutating, non-exempt call assigns the calling
//      user to the Spec (dec-6: someone actively mutating a Spec through an
//      agent is working on it). spec-651 removed per-Spec roles, so the
//      editor promotion that used to ride along is gone. The manual
//      assignment and checkout verbs (spec: assign / unassign / claim /
//      unclaim) are exempt in the manifest precisely so auto-assignment can't
//      fight them — unassigning yourself must not instantly undo itself.
//
// This module is also the channel-neutral tool seam itself
// (runToolWithSpecTraffic): both surfaces — the MCP wrap and the in-app agent
// loop — execute their handlers through it, so the phase gate, checkout gate,
// guidance envelope, and traffic observation all have exactly one call site.
//
// spec-342: test emission events NO LONGER drive phase either. A Spec's phase is
// a deliberate human / handoff placement; CI test_events (POST /api/test-events)
// update AC verdicts and the audit trail only. The former build→verify (and
// done→verify reopen) auto-promote — `observeTestEventTraffic` — was removed
// here, part of the same arc: traffic is not a phase intent.
//
// Failure posture: observation is best-effort and MUST NEVER fail or delay
// the user's tool call semantics — every entry point catches everything and
// logs to stdout.

import { and, eq } from "drizzle-orm";
import {
  isAutoAssignExempt,
  resolveOperation,
  toolManifest,
  type ToolManifestEntry,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { FOOTER_DELIMITER } from "../mcp/footer-delimiter.js";
import { assign } from "./doc-assignees.js";
import { markPresent } from "./presence.js";
import { checkoutEffectOf, enforceCheckoutGate, isCheckoutGated } from "./checkout-gate.js";
import { buildDocRef } from "../mcp/refs.js";
import { enforcePhaseGate } from "./phase-gate.js";
import { enforceWorkableGate } from "./workable-gate.js";
import { recordCadenceBytes } from "./guidance-cadence.js";
// Type-only imports — erased at compile time, so no runtime cycle with
// agent/tool-specs.ts (which imports this module's consumers).
import type { ToolCtx, FooterSlot } from "../agent/tool-specs.js";

// One lookup table, built once from the single-source manifest (dec-4).
const manifestByName: ReadonlyMap<string, ToolManifestEntry> = new Map(
  toolManifest.map((e) => [e.name, e]),
);

export interface SpecTrafficEvent {
  toolName: string;
  /** The call's arguments — they pick the verb, which decides the auto-assign exemption. */
  input?: Readonly<Record<string, unknown>>;
  /** The surface the call came from. Only 'mcp' / 'in_app_agent' act (dec-5). */
  channel: "mcp" | "in_app_agent";
  /** The authenticated caller — the user behind the MCP token / in-app session. */
  userId: string;
  /** The Spec the call resolved to. Absent → the call targeted no Spec; no-op. */
  memexId?: string;
  docId?: string;
}

/**
 * Observe one successful agent tool call. Never throws.
 *
 * Order of effects: presence first, then assignment (it applies to ANY
 * mutating, non-exempt call). Each is independently guarded so one failing
 * cannot suppress the other.
 */
export async function observeSpecTraffic(event: SpecTrafficEvent): Promise<void> {
  try {
    const entry = manifestByName.get(event.toolName);
    // Unknown tool (MCP-only extras like list_memexes never resolve a Spec
    // anyway) or read-only → query-class: never moves a Spec, never assigns.
    if (!entry || entry.readOnlyHint) return;
    if (event.channel !== "mcp" && event.channel !== "in_app_agent") return;
    if (!event.memexId || !event.docId) return;

    const doc = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, event.docId),
        eq(documents.memexId, event.memexId),
      ),
    });
    // Only Specs have a lifecycle to advance / an assignment surface; demo
    // Specs are inert to the whole agent surface (spec-178).
    if (!doc || doc.docType !== "spec" || doc.isDemo) return;

    // ── Presence heartbeat (spec-255) ─────────────────────────────────
    // Every agent tool call that touches a Spec marks the ACTOR present, so
    // Pulse's "active now" reflects in-app agents too. The telemetry floor only
    // sees the MCP surface (mcp_tool_calls); without this an in_app_agent
    // conversation is invisible to presence (active-now showed 0 while a human
    // was actively conversing). Silent / out-of-band (std-8), like the browser
    // heartbeat. actorKind follows the surface; the human owns the row.
    try {
      await markPresent({
        memexId: event.memexId,
        docId: event.docId,
        actorUserId: event.userId,
        actorKind: event.channel === "in_app_agent" ? "in_app_agent" : "mcp_agent",
        channel: event.channel,
        clientId: event.channel,
      });
    } catch (err) {
      console.warn("[spec-traffic] presence heartbeat failed:", err);
    }

    // ── Auto-assignment (dec-6) ───────────────────────────────────────
    if (!isAutoAssignExempt(event.toolName, event.input ?? {})) {
      try {
        // spec-122 dec-5: attribute the traffic-driven assign to the human who
        // made the triggering call, on the surface it came in on (mcp /
        // in_app_agent — guarded above), not "System".
        const trafficCtx = { actorUserId: event.userId, channel: event.channel };
        await assign(event.memexId, event.docId, event.userId, event.userId, trafficCtx);
      } catch (err) {
        console.warn(
          `[spec-traffic] auto-assign failed for ${event.toolName} on ${doc.handle}:`,
          err,
        );
      }
    }

    // ── Phase advancement: REMOVED (spec-464 dec-1) ───────────────────
    // Traffic-driven auto-advancement (spec-189) is gone. A Spec's phase now
    // changes ONLY via an explicit spec(verb: update) call or a human
    // web-UI move — no tool call moves a Spec as a side effect. This was the
    // "nobody moved it" complaint (Petya spec-4, Jonathan spec-172, ViperPro
    // spec-13) and it completes the arc spec-327/342/295 began. Presence +
    // auto-assign above STAY (separate behaviours, not the complaint).
    //
    // Ahead-of-phase agent calls are now REFUSED at the tool seam
    // (runToolWithSpecTraffic → enforcePhaseGate, spec-464 dec-2) rather than
    // silently advancing the phase; `homePhase` on the manifest drives that.
  } catch (err) {
    // Observation is advisory — never break or fail the tool call.
    console.warn("[spec-traffic] observation failed:", err);
  }
}

/**
 * spec-589 t-4: `ctx` with each ref resolved at most once, for the three gates that
 * run back to back ahead of the handler (workable, checkout, phase) [per std-39]. The
 * only write between them is the checkout stamp, and no later gate reads the checkout
 * columns, so a second resolve of the same ref could only repeat the first. The
 * handler keeps the caller's own `resolveRef`, so it still reads the Spec fresh.
 */
function withSharedResolve(ctx: ToolCtx): ToolCtx {
  const resolves = new Map<string, ReturnType<ToolCtx["resolveRef"]>>();
  return {
    ...ctx,
    resolveRef: (ref) => {
      const pending = resolves.get(ref) ?? ctx.resolveRef(ref);
      resolves.set(ref, pending);
      return pending;
    },
  };
}

/**
 * The channel-neutral seam (dec-5): BOTH tool surfaces — the MCP wrap
 * (mcp/tools.ts) and the in-app agent loop (agent/tools.ts →
 * executeServerTool) — execute their tool handlers through this one
 * function, so traffic observation has exactly one implementation.
 *
 * The wrapped ctx records the Spec each `resolveRef` lands on (every
 * doc-targeting tool resolves its ref through ctx.resolveRef); after the
 * handler SUCCEEDS, the observation runs. A throwing handler observes
 * nothing — failed calls are not traffic.
 */
export async function runToolWithSpecTraffic(
  spec: {
    name: string;
    handler: (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;
  },
  input: Record<string, unknown>,
  ctx: ToolCtx,
): Promise<string> {
  let target: { memexId: string; docId: string; slugs?: { namespace: string; memex: string } } | undefined;
  // spec-511: the Spec an explicit claim/unclaim resolved — those two resolve
  // exactly their own ref. (A gated mutation's Spec comes from the gate instead.)
  let targetSpecRef: string | undefined;
  // spec-219 dec-3 (t-3): the shared footer slot. A handler parks its dynamic
  // footer nugget here; the seat (`composeGuidanceEnvelope`) reads it back and
  // folds it into the footer, so it lands AFTER the delimiter and is persisted.
  // One holder, threaded into the handler's ctx AND handed to the seat below.
  const footerSlot: FooterSlot = {};
  // spec-656 (ac-4): the envelope describes the Spec the call's OWN `ref` names. A
  // handler that also resolves a ref on another Spec (ac create's
  // parent_decision_ref, ac link's decision_ref) used to move the target there,
  // because the last resolve won. The resolve of `input.ref` now pins it; any other
  // resolve sets it only while nothing is pinned.
  const primaryRef = typeof input.ref === "string" ? input.ref : undefined;
  let targetPinned = false;
  // spec-656 dec-3 (ac-9): a read-only call whose primary ref is an ITEM of a Spec.
  // The seat then names that Spec's phase instead of handing over its working prompt.
  let readsItem = false;
  const readOnly = manifestByName.get(spec.name)?.readOnlyHint === true;
  const wrappedCtx: ToolCtx = {
    ...ctx,
    footerSlot,
    // spec-511 t-12: the operation keys the seat's per-operation steer.
    toolOperation: resolveOperation(spec.name, input)?.key,
    resolveRef: async (ref) => {
      const result = await ctx.resolveRef(ref);
      const isPrimary = primaryRef !== undefined && ref === primaryRef;
      if (isPrimary || !targetPinned) {
        target = { memexId: result.memexId, docId: result.doc.id, slugs: result.slugs };
        targetSpecRef = result.doc.docType === "spec" ? buildDocRef(result.slugs, result.doc) : undefined;
        if (isPrimary) {
          targetPinned = true;
          readsItem = readOnly && "doc" in result.entity;
        }
      }
      return result;
    },
    // spec-219 Phase 2 / spec-598 dec-9: a tool that resolves no ref to its doc
    // (create_doc, the milestone writes) names it here, so the envelope runs for it.
    recordTargetDoc: (memexId, docId) => {
      target = { memexId, docId };
    },
  };
  // spec-589 dec-1 (t-4): the workable gate runs FIRST. A call that does work on a
  // Spec that can't be worked on right now (paused, and this user hasn't proceeded)
  // throws the stop text here — before the checkout gate, so a stopped call writes
  // nothing and stamps no checkout. The three gates share one memoised resolve, so
  // the Spec row the workable gate reads `paused_at` from is the one the checkout and
  // phase gates would have resolved anyway: zero extra queries on an unpaused Spec
  // (c-7) — one resolve fewer than before the gate, since the phase gate shares it too.
  const gateCtx = withSharedResolve(ctx);
  await enforceWorkableGate(spec.name, input, gateCtx);
  // spec-371 (dec-11): enforce the checkout gate BEFORE the handler writes. A
  // recent-colleague collision throws the agent-actionable takeover error here, so
  // the mutation never runs; otherwise this stamps the implicit checkout/refresh.
  const checkedOutRef = await enforceCheckoutGate(spec.name, input, gateCtx);
  // spec-464 dec-2: refuse an ahead-of-phase agent call BEFORE the handler
  // writes (enforcePhaseGate throws the teaching refusal), or capture an
  // advisory/nudge note to fold into the response for allowed-but-off-home
  // calls (draft planning nudge dec-3/5; behind-phase advisory dec-21). The
  // human web UI (rest_ui) is exempt inside the gate.
  const phaseNote = await enforcePhaseGate(spec.name, input, gateCtx);
  const handlerText = await spec.handler(input, wrappedCtx);
  const text = phaseNote ? `${phaseNote}\n\n${handlerText}` : handlerText;
  // spec-511: tell the surface the call checked its Spec out or released it. Only
  // reached on success — a throwing handler (a gate refusal included) signals
  // nothing, so the plugin never arms on a failure.
  // The ref is the Spec the gate checked out for a mutation — never "the last ref
  // the handler resolved", which for ac(verb: "create") / ac(verb: "link") is another
  // Spec's decision — and the claimed Spec for an explicit claim / unclaim. No
  // checkout happened → no signal. (link_ac_to_decision carried no `ref`, so it never
  // checked out; ac(verb: "link") takes the AC as `ref` and does, since spec-511 t-13.)
  const checkoutEffect = checkoutEffectOf(spec.name, input);
  const signalRef = checkoutEffect && isCheckoutGated(spec.name, input) ? checkedOutRef : targetSpecRef;
  if (checkoutEffect && signalRef) ctx.onCheckoutSignal?.({ action: checkoutEffect, ref: signalRef });
  // Awaited (not detached) so the effects are deterministic for callers and
  // tests; observeSpecTraffic never throws.
  await observeSpecTraffic({
    toolName: spec.name,
    input,
    // ToolCtx.channel defaults to 'mcp' at the call sites that omit it —
    // mirror that here (see ToolCtx.channel docs in tool-specs.ts).
    channel: ctx.channel ?? "mcp",
    userId: ctx.userId,
    ...target,
  });

  // spec-203 ac-14/ac-15 + spec-219 ac-6/ac-7: the ONE place the platform
  // guidance ENVELOPE is attached. Every tool call is the client phoning home;
  // here — and only here — the single seat (`composeGuidanceEnvelope`) takes that
  // opening to steer the client, on EVERY Spec-resolving response (terse and
  // verbose), never per-tool and never twice. The seat returns DELIMITER-LESS
  // `{ header?, footer? }`; this choke point assembles
  // `header + body + FOOTER_DELIMITER + footer` — header prepended above the
  // body, the single FOOTER_DELIMITER owned HERE (written exactly once), footer
  // after it — so the telemetry wrap that runs after this splits + persists the
  // footer (ac-17). Guards: only when the call resolved ONE Spec (`target` set —
  // list/search resolve none), and only when the body does not already carry a
  // footer (defence-in-depth; the body composes none). `composeGuidanceEnvelope`
  // is imported dynamically to keep this module free of a runtime cycle with
  // agent/tool-specs.ts (cached after first use); it never throws, but the guard
  // keeps a guidance failure off the result.
  if (target && !text.includes(FOOTER_DELIMITER)) {
    try {
      const { composeGuidanceEnvelope } = await import("../agent/tool-specs.js");
      // Pass wrappedCtx — it carries the footerSlot the handler may have parked —
      // plus the body's length, so the seat can hold the declared ceiling when
      // the budget's cadence prediction was wrong (spec-538 dec-12 A).
      const { header, footer } = await composeGuidanceEnvelope(
        target.memexId,
        target.docId,
        { ...wrappedCtx, responseBodyChars: text.length, targetSlugs: target.slugs, readsItem },
      );
      let out = text;
      if (header) out = `${header}${out}`;
      if (footer) out = `${out}\n\n${FOOTER_DELIMITER}\n${footer}`;

      // spec-510 t-13 (ac-27): record what this response ACTUALLY cost the
      // agent's context — here, because this is the first line where the whole
      // response exists. The seat used to record `footer.length`, which after
      // suppression is 84 chars against a payload that can be 92,070; the
      // backstop was therefore measuring the one part of the response the
      // cadence had just made small, and advancing ~an order of magnitude too
      // slowly exactly when it mattered.
      //
      // ORDERING IS THE CONTRACT: the claims happened inside
      // composeGuidanceEnvelope above, this records strictly after. A claim
      // granted on this response marks the total as it stood BEFORE it, which is
      // what "bytes since you were last shown this" means.
      //
      // AWAITED, as it was at the seat. Fire-and-forget was tried and is wrong
      // here: the write would race the NEXT response's claim read, so a
      // threshold would be compared against a total that had not landed yet and
      // every refresh would run late. The cost is one UPDATE that was already on
      // this path before the record moved.
      //
      // Never fatal — `recordCadenceBytes` swallows and logs its own failures (a
      // lost record costs a stale threshold, not a broken tool call), and the
      // key resolution is guarded because a throwing resolver must not cost the
      // tool its result. `ctx.cadenceKey` is memoised, so resolving it a second
      // time here costs no extra query on either surface.
      const cadenceKey = await wrappedCtx.cadenceKey?.().catch(() => undefined);
      await recordCadenceBytes(cadenceKey, out.length);

      return out;
    } catch {
      // swallow — the tool's real result already succeeded.
    }
  }
  return text;
}

// spec-342: `observeTestEventTraffic` was removed here. A CI test_event used to
// auto-advance its AC's Spec build→verify (and reopen a done Spec to verify);
// it no longer does — test events update the AC verdict + audit trail only, and
// phase is a deliberate human placement. POST /api/test-events therefore makes
// no phase change. The verdict path (applyEmissionToSummary, analytics) is
// untouched and is the sole remaining reader of the `hidden` flag.
