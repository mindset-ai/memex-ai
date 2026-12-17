// spec-693 dec-3 / spec-695 dec-2, dec-6: what the MCP server tells a person's agent beyond
// MEMEX_AGENT_INSTRUCTIONS.
//
// Two parts, decided per request:
//   - the Spec offer, one sentence in front of the base instructions, for everyone with the
//     offer on (`specOfferOn`), at every stage;
//   - the setup script after them, and a short block in every tool response's platform
//     footer, while the person is `new` or `invited` (`onboardingStageFor`).
// The text is the Scaffold's (@memex/shared onboarding.ts, std-15/std-23); nothing here
// words it.
//
// COST [per std-39]. The stage and the offer are decided from what the session upsert every
// /mcp request already runs returned (mcp-telemetry `upsertSession`), so a learning or
// regular person, and anyone outside the new experience, costs no query here at all
// (spec-695 ac-14). Only a new or invited person pays one indexed read, to name the Memex
// they work in, and that is remembered briefly, because an agent makes a burst of requests
// while connecting.
//
// It never fails an MCP request [per std-53]: if the Memex cannot be read, the error is
// logged with its object and the script tells the agent to ask which one.

import { and, eq, inArray, isNull, or } from "drizzle-orm";
import {
  renderOnboardingFooter,
  renderOnboardingGuidance,
  specOfferLine,
  type OnboardingStage,
  type OnboardingVariant,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs } from "../db/schema.js";
import { FOOTER_DELIMITER } from "../mcp/footer-delimiter.js";
import { recordOnboardingGuidanceServed } from "./funnel-events.js";
import { onboardingStageFor, specOfferOn, toUserExperience } from "./new-experience.js";
import type { SessionCaller } from "./mcp-telemetry.js";

/** The setup script and footer block for a person who is new or just invited. */
export interface McpOnboarding {
  variant: OnboardingVariant;
  /** `new` | `returning` | `invited`, for the usage event. */
  experience: string;
  /** Follows MEMEX_AGENT_INSTRUCTIONS. */
  instructions: string;
  /** Carried in the platform footer of every tool response. */
  footer: string;
}

/** What createMcpServer serves this caller. */
export interface McpGuidance {
  stage: OnboardingStage;
  /** Goes in front of MEMEX_AGENT_INSTRUCTIONS; null when the person's offer is off. */
  specOffer: string | null;
  onboarding: McpOnboarding | null;
}

/** The server's instructions for a caller: the offer first, the base unchanged, then the script. */
export function instructionsFor(base: string, guidance?: McpGuidance | null): string {
  return [guidance?.specOffer, base, guidance?.onboarding?.instructions]
    .filter((part): part is string => !!part)
    .join("\n\n");
}

/**
 * spec-693 ac-18: the guidance for a variant, apart from how the stage is decided. A later
 * Spec adds its own text here (per phase, spec-637) and the stage stays as it is. `memexRef`
 * is null when the person could be in more than one Memex: the text then tells the agent to
 * ask, never to guess [per std-5].
 */
export function onboardingGuidanceFor(input: {
  variant: OnboardingVariant;
  memexRef: string | null;
  specOffer: boolean;
}): { instructions: string; footer: string } {
  return { instructions: renderOnboardingGuidance(input), footer: renderOnboardingFooter() };
}

/** A tool response's text with the onboarding block at the end of its platform footer. */
export function withOnboardingFooter(text: string, footer: string): string {
  return text.includes(FOOTER_DELIMITER)
    ? `${text}\n\n${footer}`
    : `${text}\n\n${FOOTER_DELIMITER}\n${footer}`;
}

// ── The Memex the script names ────────────────────────────────────────────────

const REMEMBER_MS = 30_000;
const REMEMBER_MAX = 5_000;
const rememberedMemex = new Map<string, { until: number; ref: string | null }>();

/** Test-only: forget every remembered Memex. */
export function _resetMcpOnboardingMemory(): void {
  rememberedMemex.clear();
}

/**
 * The one Memex this person works in (org membership, std-4, or their own), or null when
 * there is none or more than one.
 */
async function onlyWorkingMemex(userId: string): Promise<string | null> {
  const now = Date.now();
  const hit = rememberedMemex.get(userId);
  if (hit && hit.until > now) return hit.ref;
  const memberOf = db
    .select({ namespaceId: orgs.namespaceId })
    .from(orgMemberships)
    .innerJoin(orgs, eq(orgMemberships.orgId, orgs.id))
    .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.status, "active")));
  const rows = await db
    .select({ namespace: namespaces.slug, memex: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(
      or(
        inArray(namespaces.id, memberOf),
        and(eq(namespaces.ownerUserId, userId), isNull(memexes.replacedAt)),
      ),
    )
    .limit(2);
  const ref = rows.length === 1 ? `${rows[0].namespace}/${rows[0].memex}` : null;
  if (rememberedMemex.size >= REMEMBER_MAX) rememberedMemex.clear();
  rememberedMemex.set(userId, { until: now + REMEMBER_MS, ref });
  return ref;
}

// ── The guidance, per person ──────────────────────────────────────────────────

const SCRIPT_FOR: Partial<Record<OnboardingStage, OnboardingVariant>> = {
  new: "full",
  invited: "invited",
};

/**
 * What this MCP caller's agent is told. `caller` is what the session upsert returned; null
 * (the upsert failed) serves the base instructions alone. Never throws.
 */
export async function resolveMcpGuidance(caller: SessionCaller | null): Promise<McpGuidance | null> {
  if (!caller) return null;
  const stage = onboardingStageFor(caller, caller);
  const offered = specOfferOn(caller);
  const guidance: McpGuidance = {
    stage,
    specOffer: offered ? specOfferLine() : null,
    onboarding: null,
  };
  const variant = SCRIPT_FOR[stage];
  const experience = toUserExperience(caller.experience);
  if (!variant || !experience) return guidance;

  let memexRef: string | null = null;
  try {
    memexRef = await onlyWorkingMemex(caller.id);
  } catch (err) {
    console.error("[mcp-onboarding] Memex read failed; the script asks which one", err);
  }
  guidance.onboarding = {
    variant,
    experience,
    ...onboardingGuidanceFor({ variant, memexRef, specOffer: offered }),
  };
  return guidance;
}

/** Records `onboarding.guidance_served` the first time this person is served. Never throws. */
export function recordGuidanceServed(userId: string, onboarding: McpOnboarding): void {
  void recordOnboardingGuidanceServed(userId, onboarding.experience, onboarding.variant).catch(
    (err: unknown) => {
      console.error("[mcp-onboarding] guidance_served not recorded", err);
    },
  );
}
