import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { users, type UserExperience } from "../db/schema.js";
import { handleSsoLogin, resolveSession } from "./auth.js";
import { upsertUserByEmail } from "./users.js";

async function makeUser(experience: UserExperience | null) {
  const user = await upsertUserByEmail(`spec629-${randomUUID()}@example.com`);
  if (experience) await db.update(users).set({ experience }).where(eq(users.id, user.id));
  return user;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("session payload: new-experience fields", () => {
  it("gives an existing user null and false", async () => {
      const user = await makeUser(null);
    const session = await resolveSession(user.id);
    expect(session.user.experience).toBeNull();
    expect(session.newExperience).toBe(false);
  });

  it("puts new and returning users in the new experience", async () => {
      for (const experience of ["new", "returning"] as const) {
      const session = await resolveSession((await makeUser(experience)).id);
      expect(session.user.experience).toBe(experience);
      expect(session.newExperience).toBe(true);
    }
  });

  it("reports an invited user's classification without the new experience", async () => {
      const session = await resolveSession((await makeUser("invited")).id);
    expect(session.user.experience).toBe("invited");
    expect(session.newExperience).toBe(false);
  });

  it("carries the same fields through the SSO payload builder", async () => {
      const classified = await makeUser("new");
    const signedIn = await handleSsoLogin({ email: classified.email });
    expect(signedIn.user.experience).toBe("new");
    expect(signedIn.newExperience).toBe(true);

    const existing = await makeUser(null);
    const existingSignedIn = await handleSsoLogin({ email: existing.email });
    expect(existingSignedIn.user.experience).toBeNull();
    expect(existingSignedIn.newExperience).toBe(false);
  });

  // spec-649: NEW_EXPERIENCE_ENABLED and HIDDEN_FEATURES are gone, so neither can steer the
  // session: a set value changes nothing, and there is no hide-list on the payload.
  it("ignores the deleted release switch and carries no hide-list", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-649/acs/ac-10");
    tagAc("mindset-prod/memex-building-itself/specs/spec-649/acs/ac-11");
    tagAc("mindset-prod/memex-building-itself/specs/spec-649/acs/ac-3");
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "0");
    vi.stubEnv("HIDDEN_FEATURES", "scaffold,pulse");
    const session = await resolveSession((await makeUser("new")).id);
    expect(session.newExperience).toBe(true);
    expect(session).not.toHaveProperty("hiddenFeatures");
  });
});
