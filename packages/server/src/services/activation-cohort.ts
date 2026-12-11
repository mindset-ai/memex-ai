// spec-427 t-5 (dec-2) — the per-user activation cohort primitive the daily drip consumes.
// Cohorts are derived at SEND TIME from the reliable `users` row + funnel state, NEVER
// from the `account.created` event (ac-8: an SSO/magic-link user emits no account.created
// but must still be evaluated).
//
// spec-693 dec-7 reshaped the cohorts around connecting an agent:
//   connected_inactive    connected an agent, and no Memex of theirs has a first agent
//                         result yet. Tool calls no longer matter: most stalled
//                         connections are an agent that made one call and stopped.
//   copied_not_connected  a person in the new experience who copied the install command
//                         (connect.install_action) and never connected.
// signed_in_dormant (spec-635 dec-2's early nudge) is unchanged.
//
// The cohorts are mutually exclusive by construction: connected_inactive requires a
// connection; the other two require none, and having copied the command decides between them.

import { and, eq, sql } from "drizzle-orm";
import { db, runWithUserId, type Db } from "../db/connection.js";
import { documents, users, usageEvents } from "../db/schema.js";
import { toUserExperience } from "./new-experience.js";

export type ActivationCohort = "connected_inactive" | "copied_not_connected" | "signed_in_dormant";

export interface ActivationState {
  /** Which activation email the user currently qualifies for, or null (activated / ineligible). */
  cohort: ActivationCohort | null;
  /** When the user entered that cohort — the anchor its dwell and window are measured from. */
  enteredAt: Date | null;
  /** The person's one Memex as `<namespace>/<memex>`, or null when they have none or several. */
  memexRef?: string | null;
}

/** The funnel signals the cohort ladder keys on. */
export interface ActivationSignals {
  /** Set by all three auth paths (password verify, SSO, magic-link) — the "verified signup" gate. */
  emailVerifiedAt: Date | null;
  mcpConnected: boolean;
  /** spec-693: copied the install command on Getting Started (new experience only). */
  copiedCommand: boolean;
  /** spec-693: a Memex they work in has its agent's first result. */
  hasFirstAgentResult: boolean;
  hasSpec: boolean;
}

/**
 * The PURE cohort ladder. At most one cohort per user; evaluated live.
 *   connected_inactive    connected AND no first agent result (spec-693 dec-7).
 *   copied_not_connected  never connected AND copied the command AND no first agent result.
 *   signed_in_dormant     verified AND never connected AND no Spec (spec-635 dec-2).
 * A person who copied the command gets the copied variant in place of the early nudge:
 * both ask them to connect, and one email is enough.
 */
export function classifyActivationCohort(s: ActivationSignals): ActivationCohort | null {
  if (s.mcpConnected) return s.hasFirstAgentResult ? null : "connected_inactive";
  if (s.copiedCommand && !s.hasFirstAgentResult) return "copied_not_connected";
  if (!s.hasSpec && s.emailVerifiedAt) return "signed_in_dormant";
  return null;
}

// The earliest time this person recorded `name`. usage_events has no RLS; the read rides
// usage_events_actor_occurred_idx (actor_user_id, occurred_at) [std-39].
async function firstEventAt(userId: string, name: string, conn: Db): Promise<Date | null> {
  const [row] = await conn
    // min() comes back as a timestamp string from the driver — coerce to Date below.
    .select({ at: sql<string | null>`min(${usageEvents.occurredAt})` })
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, name)));
  return row?.at ? new Date(row.at) : null;
}

interface MemexReach {
  hasFirstAgentResult: boolean;
  memexRef: string | null;
}

/**
 * The Memexes this person works in (active org memberships, plus a personal Memex they
 * have not left), whether any has its agent's first result, and the one to name when
 * there is exactly one. A `first_agent_result` rung on their ladder also counts, so a
 * result in a Memex they have since left still ends the nudge. One statement, every
 * join on an indexed key [std-39]; none of these tables carries tenant RLS.
 */
