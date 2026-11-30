// spec-590 t-13 — the milestone REST routes, driven through the full Hono app against a
// real Postgres: memexResolver → session → the route's gates → the milestone service.
//
// What this file proves (the service's own rules are covered under services/milestones):
//   - who may read and write: a member reads and writes; a non-member gets the same 404
//     an unknown Memex gets; a ref into a Memex the caller cannot read is the same 404 as
//     one that does not exist (ac-37, REST part); a public-Memex visitor, who CAN read,
//     gets spec-596's read-only 403 on every write;
//   - the switch: with Milestones off, every route is a 404 whose body is the one fixed,
//     actionable sentence, and nothing else (ac-38, REST part);
//   - the service's refusals reach the client as 400s with their own words: references
//     (ac-17) and Start's preconditions and the target rules (ac-18);
//   - attribution: writes record the session user on channel rest_ui (std-32);
//   - "Move here" needs a reason; a plain REST tag attach moves a Spec without one, and
//     both record attributed spec_left / spec_joined (ac-3, ac-47, dec-15);
//   - the page's Spec search: this Memex's live Specs only (ac-16);
//   - the generic archive / restore routes refuse a milestone (c-29);
//   - the page's need sections: an ordinary doc section of a suggested (or own) type,
//     attributed, writers only, refused while switched off (ac-15, t-16).
//
// Fixtures follow std-37: unique users, orgs and Memexes per run; fresh milestones and
// Specs per case. EMBEDDING_DISABLED keeps search on its FTS arm (no network).
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { docSections, documents, memexes, milestoneEvents, milestones, namespaces, orgMemberships, userMemexAccess, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { archiveDoc, createDocDraft, restoreDoc } from "../services/documents.js";
import { MILESTONES_DISABLED_MESSAGE } from "../services/milestones/index.js";
import { READ_ONLY_PUBLIC_MESSAGE } from "../mcp/auth.js";
import { ValidationError } from "../types/errors.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
// The strict session's refusal of a write that carries no session at all.
const ANON_WRITE_STATUS = 401;
const ANON_WRITE_BODY = { error: "Missing Authorization header" };
// spec-596 dec-1/dec-2: a caller who CAN read the Memex (a public-Memex visitor) is
// refused a write by the strict session's write gate, before any handler, with 403 and
// the MCP read-only sentence. std-7's 404 stays for a caller who cannot read (ac-37).
const READ_ONLY_WRITE_STATUS = 403;
const READ_ONLY_WRITE_BODY = { error: READ_ONLY_PUBLIC_MESSAGE };
const OWNER_NAME = "Milestone Routes Owner";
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
let member: Person;
let outsider: Person;
let home: Tenant; // org A, Milestones on — owner and member belong
let off: Tenant; // org A, Milestones off
let elsewhere: Tenant; // org B, Milestones on — only the outsider belongs
let pub: Tenant; // org A, Milestones on, PUBLIC — anyone signed in reads, only org A writes
let tagSeq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string, name: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s590-msroutes-${label}-${run}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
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
  member = await person("member", "Milestone Routes Member");
  outsider = await person("outsider", "Milestone Routes Outsider");
  const orgA = await createOrgForUser({ slug: `s590msa-${run}`, name: "Routes Co A", userId: owner.id });
  const orgB = await createOrgForUser({ slug: `s590msb-${run}`, name: "Routes Co B", userId: outsider.id });
  createdNamespaces.push(orgA.namespace.id, orgB.namespace.id);
  await db.insert(orgMemberships).values({ userId: member.id, orgId: orgA.org.id, role: "member" });
  home = await memexIn(orgA.namespace.id, orgA.namespace.slug, "main", true);
  off = await memexIn(orgA.namespace.id, orgA.namespace.slug, "dark", false);
  elsewhere = await memexIn(orgB.namespace.id, orgB.namespace.slug, "main", true);
  pub = await memexIn(orgA.namespace.id, orgA.namespace.slug, "open", true, "public");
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

async function createMs(t: Tenant, who: Person, extra: Record<string, unknown> = {}): Promise<{ handle: string; id: string }> {
  const res = await call(who, "POST", at(t, "/milestones"), {
    title: `Routes milestone ${++tagSeq}`,
    ownerUserId: who.id,
    tag: { kind: "new", value: `routes-${run}-${tagSeq}` },
    ...extra,
  });
  expect(res.status).toBe(201);
  const body = await json(res);
  return { handle: body.handle as string, id: body.id as string };
}

async function makeSpec(t: Tenant, title: string, body = "Milestone routes fixture."): Promise<{ id: string; handle: string }> {
  const doc = await createDocDraft(t.memexId, title, body, "spec");
  return { id: doc.id, handle: doc.handle };
}

async function events(milestoneId: string) {
  return db
    .select({
      kind: milestoneEvents.kind,
      specHandle: milestoneEvents.specHandle,
      reason: milestoneEvents.reason,
      actorUserId: milestoneEvents.actorUserId,
      actorName: milestoneEvents.actorName,
      channel: milestoneEvents.channel,
    })
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

// ── access (std-4, std-7) ───────────────────────────────────────────────────

describe("who may read and write milestones", () => {
  it("a member reads and writes; a non-member gets the same 404 as an unknown Memex", async () => {
    tagAc(AC(37));
    const ms = await createMs(home, member);

    const list = await call(member, "GET", at(home, "/milestones"));
    expect(list.status).toBe(200);
    const listed = (await json(list)).milestones as Array<{ handle: string }>;
    expect(listed.map((m) => m.handle)).toContain(ms.handle);

    const unknown = await call(outsider, "GET", `/${home.ns}/no-such-memex-${run}/milestones`);
    for (const [method, path, body] of [
      ["GET", "/milestones", undefined],
      ["GET", `/milestones/${ms.handle}`, undefined],
      ["POST", "/milestones", { title: "x" }],
      ["POST", `/milestones/${ms.handle}/start`, undefined],
    ] as const) {
      const res = await call(outsider, method, at(home, path), body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res)).toEqual({ error: "Not found" });
    }
    expect(unknown.status).toBe(404);
    expect(await json(unknown)).toEqual({ error: "Not found" });
  });

  it("an ms-N ref into a Memex the caller cannot read is the same 404 as one that does not exist (ac-37)", async () => {
    tagAc(AC(37));
    const theirs = await createMs(elsewhere, outsider);
    const present = await call(owner, "GET", at(elsewhere, `/milestones/${theirs.handle}`));
    const absent = await call(owner, "GET", at(elsewhere, "/milestones/ms-99999"));
    expect(present.status).toBe(404);
    expect(absent.status).toBe(404);
    expect(await json(present)).toEqual(await json(absent));
  });

  it("another Memex's milestone, named in this Memex's path, is this Memex's plain not-found", async () => {
    tagAc(AC(37));
    // Handles are per Memex: make the other Memex's handle one this Memex has not reached.
    let theirs = await createMs(elsewhere, outsider);
    const mine = (await json(await call(owner, "GET", at(home, "/milestones")))).milestones as Array<{ handle: string }>;
    while (mine.some((m) => m.handle === theirs.handle)) theirs = await createMs(elsewhere, outsider);
    const res = await call(owner, "GET", at(home, `/milestones/${theirs.handle}`));
    const absent = await call(owner, "GET", at(home, "/milestones/ms-99998"));
    expect(res.status).toBe(404);
    expect((await json(res)).error).toBe(`Milestone ${theirs.handle} not found`);
    expect((await json(absent)).error).toBe("Milestone ms-99998 not found");
  });

  it("anonymous callers cannot write", async () => {
    const res = await call(null, "POST", at(home, "/milestones"), { title: "x" });
    expect(res.status).toBe(ANON_WRITE_STATUS);
    expect(await json(res)).toEqual(ANON_WRITE_BODY);
  });

  it("a signed-in visitor of a public Memex reads milestones, but every write is the read-only 403 and writes nothing", async () => {
    // Not tagged ac-37: this caller CAN read the Memex, so its existence is not hidden
    // from them (spec-596 dec-1). ac-37 is the cannot-read case, pinned above.
    // A recorded visit (spec-111): the strict session admits the visitor with READ
    // access, and its write gate (spec-596 t-1) refuses every write before the route's
    // own std-4 check (canWriteMemex, kept as belt-and-braces) is reached.
    await db.insert(userMemexAccess).values({ userId: outsider.id, memexId: pub.memexId, accessLevel: "read" }).onConflictDoNothing();
    const ms = await createMs(pub, owner);
    const read = await call(outsider, "GET", at(pub, "/milestones"));
    expect(read.status).toBe(200);
    expect(((await json(read)).milestones as Array<{ handle: string }>).map((m) => m.handle)).toContain(ms.handle);

    const countMilestones = async () =>
      (await db.select({ id: milestones.documentId }).from(milestones).where(eq(milestones.memexId, pub.memexId))).length;
    const before = await countMilestones();
    const writes: Array<[string, string, unknown?]> = [
      ["POST", "/milestones", { title: "A visitor milestone", ownerUserId: outsider.id, tag: { kind: "new", value: `visitor-${run}` } }],
      ["PATCH", `/milestones/${ms.handle}`, { title: "Renamed by a visitor" }],
      ["POST", `/milestones/${ms.handle}/start`],
    ];
    for (const [method, path, body] of writes) {
      const res = await call(outsider, method, at(pub, path), body);
      expect(res.status, `${method} ${path}`).toBe(READ_ONLY_WRITE_STATUS);
      expect(await json(res), `${method} ${path}`).toEqual(READ_ONLY_WRITE_BODY);
    }
    expect(await countMilestones()).toBe(before);
    const [row] = await db
      .select({ title: documents.title, startedAt: milestones.startedAt })
      .from(milestones)
      .innerJoin(documents, eq(documents.id, milestones.documentId))
      .where(eq(milestones.documentId, ms.id));
    expect(row.title).not.toBe("Renamed by a visitor");
    expect(row.startedAt).toBeNull();
    expect((await events(ms.id)).every((e) => e.actorUserId === owner.id)).toBe(true);
  });
});

// ── the switch (ac-38) ─────────────────────────────────────────────────────

describe("with Milestones off", () => {
  it("every route is a 404 whose body is the one actionable sentence, revealing nothing else", async () => {
    tagAc(AC(38));
    // A milestone made while on, then hidden by switching off: its data must not show.
    await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, off.memexId));
    const hidden = await createMs(off, owner);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));

    const routes: Array<[string, string, unknown?]> = [
      ["GET", "/milestones"],
      ["GET", `/milestones/${hidden.handle}`],
      ["GET", `/milestones/${hidden.handle}/history`],
      ["GET", `/milestones/${hidden.handle}/specs/search?q=anything`],
      ["POST", "/milestones", { title: "Nope", ownerUserId: owner.id, tag: { kind: "new", value: "nope" } }],
      ["PATCH", `/milestones/${hidden.handle}`, { title: "Renamed" }],
      ["POST", `/milestones/${hidden.handle}/acs`, { statement: "A thing" }],
      ["PATCH", `/milestones/${hidden.handle}/acs/ac-1`, { statement: "A thing" }],
      ["POST", `/milestones/${hidden.handle}/start`],
      ["POST", `/milestones/${hidden.handle}/order`, { specs: [] }],
      ["POST", `/milestones/${hidden.handle}/rank`, { top: true }],
      ["POST", `/milestones/${hidden.handle}/archive`, {}],
      ["POST", `/milestones/${hidden.handle}/specs`, { spec: "spec-1" }],
      // t-16: a need section from the page's chips.
      ["POST", `/milestones/${hidden.handle}/sections`, { sectionType: "problem", title: "Problem space", content: "x" }],
      // t-25: add a reason later. The switch answers before the event id is looked at.
      ["POST", `/milestones/${hidden.handle}/history/00000000-0000-4000-8000-000000000000/reason`, { reason: "Why" }],
    ];
    for (const [method, path, body] of routes) {
      const res = await call(owner, method, at(off, path), body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res), `${method} ${path}`).toEqual({ error: MILESTONES_DISABLED_MESSAGE, code: "milestones_disabled" });
    }
    expect(MILESTONES_DISABLED_MESSAGE).toBe(
      "Milestones is not enabled for this Memex. An org admin can turn it on in Memex settings.",
    );
    // Nothing was written while off.
    const [row] = await db.select({ archivedAt: documents.archivedAt, title: documents.title }).from(documents).where(eq(documents.id, hidden.id));
    expect(row.archivedAt).toBeNull();
    expect(row.title).not.toBe("Renamed");
  });

  it("a non-member of a switched-off private Memex gets the plain not-found, never the switch's sentence", async () => {
    tagAc(AC(37));
    // Access is decided before the switch: the sentence would tell an outsider the Memex exists.
    for (const [method, path, body] of [
      ["GET", "/milestones", undefined],
      ["GET", "/milestones/ms-1", undefined],
      ["POST", "/milestones", { title: "x" }],
      ["POST", "/milestones/ms-1/start", undefined],
    ] as const) {
      const res = await call(outsider, method, at(off, path), body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res), `${method} ${path}`).toEqual({ error: "Not found" });
    }
  });
});

