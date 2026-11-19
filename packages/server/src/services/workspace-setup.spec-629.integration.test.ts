import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import {
  docSections,
  documents,
  facets,
  memexes,
  namespaces,
  orgMemberships,
  orgs,
  standardClauseFacets,
  standardClauses,
  usageEvents,
  users,
  verifiedDomains,
  type UserExperience,
} from "../db/schema.js";
import { DEFAULT_STANDARDS } from "../db/default-standards.fixture.js";
import { canWriteMemex, resolveWorkspace } from "../mcp/auth.js";
import { handleSsoLogin, joinExistingOrg, resolveSession } from "./auth.js";
import { createInviteToken } from "./invite-tokens.js";
import { acceptConsent, listPendingConsent } from "./org-consent.js";
import { createOrgForUser } from "./orgs.js";
import { ensureUserNamespace, ensurePersonalWorkspace } from "./user-namespaces.js";
import {
  authorNamespaceIdFor,
  listMemberships,
  markEmailVerified,
  recordPublicMemexVisit,
  upsertUserByEmail,
} from "./users.js";
import {
  WorkspaceSetupError,
  acceptDomainOrgOffer,
  createWorkspaceForUser,
  getWorkspaceProvisionState,
  previewWorkspaceAddress,
  provisionWorkspaceForUser,
  signupExperience,
  workspaceSetupOptions,
} from "./workspace-setup.js";

