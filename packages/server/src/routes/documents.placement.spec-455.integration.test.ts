// spec-455 t-5 — the board's placement route, POST /api/<ns>/<mx>/docs/placement,
// driven over HTTP through the fully assembled app against a real Postgres
// (memexResolver → sessionMiddleware → route → placeSpecs → DB).
//
// The route carries no placement logic of its own: it validates the body's shape,
// gates on Memex write access (canWriteMemex, std-4 — no per-Spec role), builds the
// rest_ui RequestCtx and calls placeSpecs. So what is pinned here is the surface:
//   • a member places (after / before / top / a group) and the DB order follows;
//   • a non-member is refused with the same 404 a missing Memex gets (std-7), and a
//     signed-in visitor of a PUBLIC Memex (read access only) with the session write
//     gate's 403 (spec-596 dec-1 — they can already read it); nothing written;
//   • an absent, archived or other-Memex handle all give one 404 body (std-7);
//   • a malformed body is a 400;
//   • the row records channel rest_ui and the placer (std-32).
// Plus the board list (GET /docs?type=spec) carries each Spec's boardKey.
//
// Fixture-isolated per std-37: a unique org + memex per file run.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";

// Force AUTH-mode session middleware so per-user Bearer tokens are honoured — in
// dev mode every request resolves to dev@memex.ai and the refusals below would
// silently authenticate. Mirrors documents.tag-curation.spec-418.integration.test.ts.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { archiveDoc, createDocDraft } from "../services/documents.js";
import { recordPublicMemexVisit } from "../services/users.js";
import { READ_ONLY_PUBLIC_MESSAGE } from "../mcp/auth.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdNamespaceIds.length) {
    // Cascades to org / memex / membership / docs.
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

async function seedUser(tag: string): Promise<{ userId: string; bearer: string }> {
  const email = `s455-rest-${tag}-${crypto.randomUUID()}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ email, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  return { userId: user.id, bearer: signSessionToken(user.id) };
}

function req(path: string, init: RequestInit & { bearer?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  if (init.bearer) headers.set("Authorization", `Bearer ${init.bearer}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Host", "memex.ai");
  return Promise.resolve(app.request(path, { ...init, headers }));
}

let owner: { userId: string; bearer: string };
let stranger: { userId: string; bearer: string };
let visitor: { userId: string; bearer: string };
let nsSlug: string;
let memexId: string;
let otherMemexId: string;

const placeUrl = () => `/api/${nsSlug}/main/docs/placement`;
const place = (body: unknown, bearer = owner.bearer) =>
  req(placeUrl(), { method: "POST", bearer, body: JSON.stringify(body) });

async function makeSpec(title: string, inMemex = memexId): Promise<string> {
  const doc = await createDocDraft(inMemex, title, "purpose", "spec");
  return doc.handle;
}

