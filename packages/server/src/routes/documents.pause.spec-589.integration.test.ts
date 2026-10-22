// spec-589 t-7 — the web pause surface, driven over HTTP through the fully assembled
// app against a real Postgres (memexResolver → sessionMiddleware → route →
// pauseSpec / unpauseSpec → DB).
//
// What is pinned (ac-22):
//   • a member pauses and unpauses; the flag moves and each act's journal row records
//     channel rest_ui and the member (std-32);
//   • a missing document, a non-id, and a document in ANOTHER Memex the caller can see
//     all give the std-7 404, and write nothing;
//   • a non-member gets the same 404 from the strict session (std-7);
//   • a signed-in visitor of a PUBLIC Memex is refused by spec-596's write gate with
//     a 403 before the handler runs — the routes do not opt out of it;
//   • a blank, missing or over-long reason is a 400.
// And the reads that feed the pill and the banner (ac-11): GET /docs/:id and the
// board's GET /docs carry pausedAt / pausedByName / pauseReason / pausedLatestAt, the
// latest pause looked up for PAUSED rows only — an unpaused Spec with pause history
// reads null — and an anonymous reader of a public Memex sees them too.
//
// Fixture-isolated per std-37: a unique org + memex per file run.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";

// Force AUTH-mode session middleware so per-user Bearer tokens are honoured — in dev
// mode every request resolves to dev@memex.ai and the refusals below would silently
// authenticate. Mirrors documents.placement.spec-455.integration.test.ts.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, namespaces, specLifecycleEvents, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { createMilestone } from "../services/milestones/index.js";
import { latestPauseByDoc } from "../services/spec-pause.js";
import { recordPublicMemexVisit } from "../services/users.js";
import { READ_ONLY_PUBLIC_MESSAGE } from "../mcp/auth.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdNamespaceIds.length) {
    // Cascades to org / memex / membership / docs / journal rows.
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

interface Seeded {
  userId: string;
  bearer: string;
  name: string;
}

