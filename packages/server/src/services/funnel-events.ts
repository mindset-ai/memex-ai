// Activation-funnel emitters (spec-297 dec-1, extended by spec-632): the direct-path
// user-scoped events.
//
// These are not mutate() outcomes, or have no Memex by nature, so they are written by a
// direct recordUsageEvent({ source:'backend' }) call. Each call is advisory:
// recordUsageEvent swallows its own failures, and the claim below does the same, so a
// telemetry hiccup can never disturb signup, a handshake or a tool call.
//
// Ladder rungs (spec-632 dec-4) fire once per user through user_journey_milestones. Only
// users we can honestly call "first" are tracked: accounts created since tracking began,
// plus anyone classified new or returning. An older account may already have connected,
// so it never claims a first.

import { sql } from "drizzle-orm";
import type { SignupSource } from "@memex/shared";
import { db } from "../db/connection.js";
import type { UsageEvent } from "../db/schema.js";
import { recordUsageEvent } from "./usage-events.js";

function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.error("[funnel-events]", ...args);
}

export type AccountCreatedMethod = "password" | "magic_link" | "google" | "system";
export type EmailVerifiedMethod =
  | "email_link"
  | "magic_link"
  | "google"
  | "password_reset"
  | "system";

export type JourneyMilestone =
  | "setup_completed"
  | "first_connection"
  | "first_tool_call"
  | "first_agent_result"
  | "first_spec_without_agent"
  | "first_ac_verified"
  | "onboarding_guidance_served";

/** Accounts created from this moment are tracked for first-time ladder events. */
const LADDER_TRACKING_START = "2026-11-18T00:00:00Z";

/**
 * Whether this account's firsts are claimed on the ladder rungs: the same rule as the
 * claim's WHERE clause below. For a tracked account a missing rung means "not yet".
 */
export function climbsLadder(user: { experience?: string | null; createdAt: Date }): boolean {
  return (
    user.experience === "new" ||
    user.experience === "returning" ||
    user.createdAt.getTime() >= Date.parse(LADDER_TRACKING_START)
  );
}

// Tool calls and AC events are hot paths, so a settled answer is remembered briefly and
// repeat calls cost no query [per std-39 cl-7]. Bounded, and only ever an optimisation:
// the primary key remains the guarantee.
const CLAIM_MEMORY_MS = 10 * 60 * 1000;
const CLAIM_MEMORY_MAX = 5000;
const settledClaims = new Map<string, number>();

/** Test-only: forget remembered claims. */
export function _resetJourneyMilestoneMemory(): void {
  settledClaims.clear();
}

/** True for exactly one caller per tracked user and milestone. */
export async function claimJourneyMilestone(
  userId: string,
  milestone: JourneyMilestone,
): Promise<boolean> {
  const key = `${userId}:${milestone}`;
  if ((settledClaims.get(key) ?? 0) > Date.now()) return false;
  try {
    const rows = await db.execute(sql`
      INSERT INTO user_journey_milestones (user_id, milestone)
      SELECT u.id, ${milestone}
      FROM users u
      WHERE u.id = ${userId}
        AND (u.experience IN ('new', 'returning') OR u.created_at >= ${LADDER_TRACKING_START}::timestamptz)
      ON CONFLICT DO NOTHING
      RETURNING user_id
    `);
    if (settledClaims.size >= CLAIM_MEMORY_MAX) settledClaims.clear();
    settledClaims.set(key, Date.now() + CLAIM_MEMORY_MS);
    return rows.length > 0;
  } catch (err) {
    log("milestone claim failed (advisory, swallowed):", err);
    return false;
  }
}

function direct(
  name: string,
  userId: string | null,
  props?: Record<string, unknown>,
  memexId: string | null = null,
): Promise<UsageEvent | null> {
  return recordUsageEvent({ memexId, actorUserId: userId, name, source: "backend", props });
}

async function directOnce(
  milestone: JourneyMilestone,
  name: string,
  userId: string,
  props?: Record<string, unknown>,
  memexId: string | null = null,
): Promise<UsageEvent | null> {
  if (!(await claimJourneyMilestone(userId, milestone))) return null;
  return direct(name, userId, props, memexId);
}

// ── Signup and verification ─────────────────────────────────────────────────

