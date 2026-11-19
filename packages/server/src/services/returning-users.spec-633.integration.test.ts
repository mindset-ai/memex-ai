import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

const ORIGINAL_CLIENT_ID = vi.hoisted(() => {
  const value = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "";
  return value;
});

import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import { isFeatureOn } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import {
  documents,
  facets,
  mcpSessions,
  memexes,
  namespaces,
  orgMemberships,
  orgs,
  standardClauses,
  tags,
  usageEvents,
  users,
} from "../db/schema.js";
import type { User } from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { auth } from "../routes/auth.js";
import { meRouter } from "../routes/me.js";
import { signSessionToken } from "./auth-jwt.js";
import { issueAuthToken } from "./auth-tokens.js";
import { resetRateLimits } from "./auth-rate-limit.js";
import { handleSsoLogin, joinExistingOrg, resolveSession } from "./auth.js";
import { createDocDraft } from "./documents.js";
import { addSectionWithClauses } from "./clauses.js";
import { DEFAULT_STANDARDS_COUNT } from "../db/default-standards.fixture.js";
import { LEGACY_DEFAULT_STANDARDS } from "../db/default-standards.legacy.fixture.js";
import { setEmailSender, type EmailMessage } from "./email/sender.js";
import { createInviteToken } from "./invite-tokens.js";
import { createOrgForUser } from "./orgs.js";
import { hashPassword } from "./passwords.js";
import { classifyReturningUser } from "./returning-users.js";
import { recordUsageEvent } from "./usage-events.js";
import { ensureUserNamespace, provisionPersonalMemexContent } from "./user-namespaces.js";
import { createUserWithPassword, listMemberships, markEmailVerified, upsertUserByEmail } from "./users.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-633/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

const app = new Hono();
app.onError(errorHandler);
app.route("/api/auth", auth);
app.route("/api/me", meRouter);

let sent: EmailMessage[] = [];
const createdUsers: string[] = [];

const post = (path: string, body: unknown, token?: string) =>
  app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
const login = (user: Pick<User, "email">) => post("/api/auth/login", { email: user.email, password: PASSWORD });
const reload = async (userId: string) => (await db.query.users.findFirst({ where: eq(users.id, userId) }))!;
const returningEvents = (userId: string) =>
  db
    .select({ props: usageEvents.props, group: usageEvents.experienceGroup })
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "experience.returning_started")));
const memexRow = async (memexId: string) =>
  (await db.query.memexes.findFirst({ where: eq(memexes.id, memexId) }))!;

// Signup writes its events without waiting, so wait for them before ageing them [per std-37].
async function settleUsageEvents(userId: string) {
  let seen = -1;
  await vi.waitFor(
    async () => {
      const rows = await db.select({ id: usageEvents.id }).from(usageEvents).where(eq(usageEvents.actorUserId, userId));
      const stable = rows.length === seen && rows.length > 0;
      seen = rows.length;
      expect(stable).toBe(true);
    },
    { timeout: 3000, interval: 50 },
  );
}

// The six defaults seeded before spec-634, written as that seeder wrote them.
async function seedLegacyDefaults(memexId: string) {
  await runWithMemexId(memexId, async () => {
    for (const std of LEGACY_DEFAULT_STANDARDS) {
      const doc = await createDocDraft(memexId, std.title, "", "standard");
      for (const section of std.sections) {
        await addSectionWithClauses(
          memexId,
          doc.id,
          section.sectionType,
          section.clauses.map((body, i) => ({ body, facets: section.facets?.[i] ?? [] })),
          section.title,
        );
      }
    }
  });
}