// Fails the Nth section written by the Standards seed, so a run stops part-way through.
const seedFailure = vi.hoisted(() => ({ failOnCall: 0, calls: 0 }));
const featureFailure = vi.hoisted(() => ({ failNext: 0 }));
vi.mock("./memex-features.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./memex-features.js")>();
  return {
    ...actual,
    initialiseCutDownFeatures: async (...args: Parameters<typeof actual.initialiseCutDownFeatures>) => {
      if (featureFailure.failNext > 0) {
        featureFailure.failNext -= 1;
        throw new Error("feature state unavailable");
      }
      return actual.initialiseCutDownFeatures(...args);
    },
  };
});
vi.mock("./clauses.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./clauses.js")>();
  return {
    ...actual,
    addSectionWithClauses: async (...args: Parameters<typeof actual.addSectionWithClauses>) => {
      seedFailure.calls += 1;
      if (seedFailure.failOnCall && seedFailure.calls === seedFailure.failOnCall) {
        throw new Error("injected seed failure");
      }
      return actual.addSectionWithClauses(...args);
    },
  };
});

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-629/acs/ac-${n}`;
const S634 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

const unique = () => randomUUID().slice(0, 8);
const input = (overrides: Record<string, string> = {}) => ({
  name: "Sam Example",
  orgName: `Acme ${unique()}`,
  memexName: "Main",
  ...overrides,
});

// The worker database is shared with other suites in this process: a featured Memex would
// appear in their users' memberships, so everything made here is removed after each test.
const createdUserIds: string[] = [];
const createdEmails: string[] = [];

async function removeCreatedRows() {
  const rows = createdEmails.length
    ? await db.select({ id: users.id }).from(users).where(inArray(users.email, createdEmails))
    : [];
  const userIds = [...new Set([...createdUserIds, ...rows.map((row) => row.id)])];
  createdUserIds.length = 0;
  createdEmails.length = 0;
  if (userIds.length === 0) return;
  const owned = await db
    .select({ namespaceId: orgs.namespaceId })
    .from(orgs)
    .where(inArray(orgs.createdByUserId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
  if (owned.length > 0) {
    await db.delete(namespaces).where(inArray(namespaces.id, owned.map((row) => row.namespaceId)));
  }
}

async function makeUser(experience: UserExperience | null, opts: { verified?: boolean; domain?: string } = {}) {
  const email = `spec629-${unique()}@${opts.domain ?? "example.com"}`;
  const user = await upsertUserByEmail(email, { experience });
  createdUserIds.push(user.id);
  if (opts.verified !== false) await markEmailVerified(user.id);
  return (await db.query.users.findFirst({ where: eq(users.id, user.id) }))!;
}

async function makeFeaturedMemex() {
  const owner = await makeUser(null);
  const { namespace } = await createOrgForUser({ slug: `feat-${unique()}`, name: "Demo", userId: owner.id });
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: namespace.id, slug: "demo", name: "Demo", visibility: "public", isFeaturedDemo: true })
    .returning();
  return memex;
}

const standardsIn = (memexId: string) =>
  runWithMemexId(memexId, () =>
    db
      .select({ title: documents.title })
      .from(documents)
      .where(and(eq(documents.memexId, memexId), eq(documents.docType, "standard"))),
  );

function switchOn() {
  vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
}
function seedingOn() {
  vi.stubEnv("MEMEX_DEFAULT_STANDARDS_SIGNUP_SEED", "on");
  vi.stubEnv("MEMEX_DEFAULT_FACETS_SEED", "on");
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  seedFailure.failOnCall = 0;
  seedFailure.calls = 0;
  await removeCreatedRows();
});

function setupEvents(userId: string) {
  return db
    .select()
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "setup.completed")));
}

describe("createWorkspaceForUser", () => {
  it("creates name, org, namespace, administrator membership and Memex for a verified new user", async () => {
    tagAc(AC(9));
    tagAc(AC(4));
    switchOn();
    const user = await makeUser("new");
    const result = await createWorkspaceForUser(user.id, input({ orgSlug: `acme-${unique()}` }));

    const after = await db.query.users.findFirst({ where: eq(users.id, user.id) });
    expect(after?.name).toBe("Sam Example");
    expect(after?.identityConfirmedAt).not.toBeNull();
    expect(after?.namespaceId).toBeNull();
    expect(result.namespace.kind).toBe("org");
    expect(result.memex.slug).toBe("main");
    const membership = await db.query.orgMemberships.findFirst({
      where: and(eq(orgMemberships.userId, user.id), eq(orgMemberships.orgId, result.org.id)),
    });
    expect(membership?.role).toBe("administrator");
    expect(result.org.createdByUserId).toBe(user.id);
  });

  it("refuses an unverified user and creates nothing", async () => {
    tagAc(AC(9));
    switchOn();
    const user = await makeUser("new", { verified: false });
    const orgSlug = `unverified-${unique()}`;
    await expect(createWorkspaceForUser(user.id, input({ orgSlug }))).rejects.toMatchObject({
      code: "email_not_verified",
    });
    expect(await db.query.namespaces.findFirst({ where: eq(namespaces.slug, orgSlug) })).toBeUndefined();
  });

  it("leaves nothing behind when the transaction fails part-way", async () => {
    tagAc(AC(9));
    switchOn();
    const user = await makeUser("new");
    const orgSlug = `atomic-${unique()}`;
    const memexName = `fail-${unique()}`;
    // The Memex is the last row written, so a refusal there must undo everything before it.
    await db.execute(sql.raw(`
      CREATE OR REPLACE FUNCTION spec629_refuse_memex() RETURNS trigger AS $f$
      BEGIN RAISE EXCEPTION 'injected failure'; END $f$ LANGUAGE plpgsql;
      CREATE TRIGGER spec629_refuse_memex BEFORE INSERT ON memexes FOR EACH ROW
        WHEN (NEW.name = '${memexName}') EXECUTE FUNCTION spec629_refuse_memex();
    `));
    try {
      await expect(createWorkspaceForUser(user.id, input({ orgSlug, memexName }))).rejects.toThrow();
    } finally {
      await db.execute(sql.raw(`
        DROP TRIGGER spec629_refuse_memex ON memexes;
        DROP FUNCTION spec629_refuse_memex();
      `));
    }
    expect(await db.query.namespaces.findFirst({ where: eq(namespaces.slug, orgSlug) })).toBeUndefined();
    const after = await db.query.users.findFirst({ where: eq(users.id, user.id) });
    expect(after?.name).toBeNull();
    expect(await db.query.orgMemberships.findFirst({ where: eq(orgMemberships.userId, user.id) })).toBeUndefined();
  });

  it("returns the existing workspace on a repeated submit", async () => {
    tagAc(AC(9));
    switchOn();
    const user = await makeUser("new");
    const first = await createWorkspaceForUser(user.id, input());
    const second = await createWorkspaceForUser(user.id, input());
    expect(second.created).toBe(false);
    expect(second.memex.id).toBe(first.memex.id);
  });

  it("is not available to an existing user or with the release off", async () => {
    tagAc(AC(17));
    tagAc(AC(8));
    switchOn();
    const existing = await makeUser(null);
    await expect(createWorkspaceForUser(existing.id, input())).rejects.toMatchObject({ code: "not_eligible" });
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "");
    const classified = await makeUser("new");
    await expect(createWorkspaceForUser(classified.id, input())).rejects.toMatchObject({ code: "not_eligible" });
  });
});

describe("slugs and validation", () => {
  it("derives a slug that passes every namespace rule and previews the URL", async () => {
    tagAc(AC(14));
    const preview = await previewWorkspaceAddress({ orgName: "Ác  Me, Inc!", memexName: "Main" });
    expect(preview.orgSlug).toMatch(/^[a-z0-9][a-z0-9-]{1,37}[a-z0-9]$/);
    expect(preview.memexSlug).toBe("main");
    expect(preview.path).toBe(`${preview.orgSlug}/main`);
    const short = await previewWorkspaceAddress({ orgName: "A", memexName: "Main" });
    expect(short.orgSlug.length).toBeGreaterThanOrEqual(3);
    for (const orgName of ["www", "Personal", "personal stuff", "login", "!!!"]) {
      const derived = await previewWorkspaceAddress({ orgName, memexName: "Personal" });
      expect(["www", "login"]).not.toContain(derived.orgSlug);
      expect(derived.orgSlug).not.toMatch(/^personal(-|$)/);
      expect(derived.orgSlugError).toBeNull();
      expect(derived.memexSlug).not.toBe("personal");
    }
  });

  it("returns a recoverable field error with a suggestion when the slug is taken", async () => {
    tagAc(AC(14));
    switchOn();
    const orgSlug = `taken-${unique()}`;
    await createWorkspaceForUser((await makeUser("new")).id, input({ orgSlug }));
    const err = await createWorkspaceForUser((await makeUser("new")).id, input({ orgSlug })).catch((e) => e);
    expect(err).toBeInstanceOf(WorkspaceSetupError);
    expect(err).toMatchObject({ code: "slug_taken", field: "orgSlug" });
    expect(err.suggestion).toMatch(new RegExp(`^${orgSlug}-`));
  });

  it("rejects blank names and slugs that break either rule", async () => {
    tagAc(AC(14));
    switchOn();
    const user = await makeUser("new");
    await expect(createWorkspaceForUser(user.id, input({ name: "  " }))).rejects.toMatchObject({ field: "name" });
    await expect(createWorkspaceForUser(user.id, input({ orgName: "" }))).rejects.toMatchObject({ field: "orgName" });
    await expect(createWorkspaceForUser(user.id, input({ memexName: " " }))).rejects.toMatchObject({ field: "memexName" });
    for (const orgSlug of ["ab", "www", "login", "personal", "ends-"]) {
      await expect(createWorkspaceForUser(user.id, input({ orgSlug }))).rejects.toMatchObject({ field: "orgSlug" });
    }
    await expect(createWorkspaceForUser(user.id, input({ memexSlug: "personal" }))).rejects.toMatchObject({
      field: "memexSlug",
    });
  });
});

describe("default content", () => {
  it("seeds org-owned facets and exactly one set of default Standards", async () => {
    tagAc(AC(11));
    switchOn();
    seedingOn();
    const user = await makeUser("new");
    const { memex, org, provisioned } = await createWorkspaceForUser(user.id, input());
    expect(provisioned).toBe(true);
    expect(await standardsIn(memex.id)).toHaveLength(DEFAULT_STANDARDS.length);
    const orgFacets = await db.select().from(facets).where(eq(facets.ownerId, org.id));
    expect(orgFacets.length).toBeGreaterThan(0);
    expect(orgFacets.every((f) => f.ownerType === "org")).toBe(true);
    await provisionWorkspaceForUser(user.id);
    expect(await standardsIn(memex.id)).toHaveLength(DEFAULT_STANDARDS.length);
    expect((await getWorkspaceProvisionState(user.id)).provisioned).toBe(true);
  });

  it("starts a new workspace cut down and reports setup once", async () => {
    switchOn();
    seedingOn();
    const user = await makeUser("new");
    const { memex, provisioned } = await createWorkspaceForUser(user.id, input());
    expect(provisioned).toBe(true);
    const row = await db.query.memexes.findFirst({ where: eq(memexes.id, memex.id) });
    // Seeded Standards are not agent work, so nothing has turned on.
    expect(row?.featureState).toEqual({ features: {} });

    await createWorkspaceForUser(user.id, input());
    await vi.waitFor(async () => expect(await setupEvents(user.id)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await setupEvents(user.id)).toHaveLength(1);
    expect((await setupEvents(user.id))[0]?.memexId).toBe(memex.id);
  });

  it("holds seeding until the cut-down state is written, then finishes on retry", async () => {
    switchOn();
    seedingOn();
    const user = await makeUser("new");
    featureFailure.failNext = 1;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { memex, provisioned } = await createWorkspaceForUser(user.id, input());
    expect(provisioned).toBe(false);
    expect(errors).toHaveBeenCalled();
    expect(await standardsIn(memex.id)).toHaveLength(0);
    expect(await getWorkspaceProvisionState(user.id)).toMatchObject({ provisioned: false, memexId: memex.id });

    expect(await provisionWorkspaceForUser(user.id)).toMatchObject({ provisioned: true, seeded: true });
    const row = await db.query.memexes.findFirst({ where: eq(memexes.id, memex.id) });
    expect(row?.featureState).toEqual({ features: {} });
    expect(await standardsIn(memex.id)).toHaveLength(DEFAULT_STANDARDS.length);
  });

  it("stays retryable after a partial failure and finishes with one complete set", async () => {
    tagAc(AC(11));
    switchOn();
    seedingOn();
    const user = await makeUser("new");
    seedFailure.failOnCall = 4;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { memex, provisioned } = await createWorkspaceForUser(user.id, input());
    expect(provisioned).toBe(false);
    expect(errors).toHaveBeenCalled();
    const partial = await standardsIn(memex.id);
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.length).toBeLessThanOrEqual(DEFAULT_STANDARDS.length);
    expect(await getWorkspaceProvisionState(user.id)).toMatchObject({ provisioned: false, memexId: memex.id });

    seedFailure.failOnCall = 0;
    expect(await provisionWorkspaceForUser(user.id)).toMatchObject({ provisioned: true, seeded: true });
    const titles = (await standardsIn(memex.id)).map((s) => s.title).sort();
    expect(titles).toEqual(DEFAULT_STANDARDS.map((s) => s.title).sort());
    const sections = await runWithMemexId(memex.id, () =>
      db.select({ id: docSections.id }).from(docSections).where(eq(docSections.memexId, memex.id)),
    );
    expect(sections).toHaveLength(DEFAULT_STANDARDS.flatMap((s) => s.sections).length);
    const row = await db.query.memexes.findFirst({ where: eq(memexes.id, memex.id) });
    expect(row?.setupSeedState).toBe("done");
    expect(row?.provisionedAt).not.toBeNull();
  });

  it("lets only one concurrent request seed", async () => {
    tagAc(AC(11));
    switchOn();
    seedingOn();
    const user = await makeUser("new");
    seedFailure.failOnCall = 1;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { memex } = await createWorkspaceForUser(user.id, input());
    seedFailure.failOnCall = 0;
    await Promise.all([provisionWorkspaceForUser(user.id), provisionWorkspaceForUser(user.id)]);
    await provisionWorkspaceForUser(user.id);
    expect(await standardsIn(memex.id)).toHaveLength(DEFAULT_STANDARDS.length);
  });

  it("spec-634: seeds the three coding standards with every clause tagged against the org's facets", async () => {
    tagAc(S634(11));
    tagAc(S634(12));
    tagAc(S634(8));
    switchOn();
    seedingOn();
    const user = await makeUser("new");
    const { memex, org } = await createWorkspaceForUser(user.id, input());
    expect((await standardsIn(memex.id)).map((s) => s.title).sort()).toEqual(
      DEFAULT_STANDARDS.map((s) => s.title).sort(),
    );
    const verdicts = await runWithMemexId(memex.id, () =>
      db
        .select({ body: standardClauses.body, ownerType: facets.ownerType, ownerId: facets.ownerId, key: facets.key })
        .from(standardClauses)
        .leftJoin(standardClauseFacets, eq(standardClauseFacets.clauseId, standardClauses.id))
        .leftJoin(facets, eq(facets.id, standardClauseFacets.facetId))
        .where(eq(standardClauses.memexId, memex.id)),
    );
    const expected = DEFAULT_STANDARDS.flatMap((std) =>
      std.sections.flatMap((sec) => sec.clauses.flatMap((body, i) => sec.facets[i].map((key) => `${body}|${key}`))),
    );
    expect(verdicts.map((v) => `${v.body}|${v.key}`).sort()).toEqual(expected.sort());
    expect(verdicts.every((v) => v.ownerType === "org" && v.ownerId === org.id)).toBe(true);
  });

  it("spec-634: refuses to seed defaults with no facet vocabulary, and stays pending", async () => {
    tagAc(S634(12));
    switchOn();
    vi.stubEnv("MEMEX_DEFAULT_STANDARDS_SIGNUP_SEED", "on");
    vi.stubEnv("MEMEX_DEFAULT_FACETS_SEED", "off");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await makeUser("new");
    const { memex, provisioned } = await createWorkspaceForUser(user.id, input());
    expect(provisioned).toBe(false);
    expect(await standardsIn(memex.id)).toHaveLength(0);
    expect(errors.mock.calls.flat().map(String).join(" ")).toMatch(/no facet vocabulary/);
    expect(await getWorkspaceProvisionState(user.id)).toMatchObject({ provisioned: false, memexId: memex.id });
  });

  it("does not treat an ordinary added Memex as pending", async () => {
    tagAc(AC(11));
    switchOn();
    const user = await makeUser("new");
    const { namespace } = await createWorkspaceForUser(user.id, input());
    await db.insert(memexes).values({ namespaceId: namespace.id, slug: "second", name: "Second" });
    expect((await getWorkspaceProvisionState(user.id)).provisioned).toBe(true);
  });
});

describe("classification and the personal namespace", () => {
  it("classifies signups only while the release is on, and invited only on a usable invite", async () => {
    tagAc(AC(7));
    tagAc(AC(8));
    switchOn();
    const owner = await makeUser(null);
    const { org } = await createOrgForUser({ slug: `inv-${unique()}`, name: "Inv", userId: owner.id });
    const invite = await createInviteToken(org.id);
    expect(await signupExperience(null)).toBe("new");
    expect(await signupExperience("/acme/main/specs")).toBe("new");
    expect(await signupExperience(`/invite/${invite.token}`)).toBe("invited");
    expect(await signupExperience(`/invite/${randomUUID()}`)).toBe("new");
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "");
    expect(await signupExperience(`/invite/${invite.token}`)).toBeNull();
  });

  it("never reclassifies an account that already exists", async () => {
    tagAc(AC(17));
    switchOn();
    const existing = await makeUser(null);
    const again = await upsertUserByEmail(existing.email, { experience: "new" });
    expect(again.experience).toBeNull();
  });

  it("gives new and invited users no personal namespace through Google sign-in or provisioning", async () => {
    tagAc(AC(10));
    switchOn();
    for (const experience of ["new", "invited"] as const) {
      const email = `spec629-${unique()}@example.com`;
      createdEmails.push(email);
      const session = await handleSsoLogin({ email }, null, { experience });
      expect(session.user.experience).toBe(experience);
      const user = await db.query.users.findFirst({ where: eq(users.id, session.user.id) });
      expect(user?.namespaceId).toBeNull();
      await ensurePersonalWorkspace(user!);
      await provisionWorkspaceForUser(user!.id);
      expect(await db.query.namespaces.findFirst({ where: eq(namespaces.ownerUserId, user!.id) })).toBeUndefined();
    }
  });

  it("keeps today's personal Memex for an existing user, unchanged", async () => {
    tagAc(AC(10));
    tagAc(AC(17));
    tagAc(AC(6));
    switchOn();
    const user = await makeUser(null);
    await ensurePersonalWorkspace(user);
    const session = await resolveSession(user.id);
    const personal = session.memberships.find((m) => m.kind === "personal");
    expect(personal).toMatchObject({ memexSlug: "personal", name: "Personal Memex", role: "administrator" });
    expect(session.currentMemexId).toBe(personal?.memexId);
    expect(session.workspaceSetup).toBeNull();
    expect((await db.query.users.findFirst({ where: eq(users.id, user.id) }))?.experience).toBeNull();
  });

  it("falls back to today's behaviour for a classified user when the release is off", async () => {
    tagAc(AC(8));
    const user = await makeUser("new");
    await ensurePersonalWorkspace(user);
    const session = await resolveSession(user.id);
    expect(session.memberships.some((m) => m.kind === "personal")).toBe(true);
    expect(session.workspaceSetup).toBeNull();
  });
});

describe("session and memberships", () => {
  it("asks for setup after verification only, then gives a valid session Memex", async () => {
    tagAc(AC(12));
    tagAc(AC(1));
    switchOn();
    const unverified = await makeUser("new", { verified: false });
    expect((await resolveSession(unverified.id)).workspaceSetup).toBe("verify_email");
    const user = await makeUser("new");
    expect((await resolveSession(user.id)).workspaceSetup).toBe("workspace");
    const { memex } = await createWorkspaceForUser(user.id, input());
    const session = await resolveSession(user.id);
    expect(session.workspaceSetup).toBeNull();
    expect(session.currentMemexId).toBe(memex.id);
    expect(session.currentRole).toBe("administrator");
    expect(session.memberships.every((m) => m.kind === "team")).toBe(true);
  });

  it("removes featured and visited building-itself rows for non-members in the new experience", async () => {
    tagAc(AC(15));
    tagAc(AC(2));
    switchOn();
    const featured = await makeFeaturedMemex();
    for (const experience of ["new", "returning", "invited"] as const) {
      const user = await makeUser(experience);
      await recordPublicMemexVisit(user.id, featured.id);
      const rows = await listMemberships(user.id);
      expect(rows.some((m) => m.memexId === featured.id)).toBe(false);
    }
  });

  it("keeps other visited public Memexes and a member's own access", async () => {
    tagAc(AC(15));
    switchOn();
    const featured = await makeFeaturedMemex();
    const owner = await makeUser(null);
    const { namespace } = await createOrgForUser({ slug: `pub-${unique()}`, name: "Pub", userId: owner.id });
    const [publicMemex] = await db
      .insert(memexes)
      .values({ namespaceId: namespace.id, slug: "open", name: "Open", visibility: "public" })
      .returning();
    const user = await makeUser("new");
    await recordPublicMemexVisit(user.id, publicMemex.id);
    expect((await listMemberships(user.id)).map((m) => m.memexId)).toEqual([publicMemex.id]);

    const featuredOrg = await db.query.orgs.findFirst({ where: eq(orgs.namespaceId, featured.namespaceId) });
    await db.insert(orgMemberships).values({ userId: user.id, orgId: featuredOrg!.id, role: "member" });
    const member = (await listMemberships(user.id)).find((m) => m.memexId === featured.id);
    expect(member?.source).toBe("org");
  });

  it("returns today's featured row to existing users and with the release off", async () => {
    tagAc(AC(15));
    tagAc(AC(2));
    tagAc(AC(6));
    switchOn();
    const featured = await makeFeaturedMemex();
    const existing = await makeUser(null);
    expect((await listMemberships(existing.id)).find((m) => m.memexId === featured.id)?.source).toBe("featured");
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "");
    const classified = await makeUser("new");
    expect((await listMemberships(classified.id)).find((m) => m.memexId === featured.id)?.source).toBe("featured");
  });

  it("lets a connected agent write to the only Memex with no extra choice", async () => {
    tagAc(AC(5));
    switchOn();
    await makeFeaturedMemex();
    const user = await makeUser("new");
    const { memex } = await createWorkspaceForUser(user.id, input());
    expect(await resolveWorkspace(user.id, undefined)).toBe(memex.id);
    expect(await canWriteMemex(user.id, memex.id)).toBe(true);
  });
});

describe("domain organization offers", () => {
  async function offerOrg(domain: string) {
    const owner = await makeUser(null);
    const { org } = await createOrgForUser({ slug: `dom-${unique()}`, name: "Domain Org", userId: owner.id });
    await db.update(orgs).set({ autoGroupingEnabled: true }).where(eq(orgs.id, org.id));
    await db.insert(verifiedDomains).values({ domain, orgId: org.id, verificationMethod: "email" });
    return org;
  }

  it("offers the eligible organization before the create form and joins on acceptance", async () => {
    tagAc(AC(13));
    switchOn();
    const domain = `d${unique()}.example.org`;
    const org = await offerOrg(domain);
    const user = await makeUser("new", { domain });
    const options = await workspaceSetupOptions(user);
    expect(options.pendingOrgs.map((o) => o.orgId)).toEqual([org.id]);
    await acceptDomainOrgOffer(user.id, { orgId: org.id, name: "Sam Example" });
    const membership = await db.query.orgMemberships.findFirst({
      where: and(eq(orgMemberships.userId, user.id), eq(orgMemberships.orgId, org.id)),
    });
    expect(membership?.role).toBe("member");
    expect((await db.query.users.findFirst({ where: eq(users.id, user.id) }))?.name).toBe("Sam Example");
  });

  it("does not let an unverified new user see or accept the offer", async () => {
    tagAc(AC(13));
    switchOn();
    const domain = `d${unique()}.example.org`;
    const org = await offerOrg(domain);
    const user = await makeUser("new", { domain, verified: false });
    expect((await listPendingConsent(user.id)).pending).toEqual([]);
    await acceptConsent(user.id, org.id);
    await expect(acceptDomainOrgOffer(user.id, { orgId: org.id, name: "Sam" })).rejects.toMatchObject({
      code: "email_not_verified",
    });
    expect(await db.query.orgMemberships.findFirst({ where: eq(orgMemberships.userId, user.id) })).toBeUndefined();
  });
});

describe("invited users", () => {
  it("join with no org or Memex of their own and land in the joined Memex", async () => {
    tagAc(AC(18));
    switchOn();
    const owner = await makeUser(null);
    const { org, namespace } = await createOrgForUser({ slug: `team-${unique()}`, name: "Team", userId: owner.id });
    const [memex] = await db.insert(memexes).values({ namespaceId: namespace.id, slug: "main", name: "Main" }).returning();
    const invite = await createInviteToken(org.id);
    const user = await makeUser("invited");
    const { session } = await joinExistingOrg(user.id, user.email, invite.token);
    expect(session.currentMemexId).toBe(memex.id);
    expect(session.workspaceSetup).toBe("name");
    expect(session.memberships).toHaveLength(1);
    expect(await db.query.orgs.findFirst({ where: eq(orgs.createdByUserId, user.id) })).toBeUndefined();
    expect(await db.query.namespaces.findFirst({ where: eq(namespaces.ownerUserId, user.id) })).toBeUndefined();
  });

  it("reclassifies a new user with no workspace who accepts an invite", async () => {
    tagAc(AC(7));
    tagAc(AC(18));
    switchOn();
    const owner = await makeUser(null);
    const { org, namespace } = await createOrgForUser({ slug: `team-${unique()}`, name: "Team", userId: owner.id });
    await db.insert(memexes).values({ namespaceId: namespace.id, slug: "main", name: "Main" });
    const user = await makeUser("new");
    await joinExistingOrg(user.id, user.email, (await createInviteToken(org.id)).token);
    expect((await db.query.users.findFirst({ where: eq(users.id, user.id) }))?.experience).toBe("invited");
  });
});

describe("share comments", () => {
  it("attribute a user with no personal namespace to their org, and existing users as today", async () => {
    tagAc(AC(12));
    switchOn();
    const user = await makeUser("new");
    expect(await authorNamespaceIdFor(user)).toBeNull();
    const { namespace } = await createWorkspaceForUser(user.id, input());
    expect(await authorNamespaceIdFor(user)).toBe(namespace.id);

    const existing = await makeUser(null);
    const personal = await ensureUserNamespace(existing.id);
    expect(await authorNamespaceIdFor({ id: existing.id, namespaceId: personal.namespace.id })).toBe(
      personal.namespace.id,
    );
  });
});
