// spec-590 t-10 — the Milestones settings over REST: PATCH /api/:ns/:mx/memexes/:id
// { milestones_enabled } | { milestone_tag_group }, and its dry run POST
// /api/:ns/:mx/memexes/:id/milestone-settings/check (Design & UX § Memex settings).
//
// Through the real Hono app and middleware stack (memexResolver → sessionMiddleware →
// adminGate), against real Postgres:
//   - org-admin only: an org member who is not an admin gets adminGate's 404 on both
//     verbs, and nothing changes (ac-1);
//   - the check's wire shape and summaries; a clash is a 409 carrying the check;
//   - the apply moves the bound tags and the milestone keeps its Specs (ac-11, ac-31);
//   - switching on lists existing doubles (ac-33);
//   - attribution: the write is the admin's, over rest_ui (std-32) — the bare
//     `{ channel: "rest_ui" }` ctx this route used to pass is gone.
// The service semantics (rollback, lock, row snapshots) are proven in
// services/memexes.milestone-settings.spec-590.integration.test.ts.

import { afterAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  // Auth-mode session middleware, so per-user Bearer tokens are honoured (see
  // routes/memexes.integration.test.ts).
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { db, runWithMemexId } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, namespaces, orgMemberships, tags, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { bus, type ChangeEvent } from "../services/bus.js";
import { createMilestone, getMilestone } from "../services/milestones/index.js";
import { linkTag, seedSpec, seedTag } from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdNamespaceIds.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

async function seedUser(name: string): Promise<{ userId: string; bearer: string }> {
  const [user] = await db
    .insert(users)
    .values({ email: `ms-settings-${crypto.randomUUID()}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  return { userId: user.id, bearer: signSessionToken(user.id) };
}

interface Org {
  admin: { userId: string; bearer: string };
  member: { userId: string; bearer: string };
  memexId: string;
  base: string;
}

/** An org (its creator is the administrator), a plain member, and one Memex in it. */
async function seedOrg(enabled: boolean): Promise<Org> {
  const admin = await seedUser("Fixture Admin");
  const member = await seedUser("Fixture Member");
  const created = await createOrgForUser({
    slug: `mxms-${admin.userId.slice(0, 8)}`,
    name: "Milestone Settings Co",
    userId: admin.userId,
  });
  createdNamespaceIds.push(created.namespace.id);
  await db.insert(orgMemberships).values({ userId: member.userId, orgId: created.org.id, role: "member" });
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: "specs", name: "Specs", milestonesEnabled: enabled })
    .returning();
  return { admin, member, memexId: memex.id, base: `/api/${created.namespace.slug}/${memex.slug}/memexes/${memex.id}` };
}

function call(path: string, method: string, bearer: string, body?: unknown): Promise<Response> {
  const headers = new Headers({ Host: "memex.ai", Authorization: `Bearer ${bearer}` });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return Promise.resolve(
    app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
}

async function memexRow(memexId: string) {
  const [row] = await db.select().from(memexes).where(eq(memexes.id, memexId));
  return row;
}

/** A milestone bound to milestone::alpha, which two Specs carry. */
async function withMilestone(org: Org) {
  const s1 = await seedSpec(org.memexId);
  const s2 = await seedSpec(org.memexId);
  const alpha = await seedTag(org.memexId, "alpha");
  await linkTag(org.memexId, alpha, [s1.id, s2.id]);
  const ms = await createMilestone({ actorUserId: org.admin.userId, channel: "rest_ui" }, org.memexId, {
    title: "Alpha",
    ownerUserId: org.admin.userId,
    tag: { kind: "existing", tagId: alpha },
  });
  return { s1, s2, alpha, ms };
}

describe("Milestones settings are org-admin only (adminGate)", () => {
  it("a member who is not an org admin gets 404 on the PATCH and the check, and nothing changes", async () => {
    tagAc(AC(1));
    const org = await seedOrg(false);
    const patchOn = await call(org.base, "PATCH", org.member.bearer, { milestones_enabled: true });
    expect(patchOn.status).toBe(404);
    const patchGroup = await call(org.base, "PATCH", org.member.bearer, { milestone_tag_group: "release" });
    expect(patchGroup.status).toBe(404);
    const check = await call(`${org.base}/milestone-settings/check`, "POST", org.member.bearer, {
      milestones_enabled: true,
    });
    expect(check.status).toBe(404);
    expect(await memexRow(org.memexId)).toMatchObject({ milestonesEnabled: false, milestoneTagGroup: "milestone" });
  });

  it("an org admin switches Milestones on and off; GET reads both settings back", async () => {
    tagAc(AC(1));
    const org = await seedOrg(false);
    const before = await call(org.base, "GET", org.admin.bearer);
    expect((await before.json()).memex).toMatchObject({ milestonesEnabled: false, milestoneTagGroup: "milestone" });

    const on = await call(org.base, "PATCH", org.admin.bearer, { milestones_enabled: true });
    expect(on.status).toBe(200);
    const onBody = await on.json();
    expect(onBody.memex).toMatchObject({ id: org.memexId, milestonesEnabled: true, milestoneTagGroup: "milestone" });
    expect(onBody.check).toMatchObject({ kind: "switch_on", ok: true, summary: "Ready", clashes: [] });

    const off = await call(org.base, "PATCH", org.admin.bearer, { milestones_enabled: false });
    expect(off.status).toBe(200);
    expect((await off.json()).memex.milestonesEnabled).toBe(false);
    expect((await (await call(org.base, "GET", org.admin.bearer)).json()).memex.milestonesEnabled).toBe(false);
  });

  it("rejects a malformed setting with 400, and two settings in one request", async () => {
    tagAc(AC(1));
    const org = await seedOrg(true);
    for (const body of [
      { milestones_enabled: "yes" },
      { milestone_tag_group: "   " },
      { milestone_tag_group: 7 },
      { milestone_tag_group: "a::b" },
      { milestones_enabled: true, milestone_tag_group: "release" },
    ]) {
      const res = await call(org.base, "PATCH", org.admin.bearer, body);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("validation_error");
    }
    const check = await call(`${org.base}/milestone-settings/check`, "POST", org.admin.bearer, { visibility: "public" });
    expect(check.status).toBe(400);
    expect(await memexRow(org.memexId)).toMatchObject({ milestonesEnabled: true, milestoneTagGroup: "milestone" });
  });
});

describe("the group change over REST (dec-12)", () => {
  it("the check summarises; the PATCH moves the bound tag, keeps the milestone's Specs, attributed to the admin", async () => {
    tagAc(AC(31));
    tagAc(AC(11));
    tagAc(AC(1));
    const org = await seedOrg(true);
    const { s1, s2, alpha, ms } = await withMilestone(org);

    const dry = await call(`${org.base}/milestone-settings/check`, "POST", org.admin.bearer, {
      milestone_tag_group: "release",
    });
    expect(dry.status).toBe(200);
    expect((await dry.json()).check).toEqual({
      kind: "group_change",
      ok: true,
      summary: "Renames 1 tag (used on 2 Specs)",
      group: "release",
      renames: { tags: 1, specs: 2 },
      clashes: [],
      clashCount: 0,
    });

    const events: ChangeEvent[] = [];
    const stop = bus.subscribe({ memexId: org.memexId }, (e) => events.push(e));
    let res: Response;
    try {
      res = await call(org.base, "PATCH", org.admin.bearer, { milestone_tag_group: "release" });
    } finally {
      stop();
    }
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.memex.milestoneTagGroup).toBe("release");
    expect(body.check.summary).toBe("Renames 1 tag (used on 2 Specs)");

    const [tag] = await runWithMemexId(org.memexId, async () => db.select().from(tags).where(eq(tags.id, alpha)));
    expect(tag).toMatchObject({ id: alpha, scope: "release", value: "alpha" });
    const detail = await getMilestone(org.memexId, ms.id);
    expect(detail!.specs.map((s) => s.handle).sort()).toEqual([s1.handle, s2.handle].sort());

    // std-32: every key is the admin's, over rest_ui — not a bare channel.
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) {
      expect(e.channel).toBe("rest_ui");
      expect(e.actorUserId).toBe(org.admin.userId);
      expect(e.actorName).toBe("Fixture Admin");
    }
  });

  it("a clash: the check lists it, and the PATCH is refused with 409 carrying the check", async () => {
    tagAc(AC(31));
    const org = await seedOrg(true);
    const { s1 } = await withMilestone(org);
    const taken = await seedTag(org.memexId, "Alpha", "release");
    const gamma = await seedTag(org.memexId, "gamma", "release");
    await linkTag(org.memexId, gamma, [s1.id]);

    const dry = await call(`${org.base}/milestone-settings/check`, "POST", org.admin.bearer, {
      milestone_tag_group: "release",
    });
    const { check } = await dry.json();
    expect(check).toMatchObject({ kind: "group_change", ok: false, summary: "Update these first", clashCount: 2 });
    expect(check.clashes.map((c: { kind: string }) => c.kind).sort()).toEqual(["name_taken", "two_tags"]);
    const named = check.clashes.find((c: { kind: string }) => c.kind === "name_taken");
    expect(named.tags.map((t: { id: string }) => t.id)).toContain(taken);
    const doubled = check.clashes.find((c: { kind: string }) => c.kind === "two_tags");
    expect(doubled.specs[0].handle).toBe(s1.handle);

    const res = await call(org.base, "PATCH", org.admin.bearer, { milestone_tag_group: "release" });
    expect(res.status).toBe(409);
    const refused = await res.json();
    expect(refused).toMatchObject({ error: "Update these first", code: "milestone_settings_clash" });
    expect(refused.check.clashCount).toBe(2);
    expect((await memexRow(org.memexId)).milestoneTagGroup).toBe("milestone");
  });
});

describe("switching on over REST (dec-13)", () => {
  it("lists the Specs already carrying two tags from the group, and is refused until they are fixed", async () => {
    tagAc(AC(33));
    const org = await seedOrg(false);
    const spec = await seedSpec(org.memexId);
    const one = await seedTag(org.memexId, "one");
    const two = await seedTag(org.memexId, "two");
    await linkTag(org.memexId, one, [spec.id]);
    await linkTag(org.memexId, two, [spec.id]);

    const dry = await call(`${org.base}/milestone-settings/check`, "POST", org.admin.bearer, {
      milestones_enabled: true,
    });
    const { check } = await dry.json();
    expect(check).toMatchObject({ kind: "switch_on", ok: false, summary: "Update these first", group: "milestone" });
    expect(check.clashes).toHaveLength(1);
    expect(check.clashes[0]).toMatchObject({ kind: "two_tags", specs: [{ id: spec.id, handle: spec.handle }] });

    const res = await call(org.base, "PATCH", org.admin.bearer, { milestones_enabled: true });
    expect(res.status).toBe(409);
    expect((await memexRow(org.memexId)).milestonesEnabled).toBe(false);
  });
});
