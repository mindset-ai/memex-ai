// spec-629: who is in the new experience. Everything that branches on it asks here, so the
// classification is read in one place.
//
// spec-649: the NEW_EXPERIENCE_ENABLED release switch is gone; the new first run is the only
// first run. A NULL `users.experience` is an account that predates it, and keeps the
// behaviour it already had.

import type { OnboardingStage } from "@memex/shared";
import { USER_EXPERIENCES, type UserExperience } from "../db/schema.js";

export type { UserExperience };

/** The classification as a known value; anything else, NULL included, is an existing user. */
export function toUserExperience(value: unknown): UserExperience | null {
  return USER_EXPERIENCES.find((experience) => experience === value) ?? null;
}

/** True when the user is `new` or `returning`. Invited users are not. */
export function isInNewExperience(user: { experience?: string | null }): boolean {
  const experience = toUserExperience(user.experience);
  return experience === "new" || experience === "returning";
}

function isClassifiedAs(user: { experience?: string | null }, ...groups: UserExperience[]): boolean {
  const experience = toUserExperience(user.experience);
  return experience !== null && groups.includes(experience);
}

/**
 * New and invited users work in org Memexes only: they never get a personal namespace.
 * spec-633: so does a returning user with no Spec, who sets up a workspace the same way.
 */
export function hasOrgOnlyWorkspace(user: {
  experience?: string | null;
  returningPath?: string | null;
}): boolean {
  if (isClassifiedAs(user, "new", "invited")) return true;
  return isClassifiedAs(user, "returning") && user.returningPath === "setup";
}

/**
 * spec-634: which Getting Started this person has.
 *
 *   full    - new and returning users: the whole page, the landing until the first result.
 *   connect - invited users: connect, then a prompt, until their agent has done something.
 *             Only a brand-new account is classified invited (markNewUserInvited), so none
 *             has an agent when it joins. Connecting alone does not remove it: the prompt
 *             step comes after. Their agent's first tool call does (`agentHasActed`), and it
 *             is gone from then on, because that call can never be undone.
 *   hidden  - they chose "Hide Getting Started". Per person and permanent.
 *   null    - nothing: accounts that predate the classification, and an invited person
 *             whose agent has acted.
 *
 * `agentHasActed` is only consulted for an invited person; the caller reads it
 * (mcp-connection `hasAgentActed`) only when this would otherwise answer `connect`.
 */
export type GettingStarted = "full" | "connect" | "hidden" | null;

export function gettingStartedFor(
  user: {
    experience?: string | null;
    gettingStartedHiddenAt?: Date | null;
  },
  agentHasActed = false,
): GettingStarted {
  if (!isClassifiedAs(user, "new", "returning", "invited")) return null;
  if (user.gettingStartedHiddenAt) return "hidden";
  if (isInNewExperience(user)) return "full";
  return agentHasActed ? null : "connect";
}

/**
 * spec-695 dec-6: where a person is with Memex, the first that matches in this order. It is
 * what decides the guidance their agent gets over MCP.
 *
 *   invited  - joined someone else's Memex, and their own agent has not acted yet.
 *   new      - new or returning, and their own agent has not made a document yet.
 *   learning - their agent has done that. Nothing ends it yet: spec-637 will, once it has
 *              explained every phase.
 *   regular  - everyone else: accounts with no classification, and anyone who hid Getting
 *              Started.
 *
 * Both facts are about this person alone (their rungs in user_journey_milestones), so a
 * colleague's agent never moves them on.
 */
export function onboardingStageFor(
  user: {
    experience?: string | null;
    gettingStartedHiddenAt?: Date | null;
  },
  facts: { agentHasActed: boolean; agentHasMadeDocument: boolean },
): OnboardingStage {
  switch (gettingStartedFor(user)) {
    case "connect":
      return facts.agentHasActed ? "learning" : "invited";
    case "full":
      return facts.agentHasMadeDocument ? "learning" : "new";
    default:
      return "regular";
  }
}

/**
 * spec-695 dec-4: whether this person's agent is told to offer a Spec on feature requests.
 * Their own choice in Settings wins. With none saved it is on for everyone on the new
 * experience and off for accounts that predate it.
 */
export function specOfferOn(user: {
  experience?: string | null;
  specOffer?: boolean | null;
}): boolean {
  return user.specOffer ?? toUserExperience(user.experience) !== null;
}

/** Everyone outside the existing group is kept away from the featured demo Memex. */
export function hidesFeaturedDemo(user: { experience?: string | null }): boolean {
  return isClassifiedAs(user, "new", "returning", "invited");
}

const NON_DESTINATIONS = new Set(["/", "/login", "/onboarding", "/verify-email", "/magic-link"]);

/**
 * A path inside this app worth returning to after sign-in, or null. Only same-origin paths
 * pass, so a value carried through an email link can never send someone elsewhere.
 */
export function safeDestination(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 512) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if ([...value].some((char) => char === "\\" || char.charCodeAt(0) < 32)) return null;
  const base = "https://destination.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return null;
  }
  if (url.origin !== base || NON_DESTINATIONS.has(url.pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The invite token when a destination is an invite link. */
export function inviteTokenFromDestination(destination: string | null): string | null {
  return destination?.match(/^\/invite\/([^/?#]+)/)?.[1] ?? null;
}

/** Appends a validated destination to an emailed link; unchanged when there is none. */
export function withDestination(url: string, destination: string | null): string {
  if (!destination) return url;
  return `${url}&next=${encodeURIComponent(destination)}`;
}
