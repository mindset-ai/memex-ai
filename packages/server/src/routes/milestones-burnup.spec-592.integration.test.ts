// spec-592 t-6 (dec-4; ac-13, ac-29) — GET /api/:ns/:mx/milestones/:handle/burnup, driven
// through the full Hono app against a real Postgres: memexResolver → permissive session →
// read access → the Milestones switch → readBurnup.
//
// What this file proves (the series rules are burnup-series.spec-592's, the read's cost
// burnup.spec-592.integration's):
//   - a member reads a started milestone's burn-up: the points, the original plan, the axis,
//     the marks and each Spec's timeline, as JSON (instants as ISO strings);
//   - a milestone in Plan is refused (400) with the service's sentence;
//   - a caller who cannot read the Memex, an unknown handle and another Memex's milestone are
//     the plain 404 (std-7);
//   - with the Milestones switch off the route answers as if milestones did not exist: 404
//     with MILESTONES_DISABLED_MESSAGE (std-55 cl-11, ac-29).
//
// Fixtures follow std-37: unique users, orgs and Memexes per run. TAGGED with tagAc.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { MILESTONES_DISABLED_MESSAGE } from "../services/milestones/index.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;
const run = crypto.randomUUID().slice(0, 8);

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
let outsider: Person;
let home: Tenant;
let elsewhere: Tenant;
let seq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s592-burnup-${label}-${run}@example.com`, name: `Burnup ${label}`, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return { id: user.id, bearer: signSessionToken(user.id) };
}

async function memexIn(namespaceId: string, nsSlug: string, slug: string): Promise<Tenant> {
  const [memex] = await db.insert(memexes).values({ namespaceId, slug, name: slug, milestonesEnabled: true }).returning();
  return { ns: nsSlug, slug, memexId: memex.id };
}

beforeAll(async () => {
  owner = await person("owner");
  outsider = await person("outsider");
  const orgA = await createOrgForUser({ slug: `s592bua-${run}`, name: "Burnup Co A", userId: owner.id });
  const orgB = await createOrgForUser({ slug: `s592bub-${run}`, name: "Burnup Co B", userId: outsider.id });
  createdNamespaces.push(orgA.namespace.id, orgB.namespace.id);
  home = await memexIn(orgA.namespace.id, orgA.namespace.slug, "main");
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

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

/** A milestone of `t` with two Specs, started unless `start` is false. */
async function milestone(t: Tenant, who: Person, start = true): Promise<{ handle: string; specs: string[] }> {
  seq += 1;
  const created = await call(who, "POST", at(t, "/milestones"), {
    title: `Burnup milestone ${seq}`,
    ownerUserId: who.id,
    targetDate: "2099-12-31",
    tag: { kind: "new", value: `burnup-${run}-${seq}` },
  });
  expect(created.status).toBe(201);
  const ms = (await json(created)) as { handle: string };
  const specs: string[] = [];
  for (const n of [1, 2]) {
    const spec = await createDocDraft(t.memexId, `Burnup Spec ${seq}.${n}`, "Burn-up route fixture.", "spec");
    const added = await call(who, "POST", at(t, `/milestones/${ms.handle}/specs`), { spec: spec.handle });
    expect(added.status).toBe(200);
    specs.push(spec.handle);
  }
  if (start) expect((await call(who, "POST", at(t, `/milestones/${ms.handle}/start`))).status).toBe(200);
  return { handle: ms.handle, specs };
}

const burnupPath = (handle: string) => `/milestones/${handle}/burnup`;

describe("GET /milestones/:handle/burnup", () => {
  it("returns a started milestone's burn-up as JSON: points, plan, axis, marks, timelines", async () => {
    tagAc(AC(13));
    const ms = await milestone(home, owner);
    const res = await call(owner, "GET", at(home, burnupPath(ms.handle)));
    expect(res.status).toBe(200);
    const body = await json(res);
    const today = new Date().toISOString().slice(0, 10);
    expect(body).toMatchObject({
      handle: ms.handle,
      stage: "in_progress",
      doneAt: null,
      range: { start: today, end: "2099-12-31", today },
      originalPlan: { date: today, specCount: 2, targetDate: "2099-12-31" },
      target: { date: "2099-12-31" },
      points: [{ date: today, inScope: 2, reachedVerify: 0, done: 0 }],
      current: { inScope: 2, reachedVerify: 0, done: 0 },
      empty: false,
      drops: [],
      pauses: [],
      time: { elapsedDays: 0, activeDays: 0, pausedDays: 0 },
    });
    expect(Number.isNaN(Date.parse(body.startedAt as string))).toBe(false);
    const timelines = body.specTimelines as Array<{ handle: string; inScopeNow: boolean; segments: Array<{ phase: string; to: unknown }> }>;
    expect(timelines.map((t) => t.handle).sort()).toEqual([...ms.specs].sort());
    expect(timelines[0]).toMatchObject({ inScopeNow: true, segments: [{ phase: "specify", to: null }] });
    const days = body.changeDays as Array<{ isStart: boolean }>;
    expect(days[0]).toMatchObject({ isStart: true });
  });

  it("refuses a milestone in Plan with the service's sentence (400)", async () => {
    tagAc(AC(13));
    const ms = await milestone(home, owner, false);
    const res = await call(owner, "GET", at(home, burnupPath(ms.handle)));
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(`${ms.handle} has not started: its burn-up begins when it starts.`);
  });

  it("is the plain 404 for an outsider, an unknown handle and another Memex's milestone (std-7)", async () => {
    tagAc(AC(13));
    const ms = await milestone(home, owner);
    expect((await call(outsider, "GET", at(home, burnupPath(ms.handle)))).status).toBe(404);
    expect((await call(owner, "GET", at(home, burnupPath("ms-999999")))).status).toBe(404);
    const foreign = await milestone(elsewhere, outsider);
    expect((await call(outsider, "GET", at(elsewhere, burnupPath(foreign.handle)))).status).toBe(200);
    expect((await call(owner, "GET", at(elsewhere, burnupPath(foreign.handle)))).status).toBe(404);
  });

  it("with the Milestones switch off answers as if milestones did not exist (ac-29)", async () => {
    tagAc(AC(29));
    const ms = await milestone(home, owner);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, home.memexId));
    try {
      const res = await call(owner, "GET", at(home, burnupPath(ms.handle)));
      expect(res.status).toBe(404);
      expect((await json(res)).error).toBe(MILESTONES_DISABLED_MESSAGE);
    } finally {
      // std-37 cl-5: restore what the test changed.
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, home.memexId));
    }
  });
});