/** An account last seen `days` ago, verified, with a seeded Personal Memex. */
async function accountLastSeen(
  days = 45,
  opts: { legacyDefaults?: boolean } = {},
): Promise<{ user: User; memexId: string }> {
  const created = await createUserWithPassword({
    email: `spec633-${randomUUID().slice(0, 8)}@example.com`,
    passwordHash: await hashPassword(PASSWORD),
    experience: null,
  });
  createdUsers.push(created.id);
  await markEmailVerified(created.id);
  const { memex } = await ensureUserNamespace(created.id);
  vi.stubEnv("MEMEX_DEFAULT_STANDARDS_SIGNUP_SEED", opts.legacyDefaults ? "off" : "on");
  vi.stubEnv("MEMEX_DEFAULT_FACETS_SEED", "on");
  await provisionPersonalMemexContent(memex.id);
  if (opts.legacyDefaults) await seedLegacyDefaults(memex.id);
  vi.stubEnv("MEMEX_DEFAULT_STANDARDS_SIGNUP_SEED", "off");
  await settleUsageEvents(created.id);
  await db.update(usageEvents).set({ occurredAt: daysAgo(days) }).where(eq(usageEvents.actorUserId, created.id));
  await db.update(users).set({ createdAt: daysAgo(days) }).where(eq(users.id, created.id));
  return { user: await reload(created.id), memexId: memex.id };
}

const recordProductEvent = (userId: string, days: number) =>
  recordUsageEvent({
    memexId: null,
    actorUserId: userId,
    name: "nav.route_changed",
    source: "frontend",
    props: { route: "/specs" },
    occurredAt: daysAgo(days),
  });

const addSpec = (memexId: string) => runWithMemexId(memexId, () => createDocDraft(memexId, "My work", "Why", "spec"));