// ── validation passes through with the service's words (ac-17, ac-18) ──────

describe("references are validated on the server (ac-17)", () => {
  it("refuses a non-http(s) link, an over-long label and too many references; a read returns plain fields", async () => {
    tagAc(AC(17));
    const ms = await createMs(home, owner);
    const patch = (references: unknown) => call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { references });
    const ref = (over: Record<string, unknown> = {}) => ({ kind: "link", label: "Design notes", url: "https://example.com/a", ...over });

    for (const url of ["javascript:alert(1)", "data:text/html,<b>x</b>"]) {
      const res = await patch([ref({ url })]);
      expect(res.status).toBe(400);
      expect((await json(res)).error).toBe("Reference 1: only http and https links are accepted");
    }
    const longLabel = await patch([ref({ label: "x".repeat(201) })]);
    expect(longLabel.status).toBe(400);
    expect((await json(longLabel)).error).toMatch(/at most 200 characters/);
    const tooMany = await patch(Array.from({ length: 51 }, () => ref()));
    expect(tooMany.status).toBe(400);
    expect((await json(tooMany)).error).toBe("A milestone has at most 50 references (got 51)");

    const label = "**not markdown** [x](javascript:y)";
    const ok = await patch([ref({ label, note: "<b>plain</b>" })]);
    expect(ok.status).toBe(200);
    const read = await json(await call(owner, "GET", at(home, `/milestones/${ms.handle}`)));
    expect(read.references).toEqual([{ kind: "link", label, url: "https://example.com/a", note: "<b>plain</b>" }]);
  });

  // t-33: the add row no longer checks anything itself, so these refusals reach the
  // person exactly as worded here (the row strips only the "Reference N: " prefix).
  it("refuses the link, label and note shapes the add row sends straight through, in its own words", async () => {
    tagAc(AC(17));
    const ms = await createMs(home, owner);
    const patch = (references: unknown) => call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { references });
    const ref = (over: Record<string, unknown> = {}) => ({ kind: "link", label: "Design notes", url: "https://example.com/a", ...over });
    const cases: ReadonlyArray<[string, Record<string, unknown>, string]> = [
      ["a link with a space", { url: "https://example.com/a b" }, "Reference 1: a link cannot contain spaces or control characters"],
      ["a link with a control character", { url: "https://example.com/a\u0007b" }, "Reference 1: a link cannot contain spaces or control characters"],
      ["text that is not a link", { url: "not-a-link" }, "Reference 1: that is not a link"],
      ["a note over 1,000 characters", { note: "y".repeat(1001) }, "Reference 1: the note must be at most 1,000 characters"],
      ["an empty label", { label: "" }, "Reference 1: the label cannot be empty"],
      ["a whitespace-only label", { label: "   " }, "Reference 1: the label cannot be empty"],
      ["a two-line label", { label: "Design\nnotes" }, "Reference 1: the label must be plain text"],
    ];
    for (const [what, over, message] of cases) {
      const res = await patch([ref(over)]);
      expect(res.status, what).toBe(400);
      expect((await json(res)).error, what).toBe(message);
    }
    const read = await json(await call(owner, "GET", at(home, `/milestones/${ms.handle}`)));
    expect(read.references).toEqual([]);
  });

  it("refuses a field the route does not take, naming it", async () => {
    const ms = await createMs(home, owner);
    const res = await call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { stage: "in_progress" });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toMatch(/does not take 'stage'/);
  });
});