/** A user row was actually inserted. Called only by the code that won the insert. */
export function recordAccountCreated(
  userId: string,
  method: AccountCreatedMethod,
): Promise<UsageEvent | null> {
  return direct("account.created", userId, { method });
}

/** Called only by the update that moved email_verified_at from NULL. */
export function recordEmailVerified(
  userId: string,
  method: EmailVerifiedMethod,
): Promise<UsageEvent | null> {
  return direct("auth.email_verified", userId, { method });
}

export function recordVerificationSent(userId: string): Promise<UsageEvent | null> {
  return direct("auth.verification_sent", userId);
}

export function recordVerificationResent(userId: string): Promise<UsageEvent | null> {
  return direct("auth.verification_resent", userId);
}

export function recordVerificationFailed(reason: string): Promise<UsageEvent | null> {
  return direct("auth.verification_failed", null, { reason });
}

/**
 * The source a new account's signup link carried was stored (spec-632 dec-3). Carries the
 * campaign labels too (spec-38), so the Mixpanel sign-up funnel can be broken down by
 * campaign. Each value passes the registry's campaign_label rule unchanged, since it is
 * the same check that admitted it at signup.
 */
export function recordSignupSourceCaptured(
  userId: string,
  source: SignupSource,
): Promise<UsageEvent | null> {
  return direct("signup.source_captured", userId, {
    has_campaign: Boolean(source.utm_campaign),
    utm_source: source.utm_source,
    utm_medium: source.utm_medium,
    utm_campaign: source.utm_campaign,
    utm_content: source.utm_content,
    utm_term: source.utm_term,
  });
}

// ── Agent connection ────────────────────────────────────────────────────────

/** A coarse client family. The reported name is free text and is never stored as sent. */
export function mcpClientFamily(clientInfo: unknown): string {
  const raw = (clientInfo as { name?: unknown } | null)?.name;
  const name = typeof raw === "string" ? raw.toLowerCase() : "";
  if (!name) return "unknown";
  if (name.includes("claude") && name.includes("code")) return "claude-code";
  if (name.includes("cursor")) return "cursor";
  if (name.includes("copilot") || name.includes("vscode") || name.includes("visual studio")) {
    return "vscode";
  }
  if (name.includes("windsurf")) return "windsurf";
  if (name.includes("zed")) return "zed";
  if (name.includes("codex")) return "codex";
  if (name.includes("claude")) return "claude";
  return "other";
}

export function recordMcpAuthStarted(userId: string): Promise<UsageEvent | null> {
  return direct("mcp.auth_started", userId);
}

export function recordMcpAuthCompleted(userId: string): Promise<UsageEvent | null> {
  return direct("mcp.auth_completed", userId);
}

/** The server answered `initialize`. One event per handshake; the first is marked. */
export async function recordMcpConnected(
  userId: string,
  clientInfo?: unknown,
): Promise<UsageEvent | null> {
  const first = await claimJourneyMilestone(userId, "first_connection");
  return direct("mcp.connected", userId, {
    client: mcpClientFamily(clientInfo),
    ...(first ? { first_connection: true } : {}),
  });
}

/**
 * One event per invocation (spec-297 dec-3), the first marked. `memexId` is the resolved
 * Memex, NULL only for the Memex-agnostic tools.
 */
export async function recordMcpToolCalled(
  userId: string,
  toolName: string,
  memexId: string | null | undefined,
): Promise<UsageEvent | null> {
  const first = await claimJourneyMilestone(userId, "first_tool_call");
  return direct(
    "mcp.tool_called",
    userId,
    { tool_name: toolName, ...(first ? { first_tool_call: true } : {}) },
    memexId ?? null,
  );
}

// ── First value ─────────────────────────────────────────────────────────────

export function recordFirstAgentResult(
  userId: string,
  memexId: string,
  docType: string,
): Promise<UsageEvent | null> {
  return directOnce(
    "first_agent_result",
    "activation.first_agent_result",
    userId,
    { doc_type: docType },
    memexId,
  );
}

/**
 * spec-693: the MCP server first gave this person's agent the onboarding guidance. Once per
 * person, through the same rung claim; only classified people are ever in the window, and
 * every one of them is tracked. Never the guidance text.
 */
