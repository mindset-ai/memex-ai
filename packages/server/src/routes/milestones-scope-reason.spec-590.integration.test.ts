// spec-590 t-25 — POST /api/:ns/:mx/milestones/:handle/history/:eventId/reason, driven
// through the full Hono app against a real Postgres: memexResolver → strict session →
// write access (std-4) → the Milestones switch → body shape → addScopeChangeReason.
//
// What this file proves (the service's rules are covered in
// services/milestones/scope-reason.spec-590.integration.test.ts):
//   - a member gives a reason-less scope change its reason; the history read returns it
//     with the event id the page addresses it by and who added it, and when; the
//     scope change's own actor stays; no history row is added (ac-48, ac-50);
//   - the gates: anonymous 401, a caller who cannot read the Memex the plain 404 (std-7),
//     a public-Memex visitor (who can read) spec-596's read-only 403, switch off the fixed
//     sentence, an unknown body key refused;
//   - the refusals reach the client with their status: already has a reason 409, wrong
//     kind 400, another Memex's or an unknown event 404 (std-7).
//
// Fixtures follow std-37: unique users, orgs and Memexes per run. TAGGED with tagAc.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { SCOPE_REASON_EXISTS_CODE } from "@memex/shared";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, milestoneEvents, namespaces, orgMemberships, userMemexAccess, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { MILESTONES_DISABLED_MESSAGE } from "../services/milestones/index.js";
import { READ_ONLY_PUBLIC_MESSAGE } from "../mcp/auth.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const run = crypto.randomUUID().slice(0, 8);
const OWNER_NAME = "Reason Routes Owner";
const MEMBER_NAME = "Reason Routes Member";

interface Person {
  id: string;
  bearer: string;
}
interface Tenant {
  ns: string;
  slug: string;
  memexId: string;
}

let owner: Person;
let member: Person;
let outsider: Person;
let home: Tenant;
let elsewhere: Tenant;
let pub: Tenant;
let tagSeq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string, name: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s590-reason-${label}-${run}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return { id: user.id, bearer: signSessionToken(user.id) };
}

async function memexIn(namespaceId: string, nsSlug: string, slug: string, visibility: "public" | "private" = "private"): Promise<Tenant> {
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId, slug, name: slug, milestonesEnabled: true, visibility })
    .returning();
  return { ns: nsSlug, slug, memexId: memex.id };
}

beforeAll(async () => {
  owner = await person("owner", OWNER_NAME);
  member = await person("member", MEMBER_NAME);
  outsider = await person("outsider", "Reason Routes Outsider");
  const orgA = await createOrgForUser({ slug: `s590rsa-${run}`, name: "Reasons Co A", userId: owner.id });
  const orgB = await createOrgForUser({ slug: `s590rsb-${run}`, name: "Reasons Co B", userId: outsider.id });
  createdNamespaces.push(orgA.namespace.id, orgB.namespace.id);
  await db.insert(orgMemberships).values({ userId: member.id, orgId: orgA.org.id, role: "member" });
  home = await memexIn(orgA.namespace.id, orgA.namespace.slug, "main");
  pub = await memexIn(orgA.namespace.id, orgA.namespace.slug, "open", "public");
  elsewhere = await memexIn(orgB.namespace.id, orgB.namespace.slug, "main");
});

afterAll(async () => {
  await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaces)).catch(() => {});
  await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