describe("Start and the target over REST (ac-18)", () => {
  it("names each missing condition, accepts a target with no Specs, and once started refuses clearing it", async () => {
    tagAc(AC(18));
    const ms = await createMs(home, owner);

    const bare = await call(owner, "POST", at(home, `/milestones/${ms.handle}/start`));
    expect(bare.status).toBe(400);
    const bareError = (await json(bare)).error as string;
    expect(bareError).toContain("Add at least one Spec");
    expect(bareError).toContain("Set a target date");
    expect(bareError.indexOf("Add at least one Spec")).toBeLessThan(bareError.indexOf("Set a target date"));

    const target = await call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { targetDate: "2031-03-14" });
    expect(target.status).toBe(200);
    const noSpec = await call(owner, "POST", at(home, `/milestones/${ms.handle}/start`));
    expect(noSpec.status).toBe(400);
    expect((await json(noSpec)).error).not.toContain("Set a target date");

    const spec = await makeSpec(home, "Start fixture");
    expect((await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: spec.handle })).status).toBe(200);
    const started = await call(owner, "POST", at(home, `/milestones/${ms.handle}/start`));
    expect(started.status).toBe(200);
    expect((await json(started)).handle).toBe(ms.handle);

    const clear = await call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { targetDate: null });
    expect(clear.status).toBe(400);
    const moved = await call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { targetDate: "2031-04-01" });
    expect(moved.status).toBe(200);

    const again = await call(owner, "POST", at(home, `/milestones/${ms.handle}/start`));
    expect(again.status).toBe(400);
  });
});

