// spec-591 t-8 — the sign-off and Done REST routes, driven through the full Hono app
// against a real Postgres: memexResolver → session → the route's gates → the zod body
// check → the milestone service. The services' own rules are proven under
// services/milestones; this file proves the routes reach them, and that:
//   - every act is open to any member with write access, never only the owner, and is
//     recorded with that member as the actor on channel rest_ui (dec-5, ac-13, std-32);
//   - an outsider gets the same plain 404 as for any milestone write (std-7, ac-13);
//   - with Milestones off, every new route is the switch's 404 (s-3 § Switched off);
//   - each refusal reaches the client as `{error, code}` with the shared code, so the
//     page's messageOf can show it and map it;
//   - the confirm step's read returns dec-6's warnings, and needs read access only;
//   - the list takes `?stage=` and counts the Done milestones (ac-25).
//
// Fixtures follow std-37: unique users, orgs and Memexes per run; a fresh milestone per
// case. Made-up names only (std-31).
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  AC_ALREADY_ACCEPTED_CODE,
  AC_NOT_ACCEPTED_CODE,
  ARCHIVE_REASON_MAX_LENGTH,
  COVERS_NOT_MEMBER_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_DONE_CODE,
  MILESTONE_MOVE_REASON_MAX,
  MILESTONE_NOT_READY_CODE,
  MILESTONES_DISABLED_CODE,
  MILESTONES_DISABLED_MESSAGE,
  ISSUE_RESOLUTION_REASON_MAX,
  REOPEN_NEEDS_REASON_CODE,
  SPEC_REOPEN_NEEDS_REASON_CODE,
} from "@memex/shared";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import {
  documents,
  issues,
  memexes,
  milestoneAcEvidence,
  milestoneEvents,
  milestones,
  namespaces,
  orgMemberships,
  userMemexAccess,
  users,
} from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createIssue } from "../services/issues.js";
import type { RequestCtx } from "../services/mutate.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  setMilestoneAcAcceptance,
  startMilestone,
} from "../services/milestones/index.js";
import { linkTag, seedSpec, type FixtureSpec } from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;
const OWNER_NAME = "Signoff Routes Owner";
const MEMBER_NAME = "Signoff Routes Member";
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
let home: Tenant; // org A, Milestones on — owner and member belong
let off: Tenant; // org A, Milestones off
let pub: Tenant; // org A, Milestones on, PUBLIC — the outsider reads, never writes
// org A, Milestones on: promoteToSpec takes the Memex's next spec-N, which the fixtures'
// own handle counter would hand out again, so a new Spec is made in a Memex of its own.
let promote: Tenant;
// org A, Milestones on: a milestone's ms-N and a Spec's spec-N are per Memex, so the
// cross-Memex cases name ones that exist in `other` and not in `cross`.
let cross: Tenant;
let other: Tenant;
let ownerCtx: RequestCtx;
let msSeq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string, name: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s591-msroutes-${label}-${run}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return { id: user.id, bearer: signSessionToken(user.id) };
}

async function memexIn(
  namespaceId: string,
  nsSlug: string,
  slug: string,
  enabled: boolean,
  visibility: "public" | "private" = "private",
): Promise<Tenant> {
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId, slug, name: slug, milestonesEnabled: enabled, visibility })
    .returning();
  return { ns: nsSlug, slug, memexId: memex.id };
}

