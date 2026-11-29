// The presence READ (spec-122 / spec-407), after spec-646.
//
// spec-407 added a whole-Memex read (GET /presence with no `ref`) for Pulse's "Working
// now" zone. spec-646 removed Pulse, and that read with it (ac-7): a GET without a `ref`
// is now a 400. The single-Spec read the ambient indicator uses is unchanged, still
// excludes decayed rows, and stays tenant-scoped (std-36).

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

// Force dev-mode auth so app.request() can resolve the tenant without a JWT
// (dev-mode auth, std-9 local posture).
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "";
  return undefined;
});

import { db } from "../db/connection.js";
import { users, documents, memexes, presence } from "../db/schema.js";
import { app } from "../app.js";
import { createDocDraft } from "../services/documents.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { PRESENCE_TTL_MS } from "../services/presence.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-407/acs";

// Path-based routing per std-2: memexResolver parses `/api/<slug>/main/...` from
// the URL with the apex Host.
function withApexHost(init: RequestInit = {}): RequestInit {
  return { ...init, headers: { ...(init.headers ?? {}), Host: "memex.ai" } };
}

const createdUsers: string[] = [];
const createdDocs: string[] = [];
const memexIds: string[] = [];

let userId: string;
let pathA: string;
let memexA: string;
let pathB: string;
let memexB: string;
let specA1: { id: string; handle: string };
let specA2: { id: string; handle: string };
let specB1: { id: string; handle: string };

async function seedPresence(
  memexId: string,
  docId: string,
  clientId: string,
  lastSeenAt: Date,
): Promise<void> {
  await db.insert(presence).values({
    memexId,
    docId,
    actorUserId: userId,
    actorName: "Tester",
    actorKind: "human",
    channel: "rest_ui",
    clientId,
    lastSeenAt,
  } as typeof presence.$inferInsert);
}

beforeAll(async () => {
  // Per-worker-unique identifiers (std-37).
  const uniq = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const [u] = await db
    .insert(users)
    .values({ email: `s407-${uniq}@memex.ai`, name: "Tester" } as typeof users.$inferInsert)
    .returning();
  userId = u.id;
  createdUsers.push(u.id);

  const a = await makeTestMemexWithDevAdmin("s407-a");
  memexA = a.memexId;
  pathA = `/api/${a.slug}/main`;
  memexIds.push(memexA);

  const b = await makeTestMemexWithDevAdmin("s407-b");
  memexB = b.memexId;
  pathB = `/api/${b.slug}/main`;
  memexIds.push(memexB);

  specA1 = await createDocDraft(memexA, "Spec A1", "A1", "spec");
  specA2 = await createDocDraft(memexA, "Spec A2", "A2", "spec");
  specB1 = await createDocDraft(memexB, "Spec B1", "B1", "spec");
  createdDocs.push(specA1.id, specA2.id, specB1.id);
});

afterAll(async () => {
  await db.delete(presence).where(inArray(presence.docId, createdDocs)).catch(() => {});
  if (createdDocs.length)
    await db.delete(documents).where(inArray(documents.id, createdDocs)).catch(() => {});
  if (memexIds.length) await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  if (createdUsers.length)
    await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

interface ApiRow {
  docId: string;
  clientId: string;
}

const AC646_7 = "mindset-prod/memex-building-itself/specs/spec-646/acs/ac-7";

describe("presence read [spec-407 t-1, spec-646]", () => {
  it("spec-646 ac-7: GET /presence with no ref is refused (the whole-Memex read is gone)", async () => {
    tagAc(AC646_7);
    await seedPresence(memexA, specA1.id, "tab-a1", new Date());
    const res = await app.request(`${pathA}/presence`, withApexHost());
    expect(res.status).toBe(400);
  });

  it("ac-7: GET /presence?ref=<spec> returns only that spec's presence", async () => {
    tagAc(`${AC}/ac-7`);
    tagAc(AC646_7);
    await seedPresence(memexA, specA1.id, "ref-a1", new Date());
    await seedPresence(memexA, specA2.id, "ref-a2", new Date());

    const res = await app.request(`${pathA}/presence?ref=${specA1.handle}`, withApexHost());
    expect(res.status).toBe(200);
    const rows = (await res.json()) as ApiRow[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.docId === specA1.id)).toBe(true);
  });

  it("ac-7: a row past the TTL decays out of the read", async () => {
    tagAc(`${AC}/ac-7`);
    await seedPresence(
      memexA,
      specA2.id,
      "tab-decayed",
      new Date(Date.now() - PRESENCE_TTL_MS - 5_000),
    );
    const res = await app.request(`${pathA}/presence?ref=${specA2.handle}`, withApexHost());
    const rows = (await res.json()) as ApiRow[];
    expect(rows.some((r) => r.clientId === "tab-decayed")).toBe(false);
  });

  it("ac-8/ac-4: the read is tenant-scoped — Memex B's spec is not readable through Memex A", async () => {
    tagAc(`${AC}/ac-8`);
    tagAc(`${AC}/ac-4`);

    await seedPresence(memexB, specB1.id, "tab-b1", new Date());

    // B's spec handle through A's path resolves in A, never to B's row (std-7: 404 or no B rows).
    const resA = await app.request(`${pathA}/presence?ref=${specB1.handle}`, withApexHost());
    if (resA.status === 200) {
      const rowsA = (await resA.json()) as ApiRow[];
      expect(rowsA.some((r) => r.docId === specB1.id)).toBe(false);
    } else {
      expect(resA.status).toBe(404);
    }

    // B's own read DOES see B (proves the row exists and is scoped, not missing).
    const resB = await app.request(`${pathB}/presence?ref=${specB1.handle}`, withApexHost());
    const rowsB = (await resB.json()) as ApiRow[];
    expect(rowsB.some((r) => r.docId === specB1.id)).toBe(true);
  });
});