// ── attribution (std-32) ───────────────────────────────────────────────────

describe("writes are attributed to the session user on rest_ui", () => {
  it("create, a join and a rank record the actor and channel", async () => {
    tagAc(AC(8));
    const ms = await createMs(home, owner);
    const other = await createMs(home, owner);
    const spec = await makeSpec(home, "Attribution fixture");
    await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: spec.handle });
    const ranked = await call(owner, "POST", at(home, `/milestones/${other.handle}/rank`), { top: true });
    expect(ranked.status).toBe(200);

    const attributed = { actorUserId: owner.id, actorName: OWNER_NAME, channel: "rest_ui" };
    const mine = await events(ms.id);
    expect(mine.map((e) => e.kind)).toEqual(["created", "spec_joined"]);
    for (const e of mine) expect(e).toMatchObject(attributed);
    const theirs = await events(other.id);
    expect(theirs.map((e) => e.kind)).toEqual(["created", "rank_changed"]);
    for (const e of theirs) expect(e).toMatchObject(attributed);
  });
});

// ── membership: Add and "Move here" (ac-3) ─────────────────────────────────

describe("adding a Spec, and Move here", () => {
  it("adds a Spec not in any milestone; re-adding is a no-op", async () => {
    tagAc(AC(3));
    const ms = await createMs(home, owner);
    const spec = await makeSpec(home, "Add fixture");
    const added = await json(await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: spec.handle }));
    expect(added).toMatchObject({ milestone: ms.handle, joined: true, movedFrom: null, spec: { handle: spec.handle } });
    const again = await json(await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: spec.handle }));
    expect(again).toMatchObject({ joined: false, movedFrom: null });
    const detail = await json(await call(owner, "GET", at(home, `/milestones/${ms.handle}`)));
    expect((detail.specs as Array<{ handle: string }>).map((s) => s.handle)).toEqual([spec.handle]);
  });

  it("refuses moving a Spec from another milestone without a reason, then moves it with one", async () => {
    tagAc(AC(3));
    tagAc(AC(47));
    const from = await createMs(home, owner);
    const to = await createMs(home, owner);
    const spec = await makeSpec(home, "Move fixture");
    await call(owner, "POST", at(home, `/milestones/${from.handle}/specs`), { spec: spec.handle });

    for (const reason of [undefined, "", "   "]) {
      const res = await call(owner, "POST", at(home, `/milestones/${to.handle}/specs`), { spec: spec.handle, reason });
      expect(res.status).toBe(400);
      const body = await json(res);
      expect(body.code).toBe("move_needs_reason");
      expect(body.error).toBe(
        `${spec.handle} is in ${from.handle}. Moving it to ${to.handle} needs a reason: send it as 'reason' to say why it belongs here instead.`,
      );
    }
    expect((await json(await call(owner, "GET", at(home, `/milestones/${from.handle}`)))).specs).toHaveLength(1);

    const moved = await call(owner, "POST", at(home, `/milestones/${to.handle}/specs`), {
      spec: spec.handle,
      reason: "  Belongs with the billing work  ",
    });
    expect(moved.status).toBe(200);
    expect(await json(moved)).toMatchObject({ joined: true, movedFrom: from.handle });
    expect((await json(await call(owner, "GET", at(home, `/milestones/${from.handle}`)))).specs).toEqual([]);
    const left = (await events(from.id)).find((e) => e.kind === "spec_left");
    const joined = (await events(to.id)).find((e) => e.kind === "spec_joined");
    const attributed = { actorUserId: owner.id, actorName: OWNER_NAME, channel: "rest_ui" };
    expect(left).toMatchObject({ specHandle: spec.handle, reason: "Belongs with the billing work", ...attributed });
    expect(joined).toMatchObject({ specHandle: spec.handle, reason: "Belongs with the billing work", ...attributed });
  });

  it("REST attach of another milestone's tag moves the Spec with no reason, recorded and attributed (ac-47, dec-15)", async () => {
    tagAc(AC(47));
    const from = await createMs(home, owner);
    const to = await createMs(home, owner);
    const spec = await makeSpec(home, "Attach move fixture");
    await call(owner, "POST", at(home, `/milestones/${from.handle}/specs`), { spec: spec.handle });
    const toTag = (await json(await call(owner, "GET", at(home, `/milestones/${to.handle}`)))).tag as {
      scope: string;
      value: string;
    };

    // The TagPicker's route: a plain tag write, no reason field, and no refusal.
    const res = await call(member, "POST", at(home, `/docs/${spec.id}/tags`), { tags: [`${toTag.scope}::${toTag.value}`] });
    expect(res.status).toBe(200);

    expect((await json(await call(owner, "GET", at(home, `/milestones/${from.handle}`)))).specs).toEqual([]);
    const toSpecs = (await json(await call(owner, "GET", at(home, `/milestones/${to.handle}`)))).specs as Array<{ handle: string }>;
    expect(toSpecs.map((s) => s.handle)).toEqual([spec.handle]);
    const attributed = { actorUserId: member.id, actorName: "Milestone Routes Member", channel: "rest_ui", reason: null };
    const left = (await events(from.id)).filter((e) => e.kind === "spec_left");
    const joined = (await events(to.id)).filter((e) => e.kind === "spec_joined");
    expect(left).toEqual([expect.objectContaining({ specHandle: spec.handle, ...attributed })]);
    expect(joined).toEqual([expect.objectContaining({ specHandle: spec.handle, ...attributed })]);
  });

  it("refuses a Spec of another Memex, an archived Spec and a malformed handle", async () => {
    tagAc(AC(3));
    const ms = await createMs(home, owner);
    const foreign = await makeSpec(elsewhere, "Foreign fixture");
    const mineHandles = new Set((await db.select({ h: documents.handle }).from(documents).where(eq(documents.memexId, home.memexId))).map((r) => r.h));
    if (!mineHandles.has(foreign.handle)) {
      const res = await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: foreign.handle });
      expect(res.status).toBe(404);
      expect((await json(res)).error).toBe(`Spec ${foreign.handle} not found`);
    }
    const archived = await makeSpec(home, "Archived fixture");
    await archiveDoc(home.memexId, archived.id, { actorUserId: owner.id, channel: "rest_ui" });
    const gone = await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: archived.handle });
    expect(gone.status).toBe(404);
    const bad = await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: "doc-1" });
    expect(bad.status).toBe(400);
  });
});

