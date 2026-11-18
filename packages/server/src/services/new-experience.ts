// spec-629: who is in the new experience. Everything that branches on it asks here, so the
// release switch and the classification are read in one place.
//
// A NULL `users.experience` is an existing user. With the switch off, or a value that
// cannot be read, a user gets today's behaviour.

import { USER_EXPERIENCES, type UserExperience } from "../db/schema.js";

export type { UserExperience };

/** The release switch. Only `1` or `true` turns it on; read live so it can be flipped. */
export function isNewExperienceEnabled(): boolean {
  const value = process.env.NEW_EXPERIENCE_ENABLED;
  return value === "1" || value === "true";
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