async function memexReach(userId: string, conn: Db): Promise<MemexReach> {
  const rows = (await conn.execute(sql`
    SELECT n.slug || '/' || m.slug AS ref,
           coalesce(m.feature_state ? 'firstAgentResultAt', false) AS has_result
      FROM org_memberships om
      JOIN orgs o ON o.id = om.org_id
      JOIN namespaces n ON n.id = o.namespace_id
      JOIN memexes m ON m.namespace_id = n.id
     WHERE om.user_id = ${userId} AND om.status = 'active'
    UNION ALL
    SELECT n.slug || '/' || m.slug, coalesce(m.feature_state ? 'firstAgentResultAt', false)
      FROM namespaces n
      JOIN memexes m ON m.namespace_id = n.id
     WHERE n.owner_user_id = ${userId} AND m.replaced_at IS NULL
    UNION ALL
    SELECT NULL, true
      FROM user_journey_milestones
     WHERE user_id = ${userId} AND milestone = 'first_agent_result'
  `)) as unknown as { ref: string | null; has_result: boolean }[];
  const refs = rows.flatMap((r) => (r.ref ? [r.ref] : []));
  return {
    hasFirstAgentResult: rows.some((r) => r.has_result === true),
    memexRef: refs.length === 1 ? refs[0]! : null,
  };
}

// Has this person authored a (non-demo) Spec? Only the early nudge asks. Under the
// runtime role documents is memex-scoped, so the read runs in the user's context, which
// makes their own rows visible across Memexes (as journey-state.ts does).
function hasAuthoredSpec(userId: string, conn: Db): Promise<boolean> {
  return runWithUserId(userId, async () => {
    const [row] = await conn
      .select({ one: sql<number>`1` })
      .from(documents)
      .where(
        and(eq(documents.createdByUserId, userId), eq(documents.docType, "spec"), eq(documents.isDemo, false)),
      )
      .limit(1);
    return !!row;
  });
}

/**
 * Evaluate a user's current activation state (cohort + the anchor its timers run from).
 * Reads are taken only as the ladder needs them: a connected person costs the users row,
 * one indexed event read and one Memex read. Returns `{cohort:null}` for an activated,
 * unverified, or unknown user.
 */
export async function evaluateActivationState(userId: string, conn: Db = db): Promise<ActivationState> {
  const [u] = await conn
    .select({ emailVerifiedAt: users.emailVerifiedAt, experience: users.experience })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u) return { cohort: null, enteredAt: null };

  const connectedAt = await firstEventAt(userId, "mcp.connected", conn);
  // spec-693: only someone in the new experience copies the Getting Started command, and
  // only they are sent the copied variant.
  const copiedAt =
    !connectedAt && toUserExperience(u.experience) !== null
      ? await firstEventAt(userId, "connect.install_action", conn)
      : null;
  const reach = connectedAt || copiedAt ? await memexReach(userId, conn) : null;
  const hasFirstAgentResult = reach?.hasFirstAgentResult ?? false;
  // Only the early nudge reads it, so it is only queried when the ladder can reach it.
  const reachesNudge = !connectedAt && !(copiedAt && !hasFirstAgentResult) && u.emailVerifiedAt !== null;
  const cohort = classifyActivationCohort({
    emailVerifiedAt: u.emailVerifiedAt,
    mcpConnected: connectedAt !== null,
    copiedCommand: copiedAt !== null,
    hasFirstAgentResult,
    hasSpec: reachesNudge ? await hasAuthoredSpec(userId, conn) : false,
  });

  if (cohort === "connected_inactive") return { cohort, enteredAt: connectedAt, memexRef: reach?.memexRef ?? null };
  if (cohort === "copied_not_connected") return { cohort, enteredAt: copiedAt, memexRef: reach?.memexRef ?? null };
  if (cohort === "signed_in_dormant") return { cohort, enteredAt: u.emailVerifiedAt };
  return { cohort: null, enteredAt: null };
}
