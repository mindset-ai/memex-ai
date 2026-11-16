// spec-590 t-37 — the Manage-tags catalogue says up front which tags a milestone holds.
//
// The bug (issue-6, ac-56): the catalogue read (GET /docs/tags/with-counts, the UI's
// TagWithCount) said nothing about milestones, so the page offered Delete for a bound tag
// and only the server's refusal (ac-30) stopped it. Each tag now carries `milestone`:
//   - switch ON, bound:   { handle, title, archived } — archived milestones included;
//   - switch OFF, bound:  { bound: true } — a marker that names nothing (ac-38);
//   - not bound:          null.
// The binding comes from the milestone module's existing boundMilestoneFor, asked about
// every tag at once in ONE query (std-39), so tags.ts keeps its three calls (ac-44).
//
// Fixtures follow std-37: a unique user, org and Memex per file run, unique tag values.
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { TAG_MILESTONE_BOUND_CODE } from "@memex/shared";

// Force AUTH-mode session middleware so the Bearer token is honoured (else dev mode
// resolves every request to the dev user). Mirrors tag-milestones.spec-590.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, namespaces, tags, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { getOrCreateTag, listMemexTagsWithCounts, setTagOnDoc } from "../services/tags.js";
import { archiveMilestone, boundMilestoneFor, createMilestone } from "../services/milestones/index.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const memexSlug = "main";
const ctx = () => ({ actorUserId: userId, channel: "rest_ui" as const });

let userId: string;
let bearer: string;
let nsSlug: string;
let memexId: string;
let valueSeq = 0;
const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