// ── the page's Spec search (ac-16) ─────────────────────────────────────────

describe("the milestone page's Spec search", () => {
  it("returns this Memex's live Specs only, each saying whether it can be added or moved", async () => {
    tagAc(AC(16));
    const word = `zephyrquill${run.replace(/[^a-z]/g, "")}`;
    const here = await createMs(home, owner);
    const there = await createMs(home, owner);
    const free = await makeSpec(home, `Free ${word}`, `A ${word} Spec.`);
    const inHere = await makeSpec(home, `Here ${word}`, `A ${word} Spec.`);
    const inThere = await makeSpec(home, `There ${word}`, `A ${word} Spec.`);
    const archived = await makeSpec(home, `Archived ${word}`, `A ${word} Spec.`);
    const foreign = await makeSpec(elsewhere, `Foreign ${word}`, `A ${word} Spec.`);
    await createDocDraft(home.memexId, `Doc ${word}`, `A ${word} document.`, "document");
    await call(owner, "POST", at(home, `/milestones/${here.handle}/specs`), { spec: inHere.handle });
    await call(owner, "POST", at(home, `/milestones/${there.handle}/specs`), { spec: inThere.handle });
    await archiveDoc(home.memexId, archived.id, { actorUserId: owner.id, channel: "rest_ui" });

    const res = await call(member, "GET", at(home, `/milestones/${here.handle}/specs/search?q=${word}&limit=25`));
    expect(res.status).toBe(200);
    const results = (await json(res)).results as Array<{ handle: string; title: string; phase: string; action: string; milestone: unknown }>;
    const byTitle = new Map(results.map((r) => [r.title, r]));
    expect([...byTitle.keys()].sort()).toEqual([`Free ${word}`, `Here ${word}`, `There ${word}`].sort());
    expect(byTitle.get(`Free ${word}`)).toMatchObject({ handle: free.handle, action: "add", milestone: null });
    expect(byTitle.get(`Here ${word}`)).toMatchObject({ handle: inHere.handle, action: "none", milestone: { handle: here.handle } });
    expect(byTitle.get(`There ${word}`)).toMatchObject({ handle: inThere.handle, action: "move", milestone: { handle: there.handle } });
    expect(results.some((r) => r.title.includes("Foreign") || r.title.includes("Archived") || r.title.startsWith("Doc "))).toBe(false);
    expect(foreign.id).toBeTruthy();

    expect(byTitle.get(`There ${word}`)?.milestone).toEqual({ handle: there.handle, title: expect.any(String), archived: false });

    const capped = await call(member, "GET", at(home, `/milestones/${here.handle}/specs/search?q=${word}&limit=0`));
    expect(capped.status).toBe(400);
    const long = await call(member, "GET", at(home, `/milestones/${here.handle}/specs/search?q=${"a".repeat(201)}`));
    expect(long.status).toBe(400);
  });

  // t-27 / dec-17: the search matches a Spec by its title, as dec-4 promises — journey A
  // found that typing a live Spec's exact title returned "No Specs found". No embedding
  // provider runs here, and no fixture's text says the words searched for.
  it("finds a live Spec by its whole title or part of it, never an archived or another Memex's Spec", async () => {
    tagAc(AC(16));
    tagAc(AC(3));
    tagAc(AC(51));
    const word = `lanternquay${run.replace(/[^a-z]/g, "")}`;
    const here = await createMs(home, owner);
    const live = await makeSpec(home, `Weekly ${word} export`);
    const archived = await makeSpec(home, `Old ${word} export`);
    await makeSpec(elsewhere, `Weekly ${word} export`);
    await archiveDoc(home.memexId, archived.id, { actorUserId: owner.id, channel: "rest_ui" });

    const search = async (q: string) => {
      const res = await call(member, "GET", at(home, `/milestones/${here.handle}/specs/search?q=${encodeURIComponent(q)}`));
      expect(res.status).toBe(200);
      return (await json(res)).results as Array<{ handle: string; title: string; action: string }>;
    };
    const expected = [{ handle: live.handle, title: `Weekly ${word} export`, phase: "specify", milestone: null, action: "add" }];
    expect(await search(`Weekly ${word} export`)).toEqual(expected);
    expect(await search(`${word.toUpperCase()} EXP`)).toEqual(expected);

    // Found by title, it can be added like any other result: it joins the milestone.
    expect((await call(owner, "POST", at(home, `/milestones/${here.handle}/specs`), { spec: live.handle })).status).toBe(200);
    expect(await search(word)).toEqual([expect.objectContaining({ handle: live.handle, action: "none" })]);

    // journey A's own case: an ordinary two-word title, typed in full, finds its Spec first.
    const lantern = await makeSpec(home, "Lantern export");
    expect((await search("Lantern export"))[0]).toEqual({
      handle: lantern.handle,
      title: "Lantern export",
      phase: "specify",
      milestone: null,
      action: "add",
    });
  });

  // t-29 / ac-52: Will found on int that typing a Spec's number found nothing here, while
  // ⌘K found it. Most people search by number, and a number can be one or two digits.
  it("finds a Spec by its number: a bare number, a short handle and a full handle", async () => {
    tagAc(AC(16));
    tagAc(AC(52));
    const here = await createMs(home, owner);
    const target = await makeSpec(home, "Numbered target", "No digit in this text.");
    const n = target.handle.split("-")[1];
    for (const q of [n, `s${n}`, `s-${n}`, target.handle]) {
      const res = await call(member, "GET", at(home, `/milestones/${here.handle}/specs/search?q=${encodeURIComponent(q)}`));
      expect(res.status).toBe(200);
      const results = (await json(res)).results as Array<{ handle: string; action: string }>;
      expect(results[0], `"${q}"`).toMatchObject({ handle: target.handle, action: "add" });
      expect(results.filter((r) => r.handle === target.handle), `"${q}"`).toHaveLength(1);
    }
  });

  it("a Spec in an archived milestone is still offered as Move here, and says the milestone is archived", async () => {
    tagAc(AC(16));
    const word = `quillarc${run.replace(/[^a-z]/g, "")}`;
    const here = await createMs(home, owner);
    const gone = await createMs(home, owner);
    const spec = await makeSpec(home, `Parked ${word}`, `A ${word} Spec.`);
    await call(owner, "POST", at(home, `/milestones/${gone.handle}/specs`), { spec: spec.handle });
    expect((await call(owner, "POST", at(home, `/milestones/${gone.handle}/archive`), { reason: "Folded in" })).status).toBe(200);

    const res = await call(member, "GET", at(home, `/milestones/${here.handle}/specs/search?q=${word}`));
    const results = (await json(res)).results as Array<{ handle: string; action: string; milestone: unknown }>;
    expect(results).toEqual([
      expect.objectContaining({
        handle: spec.handle,
        action: "move",
        milestone: { handle: gone.handle, title: expect.any(String), archived: true },
      }),
    ]);
  });
});

