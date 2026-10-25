// spec-592 t-3 — POST /milestones/:handle/pause and /unpause, driven through the full Hono
// app against a real Postgres: memexResolver → session → the route's gates → the body check
// → the milestone pause service. The service's rules are proven in
// services/milestones/pause.spec-592.integration.test.ts; this file proves the routes reach
// it, and that:
//   - any member with write access pauses and unpauses, recorded as that member on channel
//     rest_ui (ac-3, std-32);
//   - an outsider, another Memex's milestone and an unknown handle are the same plain 404
//     (std-7); a signed-in visitor of a public Memex is refused by the write gate (403);
//   - with Milestones off, both routes are the switch's 404 before the body is read (ac-29);
//   - each refusal reaches the client as `{error, code}` in the service's own words, so the
//     page can show them (the dialogs show "the server's words").
//
// Fixtures follow std-37: unique users, orgs and Memexes per run; a fresh milestone per case.
// Made-up names only (std-31).
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  MILESTONE_DONE_CODE,
  MILESTONE_PAUSE_REASON_CODE,
  MILESTONE_PAUSE_SPECS_CODE,
  MILESTONE_PAUSE_SPECS_MAX,
  MILESTONES_DISABLED_CODE,
  MILESTONES_DISABLED_MESSAGE,
} from "@memex/shared";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, milestoneEvents, namespaces, orgMemberships, userMemexAccess, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import type { RequestCtx } from "../services/mutate.js";
import { changeMilestoneStage, createMilestone, startMilestone } from "../services/milestones/index.js";
import { linkTag, seedSpec, type FixtureSpec } from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;
const MEMBER_NAME = "Pause Routes Member";
const run = crypto.randomUUID().slice(0, 8);
const NOT_FOUND = { error: "Not found" };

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
let off: Tenant;
let pub: Tenant;
let other: Tenant;
let ownerCtx: RequestCtx;
let msSeq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string, name: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s592-pause-${label}-${run}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return { id: user.id, bearer: signSessionToken(user.id) };
}

async function memexIn(
  namespaceId: string,
  nsSlug: string,
  slug: string,
  visibility: "public" | "private" = "private",
): Promise<Tenant> {
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId, slug, name: slug, milestonesEnabled: true, visibility })
    .returning();
  return { ns: nsSlug, slug, memexId: memex.id };
}

beforeAll(async () => {
  owner = await person("owner", "Pause Routes Owner");
  member = await person("member", MEMBER_NAME);
  outsider = await person("outsider", "Pause Routes Outsider");
  const orgA = await createOrgForUser({ slug: `s592pza-${run}`, name: "Pause Co A", userId: owner.id });
  const orgB = await createOrgForUser({ slug: `s592pzb-${run}`, name: "Pause Co B", userId: outsider.id });
  createdNamespaces.push(orgA.namespace.id, orgB.namespace.id);
  await db.insert(orgMemberships).values({ userId: member.id, orgId: orgA.org.id, role: "member" });
  home = await memexIn(orgA.namespace.id, orgA.namespace.slug, "main");
  off = await memexIn(orgA.namespace.id, orgA.namespace.slug, "dark");
  pub = await memexIn(orgA.namespace.id, orgA.namespace.slug, "open", "public");
  other = await memexIn(orgA.namespace.id, orgA.namespace.slug, "other");
  ownerCtx = { actorUserId: owner.id, channel: "rest_ui" };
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

const msPath = (t: Tenant, handle: string, rest: string) => `/${t.ns}/${t.slug}/milestones/${handle}/${rest}`;

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

interface Ms {
  id: string;
  handle: string;
  specs: FixtureSpec[];
}

/** A started milestone in `t` with `count` member Specs in Build. */
async function milestoneIn(t: Tenant, count = 2): Promise<Ms> {
  msSeq += 1;
  const created = await createMilestone(ownerCtx, t.memexId, {
    title: `Pause routes ${msSeq}`,
    ownerUserId: owner.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `pause-routes-${run}-${msSeq}` },
  });
  const specs: FixtureSpec[] = [];
  for (let i = 0; i < count; i += 1) specs.push(await seedSpec(t.memexId, { status: "build" }));
  await linkTag(t.memexId, created.tag.id, specs.map((s) => s.id));
  await startMilestone(ownerCtx, t.memexId, created.handle);
  return { id: created.id, handle: created.handle, specs };
}

async function pausedAtOf(id: string): Promise<Date | null> {
  const [row] = await db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, id));
  return row?.pausedAt ?? null;
}