beforeAll(async () => {
  owner = await person("owner", OWNER_NAME);
  member = await person("member", MEMBER_NAME);
  outsider = await person("outsider", "Signoff Routes Outsider");
  const orgA = await createOrgForUser({ slug: `s591msa-${run}`, name: "Signoff Co A", userId: owner.id });
  const orgB = await createOrgForUser({ slug: `s591msb-${run}`, name: "Signoff Co B", userId: outsider.id });
  createdNamespaces.push(orgA.namespace.id, orgB.namespace.id);
  await db.insert(orgMemberships).values({ userId: member.id, orgId: orgA.org.id, role: "member" });
  home = await memexIn(orgA.namespace.id, orgA.namespace.slug, "main", true);
  off = await memexIn(orgA.namespace.id, orgA.namespace.slug, "dark", true);
  pub = await memexIn(orgA.namespace.id, orgA.namespace.slug, "open", true, "public");
  promote = await memexIn(orgA.namespace.id, orgA.namespace.slug, "promote", true);
  cross = await memexIn(orgA.namespace.id, orgA.namespace.slug, "cross", true);
  other = await memexIn(orgA.namespace.id, orgA.namespace.slug, "other", true);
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

/** A request whose body is sent as written (not JSON-encoded), for a malformed body. */
function callRaw(who: Person, method: string, path: string, rawBody: string): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai", Authorization: `Bearer ${who.bearer}` });
  return Promise.resolve(app.request(`/api${path}`, { method, headers, body: rawBody }));
}

const at = (t: Tenant, path: string) => `/${t.ns}/${t.slug}${path}`;
const msPath = (t: Tenant, handle: string, rest: string) => at(t, `/milestones/${handle}/${rest}`);

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

interface Ms {
  id: string;
  handle: string;
  tagId: string;
  specs: FixtureSpec[];
}

type Stage = "in_progress" | "sign_off" | "done";

/**
 * A started milestone owned by `owner`, with `specCount` member Specs in Build and
 * `acCount` milestone ACs, moved on to `stage` through the real stage service. Done needs
 * every Spec Done and every AC accepted, so a Done milestone gets them first.
 */
async function milestoneIn(t: Tenant, stage: Stage, opts: { specCount?: number; acCount?: number } = {}): Promise<Ms> {
  msSeq += 1;
  const created = await createMilestone(ownerCtx, t.memexId, {
    title: `Signoff routes ${msSeq}`,
    ownerUserId: owner.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `signoff-routes-${run}-${msSeq}` },
  });
  const specs: FixtureSpec[] = [];
  for (let i = 0; i < (opts.specCount ?? 1); i += 1) specs.push(await seedSpec(t.memexId, { status: "build" }));
  await linkTag(t.memexId, created.tag.id, specs.map((s) => s.id));
  for (let i = 0; i < (opts.acCount ?? 1); i += 1) {
    await addMilestoneAc(ownerCtx, t.memexId, created.handle, `Customers can do thing ${i + 1}`);
  }
  await startMilestone(ownerCtx, t.memexId, created.handle);
  const ms = { id: created.id, handle: created.handle, tagId: created.tag.id, specs };
  if (stage === "in_progress") return ms;
  await changeMilestoneStage(ownerCtx, t.memexId, created.handle, "sign_off");
  if (stage === "sign_off") return ms;
  await markAllSpecsDone(ms);
  for (let seq = 1; seq <= (opts.acCount ?? 1); seq += 1) {
    await setMilestoneAcAcceptance(ownerCtx, t.memexId, created.handle, seq, { kind: "accept" });
  }
  await changeMilestoneStage(ownerCtx, t.memexId, created.handle, "done");
  return ms;
}

/** Fixture setup, not the status service under test: the member Specs reach Done. */
async function markAllSpecsDone(ms: Ms): Promise<void> {
  if (ms.specs.length === 0) return;
  await db
    .update(documents)
    .set({ status: "done", statusChangedAt: new Date() })
    .where(inArray(documents.id, ms.specs.map((s) => s.id)));
}

async function openIssueOn(t: Tenant, spec: FixtureSpec, title = "Export drops the last row") {
  const issue = await createIssue({ memexId: t.memexId, docId: spec.id, title, body: "Exporting 10 rows gives 9.", type: "bug" });
  return { id: issue.id, handle: `issue-${issue.seq}` };
}