export function recordOnboardingGuidanceServed(
  userId: string,
  experience: string,
  variant: string,
): Promise<UsageEvent | null> {
  return directOnce("onboarding_guidance_served", "onboarding.guidance_served", userId, {
    experience,
    variant,
  });
}

export function recordFirstSpecWithoutAgent(
  userId: string,
  memexId: string,
  source: string,
): Promise<UsageEvent | null> {
  return directOnce(
    "first_spec_without_agent",
    "activation.first_spec_without_agent",
    userId,
    { source },
    memexId,
  );
}

/** A passing, non-hidden AC event. Attributed to the emission key's owner (spec-453 dec-9). */
export async function recordFirstAcVerified(
  userId: string | null | undefined,
  memexId: string,
): Promise<UsageEvent | null> {
  if (!userId) return null;
  return directOnce("first_ac_verified", "activation.first_ac_verified", userId, undefined, memexId);
}

// ── Team ────────────────────────────────────────────────────────────────────

export function recordInviteSent(userId: string, memexId: string): Promise<UsageEvent | null> {
  return direct("invite.sent", userId, undefined, memexId);
}

export function recordInviteAccepted(userId: string): Promise<UsageEvent | null> {
  return direct("invite.accepted", userId);
}

// ── Events whose call sites belong to Specs still being built ───────────────

/** spec-629: call when workspace setup commits. Fires once per user. */
export function recordSetupCompleted(
  userId: string,
  memexId: string,
): Promise<UsageEvent | null> {
  return directOnce("setup_completed", "setup.completed", userId, undefined, memexId);
}

/** spec-630: call when a feature turns on for a Memex. */
export function recordFeatureEnabled(input: {
  userId: string | null;
  memexId: string;
  feature: string;
  how: "used" | "unlocked" | "manual";
}): Promise<UsageEvent | null> {
  return direct(
    "feature.enabled",
    input.userId,
    { feature: input.feature, how: input.how },
    input.memexId,
  );
}

/** spec-631: call when the setup steps have been handed to the mail sender. */
export function recordConnectSetupEmailed(userId: string): Promise<UsageEvent | null> {
  return direct("connect.setup_emailed", userId);
}

/** spec-633: call when a dormant user is classified as returning. */
export function recordReturningStarted(
  userId: string,
  trigger: string,
): Promise<UsageEvent | null> {
  return direct("experience.returning_started", userId, { trigger });
}

/**
 * spec-635 dec-6: an existing user signed in from a link carrying utm_campaign. The three
 * utm values are the only properties.
 */
export function recordLifecycleLinkFollowed(
  userId: string,
  utm: { utm_source?: string; utm_medium?: string; utm_campaign: string },
): Promise<UsageEvent | null> {
  return direct("lifecycle.link_followed", userId, {
    ...(utm.utm_source ? { utm_source: utm.utm_source } : {}),
    ...(utm.utm_medium ? { utm_medium: utm.utm_medium } : {}),
    utm_campaign: utm.utm_campaign,
  });
}

/**
 * spec-634 issue-12: call only from the write that moved getting_started_hidden_at from
 * NULL, so a person hiding it twice is counted once. `experience` is the classification.
 */
export function recordGettingStartedHidden(
  userId: string,
  experience: string,
): Promise<UsageEvent | null> {
  return direct("home.hidden", userId, { experience });
}

/** spec-693 dec-1: a Getting Started setup token was minted, when the person clicked Copy. */
export function recordSetupTokenMinted(userId: string): Promise<UsageEvent | null> {
  return direct("getting_started.setup_token_minted", userId);
}

/** spec-695 dec-4: the person changed "Offer to plan features as Specs" in Settings. */
export function recordSpecOfferSwitched(userId: string, on: boolean): Promise<UsageEvent | null> {
  return direct("spec_offer.switched", userId, { on });
}

// ── Identity ────────────────────────────────────────────────────────────────

/**
 * The anonymous-to-identified stitch (spec-324). Emitted when a `visitor_id` first binds
 * to a user, carrying both ids so the sink can merge the visitor's earlier events.
 */
export async function recordIdentityMerge(
  userId: string,
  visitorId: string,
): Promise<UsageEvent | null> {
  return recordUsageEvent({
    memexId: null,
    actorUserId: userId,
    visitorId,
    name: "identity.merged",
    source: "backend",
  });
}
