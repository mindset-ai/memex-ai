// spec-608 t-5 (dec-1; ac-13, ac-5) — POST /:handle/acs/:ac/removal, the page's path to
// removeMilestoneAc, driven through the full Hono app against a real Postgres:
// memexResolver → session → canWriteMemex → the switch → the strict body → the service.
// The service's own rules are proven in services/milestones/remove-ac.spec-608; this file
// proves the route reaches them as a person on the page (rest_ui), and that:
//   - in Plan the reason is optional; after Start a person removes with a reason, and is
//     refused without one (400 AC_REMOVAL_NEEDS_REASON_CODE);
//   - a removed AC is 409 AC_ALREADY_REMOVED_CODE, a Done milestone 409 MILESTONE_DONE_CODE,
//     each as `{error, code}` the page maps, the way the sibling AC routes answer;
//   - an outsider, another Memex's milestone, an unknown AC and the switch off are each the
//     plain 404 (std-7), with nothing written; a body with an unknown key is refused.
//
// Fixtures follow std-37: unique users, orgs and Memexes per run; a fresh milestone per
// case. Made-up names only (std-31).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  AC_ALREADY_REMOVED_CODE,
  AC_REMOVAL_NEEDS_REASON_CODE,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  MILESTONE_DONE_CODE,
  MILESTONES_DISABLED_MESSAGE,
  type DoneRecord,
} from "@memex/shared";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, milestoneAcs, milestoneEvents, milestones, namespaces, orgMemberships, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import type { RequestCtx } from "../services/mutate.js";
import { addMilestoneAc, createMilestone, startMilestone } from "../services/milestones/index.js";
import { linkTag, seedSpec } from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;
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

/** The minimal Done record the milestones_done_iff_stage_done CHECK requires (fixture write). */
const doneRecord = (owner: string): DoneRecord => ({
  doneAt: new Date().toISOString(),
  originalPlan: { targetDate: "2027-03-01", specs: [], acs: [] },
  delivered: [],
  doneBeforeStart: [],
  wontDo: [],
  moved: [],
  removed: [],
  archivedElsewhere: [],
  issues: { settled: [], open: [] },
  acs: [],
  owner,
  assignees: [],
  targetDate: "2027-03-01",
  time: { elapsedDays: 1, activeDays: 1, reopenCount: 0 },
});

let owner: Person;
let member: Person;
let outsider: Person;
let home: Tenant;
let other: Tenant;
let dark: Tenant;
let ownerCtx: RequestCtx;
let msSeq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string, name: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s608-rmac-${label}-${run}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return { id: user.id, bearer: signSessionToken(user.id) };
}

async function memexIn(namespaceId: string, nsSlug: string, slug: string, enabled: boolean): Promise<Tenant> {
  const [memex] = await db.insert(memexes).values({ namespaceId, slug, name: slug, milestonesEnabled: enabled }).returning();
  return { ns: nsSlug, slug, memexId: memex.id };
}

beforeAll(async () => {
  owner = await person("owner", "Removal Routes Owner");
  member = await person("member", "Removal Routes Member");
  outsider = await person("outsider", "Removal Routes Outsider");
  const orgA = await createOrgForUser({ slug: `s608rma-${run}`, name: "Removal Co A", userId: owner.id });
  const orgB = await createOrgForUser({ slug: `s608rmb-${run}`, name: "Removal Co B", userId: outsider.id });
  createdNamespaces.push(orgA.namespace.id, orgB.namespace.id);
  await db.insert(orgMemberships).values({ userId: member.id, orgId: orgA.org.id, role: "member" });
  home = await memexIn(orgA.namespace.id, orgA.namespace.slug, "main", true);
  other = await memexIn(orgA.namespace.id, orgA.namespace.slug, "other", true);
  dark = await memexIn(orgA.namespace.id, orgA.namespace.slug, "dark", true);
  ownerCtx = { actorUserId: owner.id, channel: "rest_ui" };
});

afterAll(async () => {
  await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaces)).catch(() => {});
  await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

function call(who: Person, path: string, body?: unknown): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai", Authorization: `Bearer ${who.bearer}` });
  return Promise.resolve(
    app.request(`/api${path}`, { method: "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
  );
}

const removal = (t: Tenant, handle: string, ac: string) => `/${t.ns}/${t.slug}/milestones/${handle}/acs/${ac}/removal`;

interface Ms {
  id: string;
  handle: string;
  seq: number;
}

/** A milestone of `t` with one member Spec and one AC, in Plan, In progress or Done. */
async function milestoneIn(t: Tenant, stage: "plan" | "in_progress" | "done"): Promise<Ms> {
  msSeq += 1;
  const ms = await createMilestone(ownerCtx, t.memexId, {
    title: `Removal routes ${msSeq}`,
    ownerUserId: owner.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `removal-routes-${run}-${msSeq}` },
  });
  await linkTag(t.memexId, ms.tag.id, [(await seedSpec(t.memexId)).id]);
  const ac = await addMilestoneAc(ownerCtx, t.memexId, ms.handle, "Customers can pay by card");
  if (stage !== "plan") await startMilestone(ownerCtx, t.memexId, ms.handle);
  // Done's own entry conditions are spec-591's; only the stage matters here (fixture write).
  if (stage === "done") await db.update(milestones).set({ stage: "done", doneAt: new Date(), doneRecord: doneRecord("Removal Routes Owner") }).where(eq(milestones.documentId, ms.id));
  return { id: ms.id, handle: ms.handle, seq: ac.seq };
}

