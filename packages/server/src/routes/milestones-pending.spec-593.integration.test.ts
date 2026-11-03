// spec-593 t-3 (Architecture §5; ac-12, ac-11's pending half) — what still needs a reason,
// on the wire: GET /api/:ns/:mx/milestones, /:handle and /:handle/history, driven through
// the full Hono app against a real Postgres (memexResolver → permissive session → the
// readable-Memex gate → the switch → the milestone reads).
//
// What this file proves:
//   - the list and the detail carry pendingReasonCount; the detail does NOT carry the
//     service's pendingReasons entries (the page needs the count and each event's flag; MCP
//     reads the service, never REST);
//   - every history event, on the detail's latest history and on a history page, carries
//     `pending`, `specLinkable` and `reasonAddedChannel`;
//   - `?needsReason=true` returns only pending changes, newest first, paged like the full
//     history with an honest total / pageCount / hasMore; a cancelled leave + rejoin and
//     the earlier rows of a run are not in it; `needsReason` is validated;
//   - `specLinkable` is "still a document in this Memex": a live or archived Spec links, a
//     hard-deleted one or one moved to another Memex does not;
//   - giving a reason over REST (rest_ui) takes the change out of the filter and the count,
//     an archive included (ac-11);
//   - std-7: an unknown handle, another Memex's milestone, an archived milestone and a
//     Memex the caller cannot see are the same 404 on all three routes, never a 403.
//
// Fixtures follow std-37: unique users, orgs and Memexes per run; fresh milestones and
// Specs per case. TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db, runWithMemexId } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { archiveDoc, createDocDraft } from "../services/documents.js";
import { moveDoc } from "../services/doc-move.js";
import { removeTagFromDoc, setTagOnDoc } from "../services/tags.js";
import { findMilestone } from "../services/milestones/index.js";
import type { RequestCtx } from "../services/mutate.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;
const run = crypto.randomUUID().slice(0, 8);
const TARGET = "2027-03-01";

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
let home: Tenant; // org A, Milestones on: owner belongs
let side: Tenant; // org A, Milestones on: where a Spec is moved to
let empty: Tenant; // org A, Milestones on, no milestones: what "unknown" looks like
let elsewhere: Tenant; // org B, Milestones on: only the outsider belongs
let tagSeq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string, name: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s593-pending-${label}-${run}@example.com`, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return { id: user.id, bearer: signSessionToken(user.id) };
}

async function memexIn(namespaceId: string, nsSlug: string, slug: string): Promise<Tenant> {
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId, slug, name: slug, milestonesEnabled: true })
    .returning();
  return { ns: nsSlug, slug, memexId: memex.id };
}

beforeAll(async () => {
  owner = await person("owner", "Pending Routes Owner");
  outsider = await person("outsider", "Pending Routes Outsider");
  const orgA = await createOrgForUser({ slug: `s593pa-${run}`, name: "Pending Co A", userId: owner.id });
  const orgB = await createOrgForUser({ slug: `s593pb-${run}`, name: "Pending Co B", userId: outsider.id });
  createdNamespaces.push(orgA.namespace.id, orgB.namespace.id);
  home = await memexIn(orgA.namespace.id, orgA.namespace.slug, "main");
  side = await memexIn(orgA.namespace.id, orgA.namespace.slug, "side");
  empty = await memexIn(orgA.namespace.id, orgA.namespace.slug, "empty");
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

interface WireEvent {
  id: string;
  kind: string;
  specHandle: string | null;
  reason: string | null;
  pending: boolean;
  specLinkable: boolean;
  reasonAddedChannel: string | null;
}

interface WirePage {
  events: WireEvent[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  hasMore: boolean;
}

const ctxOf = (who: Person): RequestCtx => ({ actorUserId: who.id, channel: "rest_ui" });

interface Spec {
  id: string;
  handle: string;
}

async function makeSpec(t: Tenant, title: string): Promise<Spec> {
  const doc = await createDocDraft(t.memexId, title, "Pending routes fixture.", "spec");
  return { id: doc.id, handle: doc.handle };
}

/** A milestone of `t` with `members` added before Start, started unless `start` is false. */
async function startedMs(t: Tenant, who: Person, members: number, opts: { start?: boolean } = {}) {
  const res = await call(who, "POST", at(t, "/milestones"), {
    title: `Pending milestone ${++tagSeq}`,
    ownerUserId: who.id,
    targetDate: TARGET,
    tag: { kind: "new", value: `pending-${run}-${tagSeq}` },
  });
  expect(res.status).toBe(201);
  const { handle, id } = (await json(res)) as { handle: string; id: string };
  const specs: Spec[] = [];
  for (let i = 0; i < members; i += 1) {
    const spec = await makeSpec(t, `Pending member ${tagSeq}.${i}`);
    expect((await call(who, "POST", at(t, `/milestones/${handle}/specs`), { spec: spec.handle })).status).toBe(200);
    specs.push(spec);
  }
  if (opts.start !== false) expect((await call(who, "POST", at(t, `/milestones/${handle}/start`))).status).toBe(200);
  const tag = (await findMilestone(t.memexId, handle)).tag;
  return { handle, id, tag, specs };
}

type Ms = Awaited<ReturnType<typeof startedMs>>;

const untag = (t: Tenant, who: Person, ms: Ms, spec: Spec) => removeTagFromDoc(ctxOf(who), t.memexId, spec.id, ms.tag.id);
const retag = (t: Tenant, who: Person, ms: Ms, spec: Spec) => setTagOnDoc(ctxOf(who), t.memexId, spec.id, ms.tag, who.id);

async function get(who: Person | null, t: Tenant, path: string): Promise<Record<string, unknown>> {
  const res = await call(who, "GET", at(t, path));
  expect(res.status, path).toBe(200);
  return json(res);
}

const historyPage = async (t: Tenant, handle: string, query = "") =>
  (await get(owner, t, `/milestones/${handle}/history${query}`)) as unknown as WirePage;

async function listCount(t: Tenant, handle: string): Promise<number> {
  const items = (await get(owner, t, "/milestones")).milestones as Array<{ handle: string; pendingReasonCount: number }>;
  const item = items.find((m) => m.handle === handle);
  expect(item, `${handle} on the list`).toBeDefined();
  return item!.pendingReasonCount;
}

describe("counts on the list and the detail", () => {
  it("both carry pendingReasonCount; the detail carries no pendingReasons entries", async () => {
    tagAc(AC(12));
    const ms = await startedMs(home, owner, 3);
    expect(await listCount(home, ms.handle)).toBe(0);
    await untag(home, owner, ms, ms.specs[0]);
    await untag(home, owner, ms, ms.specs[1]);

    expect(await listCount(home, ms.handle)).toBe(2);
    const detail = await get(owner, home, `/milestones/${ms.handle}`);
    expect(detail.pendingReasonCount).toBe(2);
    expect(detail).not.toHaveProperty("pendingReasons");
  });

  it("a milestone in Plan counts nothing, whatever leaves it", async () => {
    tagAc(AC(12));
    const ms = await startedMs(home, owner, 2, { start: false });
    await untag(home, owner, ms, ms.specs[0]);
    expect(await listCount(home, ms.handle)).toBe(0);
    expect((await get(owner, home, `/milestones/${ms.handle}`)).pendingReasonCount).toBe(0);
    expect((await historyPage(home, ms.handle, "?needsReason=true")).events).toEqual([]);
  });
});

describe("each history event's pending, specLinkable and reasonAddedChannel", () => {
  it("the detail's latest history and a history page flag the same pending events", async () => {
    tagAc(AC(12));
    const ms = await startedMs(home, owner, 3);
    await untag(home, owner, ms, ms.specs[0]);
    // A leave and a rejoin cancel: neither row asks (dec-4).
    await untag(home, owner, ms, ms.specs[1]);
    await retag(home, owner, ms, ms.specs[1]);

    const detail = await get(owner, home, `/milestones/${ms.handle}`);
    const latest = (detail.history as { events: WireEvent[] }).events;
    const page = (await historyPage(home, ms.handle)).events;
    for (const events of [latest, page]) {
      for (const e of events) {
        expect(typeof e.pending, e.kind).toBe("boolean");
        expect(typeof e.specLinkable, e.kind).toBe("boolean");
        expect(e).toHaveProperty("reasonAddedChannel");
      }
      const pending = events.filter((e) => e.pending).map((e) => [e.kind, e.specHandle]);
      expect(pending).toEqual([["spec_left", ms.specs[0].handle]]);
    }
    // Every scope row names a Spec still in this Memex; the milestone's own rows name none.
    for (const e of page) expect(e.specLinkable, `${e.kind} ${e.specHandle}`).toBe(e.specHandle !== null);
  });

  it("specLinkable: a live or archived Spec links; a deleted one or one moved to another Memex does not", async () => {
    tagAc(AC(12));
    const ms = await startedMs(home, owner, 4);
    const [live, archived, deleted, moved] = ms.specs;
    await archiveDoc(home.memexId, archived.id, ctxOf(owner));
    await runWithMemexId(home.memexId, () => db.delete(documents).where(eq(documents.id, deleted.id)));
    await moveDoc(home.memexId, moved.id, side.memexId, ctxOf(owner));

    const events = (await historyPage(home, ms.handle, "?pageSize=50")).events;
    const linkable = (spec: Spec) => events.filter((e) => e.specHandle === spec.handle).map((e) => e.specLinkable);
    expect(linkable(live), "live").toEqual([true]);
    expect(new Set(linkable(archived)), "archived").toEqual(new Set([true]));
    expect(new Set(linkable(deleted)), "deleted").toEqual(new Set([false]));
    expect(new Set(linkable(moved)), "moved").toEqual(new Set([false]));
    // The move to another Memex keeps spec-591's fixed reason, so it never asks (dec-4).
    const movedLeave = events.find((e) => e.specHandle === moved.handle && e.kind === "spec_left")!;
    expect(movedLeave).toMatchObject({ pending: false, specLinkable: false });
    expect(movedLeave.reason).not.toBeNull();
  });

  it("a reason given on the page reads rest_ui, and the change stops asking (ac-11: an archive too)", async () => {
    tagAc(AC(12));
    tagAc(AC(11));
    const ms = await startedMs(home, owner, 2);
    await archiveDoc(home.memexId, ms.specs[0].id, ctxOf(owner));
    const pending = (await historyPage(home, ms.handle, "?needsReason=true")).events;
    expect(pending.map((e) => [e.kind, e.specHandle, e.reasonAddedChannel])).toEqual([
      ["spec_archived", ms.specs[0].handle, null],
    ]);
    expect(await listCount(home, ms.handle)).toBe(1);

    const added = await call(owner, "POST", at(home, `/milestones/${ms.handle}/history/${pending[0].id}/reason`), {
      reason: "Folded into the import work",
    });
    expect(added.status).toBe(200);
    expect((await json(added)).event).toMatchObject({ id: pending[0].id, pending: false, reasonAddedChannel: "rest_ui" });

    const after = (await historyPage(home, ms.handle)).events.find((e) => e.id === pending[0].id)!;
    expect(after).toMatchObject({ pending: false, reasonAddedChannel: "rest_ui", reason: "Folded into the import work", specLinkable: true });
    expect((await historyPage(home, ms.handle, "?needsReason=true")).events).toEqual([]);
    expect(await listCount(home, ms.handle)).toBe(0);
    expect((await get(owner, home, `/milestones/${ms.handle}`)).pendingReasonCount).toBe(0);
  });
});

describe("?needsReason=true", () => {
  it("returns only the pending changes, newest first, paged with an honest total, pageCount and hasMore", async () => {
    tagAc(AC(12));
    const ms = await startedMs(home, owner, 5);
    const [a, b, c, d] = ms.specs;
    await untag(home, owner, ms, a);
    await untag(home, owner, ms, b);
    await untag(home, owner, ms, d);
    await retag(home, owner, ms, d); // cancelled
    await untag(home, owner, ms, c);
    const late = await makeSpec(home, `Pending late joiner ${tagSeq}`);
    await setTagOnDoc(ctxOf(owner), home.memexId, late.id, ms.tag, owner.id); // a join after Start asks

    const full = await historyPage(home, ms.handle, "?pageSize=50");
    const wanted = full.events.filter((e) => e.pending).map((e) => e.id);
    expect(full.events.filter((e) => e.pending).map((e) => e.specHandle)).toEqual([late.handle, c.handle, b.handle, a.handle]);

    const first = await historyPage(home, ms.handle, "?needsReason=true&pageSize=3");
    expect(first).toMatchObject({ page: 1, pageSize: 3, total: 4, pageCount: 2, hasMore: true });
    expect(first.events.every((e) => e.pending)).toBe(true);
    const second = await historyPage(home, ms.handle, "?needsReason=true&pageSize=3&page=2");
    expect(second).toMatchObject({ page: 2, pageSize: 3, total: 4, pageCount: 2, hasMore: false });
    // "Show more" walks the same derived set: nothing repeated, nothing missed, same order.
    expect([...first.events, ...second.events].map((e) => e.id)).toEqual(wanted);
    const past = await historyPage(home, ms.handle, "?needsReason=true&pageSize=3&page=3");
    expect(past).toMatchObject({ events: [], total: 4, pageCount: 2, hasMore: false });

    // needsReason=false is the full history, as with no parameter.
    expect((await historyPage(home, ms.handle, "?needsReason=false&pageSize=50")).total).toBe(full.total);
    expect(await listCount(home, ms.handle)).toBe(4);
  });

  it("refuses a needsReason that is not true or false, naming it", async () => {
    tagAc(AC(12));
    const ms = await startedMs(home, owner, 1);
    for (const raw of ["yes", "1", "TRUE ", ""]) {
      const res = await call(owner, "GET", at(home, `/milestones/${ms.handle}/history?needsReason=${encodeURIComponent(raw)}`));
      if (raw === "") {
        expect(res.status, "an empty value reads as absent").toBe(200);
        continue;
      }
      expect(res.status, raw).toBe(400);
      expect((await json(res)).error).toMatch(/'needsReason'/);
    }
  });
});

const handleNumber = (handle: string) => Number(handle.slice("ms-".length));

/** A milestone of `t` whose number is past every milestone of `beyond`, archived ones included. */
async function milestoneNumberedPast(t: Tenant, who: Person, beyond: Tenant): Promise<Ms> {
  const theirs = await db
    .select({ handle: documents.handle })
    .from(documents)
    .where(and(eq(documents.memexId, beyond.memexId), eq(documents.docType, "milestone")));
  const highest = Math.max(0, ...theirs.map((r) => handleNumber(r.handle)));
  for (;;) {
    const ms = await startedMs(t, who, 0, { start: false });
    if (handleNumber(ms.handle) > highest) return ms;
  }
}

describe("not found, never forbidden (std-7)", () => {
  // The burn-up route (spec-592 t-6) answers an archived milestone the same way.
  const routes = (handle: string) => [
    `/milestones/${handle}`,
    `/milestones/${handle}/history`,
    `/milestones/${handle}/history?needsReason=true`,
    `/milestones/${handle}/burnup`,
  ];

  // spec-599 t-3 (dec-4) changed one case: an ARCHIVED milestone of this Memex now reads (its
  // read-only page opens), asking for no reason; another Memex's and an unknown handle are
  // still the same 404 as a handle that names nothing.
  it("another Memex's milestone and an unknown handle are the same 404 as a handle that names nothing; an archived one reads, asking nothing", async () => {
    tagAc(AC(12));
    // Their milestone, numbered past every milestone of home's, so its handle names nothing
    // here: home holds a real milestone of another Memex's number only if the gate leaks.
    // The archived one first, so their number is past it too (it reads now).
    const archived = await startedMs(home, owner, 1);
    await untag(home, owner, archived, archived.specs[0]); // pending before the archive
    expect((await call(owner, "POST", at(home, `/milestones/${archived.handle}/archive`), { reason: "Folded in" })).status).toBe(200);
    const theirs = await milestoneNumberedPast(elsewhere, outsider, home);

    for (const path of routes(archived.handle)) {
      expect((await call(owner, "GET", at(home, path))).status, path).toBe(200);
    }
    const detail = await get(owner, home, `/milestones/${archived.handle}`);
    expect(detail.pendingReasonCount).toBe(0);
    expect(detail.archived).toBeTruthy();

    for (const handle of [theirs.handle, "ms-999999"]) {
      for (const path of routes(handle)) {
        const unknown = await call(owner, "GET", at(empty, path));
        expect(unknown.status, `unknown ${path}`).toBe(404);
        const res = await call(owner, "GET", at(home, path));
        expect(res.status, path).toBe(404);
        expect(await json(res), path).toEqual(await json(unknown));
      }
    }
    // The archived milestone is off the list; its pending change is counted nowhere.
    const items = (await get(owner, home, "/milestones")).milestones as Array<{ handle: string }>;
    expect(items.map((m) => m.handle)).not.toContain(archived.handle);
  });

  it("a Memex the caller cannot see is the plain 404 on all three routes, as an unknown Memex is", async () => {
    tagAc(AC(12));
    const ms = await startedMs(home, owner, 1);
    await untag(home, owner, ms, ms.specs[0]);
    const paths = ["/milestones", ...routes(ms.handle)];
    for (const who of [outsider, null]) {
      for (const path of paths) {
        const res = await call(who, "GET", at(home, path));
        expect(res.status, `${who ? "outsider" : "anonymous"} ${path}`).toBe(404);
        const unknown = await call(who, "GET", `/${home.ns}/no-such-memex-${run}${path}`);
        expect(unknown.status).toBe(404);
        expect(await json(res)).toEqual(await json(unknown));
      }
    }
  });
});
