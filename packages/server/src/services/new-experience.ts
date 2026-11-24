// spec-629: who is in the new experience. Everything that branches on it asks here, so the
// release switch and the classification are read in one place.
//
// A NULL `users.experience` is an existing user. With the switch off, or a value that
// cannot be read, a user gets today's behaviour.

import { USER_EXPERIENCES, type UserExperience } from "../db/schema.js";
import { resolveEnv } from "./usage-events.js";

export type { UserExperience };

/** The release switch. Only `1` or `true` turns it on; read live so it can be flipped. */
export function isNewExperienceEnabled(): boolean {
  const value = process.env.NEW_EXPERIENCE_ENABLED;
  return value === "1" || value === "true";
}

/**
 * spec-643 (dec-4): the Getting Started B prototype switch, which lets `?route=b` show the
 * agent-first route. On by default outside production builds (local dev, e2e); set
 * GETTING_STARTED_B=1 to turn it on for int, or 0 to turn it off anywhere. Never on for prod
 * (APP_BASE_URL memex.ai, or MEMEX_ENV=prod), whatever the variable says. Read live.
 */
export function isGettingStartedBEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (resolveEnv(env) === "prod") return false;
  const value = env.GETTING_STARTED_B?.trim().toLowerCase();
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  return env.NODE_ENV !== "production";
}

/** The classification as a known value; anything else, NULL included, is an existing user. */
export function toUserExperience(value: unknown): UserExperience | null {
  return USER_EXPERIENCES.find((experience) => experience === value) ?? null;
}

/** True when the switch is on and the user is `new` or `returning`. Invited users are not. */
export function isInNewExperience(user: { experience?: string | null }): boolean {
  if (!isNewExperienceEnabled()) return false;
  const experience = toUserExperience(user.experience);
  return experience === "new" || experience === "returning";
}

function isSwitchedOnAs(user: { experience?: string | null }, ...groups: UserExperience[]): boolean {
  if (!isNewExperienceEnabled()) return false;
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
  if (isSwitchedOnAs(user, "new", "invited")) return true;
  return isSwitchedOnAs(user, "returning") && user.returningPath === "setup";
}

/**
 * spec-634: which Getting Started this person has.
 *
 *   full    - new and returning users: the whole page, the landing until the first result.
 *   connect - invited users: connect, then a prompt. Only a brand-new account is classified
 *             invited (markNewUserInvited), so none has an agent when it joins; connecting
 *             one later does not remove it, because the prompt step comes after.
 *   hidden  - they chose "Hide Getting Started". Per person and permanent.
 *   null    - nothing: existing users, or the switch off.
 */
export type GettingStarted = "full" | "connect" | "hidden" | null;

export function gettingStartedFor(user: {
  experience?: string | null;
  gettingStartedHiddenAt?: Date | null;
}): GettingStarted {
  if (!isSwitchedOnAs(user, "new", "returning", "invited")) return null;
  if (user.gettingStartedHiddenAt) return "hidden";
  return isInNewExperience(user) ? "full" : "connect";
}

/** Everyone outside the existing group is kept away from the featured demo Memex. */
export function hidesFeaturedDemo(user: { experience?: string | null }): boolean {
  return isSwitchedOnAs(user, "new", "returning", "invited");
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
  if (!destination || !isNewExperienceEnabled()) return url;
  return `${url}&next=${encodeURIComponent(destination)}`;
}