async function setUpWorkspace(userId: string) {
  const token = signSessionToken(userId);
  const suffix = randomUUID().slice(0, 8);
  const res = await post(
    "/api/me/workspace",
    { name: "Sam Example", orgName: `Acme ${suffix}`, memexName: "Main" },
    token,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as {
    memex: { id: string };
    session: Awaited<ReturnType<typeof resolveSession>>;
  };
}

beforeEach(async () => {
  sent = [];
  setEmailSender({ send: async (message) => void sent.push(message) });
  await resetRateLimits();
  vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  const userIds = createdUsers.splice(0);
  if (userIds.length === 0) return;
  const owned = await db
    .select({ namespaceId: orgs.namespaceId })
    .from(orgs)
    .where(inArray(orgs.createdByUserId, userIds));
  const personal = await db
    .select({ id: namespaces.id })
    .from(namespaces)
    .where(inArray(namespaces.ownerUserId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
  const namespaceIds = [...owned.map((row) => row.namespaceId), ...personal.map((row) => row.id)];
  if (namespaceIds.length > 0) await db.delete(namespaces).where(inArray(namespaces.id, namespaceIds));
});
afterAll(() => {
  setEmailSender(null);
  if (ORIGINAL_CLIENT_ID !== undefined) process.env.GOOGLE_CLIENT_ID = ORIGINAL_CLIENT_ID;
});

describe("who is classified as returning", () => {
  it("classifies a dormant user at password sign-in and records it once", async () => {
    tagAc(AC(6));
    tagAc(AC(1));
    const { user } = await accountLastSeen();
    const res = await login(user);
    expect(res.status).toBe(200);
    const session = await res.json();
    expect(session.user.experience).toBe("returning");
    expect(session.newExperience).toBe(true);
    expect((await reload(user.id)).experience).toBe("returning");
    const events = await returningEvents(user.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ props: { trigger: "password" }, group: "returning" });
  });

  it("classifies through magic link, password reset and Google", async () => {
    tagAc(AC(6));
    tagAc(AC(5));
    const viaLink = (await accountLastSeen()).user;
    const link = await issueAuthToken({ purpose: "magic_link", email: viaLink.email });
    expect((await post("/api/auth/magic-link/consume", { token: link.raw })).status).toBe(200);
    expect((await returningEvents(viaLink.id))[0]?.props).toEqual({ trigger: "magic_link" });

    const viaReset = (await accountLastSeen()).user;
    const reset = await issueAuthToken({ purpose: "password_reset", email: viaReset.email, userId: viaReset.id });
    const confirmed = await post("/api/auth/password-reset/confirm", { token: reset.raw, password: `${PASSWORD}x` });
    expect(confirmed.status).toBe(200);
    expect((await returningEvents(viaReset.id))[0]?.props).toEqual({ trigger: "password_reset" });

    const viaGoogle = (await accountLastSeen()).user;
    const session = await handleSsoLogin({ email: viaGoogle.email });
    expect(session.user.experience).toBe("returning");
    expect(session.workspaceSetup).toBe("workspace");
    expect((await returningEvents(viaGoogle.id))[0]?.props).toEqual({ trigger: "google" });
  });

  it("applies the 30 day line to the newest product event", async () => {
    tagAc(AC(6));
    tagAc(AC(4));
    const recent = (await accountLastSeen()).user;
    await recordProductEvent(recent.id, 29);
    await login(recent);
    expect((await reload(recent.id)).experience).toBeNull();

    const old = (await accountLastSeen()).user;
    await recordProductEvent(old.id, 31);
    await login(old);
    expect((await reload(old.id)).experience).toBe("returning");

    const youngAccount = (await accountLastSeen(10)).user;
    await login(youngAccount);
    expect((await reload(youngAccount.id)).experience).toBeNull();
  });

  it("does not count sign-in events as being seen", async () => {
    tagAc(AC(6));
    const { user } = await accountLastSeen();
    for (const [name, source, props] of [
      ["auth.email_verified", "backend", { method: "email_link" }],
      ["identity.merged", "backend", undefined],
    ] as const) {
      await recordUsageEvent({ memexId: null, actorUserId: user.id, name, source, props });
    }
    await login(user);
    expect((await reload(user.id)).experience).toBe("returning");
  });

  it("leaves agent users, org members and other groups unchanged", async () => {
    tagAc(AC(4));
    tagAc(AC(6));
    const agentUser = (await accountLastSeen()).user;
    await db.insert(mcpSessions).values({
      sessionId: randomUUID(),
      userId: agentUser.id,
      startedAt: daysAgo(90),
      lastSeenAt: daysAgo(90),
    });
    const member = (await accountLastSeen()).user;
    await createOrgForUser({ slug: `s633-${randomUUID().slice(0, 8)}`, name: "Team", userId: member.id });
    const disabledMember = (await accountLastSeen()).user;
    const { org } = await createOrgForUser({
      slug: `s633-${randomUUID().slice(0, 8)}`,
      name: "Former",
      userId: disabledMember.id,
    });
    await db
      .update(orgMemberships)
      .set({ status: "disabled" })
      .where(and(eq(orgMemberships.orgId, org.id), eq(orgMemberships.userId, disabledMember.id)));
    const invited = (await accountLastSeen()).user;
    await db.update(users).set({ experience: "invited" }).where(eq(users.id, invited.id));

    for (const user of [agentUser, member, disabledMember, invited]) {
      expect((await login(user)).status).toBe(200);
      expect(await returningEvents(user.id)).toHaveLength(0);
    }
    expect((await reload(agentUser.id)).experience).toBeNull();
    expect((await reload(member.id)).experience).toBeNull();
    expect((await reload(disabledMember.id)).experience).toBeNull();
    expect((await reload(invited.id)).experience).toBe("invited");
  });

  it("does nothing with the release switch off", async () => {
    tagAc(AC(6));
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "");
    const { user } = await accountLastSeen();
    await login(user);
    expect((await reload(user.id)).experience).toBeNull();
  });

  it("never classifies from an ordinary authenticated request", async () => {
    tagAc(AC(6));
    const { user } = await accountLastSeen();
    const res = await app.request("/api/me", {
      headers: { Authorization: `Bearer ${signSessionToken(user.id)}` },
    });
    expect(res.status).toBe(200);
    expect((await reload(user.id)).experience).toBeNull();
  });

  it("stores the result once across repeat sign-ins", async () => {
    tagAc(AC(6));
    tagAc(AC(1));
    const { user } = await accountLastSeen();
    await login(user);
    await recordProductEvent(user.id, 0);
    await login(user);
    expect((await reload(user.id)).experience).toBe("returning");
    expect(await returningEvents(user.id)).toHaveLength(1);
  });

  it("has one winner under concurrent sign-ins", async () => {
    tagAc(AC(6));
    const { user } = await accountLastSeen();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => classifyReturningUser(user, "password")),
    );
    expect(results).toHaveLength(6);
    expect((await reload(user.id)).experience).toBe("returning");
    expect(await returningEvents(user.id)).toHaveLength(1);
  });

  it("keeps the user existing and signs them in when a read fails", async () => {
    tagAc(AC(6));
    tagAc(AC(4));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const select = db.select.bind(db);
    for (const failingCall of [1, 2, 3]) {
      const { user } = await accountLastSeen();
      let calls = 0;
      const spy = vi.spyOn(db, "select").mockImplementation(((...args: Parameters<typeof select>) => {
        calls += 1;
        if (calls === failingCall) throw new Error("read failed");
        return select(...args);
      }) as typeof db.select);
      const result = await classifyReturningUser(user, "password");
      spy.mockRestore();
      expect(result.experience).toBeNull();
      expect((await reload(user.id)).experience).toBeNull();
      expect((await login(user)).status).toBe(200);
    }
    expect(errors).toHaveBeenCalled();
  });

  it("sends no email and keeps a requested destination working", async () => {
    tagAc(AC(5));
    tagAc(AC(8));
    const { user } = await accountLastSeen();
    sent = []; // The fixture's own verification sends the welcome email.
    const link = await issueAuthToken({ purpose: "magic_link", email: user.email });
    const res = await post("/api/auth/magic-link/consume", {
      token: link.raw,
      destination: "/acme/main/specs/spec-1",
    });
    expect(res.status).toBe(200);
    expect((await reload(user.id)).experience).toBe("returning");
    expect(sent).toHaveLength(0);
  });
});

