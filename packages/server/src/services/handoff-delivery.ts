// spec-203 Layer 2 (dec-2): decides WHEN the in-chat footer machine delivers the
// FULL phase handoff (the ~1500-word copy-button prompt) versus the compressed
// essence (Layer 1, every other response).
//
// The full handoff rides the footer ONCE per (user, session, spec, phase) —
// re-firing automatically on phase change (phase is part of the key) and after a
// TTL idle backstop. Keyed on the `session_id` the MCP dispatch already carries:
// prod telemetry (spec-203 dec-2) showed 99.7% of real tool traffic reuses one
// stable session_id across a working session, so a continuous session is primed
// once per phase and shown the essence thereafter.
//
// ── STORAGE: MIGRATED TO THE SHARED STORE (spec-510 t-4, dec-7) ──────────────
//
// This module used to reason that process-local state was fine here, because
// "cross-instance loss only causes a benign re-delivery". That was sound
// reasoning on an UNCHECKED PREMISE, and spec-510 dec-7 checked it: measured over
// 30 days to 2026-07-27, delivery runs at **2.672x per (user, session, spec,
// phase)** against a contract of 1 — 1,151 of 1,659 re-deliveries unexplained by
// the TTL below, median gap 36 seconds. 2.672 is about the Cloud Run instance
// count. The re-delivery was not occasional; it was most of the time, and each
// one re-sends ~1,500 words to an agent that already had them.
//
// The claim now lives in `agent_session_claims` (migration 0152, see
// services/session-claims.ts) under the `handoff:*` namespace, so instances share
// one answer. spec-203 is `done` — its dec-2 is superseded here, not retro-edited;
// the supersession is recorded in spec-510 dec-7 and issue-3.
//
// ── NO RETREAT PATH ANY MORE (spec-510 issue-9) ─────────────────────────────
//
// Until the shared store had held in production, a rollout flag kept the old
// process-local Map alive as the retreat (dec-9). issue-9 retired both on that
// evidence: 12 days ON in prod, zero re-deliveries inside the TTL (618 in the
// 15 days before), every remaining re-delivery the TTL backstop below (s-18).
// The Map was the defect — one per instance — so it is deleted, not kept.

import { claimOnce } from "./session-claims.js";

// TTL backstop. Per spec-203 dec-2 this is POLISH, not load-bearing: session_id
// is stable across ~99-min sessions, so within one session+phase the full is
// delivered once and the essence thereafter — the TTL only re-primes a session
// that returns after a long idle gap.
export const FULL_HANDOFF_TTL_MS = 30 * 60 * 1000;

/**
 * The claim key inside the session row.
 *
 * dec-7 wrote this namespace as `handoff:{spec}:{phase}`, and the row is already
 * keyed by session — but the SHIPPED key is (user, session, spec, phase). USER IS
 * KEPT because dropping it would silently under-deliver for a second user sharing
 * one session id, and the contract for this task is that only the STORAGE moves.
 * A narrower key is a behaviour change wearing a refactor's clothes.
 */
export function handoffClaimKey(userId: string, specId: string, phase: string): string {
  // CARRIES THE USER, under the rule stated at `claimOnce` in session-claims.ts
  // (dec-14): a claim whose loss is expensive and unrecoverable is scoped to the
  // user, because `sessionId` is an unvalidated client header and two users can
  // present the same one. Losing this to a collision withholds a whole phase
  // prompt from someone who has never read it. The sibling `block:` key
  // deliberately does NOT carry it, and the rule is where that asymmetry is
  // justified — read it there rather than inferring a convention from here.
  return `handoff:${userId}:${specId}:${phase}`;
}

/**
 * Check-and-claim: resolves true when the full handoff SHOULD ride this response
 * — it has not been delivered for this (user, session, spec, phase) yet, or the
 * TTL backstop has elapsed since the last delivery. False means the footer should
 * carry the compressed essence instead.
 *
 * ⚠ ASYNC since spec-510 t-4. The caller keeps it LAST in its `&&` chain so the
 * claim is only made when a handoff would actually be delivered — awaiting it
 * unconditionally would consume claims on responses that deliver nothing (and
 * `HANDOFF_BUTTON_BY_PHASE` is a Partial: draft and done have no handoff at all).
 *
 * Time is computed IN-DB via `now()`, deliberately: that is what lets instances
 * agree regardless of clock skew. There is no injected clock.
 */
export async function claimFullHandoffDelivery(
  userId: string,
  sessionId: string,
  specId: string,
  phase: string,
  ttlMs: number = FULL_HANDOFF_TTL_MS,
): Promise<boolean> {
  return claimOnce(sessionId, handoffClaimKey(userId, specId, phase), { ttlMs });
}
