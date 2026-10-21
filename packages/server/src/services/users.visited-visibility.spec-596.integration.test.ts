// spec-596 t-3 — a visited pin grants read-only access only while the Memex is
// public. Pins are recorded on a public visit and never deleted, so a Memex made
// private afterwards must stop honouring them at read time — for reads (std-7
// 404) and writes alike. Filtering at read time also covers pins that predate
// the fix.
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "./auth-jwt.js";
import { ensureUserNamespace } from "./user-namespaces.js";
import { createOrgForUser } from "./orgs.js";
import { listMemberships, recordPublicMemexVisit } from "./users.js";
import { updateMemexVisibility } from "./memexes.js";

const AC_FOLLOWS_VISIBILITY = "mindset-prod/memex-building-itself/specs/spec-596/acs/ac-4";

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
  if (createdNamespaceIds.length) {
    // Cascades to org / memex / pin / document rows.
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
});

async function seedUser(): Promise<{ userId: string; bearer: string }> {
  const [user] = await db
    .insert(users)
    .values({
      email: `visitflip-${crypto.randomUUID()}@example.com`,
      emailVerifiedAt: new Date(),
    } as typeof users.$inferInsert)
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

describe("visited pins follow the Memex's current visibility (spec-596 t-3)", () => {
  let visitor: { userId: string; bearer: string };
  let memexId: string;
  let docId: string;
  let base: string;

  beforeAll(async () => {
    const owner = await seedUser();
    const created = await createOrgForUser({
      slug: `vf-${crypto.randomUUID().slice(0, 8)}`,
      name: "Visit Flip Co",
      userId: owner.userId,
    });
    createdNamespaceIds.push(created.namespace.id);
    const [memex] = await db
      .insert(memexes)
      .values({ namespaceId: created.namespace.id, slug: "main", name: "Visit Flip", visibility: "public" })
      .returning();
    memexId = memex.id;
    const [doc] = await db
      .insert(documents)
      .values({ memexId, handle: "spec-1", title: "Original title", docType: "spec" })
      .returning();
    docId = doc.id;
    base = `/api/${created.namespace.slug}/${memex.slug}`;

    visitor = await seedUser();
    await recordPublicMemexVisit(visitor.userId, memexId);
  });

  it("while public, the pin surfaces as a read-only entry and the doc reads (control)", async () => {
    tagAc(AC_FOLLOWS_VISIBILITY);

    const entry = (await listMemberships(visitor.userId)).find((m) => m.memexId === memexId);
    expect(entry?.source).toBe("visited");
    const res = await req(`${base}/docs/${docId}`, { bearer: visitor.bearer });
    expect(res.status).toBe(200);
  });

  it("once private, the pin grants nothing: no entry, read 404, write 404 (ac-4)", async () => {
    tagAc(AC_FOLLOWS_VISIBILITY);

    await updateMemexVisibility(memexId, "private");

    const entry = (await listMemberships(visitor.userId)).find((m) => m.memexId === memexId);
    expect(entry).toBeUndefined();

    const read = await req(`${base}/docs/${docId}`, { bearer: visitor.bearer });
    expect(read.status).toBe(404);

    const write = await req(`${base}/docs/${docId}/title`, {
      method: "POST",
      bearer: visitor.bearer,
      body: JSON.stringify({ title: "Rewritten after the flip" }),
    });
    expect(write.status).toBe(404);
  });

  it("made public again, the existing pin is honoured again (ac-4)", async () => {
    tagAc(AC_FOLLOWS_VISIBILITY);

    await updateMemexVisibility(memexId, "public");

    const entry = (await listMemberships(visitor.userId)).find((m) => m.memexId === memexId);
    expect(entry?.source).toBe("visited");
  });
});