async function eventsOf(milestoneId: string, kind: (typeof milestoneEvents.$inferSelect)["kind"]) {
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
    .where(and(eq(milestoneEvents.milestoneId, milestoneId), eq(milestoneEvents.kind, kind)))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

/** Every history row of a milestone, oldest first: nothing a refused write could add goes unseen. */
async function allEvents(milestoneId: string) {
  return db
    .select({ id: milestoneEvents.id, kind: milestoneEvents.kind })
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

const byMember = { actorUserId: expect.any(String), actorName: MEMBER_NAME, channel: "rest_ui" };

async function stageOf(id: string): Promise<string> {
  const [row] = await db.select({ stage: milestones.stage }).from(milestones).where(eq(milestones.documentId, id));
  return row.stage;
}

/** Every new route, against milestone `h`, with a body that would pass the shape check. */
function everyNewRoute(h: string): Array<[string, string, unknown?]> {
  return [
    ["POST", `/milestones/${h}/stage`, { to: "sign_off" }],
    ["GET", `/milestones/${h}/mark-done-check`],
    ["POST", `/milestones/${h}/acs/ac-1/acceptance`, {}],
    ["DELETE", `/milestones/${h}/acs/ac-1/acceptance`],
    ["PUT", `/milestones/${h}/acs/ac-1/covers`, { specs: [] }],
    ["POST", `/milestones/${h}/acs/ac-1/evidence`, { body: "A note" }],
    ["DELETE", `/milestones/${h}/acs/ac-1/evidence/00000000-0000-4000-8000-000000000000`],
    ["POST", `/milestones/${h}/leftovers/spec-1`, { wontDo: { reason: "Not needed" } }],
    ["POST", `/milestones/${h}/issues/spec-1/issue-1`, { wontFix: { reason: "Not worth it" } }],
    ["GET", `/milestones?stage=done`],
  ];
}

// ── stage moves ─────────────────────────────────────────────────────────────

describe("POST /:handle/stage", () => {
  it("a member who is not the owner moves the milestone to Sign off, recorded as that member (ac-13, ac-18)", async () => {
    tagAc(AC(13));
    tagAc(AC(18));
    tagAc(AC(31));
    const ms = await milestoneIn(home, "in_progress");

    const res = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "sign_off" });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ handle: ms.handle, from: "in_progress", to: "sign_off", reason: null });
    expect(await stageOf(ms.id)).toBe("sign_off");
    const rows = await eventsOf(ms.id, "stage_changed");
    expect(rows.at(-1)).toMatchObject({ ...byMember, actorUserId: member.id });
  });

  it("Back to In progress needs a reason: refused with its code, then moved with it (ac-21)", async () => {
    tagAc(AC(21));
    tagAc(AC(13));
    const ms = await milestoneIn(home, "sign_off");

    for (const body of [{ to: "in_progress" }, { to: "in_progress", reason: "   " }]) {
      const refused = await call(member, "POST", msPath(home, ms.handle, "stage"), body);
      expect(refused.status).toBe(400);
      expect(await json(refused)).toMatchObject({ code: REOPEN_NEEDS_REASON_CODE, error: expect.stringMatching(/needs a reason/) });
    }
    expect(await stageOf(ms.id)).toBe("sign_off");

    const moved = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "in_progress", reason: "  Two Specs reopened  " });
    expect(moved.status).toBe(200);
    expect(await json(moved)).toMatchObject({ from: "sign_off", to: "in_progress", reason: "Two Specs reopened" });
    expect((await eventsOf(ms.id, "stage_changed")).at(-1)).toMatchObject({ reason: "Two Specs reopened", actorUserId: member.id });
  });

  it("refuses a body the route does not take before the service runs: stray keys, a wrong type, an over-long reason", async () => {
    tagAc(AC(21));
    const ms = await milestoneIn(home, "sign_off");
    for (const body of [
      { to: "in_progress", reason: "x", extra: 1 },
      { to: 5 },
      { to: "in_progress", reason: "x".repeat(MILESTONE_MOVE_REASON_MAX + 1) },
      [],
    ]) {
      const res = await call(member, "POST", msPath(home, ms.handle, "stage"), body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    const plan = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "plan" });
    expect(plan.status).toBe(400);
    expect(String((await json(plan)).error)).toMatch(/Plan/);
    expect(await stageOf(ms.id)).toBe("sign_off");
  });

  it("Mark done is refused while a Spec or AC holds it, then a member marks it done, and reopening needs a reason (ac-5, ac-13, ac-21, ac-29)", async () => {
    tagAc(AC(5));
    tagAc(AC(13));
    tagAc(AC(21));
    tagAc(AC(29));
    const ms = await milestoneIn(home, "sign_off");

    const early = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "done" });
    expect(early.status).toBe(400);
    expect(await json(early)).toMatchObject({ code: MILESTONE_NOT_READY_CODE });

    await markAllSpecsDone(ms);
    const accepted = await call(member, "POST", msPath(home, ms.handle, "acs/ac-1/acceptance"), {});
    expect(accepted.status).toBe(200);

    const done = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "done" });
    expect(done.status).toBe(200);
    const doneBody = await json(done);
    expect(doneBody).toMatchObject({ from: "sign_off", to: "done", doneAt: expect.any(String) });
    expect(doneBody.doneRecord).toMatchObject({ delivered: [expect.objectContaining({ handle: ms.specs[0].handle })] });
    expect((await eventsOf(ms.id, "stage_changed")).at(-1)).toMatchObject({ actorUserId: member.id, channel: "rest_ui" });

    const again = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "done" });
    expect(again.status).toBe(409);
    expect(await json(again)).toMatchObject({ code: MILESTONE_DONE_CODE });

    const bare = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "sign_off" });
    expect(bare.status).toBe(400);
    expect(await json(bare)).toMatchObject({ code: REOPEN_NEEDS_REASON_CODE });

    const reopened = await call(member, "POST", msPath(home, ms.handle, "stage"), { to: "sign_off", reason: "A customer found a gap" });
    expect(reopened.status).toBe(200);
    expect(await json(reopened)).toMatchObject({ from: "done", to: "sign_off", doneAt: null, doneRecord: null });
  });
});

// ── the confirm step's read ─────────────────────────────────────────────────

