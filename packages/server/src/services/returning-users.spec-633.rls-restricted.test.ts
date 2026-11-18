// spec-633: the Personal Memex check under the RESTRICTED `memex_app` role.
//
// Runs only under vitest.rls.config.ts. The owner connection bypasses RLS (std-36), so a check
// that could not see a tenant's rows would pass there for the wrong reason: it would find
// nothing and call the Memex empty.

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes, namespaces, orgs, tags, usageEvents, users } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { classifyReturningUser } from "./returning-users.js";
import { ensureUserNamespace, provisionPersonalMemexContent } from "./user-namespaces.js";
import { createUserWithPassword, markEmailVerified } from "./users.js";
import { createWorkspaceForUser } from "./workspace-setup.js";

const AC7 = "mindset-prod/memex-building-itself/specs/spec-633/acs/ac-7";
const AC2 = "mindset-prod/memex-building-itself/specs/spec-633/acs/ac-2";
const createdUsers: string[] = [];

async function dormantUser() {
  const created = await createUserWithPassword({
    email: `spec633-rls-${randomUUID().slice(0, 8)}@example.com`,
    passwordHash: "not-used",
    experience: null,
  });
  createdUsers.push(created.id);
  await markEmailVerified(created.id);
  const { memex } = await ensureUserNamespace(created.id);
  await provisionPersonalMemexContent(memex.id);
  const longAgo = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000);
  // Signup writes account.created without waiting for it.
  await vi.waitFor(async () => {
    const rows = await db.select({ id: usageEvents.id }).from(usageEvents).where(eq(usageEvents.actorUserId, created.id));
    expect(rows.length).toBeGreaterThan(0);
  });
  await db.update(usageEvents).set({ occurredAt: longAgo }).where(eq(usageEvents.actorUserId, created.id));
  await db.update(users).set({ createdAt: longAgo }).where(eq(users.id, created.id));
  const user = await db.query.users.findFirst({ where: eq(users.id, created.id) });
  return { user: user!, memexId: memex.id };
}

const setUp = (userId: string) => {
  const suffix = randomUUID().slice(0, 8);
  return createWorkspaceForUser(userId, { name: "Sam", orgName: `Acme ${suffix}`, memexName: "Main" });
};
const replacedAt = async (memexId: string) =>
  (await db.query.memexes.findFirst({ where: eq(memexes.id, memexId) }))?.replacedAt ?? null;

beforeEach(() => {
  vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
  vi.stubEnv("MEMEX_DEFAULT_STANDARDS_SIGNUP_SEED", "on");
  vi.stubEnv("MEMEX_DEFAULT_FACETS_SEED", "on");
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  if (createdUsers.length === 0) return;
  const owned = await db
    .select({ namespaceId: orgs.namespaceId })
    .from(orgs)
    .where(inArray(orgs.createdByUserId, createdUsers));
  const personal = await db
    .select({ id: namespaces.id })
    .from(namespaces)
    .where(inArray(namespaces.ownerUserId, createdUsers));
  await db.delete(users).where(inArray(users.id, createdUsers));
  const ids = [...owned.map((row) => row.namespaceId), ...personal.map((row) => row.id)];
  if (ids.length > 0) await db.delete(namespaces).where(inArray(namespaces.id, ids));
});

describe("leaving a Personal Memex under the runtime role", () => {
  it("sees a Spec, so its owner keeps the Memex", async () => {
    tagAc(AC2);
    const { user, memexId } = await dormantUser();
    await runWithMemexId(memexId, () => createDocDraft(memexId, "My work", "Why", "spec"));
    const classified = await classifyReturningUser(user, "password");
    expect(classified.returningPath).toBe("keep");
    const memex = await db.query.memexes.findFirst({ where: eq(memexes.id, memexId) });
    expect(memex?.featureState).not.toBeNull();
  });

  it("replaces one holding only default content", async () => {
    tagAc(AC7);
    const { user, memexId } = await dormantUser();
    expect((await classifyReturningUser(user, "password")).returningPath).toBe("setup");
    await setUp(user.id);
    expect(await replacedAt(memexId)).toBeInstanceOf(Date);
  });

  it("sees a tenant row and keeps the Memex", async () => {
    tagAc(AC7);
    const { user, memexId } = await dormantUser();
    await classifyReturningUser(user, "password");
    await runWithMemexId(memexId, async () => {
      await db.insert(tags).values({ memexId, value: "mine" });
    });
    await setUp(user.id);
    expect(await replacedAt(memexId)).toBeNull();
  });
});