// ── the generic archive / restore routes (c-29) ─────────────────────────────

describe("archiving a milestone", () => {
  it("the generic document archive and restore refuse a milestone, naming the milestone route", async () => {
    const ms = await createMs(home, owner);
    const generic = await call(owner, "POST", at(home, `/docs/${ms.id}/archive`), { reason: "done with it" });
    expect(generic.status).toBe(400);
    const genericBody = await json(generic);
    expect(genericBody.error).toContain(`POST /milestones/${ms.handle}/archive`);
    expect(genericBody.error).toContain("milestone archive");
    const [still] = await db.select({ archivedAt: documents.archivedAt }).from(documents).where(eq(documents.id, ms.id));
    expect(still.archivedAt).toBeNull();

    const archived = await call(owner, "POST", at(home, `/milestones/${ms.handle}/archive`), { reason: "Folded into another" });
    expect(archived.status).toBe(200);
    expect((await events(ms.id)).map((e) => e.kind)).toContain("archived");

    const restore = await call(owner, "POST", at(home, `/docs/${ms.id}/restore`));
    expect(restore.status).toBe(400);
    // spec-599 t-3: a milestone has its own restore now; the generic route points at it.
    expect((await json(restore)).error).toBe(`${ms.handle} is a milestone. Restore it with POST /milestones/${ms.handle}/restore (or milestone(verb: 'restore') over MCP), with a reason, which brings back its tag and records it in the milestone's history.`);

    // Archived: gone from the list. By handle it still reads (spec-599 t-3: the archived
    // page opens read-only), carrying its archive; another Memex's stays a 404 (std-7).
    const list = (await json(await call(owner, "GET", at(home, "/milestones")))).milestones as Array<{ handle: string }>;
    expect(list.map((m) => m.handle)).not.toContain(ms.handle);
    const read = await call(owner, "GET", at(home, `/milestones/${ms.handle}`));
    expect(read.status).toBe(200);
    expect(((await json(read)).archived as { reason: string }).reason).toBe("Folded into another");
    // spec-599 ac-17: a write reaching the archived milestone is told it is archived and how to
    // change it (the caller can read this Memex); the read routes above stay as they were.
    const write = await call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { title: "Back again" });
    expect(write.status).toBe(400);
    expect(await json(write)).toMatchObject({ error: `${ms.handle} is archived. Restore it to change it.`, code: "milestone_archived" });
  });

  it("restoring a live milestone through the generic route gets the same one message", async () => {
    const ms = await createMs(home, owner);
    const res = await call(owner, "POST", at(home, `/docs/${ms.id}/restore`));
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: `${ms.handle} is a milestone. Restore it with POST /milestones/${ms.handle}/restore (or milestone(verb: 'restore') over MCP), with a reason, which brings back its tag and records it in the milestone's history.`, code: "milestone_archive_route" });
  });

  it("with Milestones off, the generic archive and restore of a milestone are the switch's not-found", async () => {
    await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, off.memexId));
    const ms = await createMs(off, owner);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    for (const verb of ["archive", "restore"]) {
      const res = await call(owner, "POST", at(off, `/docs/${ms.id}/${verb}`), verb === "archive" ? { reason: "x" } : undefined);
      expect(res.status, verb).toBe(404);
      expect(await json(res), verb).toEqual({ error: MILESTONES_DISABLED_MESSAGE, code: "milestones_disabled" });
    }
    const [row] = await db.select({ archivedAt: documents.archivedAt }).from(documents).where(eq(documents.id, ms.id));
    expect(row.archivedAt).toBeNull();
  });

  it("the refusal lives in the document service, so every caller of archiveDoc / restoreDoc gets it", async () => {
    const ms = await createMs(home, owner);
    const ctx = { actorUserId: owner.id, channel: "rest_ui" as const };
    for (const attempt of [() => archiveDoc(home.memexId, ms.id, ctx, "x"), () => restoreDoc(home.memexId, ms.id, ctx)]) {
      const err = await attempt().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).code).toBe("milestone_archive_route");
    }
    const [row] = await db.select({ archivedAt: documents.archivedAt }).from(documents).where(eq(documents.id, ms.id));
    expect(row.archivedAt).toBeNull();
  });

  it("a Spec still archives and restores through the generic routes", async () => {
    const spec = await makeSpec(home, "Generic archive fixture");
    expect((await call(owner, "POST", at(home, `/docs/${spec.id}/archive`), { reason: "parked" })).status).toBe(200);
    expect((await call(owner, "POST", at(home, `/docs/${spec.id}/restore`))).status).toBe(200);
  });
});