describe("GET /:handle/mark-done-check", () => {
  it("names what holds Mark done, then the dec-6 warnings once ready: open issues and no ACs (ac-14)", async () => {
    tagAc(AC(14));
    tagAc(AC(13));
    const ms = await milestoneIn(home, "sign_off");
    const holding = await call(member, "GET", msPath(home, ms.handle, "mark-done-check"));
    expect(holding.status).toBe(200);
    expect(await json(holding)).toMatchObject({
      handle: ms.handle,
      stage: "sign_off",
      ready: false,
      specsNotDone: [expect.objectContaining({ handle: ms.specs[0].handle })],
      acsNotAccepted: [expect.objectContaining({ seq: 1 })],
    });

    const bare = await milestoneIn(home, "sign_off", { acCount: 0 });
    const issue = await openIssueOn(home, bare.specs[0]);
    await markAllSpecsDone(bare);
    const ready = await call(member, "GET", msPath(home, bare.handle, "mark-done-check"));
    expect(ready.status).toBe(200);
    expect(await json(ready)).toMatchObject({
      ready: true,
      specsNotDone: [],
      acsNotAccepted: [],
      warnings: { openIssues: [expect.objectContaining({ issue: issue.handle, onSpec: bare.specs[0].handle })], noAcs: true },
    });
  });

  it("warns only of issues the Sign off view lists: an open issue on a member not started (Specify) is left out (ac-14, ac-1)", async () => {
    tagAc(AC(14));
    tagAc(AC(1));
    const ms = await milestoneIn(home, "sign_off");
    const draft = await seedSpec(home.memexId, { status: "specify" });
    await linkTag(home.memexId, ms.tagId, [draft.id]);
    const onBuild = await openIssueOn(home, ms.specs[0]);
    const onDraft = await openIssueOn(home, draft, "Copy is unclear");

    const res = await call(member, "GET", msPath(home, ms.handle, "mark-done-check"));
    expect(res.status).toBe(200);
    const openIssues = ((await json(res)).warnings as { openIssues: Array<{ issue: string; onSpec: string }> }).openIssues;
    expect(openIssues).toContainEqual(expect.objectContaining({ issue: onBuild.handle, onSpec: ms.specs[0].handle }));
    expect(openIssues.some((i) => i.onSpec === draft.handle)).toBe(false);
    expect(onDraft.handle).toMatch(/^issue-/);
  });

  it("needs read access only: a visitor of a public Memex reads it, and is refused the move itself", async () => {
    tagAc(AC(13));
    // A recorded visit to a public Memex: read access, never write (spec-596's write gate, 403).
    await db.insert(userMemexAccess).values({ userId: outsider.id, memexId: pub.memexId, accessLevel: "read" }).onConflictDoNothing();
    const ms = await milestoneIn(pub, "sign_off");
    const read = await call(outsider, "GET", msPath(pub, ms.handle, "mark-done-check"));
    expect(read.status).toBe(200);
    expect((await json(read)).handle).toBe(ms.handle);
    const write = await call(outsider, "POST", msPath(pub, ms.handle, "stage"), { to: "done" });
    expect(write.status).toBe(403);
    expect(await stageOf(ms.id)).toBe("sign_off");
  });
});

// ── acceptance ──────────────────────────────────────────────────────────────

describe("POST / DELETE /:handle/acs/:ac/acceptance", () => {
  it("a member accepts with an exception and a note, is refused a second accept, withdraws, and is refused a second withdrawal (ac-4, ac-13, ac-18)", async () => {
    tagAc(AC(4));
    tagAc(AC(13));
    tagAc(AC(18));
    tagAc(AC(31));
    const ms = await milestoneIn(home, "sign_off");
    const path = msPath(home, ms.handle, "acs/ac-1/acceptance");

    const accepted = await call(member, "POST", path, { exception: "Only for invoices", note: "Checked on staging" });
    expect(accepted.status).toBe(200);
    expect(await json(accepted)).toMatchObject({
      milestoneHandle: ms.handle,
      handle: "ac-1",
      acceptance: { by: MEMBER_NAME, at: expect.any(String), exception: "Only for invoices", note: "Checked on staging" },
    });
    expect((await eventsOf(ms.id, "ac_accepted")).at(-1)).toMatchObject({ actorUserId: member.id, actorName: MEMBER_NAME, channel: "rest_ui" });

    const twice = await call(member, "POST", path, {});
    expect(twice.status).toBe(409);
    expect(await json(twice)).toMatchObject({ code: AC_ALREADY_ACCEPTED_CODE });

    const withdrawn = await call(member, "DELETE", path);
    expect(withdrawn.status).toBe(200);
    expect(await json(withdrawn)).toMatchObject({ handle: "ac-1", acceptance: null });
    expect(await eventsOf(ms.id, "ac_acceptance_withdrawn")).toHaveLength(1);

    const again = await call(member, "DELETE", path);
    expect(again.status).toBe(409);
    expect(await json(again)).toMatchObject({ code: AC_NOT_ACCEPTED_CODE });
  });

  it("refuses an over-long exception or a stray key before any write, and an unknown AC handle as not found", async () => {
    tagAc(AC(4));
    const ms = await milestoneIn(home, "sign_off");
    const path = msPath(home, ms.handle, "acs/ac-1/acceptance");
    for (const body of [
      { exception: "x".repeat(MILESTONE_AC_EXCEPTION_MAX + 1) },
      { note: "x".repeat(MILESTONE_AC_EXCEPTION_MAX + 1) },
      { kind: "withdraw" },
      { exception: 7 },
    ]) {
      const res = await call(member, "POST", path, body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    // A garbled body is refused, never read as {}: that would accept without the exception typed.
    const garbled = await callRaw(member, "POST", path, '{"exception":"Only inv');
    expect(garbled.status).toBe(400);
    expect(await eventsOf(ms.id, "ac_accepted")).toHaveLength(0);
    for (const ac of ["ac-0", "ac-x", "ac-99", "ac-99999999999"]) {
      const res = await call(member, "POST", msPath(home, ms.handle, `acs/${ac}/acceptance`), {});
      expect(res.status, ac).toBe(404);
    }
  });

  it("is refused while the milestone is Done (ac-23)", async () => {
    tagAc(AC(23));
    const ms = await milestoneIn(home, "done");
    const res = await call(member, "DELETE", msPath(home, ms.handle, "acs/ac-1/acceptance"));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: MILESTONE_DONE_CODE, error: expect.stringMatching(/Reopen the milestone/) });
  });
});