/** The active board order of the main Memex: handles by `board_key, id`. */
async function order(): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT handle FROM documents
     WHERE memex_id = ${memexId}::uuid AND doc_type = 'spec' AND archived_at IS NULL
     ORDER BY board_key, id`)) as unknown as Array<{ handle: string }>;
  return rows.map((r) => r.handle);
}

async function rowOf(handle: string) {
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.handle, handle)));
  return row;
}

async function keysSnapshot(): Promise<string> {
  const rows = await db
    .select({ h: documents.handle, k: documents.boardKey })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  return JSON.stringify(rows.sort((a, b) => a.h.localeCompare(b.h)));
}

beforeAll(async () => {
  owner = await seedUser("owner");
  stranger = await seedUser("stranger");
  visitor = await seedUser("visitor");
  const created = await createOrgForUser({
    slug: `s455rest-${owner.userId.slice(0, 8)}`,
    name: "Placement Co",
    userId: owner.userId,
  });
  createdNamespaceIds.push(created.namespace.id);
  nsSlug = created.namespace.slug;
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: "main", name: "Main" })
    .returning();
  memexId = memex.id;
  // A second Memex in the same org: the owner is a member of both, so an
  // other-Memex handle is a Spec they CAN see — and still must not be placed here.
  const [other] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: "other", name: "Other" })
    .returning();
  otherMemexId = other.id;
});

describe("POST /docs/placement — a member places (ac-1, ac-23)", () => {
  it("places after, before and at the top; the response and the DB order agree", async () => {
    tagAc(AC(1));
    // A new Spec lands at the top of its column (dec-5), so they are created last-first.
    const c = await makeSpec("C");
    const b = await makeSpec("B");
    const a = await makeSpec("A");
    const before = await order();
    expect(before.slice(0, 3)).toEqual([a, b, c]);

    // c directly after a.
    let res = await place({ handles: [c], after: a });
    expect(res.status).toBe(200);
    let body = (await res.json()) as { placed: Array<{ handle: string; boardKey: string }> };
    expect(body.placed.map((p) => p.handle)).toEqual([c]);
    expect(typeof body.placed[0].boardKey).toBe("string");
    expect((await rowOf(c)).boardKey).toBe(body.placed[0].boardKey);
    let now = await order();
    expect(now.indexOf(c)).toBe(now.indexOf(a) + 1);

    // a directly before b — a no-op in relative terms, still a 200.
    res = await place({ handles: [a], before: b });
    expect(res.status).toBe(200);
    now = await order();
    expect(now.indexOf(a)).toBe(now.indexOf(b) - 1);

    // b to the very top of the board.
    res = await place({ handles: [b], top: true });
    expect(res.status).toBe(200);
    now = await order();
    expect(now[0]).toBe(b);
  });

  it("places a group in the order given, one write", async () => {
    tagAc(AC(1));
    const anchor = await makeSpec("Anchor");
    const x = await makeSpec("X");
    const y = await makeSpec("Y");
    const res = await place({ handles: [y, x], after: anchor });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { placed: Array<{ handle: string }> };
    expect(body.placed.map((p) => p.handle)).toEqual([y, x]);
    const now = await order();
    const i = now.indexOf(anchor);
    expect(now.slice(i, i + 3)).toEqual([anchor, y, x]);
  });

  it("records channel rest_ui and the placer on the row (std-32)", async () => {
    tagAc(AC(23));
    const s = await makeSpec("Attributed");
    const res = await place({ handles: [s], top: true });
    expect(res.status).toBe(200);
    const row = await rowOf(s);
    expect(row.placedChannel).toBe("rest_ui");
    expect(row.placedByUserId).toBe(owner.userId);
    expect(row.placedAt).toBeInstanceOf(Date);
  });
});

describe("POST /docs/placement — who may place (ac-1)", () => {
  it("refuses a non-member with the std-7 404, and writes nothing", async () => {
    tagAc(AC(1));
    const s = await makeSpec("Stranger target");
    const snapshot = await keysSnapshot();
    const res = await place({ handles: [s], top: true }, stranger.bearer);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(await keysSnapshot()).toBe(snapshot);
  });

  it("refuses a read-only visitor of a PUBLIC Memex at the write gate (403, spec-596 dec-1)", async () => {
    tagAc(AC(1));
    const s = await makeSpec("Visitor target");
    // A signed-in non-member who has visited a public Memex resolves read access;
    // the strict session middleware's write gate refuses them before the handler
    // (whose own canWriteMemex check stays as defence in depth).
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, memexId));
    try {
      await recordPublicMemexVisit(visitor.userId, memexId);
      const snapshot = await keysSnapshot();
      const res = await place({ handles: [s], top: true }, visitor.bearer);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: READ_ONLY_PUBLIC_MESSAGE });
      expect(await keysSnapshot()).toBe(snapshot);
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, memexId));
    }
  });

  it("refuses an anonymous call", async () => {
    const res = await req(placeUrl(), { method: "POST", body: JSON.stringify({ handles: ["spec-1"], top: true }) });
    expect(res.status).toBe(401);
  });
});

describe("POST /docs/placement — one not-found for every unplaceable handle (ac-23)", () => {
  it("absent, archived and other-Memex handles all give the identical 404 body", async () => {
    tagAc(AC(23));
    const anchor = await makeSpec("NF anchor");

    const archived = await makeSpec("Archived one");
    const archivedRow = await rowOf(archived);
    await archiveDoc(memexId, archivedRow.id, { actorUserId: owner.userId, channel: "rest_ui" });

    // A Spec in the other Memex under a handle the main Memex does not have.
    const otherHandle = "spec-90455";
    await db.insert(documents).values({
      memexId: otherMemexId,
      handle: otherHandle,
      title: "other-Memex Spec",
      docType: "spec",
    } as typeof documents.$inferInsert);

    const absent = "spec-99455";
    const snapshot = await keysSnapshot();
    const bodies: string[] = [];
    for (const h of [absent, archived, otherHandle]) {
      // As the placed Spec…
      const placed = await place({ handles: [h], after: anchor });
      expect(placed.status, `${h} placed`).toBe(404);
      const pb = (await placed.json()) as { error: string };
      expect(pb).toEqual({ error: `Spec ${h} not found` });
      bodies.push(pb.error.replace(h, "<handle>"));
      // …and as the anchor.
      const anchored = await place({ handles: [anchor], before: h });
      expect(anchored.status, `${h} as anchor`).toBe(404);
      const ab = (await anchored.json()) as { error: string };
      expect(ab).toEqual({ error: `Spec ${h} not found` });
      bodies.push(ab.error.replace(h, "<handle>"));
    }
    expect(new Set(bodies).size).toBe(1);
    expect(await keysSnapshot()).toBe(snapshot);
  });
});

describe("POST /docs/placement — a malformed body is a 400", () => {
  it.each([
    ["no body fields", {}],
    ["handles not an array", { handles: "spec-1", top: true }],
    ["a non-string handle", { handles: [1], top: true }],
    ["an empty group", { handles: [], top: true }],
    ["no target", { handles: ["spec-1"] }],
    ["two targets", { handles: ["spec-1"], after: "spec-2", top: true }],
    ["top not true", { handles: ["spec-1"], top: false }],
    ["after not a string", { handles: ["spec-1"], after: 3 }],
    ["a position", { handles: ["spec-1"], position: 0 }],
    ["a key", { handles: ["spec-1"], top: true, boardKey: "V000V" }],
  ])("%s", async (_label, body) => {
    const res = await place(body);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(typeof json.error).toBe("string");
  });

  it("a non-JSON body is a 400", async () => {
    const res = await req(placeUrl(), { method: "POST", bearer: owner.bearer, body: "not json" });
    expect(res.status).toBe(400);
  });
});

describe("GET /docs?type=spec — the board list carries each Spec's boardKey", () => {
  it("every Spec summary has its stored key; the response is otherwise unchanged", async () => {
    await makeSpec("Listed");
    const res = await req(`/api/${nsSlug}/main/docs?type=spec`, { bearer: owner.bearer });
    expect(res.status).toBe(200);
    const list = (await res.json()) as Array<{ handle: string; boardKey: string | null; title: string }>;
    expect(list.length).toBeGreaterThan(0);
    for (const s of list) {
      expect(typeof s.boardKey, `${s.handle} boardKey`).toBe("string");
      expect(s.boardKey).toBe((await rowOf(s.handle)).boardKey);
      expect(typeof s.title).toBe("string");
    }
  });
});
