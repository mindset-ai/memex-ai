// spec-599 t-3 (dec-4, dec-6; ac-10, ac-14, ac-21) — the REST surface for archiving and
// restoring milestones and tags, through the full Hono app against a real Postgres
// (memexResolver → session → canWriteMemex → the switch → the body → the service):
//   - POST /milestones/:handle/archive and /restore each need a reason (400 without one);
//     who and how come from the session (rest_ui), never from the body (a stray key is a 400);
//   - GET /milestones/archived lists the archived milestones only; the live list leaves them
//     out; GET /:handle, /history and /burnup read an archived milestone, with its archive;
//   - POST /docs/tags/:tagId/archive and /restore (no reason), a milestone's tag refused;
//     GET /docs/tags leaves archived tags out unless ?archived=true;
//   - POST /docs/:id/tags refuses an archived tag (ac-11);
//   - another Memex's milestone or tag, and an outsider, are each the plain 404 (std-7);
//   - the generic document restore points a milestone at its own restore.
//
// Fixtures follow std-37: a fresh milestone or tag per case. Made-up names only (std-31).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ARCHIVE_ROUTE_CODE, TAG_MILESTONE_BOUND_CODE } from "@memex/shared";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db, runWithMemexId } from "../db/connection.js";
import { app } from "../app.js";
import { documents, milestoneEvents, tags } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { memexSlugsById } from "../mcp/refs.js";
import type { RequestCtx } from "../services/mutate.js";
import { getOrCreateTag, setTagOnDoc } from "../services/tags.js";
import { archiveMilestone, createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let base: string;
let otherBase: string;
let n = 0;

type Who = { id: string };

function call(who: Who, method: string, path: string, body?: unknown): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai", Authorization: `Bearer ${signSessionToken(who.id)}` });
  return Promise.resolve(
    app.request(`/api${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
  );
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

interface Ms {
  id: string;
  handle: string;
  tagId: string;
  title: string;
}

/** A started milestone of `memex` with one member Spec; archived by the page when asked. */
async function milestone(memex: MilestoneFixtureMemex, opts: { archived?: boolean } = {}): Promise<Ms> {
  n += 1;
  const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  const title = `Archive routes ${n}`;
  const ms = await createMilestone(ctx, memex.memexId, {
    title,
    ownerUserId: memex.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `archive-routes-${n}-${Date.now().toString(36)}` },
  });
  await linkTag(memex.memexId, ms.tag.id, [(await seedSpec(memex.memexId)).id]);
  await startMilestone(ctx, memex.memexId, ms.handle);
  if (opts.archived) await archiveMilestone(ctx, memex.memexId, ms.handle, "Shelved for next year");
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id, title };
}

async function carriedTag(memex: MilestoneFixtureMemex, label: string) {
  n += 1;
  const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  const tag = await runWithMemexId(memex.memexId, () => getOrCreateTag(ctx, memex.memexId, "area", `${label}-${n}`));
  const spec = await seedSpec(memex.memexId);
  await runWithMemexId(memex.memexId, () => setTagOnDoc(ctx, memex.memexId, spec.id, tag));
  return { tag, spec, name: `area::${label}-${n}` };
}

const archivedAt = async (memexId: string, docId: string) =>
  (await runWithMemexId(memexId, async () => db.select({ a: documents.archivedAt }).from(documents).where(eq(documents.id, docId))))[0].a;

const tagRow = async (memexId: string, tagId: string) =>
  (await runWithMemexId(memexId, async () => db.select().from(tags).where(eq(tags.id, tagId))))[0];

beforeAll(async () => {
  fx = await seedMilestoneMemex("s599t3rest");
  other = await seedMilestoneMemex("s599t3rest-other");
  const s = (await memexSlugsById(fx.memexId))!;
  const o = (await memexSlugsById(other.memexId))!;
  base = `/${s.namespace}/${s.memex}`;
  otherBase = `/${o.namespace}/${o.memex}`;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-599 ac-10, ac-21: archive and restore a milestone over REST", () => {
  it("archive refuses a missing reason, then archives with one", async () => {
    tagAc(AC(10));
    const ms = await milestone(fx);
    expect((await call(fx.actor, "POST", `${base}/milestones/${ms.handle}/archive`, {})).status).toBe(400);
    expect((await call(fx.actor, "POST", `${base}/milestones/${ms.handle}/archive`, { reason: "  " })).status).toBe(400);
    expect(await archivedAt(fx.memexId, ms.id)).toBeNull();
    const ok = await call(fx.actor, "POST", `${base}/milestones/${ms.handle}/archive`, { reason: "Shelved" });
    expect(ok.status).toBe(200);
    expect(await archivedAt(fx.memexId, ms.id)).not.toBeNull();
  });

  it("restore refuses a missing reason, then restores with one, stamped from the session (rest_ui)", async () => {
    tagAc(AC(10));
    tagAc(AC(21));
    const ms = await milestone(fx, { archived: true });
    expect((await call(fx.member, "POST", `${base}/milestones/${ms.handle}/restore`, {})).status).toBe(400);
    // Who and how are never read from the body: a stray key is refused, nothing written.
    const spoof = await call(fx.member, "POST", `${base}/milestones/${ms.handle}/restore`, {
      reason: "Back",
      actorUserId: fx.actor.id,
      channel: "mcp",
    });
    expect(spoof.status).toBe(400);
    expect(await archivedAt(fx.memexId, ms.id)).not.toBeNull();
    const ok = await call(fx.member, "POST", `${base}/milestones/${ms.handle}/restore`, { reason: "Back on the plan" });
    expect(ok.status).toBe(200);
    expect(await json(ok)).toMatchObject({ handle: ms.handle, stage: "in_progress" });
    expect(await archivedAt(fx.memexId, ms.id)).toBeNull();
    const [row] = await runWithMemexId(fx.memexId, async () =>
      db
        .select({ actorUserId: milestoneEvents.actorUserId, channel: milestoneEvents.channel, reason: milestoneEvents.reason })
        .from(milestoneEvents)
        .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "restored"))),
    );
    expect(row).toEqual({ actorUserId: fx.member.id, channel: "rest_ui", reason: "Back on the plan" });
  });

  it("an outsider, another Memex's path and a live milestone are each a 404; nothing is restored", async () => {
    tagAc(AC(21));
    const ms = await milestone(fx, { archived: true });
    expect((await call(fx.outsider, "POST", `${base}/milestones/${ms.handle}/restore`, { reason: "Why" })).status).toBe(404);
    const elsewhere = await milestone(other, { archived: true });
    // fx's member names other's archived milestone on fx's path: absent there.
    const cross = await call(fx.actor, "POST", `${base}/milestones/ms-99999/restore`, { reason: "Why" });
    expect(cross.status).toBe(404);
    expect((await call(fx.actor, "POST", `${otherBase}/milestones/${elsewhere.handle}/restore`, { reason: "Why" })).status).toBe(404);
    const live = await milestone(fx);
    expect((await call(fx.actor, "POST", `${base}/milestones/${live.handle}/restore`, { reason: "Why" })).status).toBe(404);
    expect(await archivedAt(fx.memexId, ms.id)).not.toBeNull();
    expect(await archivedAt(other.memexId, elsewhere.id)).not.toBeNull();
  });

  it("the generic document restore refuses a milestone and points at its own restore", async () => {
    tagAc(AC(14));
    const ms = await milestone(fx, { archived: true });
    const res = await call(fx.actor, "POST", `${base}/docs/${ms.id}/restore`, {});
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.code).toBe(MILESTONE_ARCHIVE_ROUTE_CODE);
    expect(body.error).toContain(`POST /milestones/${ms.handle}/restore`);
    expect(body.error).toContain("milestone(verb: 'restore')");
  });
});

describe("spec-599 ac-14, ac-21: archived milestones are read where asked for", () => {
  it("GET /milestones/archived lists only the archived, with the archive line; the live list leaves them out", async () => {
    tagAc(AC(14));
    const live = await milestone(fx);
    const shelved = await milestone(fx, { archived: true });
    const archived = await json(await call(fx.actor, "GET", `${base}/milestones/archived`));
    const items = archived.milestones as Array<{ handle: string; stage: string; archive: { text: string; byName: string } }>;
    expect(items.map((m) => m.handle)).toContain(shelved.handle);
    expect(items.map((m) => m.handle)).not.toContain(live.handle);
    const row = items.find((m) => m.handle === shelved.handle)!;
    expect(row.stage).toBe("in_progress");
    expect(row.archive.text).toContain(`by ${fx.actor.name}: Shelved for next year`);
    const list = await json(await call(fx.actor, "GET", `${base}/milestones`));
    expect((list.milestones as Array<{ handle: string }>).map((m) => m.handle)).not.toContain(shelved.handle);
  });

  // spec-599 t-4: the Milestones page's "Archived · n" tab reads n from the Priorities reply,
  // a count in the same statement as doneCount, so the page still loads with one request.
  it("GET /milestones carries archivedCount, this Memex's archived milestones only (ac-9)", async () => {
    tagAc(AC(9));
    const own = await seedMilestoneMemex("s599t4count");
    const s = (await memexSlugsById(own.memexId))!;
    const ownBase = `/${s.namespace}/${s.memex}`;
    const empty = await json(await call(own.actor, "GET", `${ownBase}/milestones`));
    expect(empty).toMatchObject({ milestones: [], doneCount: 0, archivedCount: 0 });

    await milestone(own);
    await milestone(own, { archived: true });
    await milestone(own, { archived: true });
    await milestone(other, { archived: true });
    const list = await json(await call(own.actor, "GET", `${ownBase}/milestones`));
    expect(list.archivedCount).toBe(2);
    expect(list.doneCount).toBe(0);
    expect((list.milestones as unknown[]).length).toBe(1);
  });

  it("GET /:handle, /history and /burnup read an archived milestone; another Memex's path is a 404", async () => {
    tagAc(AC(14));
    tagAc(AC(21));
    const shelved = await milestone(fx, { archived: true });
    const detail = await call(fx.actor, "GET", `${base}/milestones/${shelved.handle}`);
    expect(detail.status).toBe(200);
    expect(((await json(detail)).archived as { text: string }).text).toContain("Shelved for next year");
    expect((await call(fx.actor, "GET", `${base}/milestones/${shelved.handle}/history`)).status).toBe(200);
    const burnup = await call(fx.actor, "GET", `${base}/milestones/${shelved.handle}/burnup`);
    expect(burnup.status).toBe(200);
    expect((await json(burnup)).archived).toBeTruthy();
    const elsewhere = await milestone(other, { archived: true });
    expect((await call(fx.actor, "GET", `${otherBase}/milestones/${elsewhere.handle}`)).status).toBe(404);
    expect((await call(fx.outsider, "GET", `${base}/milestones/${shelved.handle}`)).status).toBe(404);
  });
});

describe("spec-599 ac-14, ac-21, ac-11: archive and restore a tag over REST", () => {
  it("archives with no reason, stamped from the session; GET /tags leaves it out unless ?archived=true; restore brings it back", async () => {
    tagAc(AC(14));
    tagAc(AC(21));
    const { tag } = await carriedTag(fx, "billing");
    const res = await call(fx.member, "POST", `${base}/docs/tags/${tag.id}/archive`, {});
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ changed: true });
    expect(JSON.stringify(body)).not.toContain("archivedByUserId");
    expect(await tagRow(fx.memexId, tag.id)).toMatchObject({ archivedByUserId: fx.member.id, archivedByName: fx.member.name });

    const live = (await json(await call(fx.actor, "GET", `${base}/docs/tags`))) as unknown as Array<{ id: string }>;
    expect(live.map((t) => t.id)).not.toContain(tag.id);
    const archived = (await json(await call(fx.actor, "GET", `${base}/docs/tags?archived=true`))) as unknown as Array<{ id: string; archivedAt: string | null }>;
    expect(archived.map((t) => t.id)).toContain(tag.id);
    expect(archived.every((t) => t.archivedAt !== null)).toBe(true);
    expect((await call(fx.actor, "GET", `${base}/docs/tags?archived=maybe`)).status).toBe(400);

    const restored = await call(fx.member, "POST", `${base}/docs/tags/${tag.id}/restore`, {});
    expect(restored.status).toBe(200);
    expect((await tagRow(fx.memexId, tag.id)).archivedAt).toBeNull();
  });

  it("a body naming who or how is refused; a milestone's tag is refused naming the milestone", async () => {
    tagAc(AC(21));
    const { tag } = await carriedTag(fx, "spoof");
    expect((await call(fx.member, "POST", `${base}/docs/tags/${tag.id}/archive`, { actorUserId: fx.actor.id })).status).toBe(400);
    expect((await tagRow(fx.memexId, tag.id)).archivedAt).toBeNull();
    const ms = await milestone(fx);
    const bound = await call(fx.actor, "POST", `${base}/docs/tags/${ms.tagId}/archive`, {});
    expect(bound.status).toBe(400);
    const b = await json(bound);
    expect(b.code).toBe(TAG_MILESTONE_BOUND_CODE);
    expect(b.error).toContain(ms.handle);
  });

  it("another Memex's tag, a malformed id and an outsider are each a 404; nothing is archived", async () => {
    tagAc(AC(21));
    const { tag } = await carriedTag(other, "elsewhere");
    expect((await call(fx.actor, "POST", `${base}/docs/tags/${tag.id}/archive`, {})).status).toBe(404);
    expect((await call(fx.actor, "POST", `${base}/docs/tags/not-a-uuid/archive`, {})).status).toBe(404);
    expect((await call(fx.outsider, "POST", `${otherBase}/docs/tags/${tag.id}/archive`, {})).status).toBe(404);
    expect((await tagRow(other.memexId, tag.id)).archivedAt).toBeNull();
  });

  it("POST /docs/:id/tags refuses an archived tag with words pointing to restore", async () => {
    tagAc(AC(11));
    const { tag, name } = await carriedTag(fx, "shelved");
    expect((await call(fx.actor, "POST", `${base}/docs/tags/${tag.id}/archive`, {})).status).toBe(200);
    const target = await seedSpec(fx.memexId);
    const res = await call(fx.actor, "POST", `${base}/docs/${target.id}/tags`, { tags: [name] });
    expect(res.status).toBe(400);
    expect(String((await json(res)).error)).toMatch(/archived.*restore/i);
  });
});
