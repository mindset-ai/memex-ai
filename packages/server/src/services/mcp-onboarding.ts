// spec-693 dec-3 / dec-4: the onboarding guidance the MCP server gives a new person's agent.
//
// While the person is in the onboarding window (`onboardingVariantFor`, new-experience.ts),
// the server's instructions carry the guidance after MEMEX_AGENT_INSTRUCTIONS, and every
// tool response carries a short block in its platform footer. The text is the Scaffold's
// (@memex/shared onboarding.ts, std-15/std-23); nothing here words it.
//
// COST [per std-39]. The user-row facts ride on the session upsert every /mcp request
// already runs (mcp-telemetry `upsertSession`), so a person outside the new experience
// costs no query here at all (ac-13). Only a person whose Getting Started is `full` pays
// one indexed read of the Memexes they work in; only an invited person whose page is
// still `connect` pays the primary-key read of their `first_tool_call` rung. The answer is
// remembered per person for a short while, so the burst of requests an agent makes while
// connecting costs one read, and it is forgotten after each of their tool calls, which is
// where a first agent result comes from: the window closes on the next request.
//
// It never fails an MCP request [per std-53]: any error is logged with its object and the
// request is served without guidance.

import { and, eq, inArray, isNull, or } from "drizzle-orm";
import {
  renderOnboardingFooter,
  renderOnboardingGuidance,
  type MemexFeatureState,
  type OnboardingVariant,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs } from "../db/schema.js";
import { FOOTER_DELIMITER } from "../mcp/footer-delimiter.js";
import { recordOnboardingGuidanceServed } from "./funnel-events.js";
import { hasAgentActed } from "./mcp-connection.js";
import { gettingStartedFor, onboardingVariantFor, toUserExperience } from "./new-experience.js";
import type { SessionCaller } from "./mcp-telemetry.js";

/** What createMcpServer serves to a caller in the window. */
export interface McpOnboarding {
  variant: OnboardingVariant;
  /** `new` | `returning` | `invited`, for the usage event. */
  experience: string;
  /** Appended to MEMEX_AGENT_INSTRUCTIONS. */
  instructions: string;
  /** Carried in the platform footer of every tool response. */
  footer: string;
}

/**
 * spec-693 ac-18: the guidance for a variant, apart from how the window is computed. A
 * later Spec adds its own text here (per phase, spec-637) and the window stays as it is.
 * `memexRef` is null when the person could be in more than one Memex: the text then tells
 * the agent to ask, never to guess [per std-5].
 */
export function onboardingGuidanceFor(input: {
  variant: OnboardingVariant;
  memexRef: string | null;
}): { instructions: string; footer: string } {
  return {
    instructions: renderOnboardingGuidance({ variant: input.variant, memexRef: input.memexRef }),
    footer: renderOnboardingFooter({}),
  };
}

/** A tool response's text with the onboarding block at the end of its platform footer. */
export function withOnboardingFooter(text: string, footer: string): string {
  return text.includes(FOOTER_DELIMITER)
    ? `${text}\n\n${footer}`
    : `${text}\n\n${FOOTER_DELIMITER}\n${footer}`;
}

// ── The window, per person ────────────────────────────────────────────────────

const REMEMBER_MS = 30_000;
const REMEMBER_MAX = 5_000;
/** Per person; `facts` is the user-row part of the answer, so a change to it decides anew. */
const remembered = new Map<string, { facts: string; until: number; value: McpOnboarding | null }>();

/** Test-only: forget every remembered answer. */
export function _resetMcpOnboardingMemory(): void {
  remembered.clear();
}

/** Forget this person's answer, so their next request decides again. */
export function forgetMcpOnboarding(userId: string): void {
  remembered.delete(userId);
}

/** The Memexes the person works in (org membership, std-4, and their own), with state. */
async function workingMemexes(
  userId: string,
): Promise<Array<{ ref: string; featureState: MemexFeatureState | null }>> {
  const memberOf = db
    .select({ namespaceId: orgs.namespaceId })
    .from(orgMemberships)
    .innerJoin(orgs, eq(orgMemberships.orgId, orgs.id))
    .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.status, "active")));
  const rows = await db
    .select({
      namespace: namespaces.slug,
      memex: memexes.slug,
      featureState: memexes.featureState,
    })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(
      or(
        inArray(namespaces.id, memberOf),
        and(eq(namespaces.ownerUserId, userId), isNull(memexes.replacedAt)),
      ),
    )
    .limit(50);
  return rows.map((row) => ({
    ref: `${row.namespace}/${row.memex}`,
    featureState: (row.featureState as MemexFeatureState | null) ?? null,
  }));
}

async function decide(caller: SessionCaller): Promise<McpOnboarding | null> {
  const given = gettingStartedFor(caller);
  if (given !== "full" && given !== "connect") return null;
  const experience = toUserExperience(caller.experience);
  if (!experience) return null;

  let variant: OnboardingVariant | null;
  let memexRef: string | null = null;
  if (given === "full") {
    const working = await workingMemexes(caller.id);
    // A NULL feature state is a Memex from before the first run, with content of its own.
    const awaiting = working.filter((m) => m.featureState && !m.featureState.firstAgentResultAt);
    variant = onboardingVariantFor(caller, {
      memexHasFirstAgentResult: working.length > 0 && awaiting.length === 0,
    });
    if (working.length === 1) memexRef = working[0].ref;
  } else {
    variant = onboardingVariantFor(caller, { agentHasActed: await hasAgentActed(caller) });
    if (variant) {
      const working = await workingMemexes(caller.id);
      if (working.length === 1) memexRef = working[0].ref;
    }
  }
  if (!variant) return null;
  return { variant, experience, ...onboardingGuidanceFor({ variant, memexRef }) };
}

/**
 * The guidance for this MCP caller, or null outside the onboarding window. `caller` is
 * what the session upsert returned; null (the upsert failed) serves no guidance. Never
 * throws.
 */
export async function resolveMcpOnboarding(
  caller: SessionCaller | null,
): Promise<McpOnboarding | null> {
  if (!caller) return null;
  // Decided from the user row alone, with no query, for everyone outside the window's
  // classifications (ac-13).
  const given = gettingStartedFor(caller);
  if (given !== "full" && given !== "connect") return null;

  const facts = `${caller.experience}|${caller.gettingStartedHiddenAt ? 1 : 0}`;
  const now = Date.now();
  const hit = remembered.get(caller.id);
  if (hit && hit.facts === facts && hit.until > now) return hit.value;
  try {
    const value = await decide(caller);
    if (remembered.size >= REMEMBER_MAX) remembered.clear();
    remembered.set(caller.id, { facts, until: now + REMEMBER_MS, value });
    return value;
  } catch (err) {
    console.error("[mcp-onboarding] window check failed; served without guidance", err);
    return null;
  }
}

/** Records `onboarding.guidance_served` the first time this person is served. Never throws. */
export function recordGuidanceServed(userId: string, onboarding: McpOnboarding): void {
  void recordOnboardingGuidanceServed(userId, onboarding.experience, onboarding.variant).catch(
    (err: unknown) => {
      console.error("[mcp-onboarding] guidance_served not recorded", err);
    },
  );
}