function call(who: Person | null, method: string, path: string, body?: unknown): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai" });
  if (who) headers.set("Authorization", `Bearer ${who.bearer}`);
  return Promise.resolve(
    app.request(`/api${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
  );
}

const at = (t: Tenant, path: string) => `/${t.ns}/${t.slug}${path}`;
const reasonPath = (handle: string, eventId: string) => `/milestones/${handle}/history/${eventId}/reason`;

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

interface HistoryEvent {
  id: string;
  kind: string;
  specHandle: string | null;
  reason: string | null;
  actorName: string | null;
  channel: string;
  reasonAddedByName: string | null;
  reasonAddedAt: string | null;
}

async function history(t: Tenant, who: Person, handle: string): Promise<HistoryEvent[]> {
  const res = await call(who, "GET", at(t, `/milestones/${handle}/history`));
  expect(res.status).toBe(200);
  return (await json(res)).events as HistoryEvent[];
}

/** A milestone of `t` that a Spec joined by a plain tag attach (no reason), and that join. */
async function reasonlessJoin(t: Tenant, who: Person): Promise<{ handle: string; id: string; event: HistoryEvent }> {
  const created = await call(who, "POST", at(t, "/milestones"), {
    title: `Reason milestone ${++tagSeq}`,
    ownerUserId: who.id,
    tag: { kind: "new", value: `reason-${run}-${tagSeq}` },
  });
  expect(created.status).toBe(201);
  const ms = (await json(created)) as { handle: string; id: string };
  const spec = await createDocDraft(t.memexId, `Reason fixture ${tagSeq}`, "Reason routes fixture.", "spec");
  const added = await call(who, "POST", at(t, `/milestones/${ms.handle}/specs`), { spec: spec.handle });
  expect(added.status).toBe(200);
  const event = (await history(t, who, ms.handle)).find((e) => e.kind === "spec_joined");
  expect(event).toMatchObject({ reason: null, reasonAddedByName: null, reasonAddedAt: null });
  return { handle: ms.handle, id: ms.id, event: event! };
}

async function rowCount(milestoneId: string): Promise<number> {
  const rows = await db
    .select({ id: milestoneEvents.id })
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt));
  return rows.length;
}

describe("adding a reason later over REST", () => {
  it("a member gives a reason-less join its reason; the history returns it, attributed, by event id", async () => {
    tagAc(AC(48));
    tagAc(AC(50));
    const ms = await reasonlessJoin(home, owner);
    const before = await rowCount(ms.id);

    const res = await call(member, "POST", at(home, reasonPath(ms.handle, ms.event.id)), { reason: "Billing needs it" });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.milestone).toMatchObject({ handle: ms.handle });
    expect(body.event).toMatchObject({ id: ms.event.id, reason: "Billing needs it", reasonAddedByName: MEMBER_NAME });

    const after = (await history(home, owner, ms.handle)).find((e) => e.id === ms.event.id)!;
    expect(after).toMatchObject({
      kind: "spec_joined",
      reason: "Billing needs it",
      reasonAddedByName: MEMBER_NAME,
      actorName: OWNER_NAME,
      channel: "rest_ui",
    });
    expect(Number.isNaN(Date.parse(after.reasonAddedAt ?? ""))).toBe(false);
    expect(await rowCount(ms.id)).toBe(before);
  });

  it("refuses a second reason (409), another kind (400), and another Memex's or an unknown event (404)", async () => {
    tagAc(AC(48));
    const ms = await reasonlessJoin(home, owner);
    const first = await call(owner, "POST", at(home, reasonPath(ms.handle, ms.event.id)), { reason: "First" });
    expect(first.status).toBe(200);
    const again = await call(member, "POST", at(home, reasonPath(ms.handle, ms.event.id)), { reason: "Second" });
    expect(again.status).toBe(409);
    const againBody = await json(again);
    expect(againBody.error).toMatch(/already has a reason/);
    expect(againBody.code).toBe("scope_reason_exists");
    expect(SCOPE_REASON_EXISTS_CODE).toBe(againBody.code);

    const created = (await history(home, owner, ms.handle)).find((e) => e.kind === "created")!;
    const wrongKind = await call(owner, "POST", at(home, reasonPath(ms.handle, created.id)), { reason: "Why" });
    expect(wrongKind.status).toBe(400);

    const foreign = await reasonlessJoin(elsewhere, outsider);
    for (const id of [foreign.event.id, "00000000-0000-4000-8000-000000000000", "not-a-uuid"]) {
      const res = await call(owner, "POST", at(home, reasonPath(ms.handle, id)), { reason: "Why" });
      expect(res.status, id).toBe(404);
      expect(await json(res), id).toEqual({ error: `Scope change not found on ${ms.handle}` });
    }
    const foreignAfter = (await history(elsewhere, outsider, foreign.handle)).find((e) => e.id === foreign.event.id);
    expect(foreignAfter?.reason).toBeNull();
  });

  it("refuses a blank reason and an unknown body key, naming what it takes", async () => {
    tagAc(AC(48));
    const ms = await reasonlessJoin(home, owner);
    const blank = await call(owner, "POST", at(home, reasonPath(ms.handle, ms.event.id)), { reason: "   " });
    expect(blank.status).toBe(400);
    const stray = await call(owner, "POST", at(home, reasonPath(ms.handle, ms.event.id)), { reason: "Ok", actorName: "Someone else" });
    expect(stray.status).toBe(400);
    expect((await json(stray)).error).toMatch(/'actorName'/);
    expect((await history(home, owner, ms.handle)).find((e) => e.id === ms.event.id)?.reason).toBeNull();
  });
});

describe("the route's gates", () => {
  it("anonymous is 401; a caller who cannot read gets the plain 404, a public-Memex visitor the read-only 403; nothing is written", async () => {
    tagAc(AC(48));
    const ms = await reasonlessJoin(home, owner);
    const path = at(home, reasonPath(ms.handle, ms.event.id));
    expect((await call(null, "POST", path, { reason: "Anon" })).status).toBe(401);
    const outsiderRes = await call(outsider, "POST", path, { reason: "Outsider" });
    expect(outsiderRes.status).toBe(404);
    expect(await json(outsiderRes)).toEqual({ error: "Not found" });

    // Before any visit the outsider cannot read the public Memex either: the same 404.
    const open = await reasonlessJoin(pub, owner);
    const openPath = at(pub, reasonPath(open.handle, open.event.id));
    const unvisited = await call(outsider, "POST", openPath, { reason: "Not yet a visitor" });
    expect(unvisited.status).toBe(404);
    expect(await json(unvisited)).toEqual({ error: "Not found" });
    // A recorded visit (spec-111) lets them read; spec-596's write gate then refuses the
    // write with 403 and the read-only sentence, before the route runs (dec-1, dec-2).
    await db.insert(userMemexAccess).values({ userId: outsider.id, memexId: pub.memexId, accessLevel: "read" }).onConflictDoNothing();
    const visitor = await call(outsider, "POST", openPath, { reason: "Visitor" });
    expect(visitor.status).toBe(403);
    expect(await json(visitor)).toEqual({ error: READ_ONLY_PUBLIC_MESSAGE });
    expect((await history(home, owner, ms.handle)).find((e) => e.id === ms.event.id)?.reason).toBeNull();
    expect((await history(pub, owner, open.handle)).find((e) => e.id === open.event.id)?.reason).toBeNull();
  });

  it("with Milestones off, the route is the switch's 404 and writes nothing", async () => {
    tagAc(AC(48));
    const ms = await reasonlessJoin(home, owner);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, home.memexId));
    try {
      const res = await call(owner, "POST", at(home, reasonPath(ms.handle, ms.event.id)), { reason: "While off" });
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({ error: MILESTONES_DISABLED_MESSAGE, code: "milestones_disabled" });
    } finally {
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, home.memexId));
    }
    expect((await history(home, owner, ms.handle)).find((e) => e.id === ms.event.id)?.reason).toBeNull();
  });
});
