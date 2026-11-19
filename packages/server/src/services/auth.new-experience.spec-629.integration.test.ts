import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  it("gives an existing user null and false, even with the switch on", async () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
    const user = await makeUser(null);
    const session = await resolveSession(user.id);
    expect(session.user.experience).toBeNull();
    expect(session.newExperience).toBe(false);
  });

  it("puts new and returning users in the new experience when the switch is on", async () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
    for (const experience of ["new", "returning"] as const) {
      const session = await resolveSession((await makeUser(experience)).id);
      expect(session.user.experience).toBe(experience);
      expect(session.newExperience).toBe(true);
    }
  });

  it("reports an invited user's classification without the new experience", async () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
    const session = await resolveSession((await makeUser("invited")).id);
    expect(session.user.experience).toBe("invited");
    expect(session.newExperience).toBe(false);
  });

  it("keeps a classified user out while the switch is off", async () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "0");
    const session = await resolveSession((await makeUser("new")).id);
    expect(session.user.experience).toBe("new");
    expect(session.newExperience).toBe(false);
  });

  it("carries the same fields through the SSO payload builder", async () => {
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
    const classified = await makeUser("new");
    const signedIn = await handleSsoLogin({ email: classified.email });
    expect(signedIn.user.experience).toBe("new");
    expect(signedIn.newExperience).toBe(true);

    const existing = await makeUser(null);
    const existingSignedIn = await handleSsoLogin({ email: existing.email });
    expect(existingSignedIn.user.experience).toBeNull();
    expect(existingSignedIn.newExperience).toBe(false);
  });
});
