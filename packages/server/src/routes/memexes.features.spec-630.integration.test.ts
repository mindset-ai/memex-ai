// spec-630: feature state over the real Hono app and middleware stack.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { db, runWithMemexId } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, namespaces, orgMemberships, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { bus, type ChangeEvent } from "../services/bus.js";
import { createDocDraft } from "../services/documents.js";
import { createIssue } from "../services/issues.js";
import { initialiseCutDownFeatures } from "../services/memex-features.js";
import { createOrgForUser } from "../services/orgs.js";
import { listMemberships } from "../services/users.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;
const userIds: string[] = [];
const namespaceIds: string[] = [];

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  if (namespaceIds.length) await db.delete(namespaces).where(inArray(namespaces.id, namespaceIds)).catch(() => {});
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
});

async function seedUser(name: string) {
  const [user] = await db
    .insert(users)
    .values({ email: `features-${crypto.randomUUID()}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  userIds.push(user.id);
  return { userId: user.id, bearer: signSessionToken(user.id) };
}

async function seedOrg() {
  const admin = await seedUser("Avery Admin");
  const member = await seedUser("Rowan Member");
  const slug = `f630-${crypto.randomUUID().slice(0, 8)}`;
  const { org, namespace } = await createOrgForUser({ slug, name: `Org ${slug}`, userId: admin.userId });
  namespaceIds.push(namespace.id);
  await db.insert(orgMemberships).values({ userId: member.userId, orgId: org.id, role: "member" });
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: namespace.id, slug: "work", name: "Work" })
    .returning();
  return { admin, member, memexId: memex.id, base: `/api/${namespace.slug}/${memex.slug}/memexes` };
}

const call = async (path: string, bearer?: string, init: RequestInit = {}): Promise<Response> =>
  app.request(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Host: "memex.ai",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
  });
const switchFeature = (org: Awaited<ReturnType<typeof seedOrg>>, slug: string, enabled: unknown, bearer = org.admin.bearer) =>
  call(`${org.base}/${org.memexId}/features/${slug}`, bearer, { method: "PATCH", body: JSON.stringify({ enabled }) });

describe("feature state on the Memex read", () => {
  it("is NULL for a new Memex made by an existing user", async () => {
    tagAc(AC(13));
    tagAc(AC(4));
    const org = await seedOrg();
    const res = await call(org.base, org.admin.bearer);
    expect((await res.json()).memex.featureState).toBeNull();
  });

  it("is the same for every member and for a public visitor", async () => {
    tagAc(AC(10));
    const org = await seedOrg();
    await initialiseCutDownFeatures(org.memexId, { channel: "server" });
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, org.memexId));
    await switchFeature(org, "drift", true);
    const bodies = await Promise.all([
      call(org.base, org.admin.bearer).then((r) => r.json()),
      call(org.base, org.member.bearer).then((r) => r.json()),
      call(org.base).then((r) => r.json()),
    ]);
    const states = bodies.map((b) => b.memex.featureState);
    expect(states[0].features.drift.via).toBe("manual");
    expect(states[1]).toEqual(states[0]);
    expect(states[2]).toEqual(states[0]);
  });
});

// spec-649: with NEW_EXPERIENCE_ENABLED deleted, the state and the switch are always served;
// a set variable changes nothing.
describe("spec-649: no release switch in the way", () => {
  it("serves the stored state, manageable, and lets an admin switch a feature back on", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-649/acs/ac-7");
    tagAc("mindset-prod/memex-building-itself/specs/spec-649/acs/ac-4");
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "");
    const org = await seedOrg();
    await initialiseCutDownFeatures(org.memexId, { channel: "server" });
    const before = await (await call(org.base, org.admin.bearer)).json();
    expect(before.memex.featuresManageable).toBe(true);
    expect(before.memex.featureState).not.toBeNull();
    expect(before.memex.featureState.features.drift).toBeUndefined();
    expect((await switchFeature(org, "drift", true)).status).toBe(200);
    const after = await (await call(org.base, org.admin.bearer)).json();
    expect(after.memex.featureState.features.drift.via).toBe("manual");
  });
});

describe("the session", () => {
  it("flags only a cut-down Memex, so an existing member's shell need not wait", async () => {
    tagAc(AC(4));
    const org = await seedOrg();
    const row = async () => (await listMemberships(org.member.userId)).find((m) => m.memexId === org.memexId);
    expect(await row()).not.toHaveProperty("featuresCutDown");
    await initialiseCutDownFeatures(org.memexId, { channel: "server" });
    expect((await row())?.featuresCutDown).toBe(true);
  });
});

describe("PATCH /:id/features/:slug", () => {
  it("lets an admin turn a feature on and off, live on the bus", async () => {
    tagAc(AC(3));
    tagAc(AC(10));
    const org = await seedOrg();
    await initialiseCutDownFeatures(org.memexId, { channel: "server" });
    const events: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId: org.memexId, entity: "memex" }, (e) => events.push(e));
    const on = await switchFeature(org, "insights", true);
    expect(on.status).toBe(200);
    expect((await on.json()).memex.featureState.features.insights.via).toBe("manual");
    const offRes = await switchFeature(org, "insights", false);
    expect((await offRes.json()).memex.featureState.features.insights).toBeUndefined();
    off();
    expect(events.map((e) => e.channel)).toEqual(["rest_ui", "rest_ui"]);
  });

  it("is refused for a non-admin, an anonymous caller and another Memex", async () => {
    tagAc(AC(3));
    const org = await seedOrg();
    await initialiseCutDownFeatures(org.memexId, { channel: "server" });
    expect((await switchFeature(org, "insights", true, org.member.bearer)).status).toBe(404);
    expect((await call(`${org.base}/${org.memexId}/features/insights`, undefined, { method: "PATCH", body: "{\"enabled\":true}" })).status).toBe(401);
    const other = await call(`${org.base}/${crypto.randomUUID()}/features/insights`, org.admin.bearer, { method: "PATCH", body: "{\"enabled\":true}" });
    expect(other.status).toBe(404);
    const body = await (await call(org.base, org.admin.bearer)).json();
    expect(body.memex.featureState.features).toEqual({});
  });

  it("rejects Milestones, an unknown slug and a non-boolean", async () => {
    const org = await seedOrg();
    expect((await switchFeature(org, "milestones", true)).status).toBe(400);
    expect((await switchFeature(org, "nope", true)).status).toBe(400);
    // spec-646: Pulse is no longer a feature.
    tagAc("mindset-prod/memex-building-itself/specs/spec-646/acs/ac-6");
    expect((await switchFeature(org, "pulse", true)).status).toBe(400);
    expect((await switchFeature(org, "drift", "yes")).status).toBe(400);
  });
});

describe("switched-off features stay usable", () => {
  it("content APIs keep working and report what exists", async () => {
    tagAc(AC(5));
    tagAc(AC(11));
    const org = await seedOrg();
    await initialiseCutDownFeatures(org.memexId, { channel: "server" });
    const doc = await runWithMemexId(org.memexId, () => createDocDraft(org.memexId, "A Spec", "Why"));
    await runWithMemexId(org.memexId, () =>
      createIssue({ memexId: org.memexId, docId: doc.id, title: "Open", body: "b", type: "bug" }),
    );
    await switchFeature(org, "issues", false);
    const tenant = org.base.replace(/\/memexes$/, "");
    const list = await call(`${tenant}/issues-list?scope=all`, org.admin.bearer);
    expect(list.status).toBe(200);
    expect(JSON.stringify(await list.json())).toContain("Open");
    const content = await (await call(`${org.base}/${org.memexId}/feature-content`, org.member.bearer)).json();
    expect(content.content.issues).toBe(true);
    expect(content.content.drift).toBe(false);
  });

  it("hides feature-content from someone who cannot read the Memex", async () => {
    const org = await seedOrg();
    const stranger = await seedUser("Sage Stranger");
    expect((await call(`${org.base}/${org.memexId}/feature-content`, stranger.bearer)).status).toBe(404);
  });
});