async function seedUser(tag: string): Promise<Seeded> {
  const email = `s589-rest-${tag}-${crypto.randomUUID()}@example.com`;
  const name = `Pause Tester ${tag}`;
  const [user] = await db
    .insert(users)
    .values({ email, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  return { userId: user.id, bearer: signSessionToken(user.id), name };
}

function req(path: string, init: RequestInit & { bearer?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  if (init.bearer) headers.set("Authorization", `Bearer ${init.bearer}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Host", "memex.ai");
  return Promise.resolve(app.request(path, { ...init, headers }));
}

let owner: Seeded;
let stranger: Seeded;
let visitor: Seeded;
let nsSlug: string;
let memexId: string;
let otherMemexId: string;

const docsUrl = (suffix = "") => `/api/${nsSlug}/main/docs${suffix}`;

function act(verb: "pause" | "unpause", docId: string, body: unknown, bearer = owner.bearer) {
  return req(docsUrl(`/${docId}/${verb}`), {
    method: "POST",
    bearer,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function makeSpec(title: string, inMemex = memexId): Promise<string> {
  const doc = await createDocDraft(inMemex, title, "purpose", "spec");
  return doc.id;
}

async function pausedAtOf(docId: string): Promise<Date | null> {
  const [row] = await db.select({ p: documents.pausedAt }).from(documents).where(eq(documents.id, docId));
  return row?.p ?? null;
}

async function journalOf(docId: string) {
  return db
    .select()
    .from(specLifecycleEvents)
    .where(eq(specLifecycleEvents.briefId, docId))
    .orderBy(asc(specLifecycleEvents.createdAt));
}

beforeAll(async () => {
  owner = await seedUser("owner");
  stranger = await seedUser("stranger");
  visitor = await seedUser("visitor");
  const created = await createOrgForUser({
    slug: `s589rest-${owner.userId.slice(0, 8)}`,
    name: "Pause Co",
    userId: owner.userId,
  });
  createdNamespaceIds.push(created.namespace.id);
  nsSlug = created.namespace.slug;
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: "main", name: "Main" })
    .returning();
  memexId = memex.id;
  // A second Memex in the same org: the owner is a member of both, so a document
  // there is one they CAN see — and still must not be paused through this Memex.
  const [other] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: "other", name: "Other" })
    .returning();
  otherMemexId = other.id;
});

describe("POST /docs/:id/pause and /unpause — a member acts (ac-22)", () => {
  it("pauses, then unpauses; each journal row records channel rest_ui and the member", async () => {
    tagAc(AC(22));
    const id = await makeSpec("Pause me");

    const paused = await act("pause", id, { reason: "waiting on a design review" });
    expect(paused.status).toBe(200);
    const pausedBody = (await paused.json()) as { id: string; pausedAt: string | null };
    expect(pausedBody.id).toBe(id);
    expect(pausedBody.pausedAt).not.toBeNull();
    expect(await pausedAtOf(id)).toBeInstanceOf(Date);

    const unpaused = await act("unpause", id, { reason: "review done" });
    expect(unpaused.status).toBe(200);
    expect(((await unpaused.json()) as { pausedAt: string | null }).pausedAt).toBeNull();
    expect(await pausedAtOf(id)).toBeNull();

    const rows = await journalOf(id);
    expect(rows.map((r) => r.kind)).toEqual(["paused", "unpaused"]);
    for (const r of rows) {
      expect(r.channel).toBe("rest_ui");
      expect(r.actorUserId).toBe(owner.userId);
      expect(r.actorName).toBe(owner.name);
    }
    expect(rows.map((r) => r.reason)).toEqual(["waiting on a design review", "review done"]);
  });

  it("unpausing a Spec that is not paused is a 200 no-op that writes nothing", async () => {
    tagAc(AC(22));
    const id = await makeSpec("Never paused");
    const res = await act("unpause", id, { reason: "just in case" });
    expect(res.status).toBe(200);
    expect(await pausedAtOf(id)).toBeNull();
    expect(await journalOf(id)).toEqual([]);
  });
});

describe("POST /docs/:id/pause and /unpause — 404, never 403, for what is not yours (ac-22, std-7)", () => {
  it("a missing document, a non-id and another Memex's document all give the same 404, nothing written", async () => {
    tagAc(AC(22));
    const elsewhere = await makeSpec("In the other Memex", otherMemexId);
    const targets = [crypto.randomUUID(), "spec-1", elsewhere];
    const statuses: number[] = [];
    for (const verb of ["pause", "unpause"] as const) {
      for (const target of targets) {
        const res = await act(verb, target, { reason: "a reason" });
        statuses.push(res.status);
      }
    }
    expect(statuses).toEqual(Array(statuses.length).fill(404));
    expect(await pausedAtOf(elsewhere)).toBeNull();
    expect(await journalOf(elsewhere)).toEqual([]);
  });

  it("a non-member is refused with the strict session's 404, nothing written", async () => {
    tagAc(AC(22));
    const id = await makeSpec("Stranger target");
    for (const verb of ["pause", "unpause"] as const) {
      const res = await act(verb, id, { reason: "not mine to pause" }, stranger.bearer);
      expect(res.status).toBe(404);
    }
    expect(await pausedAtOf(id)).toBeNull();
    expect(await journalOf(id)).toEqual([]);
  });

  it("refuses a read-only visitor of a PUBLIC Memex at spec-596's write gate (403), nothing written", async () => {
    tagAc(AC(22));
    const id = await makeSpec("Visitor target");
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, memexId));
    try {
      await recordPublicMemexVisit(visitor.userId, memexId);
      for (const verb of ["pause", "unpause"] as const) {
        const res = await act(verb, id, { reason: "a visitor's reason" }, visitor.bearer);
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: READ_ONLY_PUBLIC_MESSAGE });
      }
      expect(await pausedAtOf(id)).toBeNull();
      expect(await journalOf(id)).toEqual([]);
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, memexId));
    }
  });

  it("a non-id gets one constant 404 body that does not echo the input", async () => {
    tagAc(AC(22));
    for (const verb of ["pause", "unpause"] as const) {
      const res = await act(verb, "not-a-doc-id-xyz", { reason: "a reason" });
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).not.toContain("not-a-doc-id-xyz");
      expect(JSON.parse(text)).toMatchObject({ error: "Document not found" });
    }
  });

  it("refuses an anonymous call with 401", async () => {
    tagAc(AC(22));
    const id = await makeSpec("Anonymous target");
    const res = await req(docsUrl(`/${id}/pause`), { method: "POST", body: JSON.stringify({ reason: "x" }) });
    expect(res.status).toBe(401);
  });
});

describe("POST /docs/:id/pause and /unpause — the reason is validated (ac-22)", () => {
  it("a blank, missing, non-string or over-long reason is a 400, nothing written", async () => {
    tagAc(AC(22));
    const id = await makeSpec("Reasonless");
    const bodies: unknown[] = [{ reason: "   " }, {}, { reason: 42 }, { reason: "x".repeat(281) }, undefined];
    for (const verb of ["pause", "unpause"] as const) {
      for (const body of bodies) {
        const res = await act(verb, id, body);
        expect(res.status, `${verb} ${JSON.stringify(body)}`).toBe(400);
      }
    }
    expect(await pausedAtOf(id)).toBeNull();
    expect(await journalOf(id)).toEqual([]);
  });

  it("a reason of exactly 280 characters is accepted", async () => {
    tagAc(AC(22));
    const id = await makeSpec("Long reason");
    const res = await act("pause", id, { reason: "y".repeat(280) });
    expect(res.status).toBe(200);
  });
});

describe("POST /docs/:id/pause — a milestone is refused (t-3 review HIGH-1)", () => {
  it("is a 400 whose message names no internal Spec, and writes nothing", async () => {
    tagAc(AC(22));
    await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, memexId));
    const ms = await createMilestone({ actorUserId: owner.userId, channel: "rest_ui" }, memexId, {
      title: "REST pause refusal",
      ownerUserId: owner.userId,
      tag: { kind: "new", value: `s589-rest-ms-${Date.now().toString(36)}` },
    });
    const res = await act("pause", ms.id, { reason: "not a Spec" });
    expect(res.status).toBe(400);
    const body = JSON.stringify(await res.json());
    expect(body).toMatch(/milestone/);
    // The text is user- and agent-facing in arbitrary codebases [per std-22].
    expect(body).not.toMatch(/\bspec-\d+/);
    expect(await pausedAtOf(ms.id)).toBeNull();
    expect(await journalOf(ms.id)).toEqual([]);
  });
});

describe("the reads carry the pause (ac-11: what the pill and banner render from)", () => {
  it("GET /docs/:id carries pausedAt, pausedByName and pauseReason; null when not paused", async () => {
    tagAc(AC(11));
    const id = await makeSpec("Read me paused");

    let res = await req(docsUrl(`/${id}`), { bearer: owner.bearer });
    expect(res.status).toBe(200);
    let body = (await res.json()) as Record<string, unknown>;
    expect(body.pausedAt).toBeNull();
    expect(body.pausedByName).toBeNull();
    expect(body.pauseReason).toBeNull();
    expect(body.pausedLatestAt).toBeNull();

    await act("pause", id, { reason: "parked for the release" });
    res = await req(docsUrl(`/${id}`), { bearer: owner.bearer });
    body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.pausedAt).toBe("string");
    expect(body.pausedByName).toBe(owner.name);
    expect(body.pauseReason).toBe("parked for the release");
    // A first pause: the open pause's start IS its paused row's time.
    expect(typeof body.pausedLatestAt).toBe("string");
    expect(Date.parse(body.pausedLatestAt as string)).toBe(Date.parse(body.pausedAt as string));

    // A re-pause keeps paused_at (the start of the open pause) and moves the latest
    // pause (who, when and why) to the new row: the story the agent header line tells.
    const firstPausedAt = body.pausedAt as string;
    const firstLatestAt = body.pausedLatestAt as string;
    await act("pause", id, { reason: "still parked: scope changed" });
    res = await req(docsUrl(`/${id}`), { bearer: owner.bearer });
    body = (await res.json()) as Record<string, unknown>;
    expect(body.pausedAt).toBe(firstPausedAt);
    expect(body.pauseReason).toBe("still parked: scope changed");
    expect(Date.parse(body.pausedLatestAt as string)).toBeGreaterThan(Date.parse(firstLatestAt));

    // Unpaused again: the history is not a pause, so the who, when and why read null.
    await act("unpause", id, { reason: "back on" });
    res = await req(docsUrl(`/${id}`), { bearer: owner.bearer });
    body = (await res.json()) as Record<string, unknown>;
    expect(body.pausedAt).toBeNull();
    expect(body.pausedByName).toBeNull();
    expect(body.pauseReason).toBeNull();
    expect(body.pausedLatestAt).toBeNull();
  });

  it("GET /docs (the board) carries the pause on paused rows and null on the rest", async () => {
    tagAc(AC(11));
    const pausedId = await makeSpec("Board paused");
    const historyId = await makeSpec("Board unpaused with history");
    const plainId = await makeSpec("Board plain");
    await act("pause", pausedId, { reason: "on hold for a dependency" });
    await act("pause", historyId, { reason: "briefly held" });
    await act("unpause", historyId, { reason: "released" });

    for (const include of ["", "&include=tags"]) {
      const res = await req(docsUrl(`?type=spec${include}`), { bearer: owner.bearer });
      expect(res.status).toBe(200);
      const rows = (await res.json()) as Array<Record<string, unknown>>;
      const byId = new Map(rows.map((r) => [r.id as string, r]));

      const paused = byId.get(pausedId)!;
      expect(typeof paused.pausedAt).toBe("string");
      expect(paused.pausedByName).toBe(owner.name);
      expect(paused.pauseReason).toBe("on hold for a dependency");
      expect(typeof paused.pausedLatestAt).toBe("string");

      for (const id of [historyId, plainId]) {
        const row = byId.get(id)!;
        expect(row.pausedAt).toBeNull();
        expect(row.pausedByName).toBeNull();
        expect(row.pauseReason).toBeNull();
        expect(row.pausedLatestAt).toBeNull();
      }
      if (include) expect(Array.isArray(paused.tags)).toBe(true);
    }
  });

  it("the batched lookup returns nothing for another Memex's paused Spec", async () => {
    tagAc(AC(11));
    const elsewhere = await makeSpec("Paused elsewhere", otherMemexId);
    const res = await req(`/api/${nsSlug}/other/docs/${elsewhere}/pause`, {
      method: "POST",
      bearer: owner.bearer,
      body: JSON.stringify({ reason: "paused in its own Memex" }),
    });
    expect(res.status).toBe(200);
    // Asked through THIS Memex, the foreign Spec's pause is invisible...
    expect((await latestPauseByDoc(memexId, [elsewhere])).size).toBe(0);
    // ...and through its own Memex it is there, so the empty map above is the tenancy
    // scope at work, not a pause that was never written.
    expect((await latestPauseByDoc(otherMemexId, [elsewhere])).get(elsewhere)?.reason).toBe(
      "paused in its own Memex",
    );
  });

  it("an anonymous reader of a PUBLIC Memex sees the pause on GET /docs and GET /docs/:id", async () => {
    tagAc(AC(11));
    const id = await makeSpec("Publicly paused");
    expect((await act("pause", id, { reason: "held for the public to see" })).status).toBe(200);
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, memexId));
    try {
      const one = await req(docsUrl(`/${id}`));
      expect(one.status).toBe(200);
      const doc = (await one.json()) as Record<string, unknown>;
      const board = await req(docsUrl("?type=spec"));
      expect(board.status).toBe(200);
      const row = ((await board.json()) as Array<Record<string, unknown>>).find((r) => r.id === id)!;
      for (const read of [doc, row]) {
        expect(typeof read.pausedAt).toBe("string");
        expect(read.pausedByName).toBe(owner.name);
        expect(read.pauseReason).toBe("held for the public to see");
        expect(typeof read.pausedLatestAt).toBe("string");
      }
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, memexId));
    }
  });
});