const acRow = async (ms: Ms) =>
  (await db.select().from(milestoneAcs).where(and(eq(milestoneAcs.milestoneId, ms.id), eq(milestoneAcs.seq, ms.seq))))[0];

const removedEvents = (ms: Ms) =>
  db
    .select()
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "ac_removed")));

describe("spec-608 ac-13: POST /:handle/acs/:ac/removal removes as a person on the page", () => {
  it("in Plan, with no body: 200, the AC removed by that member on rest_ui, no reason", async () => {
    tagAc(AC(13));
    tagAc(AC(5));
    const ms = await milestoneIn(home, "plan");
    const res = await call(member, removal(home, ms.handle, `ac-${ms.seq}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ handle: `ac-${ms.seq}`, removedByName: "Removal Routes Member", removalReason: null });
    expect(await acRow(ms)).toMatchObject({ status: "removed", removedByUserId: member.id, channel: "rest_ui" });
    expect(await removedEvents(ms)).toHaveLength(1);
  });

  it("after Start: refused without a reason (400, its code), removed with one", async () => {
    tagAc(AC(13));
    const ms = await milestoneIn(home, "in_progress");
    const refused = await call(owner, removal(home, ms.handle, `ac-${ms.seq}`), { reason: "   " });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { code: string }).code).toBe(AC_REMOVAL_NEEDS_REASON_CODE);
    expect((await acRow(ms)).status).toBe("active");

    const ok = await call(owner, removal(home, ms.handle, `ac-${ms.seq}`), { reason: "Covered by billing" });
    expect(ok.status).toBe(200);
    expect(await acRow(ms)).toMatchObject({ status: "removed", removalReason: "Covered by billing" });
  });

  it("an already-removed AC is 409 AC_ALREADY_REMOVED_CODE; a Done milestone is 409 MILESTONE_DONE_CODE", async () => {
    tagAc(AC(13));
    const ms = await milestoneIn(home, "plan");
    expect((await call(owner, removal(home, ms.handle, `ac-${ms.seq}`), { reason: "First" })).status).toBe(200);
    const again = await call(owner, removal(home, ms.handle, `ac-${ms.seq}`), { reason: "Second" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { code: string }).code).toBe(AC_ALREADY_REMOVED_CODE);
    expect((await acRow(ms)).removalReason).toBe("First");

    const done = await milestoneIn(home, "done");
    const res = await call(owner, removal(home, done.handle, `ac-${done.seq}`), { reason: "Late" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe(MILESTONE_DONE_CODE);
    expect((await acRow(done)).status).toBe("active");
  });

  it("a body that is not the strict shape, or a reason over the cap, is a 400 before anything is written", async () => {
    tagAc(AC(13));
    const ms = await milestoneIn(home, "plan");
    expect((await call(owner, removal(home, ms.handle, `ac-${ms.seq}`), { why: "x" })).status).toBe(400);
    const long = await call(owner, removal(home, ms.handle, `ac-${ms.seq}`), { reason: "x".repeat(MILESTONE_AC_REMOVAL_REASON_MAX + 1) });
    expect(long.status).toBe(400);
    expect((await acRow(ms)).status).toBe("active");
  });
});

describe("spec-608 ac-13: who cannot remove (std-4, std-7)", () => {
  it("an outsider, another Memex's path, an unknown AC and the switch off are each a 404, nothing written", async () => {
    tagAc(AC(13));
    const ms = await milestoneIn(home, "plan");
    const outsiderRes = await call(outsider, removal(home, ms.handle, `ac-${ms.seq}`));
    expect(outsiderRes.status).toBe(404);
    // The milestone exists in `home`, not in `other`: the other Memex's path does not reach it.
    const elsewhere = await call(owner, removal(other, ms.handle, `ac-${ms.seq}`));
    expect(elsewhere.status).toBe(404);
    expect((await call(owner, removal(home, ms.handle, "ac-999999"))).status).toBe(404);
    const bad = await call(owner, removal(home, ms.handle, "not-an-ac"));
    expect(bad.status).toBe(404);
    expect(await bad.json()).toEqual({ error: "Milestone AC not found" });

    const off = await milestoneIn(dark, "plan");
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, dark.memexId));
    const switched = await call(owner, removal(dark, off.handle, `ac-${off.seq}`));
    expect(switched.status).toBe(404);
    expect(((await switched.json()) as { error: string }).error).toBe(MILESTONES_DISABLED_MESSAGE);

    expect((await acRow(ms)).status).toBe("active");
    expect((await acRow(off)).status).toBe("active");
    expect(outsiderRes.headers.get("content-type")).toContain("json");
    expect(await outsiderRes.json()).toEqual(NOT_FOUND);
  });
});