// ── the remaining routes reach the service ─────────────────────────────────

describe("ACs, order, rank and history", () => {
  it("adds and edits a milestone AC, orders the Specs, ranks and pages the history", async () => {
    const ms = await createMs(home, owner);
    const added = await call(owner, "POST", at(home, `/milestones/${ms.handle}/acs`), { statement: "Customers can export" });
    expect(added.status).toBe(201);
    expect(await json(added)).toMatchObject({ handle: "ac-1", statement: "Customers can export" });
    const edited = await call(owner, "PATCH", at(home, `/milestones/${ms.handle}/acs/ac-1`), { statement: "Customers can export CSV" });
    expect(edited.status).toBe(200);
    expect((await call(owner, "PATCH", at(home, `/milestones/${ms.handle}/acs/ac-9`), { statement: "x" })).status).toBe(404);
    expect((await call(owner, "PATCH", at(home, `/milestones/${ms.handle}/acs/zz`), { statement: "x" })).status).toBe(404);
    const blank = await call(owner, "POST", at(home, `/milestones/${ms.handle}/acs`), { statement: "  " });
    expect(blank.status).toBe(400);

    const a = await makeSpec(home, "Order A");
    const b = await makeSpec(home, "Order B");
    await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: a.handle });
    await call(owner, "POST", at(home, `/milestones/${ms.handle}/specs`), { spec: b.handle });
    const ordered = await call(owner, "POST", at(home, `/milestones/${ms.handle}/order`), { specs: [b.handle, a.handle] });
    expect(ordered.status).toBe(200);
    const detail = await json(await call(owner, "GET", at(home, `/milestones/${ms.handle}`)));
    expect((detail.specs as Array<{ handle: string }>).map((s) => s.handle)).toEqual([b.handle, a.handle]);
    const wrong = await call(owner, "POST", at(home, `/milestones/${ms.handle}/order`), { specs: [a.handle] });
    expect(wrong.status).toBe(400);
    expect((await json(wrong)).error).toMatch(/Current order/);
    const huge = await call(owner, "POST", at(home, `/milestones/${ms.handle}/order`), {
      specs: Array.from({ length: 501 }, (_, i) => `spec-${i + 1}`),
    });
    expect(huge.status).toBe(400);
    expect((await json(huge)).error).toBe("'specs' names at most 500 entries (got 501)");

    const rankBad = await call(owner, "POST", at(home, `/milestones/${ms.handle}/rank`), { position: 1 });
    expect(rankBad.status).toBe(400);
    const rankTwo = await call(owner, "POST", at(home, `/milestones/${ms.handle}/rank`), { top: true, before: "ms-1" });
    expect(rankTwo.status).toBe(400);

    const history = await call(member, "GET", at(home, `/milestones/${ms.handle}/history?page=1&pageSize=2`));
    expect(history.status).toBe(200);
    const page = await json(history);
    expect(page).toMatchObject({ page: 1, pageSize: 2 });
    expect((page.events as unknown[]).length).toBe(2);
    expect((await call(member, "GET", at(home, `/milestones/${ms.handle}/history?page=abc`))).status).toBe(400);
    expect(detail.history).toMatchObject({ total: expect.any(Number) });

    const [stored] = await db.select({ tagId: milestones.tagId }).from(milestones).where(and(eq(milestones.documentId, ms.id)));
    expect(stored.tagId).toBeTruthy();
  });
});

// ── the need's sections, from the page's chips (ac-15, t-16) ────────────────