describe("a returning user with no Spec", () => {
  it("is sent to setup, then leaves the empty Personal Memex, which is retained", async () => {
    tagAc(AC(7));
    tagAc(AC(3));
    const { user, memexId } = await accountLastSeen();
    const session = await (await login(user)).json();
    expect(session.workspaceSetup).toBe("workspace");
    expect((await reload(user.id)).returningPath).toBe("setup");
    expect((await memexRow(memexId)).replacedAt).toBeNull();

    const { memex, session: after } = await setUpWorkspace(user.id);
    expect(after.workspaceSetup).toBeNull();
    expect(after.currentMemexId).toBe(memex.id);
    expect(after.memberships.some((m) => m.kind === "personal")).toBe(false);
    expect((await listMemberships(user.id)).map((m) => m.memexId)).toEqual([memex.id]);

    expect((await memexRow(memexId)).replacedAt).toBeInstanceOf(Date);
    const kept = await db.select({ id: documents.id }).from(documents).where(eq(documents.memexId, memexId));
    expect(kept).toHaveLength(DEFAULT_STANDARDS_COUNT);
    expect((await reload(user.id)).namespaceId).not.toBeNull();
  });

  it("also leaves a Personal Memex holding only the six defaults seeded before spec-634", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-634/acs/ac-15");
    const { user, memexId } = await accountLastSeen(45, { legacyDefaults: true });
    await login(user);
    await setUpWorkspace(user.id);
    expect((await memexRow(memexId)).replacedAt).toBeInstanceOf(Date);
    const kept = await db
      .select({ title: documents.title })
      .from(documents)
      .where(eq(documents.memexId, memexId));
    expect(kept.map((d) => d.title).sort()).toEqual(LEGACY_DEFAULT_STANDARDS.map((s) => s.title).sort());
  });

  it("also leaves it when they join an org through an invite", async () => {
    tagAc(AC(7));
    tagAc(AC(3));
    const { user, memexId } = await accountLastSeen();
    await login(user);
    const owner = await upsertUserByEmail(`spec633-${randomUUID().slice(0, 8)}@example.com`);
    createdUsers.push(owner.id);
    await markEmailVerified(owner.id);
    const { org } = await createOrgForUser({ slug: `s633-${randomUUID().slice(0, 8)}`, name: "Team", userId: owner.id });
    const { token } = await createInviteToken(org.id);
    await joinExistingOrg(user.id, user.email, token);
    expect((await memexRow(memexId)).replacedAt).toBeInstanceOf(Date);
  });

  const keptCases: Array<[string, (memexId: string, user: User) => Promise<unknown>]> = [
    [
      "an edited default Standard",
      async (memexId) => {
        const [clause] = await db
          .select({ id: standardClauses.id })
          .from(standardClauses)
          .where(eq(standardClauses.memexId, memexId))
          .limit(1);
        await db.update(standardClauses).set({ body: "My own wording." }).where(eq(standardClauses.id, clause.id));
      },
    ],
    ["a document of their own", (memexId) => runWithMemexId(memexId, () => createDocDraft(memexId, "Notes", "", "doc"))],
    ["a Standard of their own", (memexId) => runWithMemexId(memexId, () => createDocDraft(memexId, "Ours", "", "standard"))],
    [
      "a facet of their own",
      (memexId) =>
        db.insert(facets).values({ ownerType: "memex", ownerId: memexId, key: "own", name: "Own", description: "Mine", ord: 99 }),
    ],
    ["a row in any other Memex table", (memexId) => db.insert(tags).values({ memexId, value: "mine" })],
    [
      "public visibility",
      (memexId) => db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, memexId)),
    ],
  ];

  it.each(keptCases)("keeps the Personal Memex visible when it has %s", async (_name, addContent) => {
    tagAc(AC(7));
    tagAc(AC(2));
    const { user, memexId } = await accountLastSeen();
    await login(user);
    await addContent(memexId, user);
    const { session } = await setUpWorkspace(user.id);
    expect((await memexRow(memexId)).replacedAt).toBeNull();
    expect(session.memberships.some((m) => m.memexId === memexId && m.kind === "personal")).toBe(true);
    expect((await memexRow(memexId)).featureState).not.toBeNull();
  });
});

