// spec-664 t-3 — the web draft surface, driven over HTTP through the fully assembled app
// against a real Postgres (memexResolver → sessionMiddleware → route → markSpecDraft /
// markSpecReady → DB).
//
// Pinned (ac-9, ac-2): a member marks a Spec draft and ready; the flag moves, the phase
// does not, and the row records channel rest_ui and the member (std-32); GET /docs (the
// board and the Specs list) carries the flag; a missing document, a non-id and another
// Memex's document give the std-7 404 and write nothing; a non-member gets the same 404.
//
// Fixture-isolated per std-37: a unique org + memex per file run.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

// AUTH-mode session middleware so per-user Bearer tokens are honoured (as the pause suite).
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
import { createDocDraft, updateDocStatus } from "../services/documents.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-664/acs/ac-${n}`;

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

interface Seeded {
  userId: string;
  bearer: string;
  name: string;
}

async function seedUser(tag: string): Promise<Seeded> {
  const email = `s664-rest-${tag}-${crypto.randomUUID()}@example.com`;
  const name = `Draft Tester ${tag}`;
  const [user] = await db
    .insert(users)
    .values({ email, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user!.id);
  createdUserIds.push(user!.id);
  return { userId: user!.id, bearer: signSessionToken(user!.id), name };
}

function req(path: string, init: RequestInit & { bearer?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  if (init.bearer) headers.set("Authorization", `Bearer ${init.bearer}`);
  headers.set("Host", "memex.ai");
  return Promise.resolve(app.request(path, { ...init, headers }));
}

let owner: Seeded;
let stranger: Seeded;
let nsSlug: string;
let memexId: string;
let otherMemexId: string;

const docsUrl = (suffix = "") => `/api/${nsSlug}/main/docs${suffix}`;
const act = (verb: "draft" | "ready", docId: string, bearer = owner.bearer) =>
  req(docsUrl(`/${docId}/${verb}`), { method: "POST", bearer });

async function makeSpec(title: string, inMemex = memexId): Promise<string> {
  return (await createDocDraft(inMemex, title, "purpose", "spec")).id;
}

async function rowOf(id: string) {
  const [r] = await db.select().from(documents).where(eq(documents.id, id));
  return r!;
}

beforeAll(async () => {
  owner = await seedUser("owner");
  stranger = await seedUser("stranger");
  const created = await createOrgForUser({
    slug: `s664rest-${owner.userId.slice(0, 8)}`,
    name: "Draft Co",
    userId: owner.userId,
  });
  createdNamespaceIds.push(created.namespace.id);
  nsSlug = created.namespace.slug;
  const [memex] = await db.insert(memexes).values({ namespaceId: created.namespace.id, slug: "main", name: "Main" }).returning();
  memexId = memex!.id;
  const [other] = await db.insert(memexes).values({ namespaceId: created.namespace.id, slug: "other", name: "Other" }).returning();
  otherMemexId = other!.id;
});

describe("POST /docs/:id/draft and /ready — a member acts (ac-9, ac-2)", () => {
  it("marks a Build Spec draft then ready; the phase stays, the row records rest_ui and the member", async () => {
    tagAc(AC(9));
    tagAc(AC(2));
    const id = await makeSpec("Draft me");
    await updateDocStatus(memexId, id, "build");

    const drafted = await act("draft", id);
    expect(drafted.status).toBe(200);
    const body = (await drafted.json()) as { draftAt: string | null; status: string };
    expect(body.draftAt).not.toBeNull();
    expect(body.status).toBe("build");
    const r = await rowOf(id);
    expect(r.draftChannel).toBe("rest_ui");
    expect(r.draftByUserId).toBe(owner.userId);
    expect(r.draftByName).toBe(owner.name);

    // The board and the Specs list read the flag from GET /docs.
    const list = await req(docsUrl("?docType=spec"), { bearer: owner.bearer });
    const rows = (await list.json()) as Array<{ id: string; draftAt: string | null; draftByName: string | null }>;
    const listed = rows.find((d) => d.id === id)!;
    expect(listed.draftAt).not.toBeNull();
    expect(listed.draftByName).toBe(owner.name);

    const readied = await act("ready", id);
    expect(readied.status).toBe(200);
    expect(((await readied.json()) as { draftAt: string | null }).draftAt).toBeNull();
    const after = await rowOf(id);
    expect(after.draftAt).toBeNull();
    expect(after.status).toBe("build");
  });

  it("marking a Spec what it already is answers 200 and changes nothing", async () => {
    tagAc(AC(9));
    const id = await makeSpec("Already ready");
    const res = await act("ready", id);
    expect(res.status).toBe(200);
    expect((await rowOf(id)).draftAt).toBeNull();
  });
});

describe("POST /docs/:id/draft and /ready — 404 for what is not yours (ac-9, std-7)", () => {
  it("a missing document, a non-id and another Memex's document give the same 404, nothing written", async () => {
    tagAc(AC(9));
    const elsewhere = await makeSpec("Elsewhere", otherMemexId);
    const statuses: number[] = [];
    for (const verb of ["draft", "ready"] as const) {
      for (const target of [crypto.randomUUID(), "spec-1", elsewhere]) statuses.push((await act(verb, target)).status);
    }
    expect(statuses).toEqual(Array(statuses.length).fill(404));
    expect((await rowOf(elsewhere)).draftAt).toBeNull();
  });

  it("a non-member gets the strict session's 404 and writes nothing", async () => {
    tagAc(AC(9));
    const id = await makeSpec("Not theirs");
    const res = await act("draft", id, stranger.bearer);
    expect(res.status).toBe(404);
    expect((await rowOf(id)).draftAt).toBeNull();
  });
});