describe("adding a need section", () => {
  const sectionRows = (docId: string) =>
    db
      .select({
        sectionType: docSections.sectionType,
        title: docSections.title,
        content: docSections.content,
        actorUserId: docSections.actorUserId,
        actorName: docSections.actorName,
        channel: docSections.channel,
      })
      .from(docSections)
      .where(eq(docSections.docId, docId))
      .orderBy(asc(docSections.seq));

  it("writes an ordinary doc section of the chosen suggested type, attributed, and the read returns it", async () => {
    tagAc(AC(15));
    const ms = await createMs(home, owner);
    const res = await call(member, "POST", at(home, `/milestones/${ms.handle}/sections`), {
      sectionType: "use-cases",
      title: "Use cases",
      content: "A launch lead checks the plan each morning.",
    });
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ sectionType: "use-cases", title: "Use cases" });

    expect(await sectionRows(ms.id)).toEqual([
      {
        sectionType: "use-cases",
        title: "Use cases",
        content: "A launch lead checks the plan each morning.",
        actorUserId: member.id,
        actorName: "Milestone Routes Member",
        channel: "rest_ui",
      },
    ]);
    const detail = await json(await call(member, "GET", at(home, `/milestones/${ms.handle}`)));
    expect((detail.sections as Array<{ sectionType: string; content: string }>).map((s) => s.sectionType)).toEqual(["use-cases"]);
  });

  it("refuses a suggested type already in use; numbers repeated own sections", async () => {
    tagAc(AC(15));
    const ms = await createMs(home, owner);
    const path = at(home, `/milestones/${ms.handle}/sections`);
    expect((await call(owner, "POST", path, { sectionType: "problem", title: "Problem space", content: "One" })).status).toBe(201);
    const again = await call(owner, "POST", path, { sectionType: "problem", title: "Problem space", content: "Two" });
    expect(again.status).toBe(400);
    expect((await json(again)).error).toBe(`${ms.handle} already has a "Problem space" section`);

    expect((await call(owner, "POST", path, { sectionType: "custom", title: "Rollout risks", content: "A" })).status).toBe(201);
    expect((await call(owner, "POST", path, { sectionType: "custom", title: "Pricing", content: "B" })).status).toBe(201);
    expect((await sectionRows(ms.id)).map((r) => [r.sectionType, r.title])).toEqual([
      ["problem", "Problem space"],
      ["custom", "Rollout risks"],
      ["custom-2", "Pricing"],
    ]);
  });

  it("refuses a type outside the suggested keys and custom, a stray field, an empty content and a two-line title", async () => {
    tagAc(AC(15));
    const ms = await createMs(home, owner);
    const path = at(home, `/milestones/${ms.handle}/sections`);
    const cases: Array<[unknown, RegExp]> = [
      [{ sectionType: "purpose", title: "Purpose", content: "x" }, /must be one of problem, who, goals, use-cases, out-of-scope, open-questions, custom/],
      [{ sectionType: "problem", title: "Problem space", content: "x", seq: 3 }, /does not take 'seq'/],
      [{ sectionType: "problem", title: "Problem space", content: "   " }, /content cannot be empty/],
      [{ sectionType: "custom", title: "Two\nlines", content: "x" }, /plain text/],
    ];
    for (const [body, message] of cases) {
      const res = await call(owner, "POST", path, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await json(res)).error).toMatch(message);
    }
    expect(await sectionRows(ms.id)).toEqual([]);
  });

  it("a non-member gets the plain not-found, a public-Memex visitor the read-only 403, and nothing is written", async () => {
    tagAc(AC(15));
    tagAc(AC(37));
    const ms = await createMs(home, owner);
    const body = { sectionType: "problem", title: "Problem space", content: "x" };
    // Cannot read the Memex: std-7's plain not-found (ac-37).
    const outside = await call(outsider, "POST", at(home, `/milestones/${ms.handle}/sections`), body);
    expect(outside.status).toBe(404);
    expect(await json(outside)).toEqual({ error: "Not found" });

    // Can read it (a recorded visit to a public Memex): spec-596's write gate, 403.
    await db.insert(userMemexAccess).values({ userId: outsider.id, memexId: pub.memexId, accessLevel: "read" }).onConflictDoNothing();
    const open = await createMs(pub, owner);
    const visitor = await call(outsider, "POST", at(pub, `/milestones/${open.handle}/sections`), body);
    expect(visitor.status).toBe(READ_ONLY_WRITE_STATUS);
    expect(await json(visitor)).toEqual(READ_ONLY_WRITE_BODY);
    expect(await sectionRows(ms.id)).toEqual([]);
    expect(await sectionRows(open.id)).toEqual([]);
  });
});

// spec-603 t-8 (spec-590 issue-16): the generic document title / status routes act on any
// document by id. A milestone's title is changed through its own update (which announces
// it on the milestone's stream), and a milestone has no document status of its own: both
// generic writes refuse it.
describe("POST /docs/:id/title and /status on a milestone (spec-603)", () => {
  const AC_6 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6";

  it("refuses both, writing nothing", async () => {
    tagAc(AC_6);
    const ms = await createMs(home, owner);
    const before = await json(await call(owner, "GET", at(home, `/milestones/${ms.handle}`)));
    const title = await call(owner, "POST", at(home, `/docs/${ms.id}/title`), { title: "Renamed around the milestone" });
    const status = await call(owner, "POST", at(home, `/docs/${ms.id}/status`), { status: "done" });
    expect([title.status, status.status]).toEqual([400, 400]);
    expect((await json(title)).error).toContain(ms.handle);
    const after = await json(await call(owner, "GET", at(home, `/milestones/${ms.handle}`)));
    expect(after.title).toBe(before.title);
    const [doc] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, ms.id));
    expect(doc!.status).not.toBe("done");
  });
});

// spec-603 t-4 (dec-1, ac-7): PATCH carries expectedRevision; a stale one is a 409 with
// its code and writes nothing; the page read returns the revision to send.
describe("PATCH /milestones/:handle — expectedRevision (spec-603)", () => {
  const AC_7 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-7";
  const link = (label: string) => ({ kind: "link", label, url: `https://example.com/${label}` });

  it("returns the revision on read, bumps it on a write, and refuses a stale one with 409", async () => {
    tagAc(AC_7);
    const ms = await createMs(home, owner);
    const path = at(home, `/milestones/${ms.handle}`);
    expect((await json(await call(owner, "GET", path))).revision).toBe(0);

    const ok = await call(owner, "PATCH", path, { references: [link("r1")], expectedRevision: 0 });
    expect(ok.status).toBe(200);
    expect((await json(ok)).revision).toBe(1);

    const stale = await call(member, "PATCH", path, { references: [], expectedRevision: 0 });
    expect(stale.status).toBe(409);
    expect((await json(stale)).code).toBe("milestone_stale_revision");

    const after = await json(await call(owner, "GET", path));
    expect(after.revision).toBe(1);
    expect(after.references).toEqual([link("r1")]);
  });

  it("refuses a malformed expectedRevision with 400", async () => {
    tagAc(AC_7);
    const ms = await createMs(home, owner);
    const res = await call(owner, "PATCH", at(home, `/milestones/${ms.handle}`), { title: "x", expectedRevision: "1" });
    expect(res.status).toBe(400);
  });
});