describe("a returning user with Specs", () => {
  it("keeps their Memex and content, with the features that content needs on", async () => {
    tagAc(AC(2));
    tagAc(AC(1));
    const { user, memexId } = await accountLastSeen();
    const spec = await addSpec(memexId);
    await runWithMemexId(memexId, () => createDocDraft(memexId, "A skill", "", "skill"));

    const session = await (await login(user)).json();
    expect(session.workspaceSetup).toBeNull();
    expect(session.newExperience).toBe(true);
    expect(session.currentMemexId).toBe(memexId);
    expect((await reload(user.id)).returningPath).toBe("keep");

    const memex = await memexRow(memexId);
    expect(memex.replacedAt).toBeNull();
    expect(memex.featureState).not.toBeNull();
    expect(isFeatureOn(memex.featureState, "skills")).toBe(true);
    expect(isFeatureOn(memex.featureState, "trails")).toBe(false);
    const [kept] = await db.select({ id: documents.id }).from(documents).where(eq(documents.id, spec.id));
    expect(kept?.id).toBe(spec.id);
  });

  it("counts an archived Spec as theirs", async () => {
    tagAc(AC(2));
    const { user, memexId } = await accountLastSeen();
    const spec = await addSpec(memexId);
    await db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, spec.id));
    await login(user);
    expect((await reload(user.id)).returningPath).toBe("keep");
  });

  it("finishes the feature step at the next sign-in if it did not complete", async () => {
    tagAc(AC(2));
    const { user, memexId } = await accountLastSeen();
    await addSpec(memexId);
    await login(user);
    await db.update(memexes).set({ featureState: null }).where(eq(memexes.id, memexId));
    await login(user);
    expect((await memexRow(memexId)).featureState).not.toBeNull();
  });
});