// ── covering Specs and evidence ─────────────────────────────────────────────

describe("PUT /:handle/acs/:ac/covers and evidence", () => {
  it("a member sets the covering Specs, with the resulting set and the diff; a non-member Spec is refused with its code (ac-30)", async () => {
    tagAc(AC(30));
    tagAc(AC(13));
    const ms = await milestoneIn(home, "in_progress", { specCount: 2 });
    const stranger = await seedSpec(home.memexId, { status: "build" });
    const path = msPath(home, ms.handle, "acs/ac-1/covers");

    const set = await call(member, "PUT", path, { specs: [ms.specs[0].handle, ms.specs[1].handle] });
    expect(set.status).toBe(200);
    const covers = (await json(set)).covers as { specs: Array<{ handle: string }>; added: string[]; removed: string[] };
    expect(covers.specs.map((s) => s.handle).sort()).toEqual([ms.specs[0].handle, ms.specs[1].handle].sort());
    expect(covers.added.sort()).toEqual([ms.specs[0].handle, ms.specs[1].handle].sort());

    const narrowed = await call(member, "PUT", path, { specs: [ms.specs[0].handle] });
    expect(narrowed.status).toBe(200);
    expect((await json(narrowed)).covers).toMatchObject({ added: [], removed: [ms.specs[1].handle] });

    const refused = await call(member, "PUT", path, { specs: [stranger.handle] });
    expect(refused.status).toBe(400);
    expect(await json(refused)).toMatchObject({ code: COVERS_NOT_MEMBER_CODE });

    const tooMany = await call(member, "PUT", path, {
      specs: Array.from({ length: MILESTONE_AC_COVERS_MAX + 1 }, (_, i) => `spec-${i + 1}`),
    });
    expect(tooMany.status).toBe(400);
    for (const body of [{}, { specs: "spec-1" }, { specs: [1] }, { specs: [], add: "x" }]) {
      const res = await call(member, "PUT", path, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("a member adds a note (201); only its author removes it, with the shared code for anyone else (ac-30, ac-34)", async () => {
    tagAc(AC(30));
    tagAc(AC(34));
    tagAc(AC(13));
    const ms = await milestoneIn(home, "sign_off");

    const added = await call(member, "POST", msPath(home, ms.handle, "acs/ac-1/evidence"), {
      body: "  Demo recording: https://example.com/demo  ",
    });
    expect(added.status).toBe(201);
    const note = (await json(added)).added as { id: string; body: string; by: string };
    expect(note).toMatchObject({ body: "Demo recording: https://example.com/demo", by: MEMBER_NAME });

    const notAuthor = await call(owner, "DELETE", msPath(home, ms.handle, `acs/ac-1/evidence/${note.id}`));
    expect(notAuthor.status).toBe(403);
    expect(await json(notAuthor)).toMatchObject({ code: EVIDENCE_NOT_AUTHOR_CODE });

    const removed = await call(member, "DELETE", msPath(home, ms.handle, `acs/ac-1/evidence/${note.id}`));
    expect(removed.status).toBe(200);
    expect(await json(removed)).toMatchObject({ removed: { id: note.id } });
    const [row] = await db.select().from(milestoneAcEvidence).where(eq(milestoneAcEvidence.id, note.id));
    expect(row.removedAt).not.toBeNull();
    expect(row.removedByUserId).toBe(member.id);

    for (const body of [{}, { body: "" }, { body: "x".repeat(MILESTONE_AC_EVIDENCE_MAX + 1) }, { body: "x", remove: note.id }]) {
      const res = await call(member, "POST", msPath(home, ms.handle, "acs/ac-1/evidence"), body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    const malformed = await call(member, "DELETE", msPath(home, ms.handle, "acs/ac-1/evidence/not-a-note"));
    expect(malformed.status).toBe(404);
  });
});

// ── leftovers ───────────────────────────────────────────────────────────────

describe("POST /:handle/leftovers/:spec", () => {
  it("won't do needs a reason; with one, a member archives the Spec out of the milestone (ac-27, ac-2, ac-13)", async () => {
    tagAc(AC(27));
    tagAc(AC(2));
    tagAc(AC(13));
    const ms = await milestoneIn(home, "sign_off", { specCount: 2 });
    const path = msPath(home, ms.handle, `leftovers/${ms.specs[0].handle}`);

    for (const body of [{ wontDo: {} }, { wontDo: { reason: "  " } }]) {
      const res = await call(member, "POST", path, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const tooLong = await call(member, "POST", path, { wontDo: { reason: "x".repeat(ARCHIVE_REASON_MAX_LENGTH + 1) } });
    expect(tooLong.status).toBe(400);
    for (const body of [{}, { wontDo: { reason: "a" }, moveTo: { milestone: "ms-1", reason: "b" } }, { skip: true }]) {
      const res = await call(member, "POST", path, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }

    const res = await call(member, "POST", path, { wontDo: { reason: "Superseded by the new importer" } });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ outcome: "wont_do", milestone: ms.handle, spec: { handle: ms.specs[0].handle }, movedTo: null });
    const [doc] = await db.select({ archivedAt: documents.archivedAt }).from(documents).where(eq(documents.id, ms.specs[0].id));
    expect(doc.archivedAt).not.toBeNull();
    expect((await eventsOf(ms.id, "spec_archived")).at(-1)).toMatchObject({ actorUserId: member.id, channel: "rest_ui" });
  });

  it("a move needs a reason and an open destination: a Done one is refused with its code; a live one moves the Spec (ac-27)", async () => {
    tagAc(AC(27));
    tagAc(AC(2));
    const ms = await milestoneIn(home, "sign_off", { specCount: 2 });
    const doneMs = await milestoneIn(home, "done");
    const next = await milestoneIn(home, "in_progress");
    const path = msPath(home, ms.handle, `leftovers/${ms.specs[1].handle}`);

    const toDone = await call(member, "POST", path, { moveTo: { milestone: doneMs.handle, reason: "Belongs there" } });
    expect(toDone.status).toBe(409);
    expect(await json(toDone)).toMatchObject({ code: MILESTONE_DONE_CODE });
    const noReason = await call(member, "POST", path, { moveTo: { milestone: next.handle } });
    expect(noReason.status).toBe(400);

    const moved = await call(member, "POST", path, { moveTo: { milestone: next.handle, reason: "Next quarter's work" } });
    expect(moved.status).toBe(200);
    expect(await json(moved)).toMatchObject({ outcome: "move", movedTo: next.handle, spec: { handle: ms.specs[1].handle } });
  });
});

// ── issues ──────────────────────────────────────────────────────────────────

describe("POST /:handle/issues/:spec/:issue", () => {
  it("won't fix needs a reason; with one, a member closes the issue with it (ac-27, ac-20, ac-13)", async () => {
    tagAc(AC(27));
    tagAc(AC(20));
    tagAc(AC(13));
    const ms = await milestoneIn(home, "sign_off");
    const issue = await openIssueOn(home, ms.specs[0]);
    const path = msPath(home, ms.handle, `issues/${ms.specs[0].handle}/${issue.handle}`);

    for (const body of [
      { wontFix: {} },
      { wontFix: { reason: null } },
      { wontFix: { reason: "x".repeat(ISSUE_RESOLUTION_REASON_MAX + 1) } },
      { wontFix: { reason: "a", extra: 1 } },
      {},
      { wontFix: { reason: "a" }, task: {} },
    ]) {
      const res = await call(member, "POST", path, body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    // An issue number past the integer column is no issue: the plain 404, not a 500.
    const huge = await call(member, "POST", msPath(home, ms.handle, `issues/${ms.specs[0].handle}/issue-99999999999`), {
      wontFix: { reason: "x" },
    });
    expect(huge.status).toBe(404);

    const res = await call(member, "POST", path, { wontFix: { reason: "Only affects a retired format" } });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ outcome: "wont_fix", issue: issue.handle, onSpec: { handle: ms.specs[0].handle }, notes: expect.any(Array) });
    const [row] = await db.select().from(issues).where(eq(issues.id, issue.id));
    expect(row).toMatchObject({ status: "wont_fix", resolutionReason: "Only affects a retired format" });
    expect((await eventsOf(ms.id, "issue_settled")).at(-1)).toMatchObject({ actorUserId: member.id, channel: "rest_ui" });
  });

  it("converts an issue on a Spec in Build to a task; on a Done Spec it is refused without a reopen reason, with the platform's code (ac-8, ac-9)", async () => {
    tagAc(AC(8));
    tagAc(AC(9));
    tagAc(AC(20));
    const ms = await milestoneIn(home, "sign_off", { specCount: 2 });
    const buildIssue = await openIssueOn(home, ms.specs[0]);
    const task = await call(member, "POST", msPath(home, ms.handle, `issues/${ms.specs[0].handle}/${buildIssue.handle}`), { task: {} });
    expect(task.status).toBe(200);
    expect(await json(task)).toMatchObject({ outcome: "task", task: expect.stringMatching(/^t-\d+$/), reopened: false });

    await db.update(documents).set({ status: "done", statusChangedAt: new Date() }).where(eq(documents.id, ms.specs[1].id));
    const doneIssue = await openIssueOn(home, ms.specs[1], "Totals off by one");
    const refused = await call(member, "POST", msPath(home, ms.handle, `issues/${ms.specs[1].handle}/${doneIssue.handle}`), { task: {} });
    expect(refused.status).toBe(400);
    expect(await json(refused)).toMatchObject({ code: SPEC_REOPEN_NEEDS_REASON_CODE });
    const [row] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, doneIssue.id));
    expect(row.status).toBe("open");
    const noReason = await call(member, "POST", msPath(home, ms.handle, `issues/${ms.specs[1].handle}/${doneIssue.handle}`), {
      task: { reopen: { reason: null } },
    });
    expect(await json(noReason)).toMatchObject({ code: SPEC_REOPEN_NEEDS_REASON_CODE });

    // "Reopen and create task": the explicit choice, with its reason (dec-1).
    const reopened = await call(member, "POST", msPath(home, ms.handle, `issues/${ms.specs[1].handle}/${doneIssue.handle}`), {
      task: { reopen: { reason: "The totals regressed" } },
    });
    expect(reopened.status).toBe(200);
    expect(await json(reopened)).toMatchObject({ outcome: "task", reopened: true, task: expect.stringMatching(/^t-\d+$/) });
    const [spec] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, ms.specs[1].id));
    expect(spec.status).toBe("build");
  });

  it("converts an issue to a new Spec (in Specify, spec-664) in an open milestone; a Done destination is refused with its code (ac-28)", async () => {
    tagAc(AC(28));
    tagAc(AC(20));
    tagAc(AC(13));
    const ms = await milestoneIn(promote, "sign_off");
    const doneMs = await milestoneIn(promote, "done");
    const issue = await openIssueOn(promote, ms.specs[0]);
    const path = msPath(promote, ms.handle, `issues/${ms.specs[0].handle}/${issue.handle}`);

    const toDone = await call(member, "POST", path, { spec: { title: "Fix the export", milestone: doneMs.handle } });
    expect(toDone.status).toBe(409);
    expect(await json(toDone)).toMatchObject({ code: MILESTONE_DONE_CODE });
    const untitled = await call(member, "POST", path, { spec: { milestone: ms.handle } });
    expect(untitled.status).toBe(400);

    const res = await call(member, "POST", path, { spec: { title: "Fix the export", milestone: ms.handle } });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ outcome: "spec", issue: issue.handle, spec: expect.stringMatching(/^spec-\d+$/) });
    expect(body.warnings).toBeUndefined();
    const [created] = await db
      .select({ status: documents.status })
      .from(documents)
      .where(and(eq(documents.memexId, promote.memexId), eq(documents.handle, body.spec as string)));
    expect(created.status).toBe("specify");
    const [row] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, issue.id));
    expect(row.status).not.toBe("open");
  });
});