async function pauseRows(milestoneId: string) {
  return db
    .select({
      kind: milestoneEvents.kind,
      reason: milestoneEvents.reason,
      actorUserId: milestoneEvents.actorUserId,
      actorName: milestoneEvents.actorName,
      channel: milestoneEvents.channel,
      toValue: milestoneEvents.toValue,
    })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, milestoneId), inArray(milestoneEvents.kind, ["paused", "unpaused"])))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

describe("POST /milestones/:handle/pause and /unpause", () => {
  it("a member pauses a milestone with some of its Specs, then unpauses it, each recorded as that member (ac-3)", async () => {
    tagAc(AC(3));
    tagAc(AC(16));
    const ms = await milestoneIn(home, 3);
    const named = [ms.specs[0]!.handle, ms.specs[1]!.handle];

    const paused = await call(member, "POST", msPath(home, ms.handle, "pause"), { reason: "Waiting on design", specs: named });
    expect(paused.status).toBe(200);
    const body = await json(paused);
    expect(body).toMatchObject({
      id: ms.id,
      handle: ms.handle,
      specs: named,
      skipped: [],
      unpausedSpecs: [ms.specs[2]!.handle],
      event: { kind: "paused", reason: "Waiting on design", specs: named },
    });
    expect(typeof body.pausedAt).toBe("string");
    expect(await pausedAtOf(ms.id)).not.toBeNull();
    for (const s of ms.specs.slice(0, 2)) expect(await pausedAtOf(s.id)).not.toBeNull();

    const unpaused = await call(member, "POST", msPath(home, ms.handle, "unpause"), { reason: "Design landed", specs: named });
    expect(unpaused.status).toBe(200);
    expect(await json(unpaused)).toMatchObject({ pausedAt: null, specs: named, event: { kind: "unpaused" } });
    expect(await pausedAtOf(ms.id)).toBeNull();

    const byMember = { actorUserId: member.id, actorName: MEMBER_NAME, channel: "rest_ui" };
    expect(await pauseRows(ms.id)).toEqual([
      { kind: "paused", reason: "Waiting on design", toValue: { specs: named }, ...byMember },
      { kind: "unpaused", reason: "Design landed", toValue: { specs: named }, ...byMember },
    ]);
  });

  it("unpausing a milestone that is not paused answers 200 with nothing written", async () => {
    tagAc(AC(19));
    const ms = await milestoneIn(home, 1);
    const res = await call(member, "POST", msPath(home, ms.handle, "unpause"), { reason: "Just checking" });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ event: null, pausedAt: null, specs: [] });
    expect(await pauseRows(ms.id)).toEqual([]);
  });

  it("refusals reach the client as {error, code} in the service's own words", async () => {
    tagAc(AC(10));
    tagAc(AC(16));
    tagAc(AC(19));
    const ms = await milestoneIn(home, 1);
    const outsiderSpec = await seedSpec(home.memexId, { status: "build" });

    const blank = await call(member, "POST", msPath(home, ms.handle, "pause"), { reason: "   " });
    expect(blank.status).toBe(400);
    expect(await json(blank)).toEqual({ error: expect.stringMatching(/needs a reason/), code: MILESTONE_PAUSE_REASON_CODE });

    const long = await call(member, "POST", msPath(home, ms.handle, "pause"), { reason: "x".repeat(281) });
    expect(long.status).toBe(400);
    expect(await json(long)).toEqual({ error: expect.stringMatching(/280 characters or fewer/), code: MILESTONE_PAUSE_REASON_CODE });

    const missing = await call(member, "POST", msPath(home, ms.handle, "pause"), {});
    expect(missing.status).toBe(400);
    expect((await json(missing)).code).toBe(MILESTONE_PAUSE_REASON_CODE);

    const notMember = await call(member, "POST", msPath(home, ms.handle, "pause"), { reason: "Hold", specs: [outsiderSpec.handle] });
    expect(notMember.status).toBe(400);
    expect(await json(notMember)).toEqual({
      error: expect.stringContaining(`${outsiderSpec.handle} is not in ${ms.handle}`),
      code: MILESTONE_PAUSE_SPECS_CODE,
    });

    await changeMilestoneStage(ownerCtx, home.memexId, ms.handle, "sign_off");
    await db.update(documents).set({ status: "done", statusChangedAt: new Date() }).where(eq(documents.id, ms.specs[0]!.id));
    await changeMilestoneStage(ownerCtx, home.memexId, ms.handle, "done");
    const done = await call(member, "POST", msPath(home, ms.handle, "pause"), { reason: "Hold" });
    expect(done.status).toBe(409);
    expect(await json(done)).toEqual({ error: expect.stringMatching(/Reopen it first/), code: MILESTONE_DONE_CODE });

    expect(await pausedAtOf(ms.id)).toBeNull();
    expect(await pauseRows(ms.id)).toEqual([]);
  });

  it("refuses a body the route does not take: stray keys, a non-object", async () => {
    tagAc(AC(16));
    const ms = await milestoneIn(home, 1);
    for (const body of [{ reason: "Hold", extra: 1 }, ["Hold"]]) {
      const res = await call(member, "POST", msPath(home, ms.handle, "pause"), body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await pausedAtOf(ms.id)).toBeNull();
  });

  it("a bad `specs` reaches the service and gets its code and words (not a list, not spec-N, over the cap)", async () => {
    tagAc(AC(16));
    const ms = await milestoneIn(home, 1);
    const tooMany = Array.from({ length: MILESTONE_PAUSE_SPECS_MAX + 1 }, (_, i) => `spec-${i + 1}`);
    for (const specs of ["spec-1", [1], ["ms-1"], { spec: "spec-1" }, tooMany]) {
      for (const act of ["pause", "unpause"]) {
        const res = await call(member, "POST", msPath(home, ms.handle, act), { reason: "Hold", specs });
        expect(res.status, `${act} ${JSON.stringify(specs).slice(0, 40)}`).toBe(400);
        expect((await json(res)).code).toBe(MILESTONE_PAUSE_SPECS_CODE);
      }
    }
    expect(await pausedAtOf(ms.id)).toBeNull();
  });

  it("an outsider, another Memex's milestone and an unknown handle are the same plain 404 (std-7)", async () => {
    tagAc(AC(19));
    const ms = await milestoneIn(home, 1);
    const theirs = await milestoneIn(other, 1);
    for (const act of ["pause", "unpause"]) {
      const outsiderRes = await call(outsider, "POST", msPath(home, ms.handle, act), { reason: "Hold" });
      expect(outsiderRes.status).toBe(404);
      expect(await json(outsiderRes)).toEqual(NOT_FOUND);
      const anon = await call(null, "POST", msPath(home, ms.handle, act), { reason: "Hold" });
      expect([401, 404]).toContain(anon.status);
      for (const handle of ["ms-999999", "not-a-handle"]) {
        const res = await call(member, "POST", msPath(home, handle, act), { reason: "Hold" });
        expect(res.status, `${act} ${handle}`).toBe(404);
      }
    }
    // `theirs` lives in `other`; its handle names nothing in a Memex where it does not exist.
    const cross = await call(outsider, "POST", msPath(other, theirs.handle, "pause"), { reason: "Hold" });
    expect(cross.status).toBe(404);
    expect(await pausedAtOf(ms.id)).toBeNull();
    expect(await pausedAtOf(theirs.id)).toBeNull();
  });

  it("a signed-in visitor of a public Memex can read it but not pause its milestones (403, the write gate)", async () => {
    tagAc(AC(19));
    // A recorded visit to a public Memex: read access, never write (spec-596's write gate).
    await db.insert(userMemexAccess).values({ userId: outsider.id, memexId: pub.memexId, accessLevel: "read" }).onConflictDoNothing();
    const ms = await milestoneIn(pub, 1);
    for (const act of ["pause", "unpause"]) {
      const res = await call(outsider, "POST", msPath(pub, ms.handle, act), { reason: "Hold" });
      expect(res.status, act).toBe(403);
    }
    expect(await pausedAtOf(ms.id)).toBeNull();
  });

  it("with Milestones off, both routes are the switch's 404 before the body is read", async () => {
    const ms = await milestoneIn(off, 1);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    for (const act of ["pause", "unpause"]) {
      // A body that would fail validation: the switch answers first, revealing nothing.
      const res = await call(member, "POST", msPath(off, ms.handle, act), { reason: "", stray: true });
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({ error: MILESTONES_DISABLED_MESSAGE, code: MILESTONES_DISABLED_CODE });
    }
    expect(await pausedAtOf(ms.id)).toBeNull();
  });
});