beforeAll(async () => {
  const email = `s590-tagcat-${crypto.randomUUID()}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ email, name: "Tag Catalogue Fixture", emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  userId = user.id;
  bearer = signSessionToken(user.id);
  const created = await createOrgForUser({
    slug: `s590tc-${user.id.slice(0, 8)}`,
    name: "Tag Catalogue Co",
    userId: user.id,
  });
  createdNamespaceIds.push(created.namespace.id);
  nsSlug = created.namespace.slug;
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: memexSlug, name: "Main", milestonesEnabled: true })
    .returning();
  memexId = memex.id;
});

afterAll(async () => {
  if (createdNamespaceIds.length) {
    // Deleting a namespace cascades to org / memex / membership / tags / docs.
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

async function setSwitch(enabled: boolean): Promise<void> {
  await db.update(memexes).set({ milestonesEnabled: enabled }).where(eq(memexes.id, memexId));
}

async function milestone(opts: { archived?: boolean } = {}) {
  const value = `cat-${++valueSeq}`;
  const created = await createMilestone(ctx(), memexId, {
    title: `Catalogue milestone ${value}`,
    ownerUserId: userId,
    tag: { kind: "new", value },
  });
  if (opts.archived) await archiveMilestone(ctx(), memexId, created.handle, "Archived in a test");
  return { handle: created.handle, title: created.title, tagId: created.tag.id };
}

interface CatalogueRow {
  id: string;
  assignedCount: number;
  milestone: unknown;
}

async function catalogue(): Promise<{ rows: CatalogueRow[]; raw: string }> {
  const res = await app.request(`/api/${nsSlug}/${memexSlug}/docs/tags/with-counts`, {
    headers: { Authorization: `Bearer ${bearer}`, Host: "memex.ai" },
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  return { rows: JSON.parse(raw) as CatalogueRow[], raw };
}

const rowFor = (rows: readonly CatalogueRow[], tagId: string) => {
  const row = rows.find((r) => r.id === tagId);
  if (!row) throw new Error(`tag ${tagId} missing from the catalogue`);
  return row;
};

describe("GET /docs/tags/with-counts carries each tag's milestone (t-37)", () => {
  it("switch ON: a bound tag names its milestone (archived included); an unbound tag carries null", async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    tagAc(AC(30));
    await setSwitch(true);
    const live = await milestone();
    const archived = await milestone({ archived: true });
    const loose = await getOrCreateTag(ctx(), memexId, "area", `loose-${++valueSeq}`);
    const spec = await createDocDraft(memexId, "Catalogue fixture Spec", "Carries the live milestone's tag.", "spec");
    const [liveTag] = await db.select().from(tags).where(eq(tags.id, live.tagId));
    await setTagOnDoc(ctx(), memexId, spec.id, liveTag, userId);

    const { rows } = await catalogue();
    expect(rowFor(rows, live.tagId)).toMatchObject({
      assignedCount: 1,
      milestone: { handle: live.handle, title: live.title, archived: false },
    });
    expect(rowFor(rows, archived.tagId).milestone).toEqual({
      handle: archived.handle,
      title: archived.title,
      archived: true,
    });
    expect(rowFor(rows, loose.id).milestone).toBeNull();
  });

  it("switch OFF: a bound tag carries only the bound marker, and no handle or title leaks (ac-38)", async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    tagAc(AC(30));
    await setSwitch(true);
    const live = await milestone();
    const archived = await milestone({ archived: true });
    const loose = await getOrCreateTag(ctx(), memexId, "area", `loose-${++valueSeq}`);
    await setSwitch(false);
    try {
      const { rows, raw } = await catalogue();
      expect(rowFor(rows, live.tagId).milestone).toEqual({ bound: true });
      expect(rowFor(rows, archived.tagId).milestone).toEqual({ bound: true });
      expect(rowFor(rows, loose.id).milestone).toBeNull();
      for (const m of [live, archived]) {
        expect(raw).not.toContain(m.title);
        expect(raw).not.toMatch(new RegExp(`"${m.handle}"`));
      }
      expect(raw).not.toMatch(/"(handle|title|archived)"/);
    } finally {
      await setSwitch(true);
    }
  });
});

describe("a binding refusal carries a code the page can act on (t-37 review M1)", () => {
  async function send(method: string, path: string, body?: unknown) {
    return app.request(`/api/${nsSlug}/${memexSlug}${path}`, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, Host: "memex.ai", "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  it("DELETE of a bound tag and PATCH out of the group answer 400 with code TAG_MILESTONE_BOUND", async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    expect(TAG_MILESTONE_BOUND_CODE).toBe("TAG_MILESTONE_BOUND");
    await setSwitch(true);
    const ms = await milestone();
    const del = await send("DELETE", `/docs/tags/${ms.tagId}`);
    expect(del.status).toBe(400);
    expect(await del.json()).toMatchObject({ code: TAG_MILESTONE_BOUND_CODE });
    const out = await send("PATCH", `/docs/tags/${ms.tagId}`, { scope: "area", value: "moved" });
    expect(out.status).toBe(400);
    expect(await out.json()).toMatchObject({ code: TAG_MILESTONE_BOUND_CODE });
  });

  it("any other delete failure carries no such code", async () => {
    tagAc(AC(56));
    const missing = await send("DELETE", `/docs/tags/${crypto.randomUUID()}`);
    expect(missing.status).toBe(404);
    expect((await missing.json()).code).not.toBe(TAG_MILESTONE_BOUND_CODE);
  });
});

describe("the binding is read in ONE query however many tags there are (std-39)", () => {
  it("boundMilestoneFor answers many tag ids with a single SELECT", async () => {
    tagAc(AC(56));
    const bound = [await milestone(), await milestone(), await milestone({ archived: true })];
    const loose = await getOrCreateTag(ctx(), memexId, "area", `loose-${++valueSeq}`);
    const spy = vi.spyOn(db, "select");
    try {
      const map = await boundMilestoneFor(memexId, [...bound.map((b) => b.tagId), loose.id]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(map.size).toBe(3);
      for (const b of bound) expect(map.get(b.tagId)).toMatchObject({ handle: b.handle, title: b.title });
    } finally {
      spy.mockRestore();
    }
  });

  it("listMemexTagsWithCounts issues the same number of reads for one bound tag as for many", async () => {
    tagAc(AC(56));
    const count = async () => {
      const spy = vi.spyOn(db, "select");
      try {
        await listMemexTagsWithCounts(memexId, { milestonesVisible: true });
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const before = await count();
    // Four more bound tags (plus whatever earlier cases bound): the read count holds.
    for (let i = 0; i < 4; i += 1) await milestone();
    expect(await count()).toBe(before);
    // The aggregate catalogue read plus the one binding read — never one per tag.
    expect(before).toBe(2);
  });
});