// ── the stage-filtered list ─────────────────────────────────────────────────

describe("GET /milestones?stage=", () => {
  it("lists only that stage with the Done count; Priorities leaves Done out (ac-25)", async () => {
    tagAc(AC(25));
    const done = await milestoneIn(home, "done");
    const newer = await milestoneIn(home, "done");
    const live = await milestoneIn(home, "sign_off");

    const doneRes = await call(member, "GET", at(home, "/milestones?stage=done"));
    expect(doneRes.status).toBe(200);
    const doneBody = await json(doneRes);
    const doneItems = doneBody.milestones as Array<{ handle: string; stage: string; doneAt: string | null; done: unknown }>;
    expect(doneBody.stage).toBe("done");
    expect(doneItems.every((m) => m.stage === "done")).toBe(true);
    expect(doneItems.map((m) => m.handle)).toContain(done.handle);
    expect(doneItems.find((m) => m.handle === done.handle)).toMatchObject({ doneAt: expect.any(String), done: expect.any(Object) });
    expect(doneBody.doneCount).toBe(doneItems.length);
    // Newest first by done_at: the milestone marked done later comes before the earlier one.
    const order = doneItems.map((m) => m.handle);
    expect(order.indexOf(newer.handle)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(newer.handle)).toBeLessThan(order.indexOf(done.handle));

    const signOff = await json(await call(member, "GET", at(home, "/milestones?stage=sign_off")));
    expect((signOff.milestones as Array<{ handle: string; stage: string }>).every((m) => m.stage === "sign_off")).toBe(true);
    expect((signOff.milestones as Array<{ handle: string }>).map((m) => m.handle)).toContain(live.handle);

    const priorities = await json(await call(member, "GET", at(home, "/milestones")));
    const handles = (priorities.milestones as Array<{ handle: string }>).map((m) => m.handle);
    expect(priorities.stage).toBeNull();
    expect(handles).toContain(live.handle);
    expect(handles).not.toContain(done.handle);
    expect(priorities.doneCount).toBe(doneBody.doneCount);

    const bad = await call(member, "GET", at(home, "/milestones?stage=finished"));
    expect(bad.status).toBe(400);
  });
});

