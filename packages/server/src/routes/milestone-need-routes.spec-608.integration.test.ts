// spec-608 t-4 review (dec-4; ac-17) — the REST routes that reach a milestone's need
// sections outside need-edits.ts's section writes, over the full Hono app:
//   - POST /versions/doc/:docId (cut) and POST /versions/doc/:docId/rollback would rewrite
//     the live sections wholesale with no need_edited row and no Done / archived refusal.
//     A milestone has no document versions: both are refused inside the service
//     (refuseMilestoneVersion), and nothing is cut;
//   - POST /docs/sections/:sectionId/split threads the caller's ctx, so a split of a started
//     milestone's need is recorded (it used to throw for want of a channel).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ARCHIVE_ROUTE_CODE } from "@memex/shared";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db, runWithMemexId } from "../db/connection.js";
import { app } from "../app.js";
import { docSections, documentVersions, documents, memexes, milestoneEvents, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import type { RequestCtx } from "../services/mutate.js";
import { addMilestoneSection, createMilestone, startMilestone } from "../services/milestones/index.js";
import { linkTag, seedSpec } from "../services/milestones/__test__/fixtures.js";

const AC_17 = "mindset-prod/memex-building-itself/specs/spec-608/acs/ac-17";
const run = crypto.randomUUID().slice(0, 8);

let owner: { id: string; bearer: string };
let ownerCtx: RequestCtx;
let ns: string;
let memexSlug: string;
let memexId: string;
let msSeq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

beforeAll(async () => {
  const [user] = await db
    .insert(users)
    .values({ email: `s608-need-routes-${run}@example.com`, name: "Need Routes Owner", emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  owner = { id: user.id, bearer: signSessionToken(user.id) };
  ownerCtx = { actorUserId: user.id, channel: "rest_ui" };
  const org = await createOrgForUser({ slug: `s608nr-${run}`, name: "Need Routes Co", userId: user.id });
  createdNamespaces.push(org.namespace.id);
  ns = org.namespace.slug;
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: org.namespace.id, slug: "main", name: "main", milestonesEnabled: true })
    .returning();
  memexId = memex.id;
  memexSlug = memex.slug;
});

afterAll(async () => {
  await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaces)).catch(() => {});
  await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

function post(path: string, body: unknown): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai", Authorization: `Bearer ${owner.bearer}` });
  return Promise.resolve(app.request(`/api/${ns}/${memexSlug}${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
}

/** A started milestone with one need section whose body has headings. */
async function startedWithSection() {
  msSeq += 1;
  const ms = await createMilestone(ownerCtx, memexId, {
    title: `Need routes ${msSeq}`,
    ownerUserId: owner.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `need-routes-${run}-${msSeq}` },
  });
  await linkTag(memexId, ms.tag.id, [(await seedSpec(memexId)).id]);
  await startMilestone(ownerCtx, memexId, ms.handle);
  const section = await runWithMemexId(memexId, async () =>
    addMilestoneSection(ownerCtx, memexId, ms.handle, {
      sectionType: "custom",
      title: "Use cases",
      content: "Intro\n\n## First\nOne\n\n## Second\nTwo",
    }),
  );
  return { ms, section };
}

const needRows = (milestoneId: string) =>
  db
    .select()
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, milestoneId), eq(milestoneEvents.kind, "need_edited")))
    .orderBy(milestoneEvents.createdAt, milestoneEvents.id);

describe("spec-608 ac-17: a milestone has no document versions", () => {
  it("POST /versions/doc/:docId refuses a milestone, cutting nothing and leaving its version alone", async () => {
    tagAc(AC_17);
    const { ms } = await startedWithSection();
    const res = await post(`/versions/doc/${ms.id}`, { name: "Sneaky", carryForward: [] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe(MILESTONE_ARCHIVE_ROUTE_CODE);
    expect(body.error).toContain(`${ms.handle} is a milestone, and a milestone has no document versions`);
    expect(await db.select().from(documentVersions).where(eq(documentVersions.docId, ms.id))).toEqual([]);
    const [doc] = await db.select({ version: documents.version }).from(documents).where(eq(documents.id, ms.id));
    expect(doc.version).toBe(1);
  });

  it("POST /versions/doc/:docId/rollback refuses a milestone before its auto-freeze, rewriting no section", async () => {
    tagAc(AC_17);
    const { ms, section } = await startedWithSection();
    const before = (await needRows(ms.id)).length;
    const res = await post(`/versions/doc/${ms.id}/rollback`, { sourceVersion: 1 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe(MILESTONE_ARCHIVE_ROUTE_CODE);
    expect(await db.select().from(documentVersions).where(eq(documentVersions.docId, ms.id))).toEqual([]);
    const [row] = await db.select().from(docSections).where(eq(docSections.id, section.id));
    expect(row.content).toBe("Intro\n\n## First\nOne\n\n## Second\nTwo");
    expect(await needRows(ms.id)).toHaveLength(before);
  });

  it("a Spec still cuts a version through the same route", async () => {
    tagAc(AC_17);
    const spec = await seedSpec(memexId);
    const res = await post(`/versions/doc/${spec.id}`, { name: "Spec v1", carryForward: [] });
    expect(res.status).toBe(201);
  });
});

describe("spec-608 ac-17: the split route records a started milestone's need edit", () => {
  it("POST /docs/sections/:sectionId/split threads the person's ctx: one need_edited row per part, rest_ui", async () => {
    tagAc(AC_17);
    const { ms, section } = await startedWithSection();
    const before = (await needRows(ms.id)).length;
    const res = await post(`/docs/sections/${section.id}/split`, {});
    expect(res.status).toBe(200);
    const parts = (await res.json()) as Array<{ id: string }>;
    expect(parts).toHaveLength(3);
    const added = (await needRows(ms.id)).slice(before);
    expect(added.map((r) => [r.channel, r.actorUserId, (r.toValue as { action: string }).action])).toEqual(
      parts.map(() => ["rest_ui", owner.id, "split"]),
    );
  });
});