// ── who may act, and the switch ─────────────────────────────────────────────

describe("access and the switch", () => {
  it("an outsider gets the plain 404 on every new route, and nothing is written (ac-13, std-7)", async () => {
    tagAc(AC(13));
    const ms = await milestoneIn(home, "in_progress");
    for (const [method, path, body] of everyNewRoute(ms.handle)) {
      const res = await call(outsider, method, at(home, path), body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res), `${method} ${path}`).toEqual(NOT_FOUND);
    }
    expect(await stageOf(ms.id)).toBe("in_progress");
  });

  it("a public-Memex visitor, who can read, gets the read-only 403 on every write route, and nothing is written (ac-13)", async () => {
    tagAc(AC(13));
    await db.insert(userMemexAccess).values({ userId: outsider.id, memexId: pub.memexId, accessLevel: "read" }).onConflictDoNothing();
    const ms = await milestoneIn(pub, "in_progress");
    const before = await allEvents(ms.id);
    for (const [method, path, body] of everyNewRoute(ms.handle).filter(([m]) => m !== "GET")) {
      const res = await call(outsider, method, at(pub, path), body);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect(await stageOf(ms.id)).toBe("in_progress");
    expect(await allEvents(ms.id)).toEqual(before);
    const notes = await db.select({ id: milestoneAcEvidence.id }).from(milestoneAcEvidence).where(eq(milestoneAcEvidence.memexId, pub.memexId));
    expect(notes).toHaveLength(0);
  });

  it("another Memex's milestone or Spec is a not-found: a move to its ms-N, a covering link to its spec-N (std-7)", async () => {
    tagAc(AC(13));
    tagAc(AC(27));
    const source = await milestoneIn(cross, "sign_off");
    // `other` gets two milestones and its own Specs, so its ms-2 and its Spec handles do
    // not exist in `cross` (which holds only ms-1).
    await milestoneIn(other, "in_progress");
    const theirs = await milestoneIn(other, "in_progress");
    expect(theirs.handle).not.toBe(source.handle);

    const move = await call(member, "POST", msPath(cross, source.handle, `leftovers/${source.specs[0].handle}`), {
      moveTo: { milestone: theirs.handle, reason: "Belongs elsewhere" },
    });
    expect(move.status).toBe(404);

    const covers = await call(member, "PUT", msPath(cross, source.handle, "acs/ac-1/covers"), { specs: [theirs.specs[0].handle] });
    expect(covers.status).toBe(404);
    const [doc] = await db.select({ archivedAt: documents.archivedAt }).from(documents).where(eq(documents.id, source.specs[0].id));
    expect(doc.archivedAt).toBeNull();
  });

  // Untagged: the switch is spec-590's (ac-38); no spec-591 AC states it.
  it("with Milestones off, every new route is the switch's 404, before the body is read (s-3 § Switched off)", async () => {
    const hidden = await milestoneIn(off, "in_progress");
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    try {
      for (const [method, path, body] of [...everyNewRoute(hidden.handle), ["POST", `/milestones/${hidden.handle}/stage`, { nonsense: true }] as [string, string, unknown]]) {
        const res = await call(member, method, at(off, path), body);
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(await json(res), `${method} ${path}`).toEqual({ error: MILESTONES_DISABLED_MESSAGE, code: MILESTONES_DISABLED_CODE });
      }
      expect(await stageOf(hidden.id)).toBe("in_progress");
    } finally {
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, off.memexId));
    }
  });
});
