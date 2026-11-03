// spec-590 t-8 — the tag service's milestone integration, driven through every route
// that writes tags: the MCP `spec update` handler (tags / removeTags), the REST attach
// and remove the TagPicker calls, and catalogue rename and delete over REST and the MCP
// `tag` / `tag_delete` tools. Each route must:
//   - record the scope change (spec_joined / spec_left, attributed to the route's actor
//     and channel) — ac-23, ac-8;
//   - refuse deleting a bound tag or renaming it out of the milestone tag group, naming
//     the milestone — ac-30, ac-11;
//   - place a joining Spec after the milestone's last Spec, and surface the std-53
//     warning in its reply when that placement fails — ac-35.
//
// The service-level detail (bus keys, displacement, concurrency, module shape) is
// covered in services/tags-milestones.spec-590.integration.test.ts; this file proves the
// routes reach it and carry its outcome back. Fixtures follow std-37: a unique user, org
// and Memex per file run, fresh milestones and Specs per case, and the placeSpecs stub
// reset in `finally`.
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { compareBoardOrder } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";

// Force AUTH-mode session middleware so the Bearer token is honoured (else dev mode
// resolves every request to the dev user). Mirrors tag-attribution.spec-590.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

// placeSpecs is stubbed only to FORCE a placement failure; otherwise it is the real one.
const placement = vi.hoisted(() => ({ fail: false }));
vi.mock("../services/board-placement.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/board-placement.js")>();
  return {
    ...real,
    placeSpecs: (...args: Parameters<typeof real.placeSpecs>) =>
      placement.fail ? Promise.reject(new Error("placement stub: forced failure")) : real.placeSpecs(...args),
  };
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, milestoneEvents, namespaces, tags, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { listDocTags, setTagOnDoc } from "../services/tags.js";
import { archiveMilestone, createMilestone } from "../services/milestones/index.js";
import { parseRef } from "../services/refs.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { toolSpecs, type ToolCtx } from "../agent/tool-specs.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const ACTOR_NAME = "Tag Milestones Fixture";
const memexSlug = "main";

let userId: string;
let bearer: string;
let nsSlug: string;
let memexId: string;
let valueSeq = 0;
const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

beforeAll(async () => {
  const email = `s590-tagms-${crypto.randomUUID()}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ email, name: ACTOR_NAME, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  userId = user.id;
  bearer = signSessionToken(user.id);
  const created = await createOrgForUser({
    slug: `s590tm-${user.id.slice(0, 8)}`,
    name: "Tag Milestones Co",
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

function rest(method: string, path: string, body?: unknown): Promise<Response> {
  const headers = new Headers({
    Authorization: `Bearer ${bearer}`,
    "Content-Type": "application/json",
    Host: "memex.ai",
  });
  return Promise.resolve(
    app.request(`/api/${nsSlug}/${memexSlug}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

// The MCP ToolCtx as the MCP surface builds it: the actor's id and channel.
function mcpCtx(): ToolCtx {
  return {
    userId,
    channel: "mcp",
    resolveMemexFromEntity: async () => memexId,
    resolveMemex: async () => memexId,
    resolveRef: async (ref: string) => {
      const parsed = parseRef(ref);
      if (!parsed.ok) throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
      const result = await resolveCanonicalRef(parsed.ref);
      if ("redirected" in result) throw new ValidationError(`Ref redirected: "${ref}".`);
      if ("notFound" in result) throw new NotFoundError(`Ref "${ref}" not found (${result.reason})`);
      if ("archivedDoc" in result) throw new NotFoundError(`Ref "${ref}" not found.`);
      const entity = result.entity;
      const doc = "doc" in entity ? entity.doc : entity.row;
      if (doc.memexId !== memexId) throw new NotFoundError(`Ref "${ref}" not found.`);
      return {
        entity,
        memexId: doc.memexId,
        doc,
        slugs: { namespace: parsed.ref.namespace, memex: parsed.ref.memex },
      };
    },
    workspaceUrl: async () => "",
    verbose: false,
  };
}

function tool(name: string) {
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec) throw new Error(`${name} tool not found`);
  return spec;
}

async function makeSpec(title: string): Promise<{ id: string; handle: string; ref: string }> {
  const doc = await createDocDraft(memexId, title, "Tag milestones fixture.", "spec");
  return { id: doc.id, handle: doc.handle, ref: `${nsSlug}/${memexSlug}/specs/${doc.handle}` };
}

async function milestone() {
  const value = `route-${++valueSeq}`;
  const created = await createMilestone({ actorUserId: userId, channel: "rest_ui" }, memexId, {
    title: `Milestone ${value}`,
    ownerUserId: userId,
    tag: { kind: "new", value },
  });
  const [tag] = await db.select().from(tags).where(eq(tags.id, created.tag.id));
  return { id: created.id, handle: created.handle, tag, label: `milestone::${value}` };
}

async function scopeRows(specId: string) {
  return db
    .select({
      kind: milestoneEvents.kind,
      milestoneId: milestoneEvents.milestoneId,
      actorUserId: milestoneEvents.actorUserId,
      actorName: milestoneEvents.actorName,
      channel: milestoneEvents.channel,
    })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.specId, specId), inArray(milestoneEvents.kind, ["spec_joined", "spec_left"])))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

const attributed = (channel: string) => ({ actorUserId: userId, actorName: ACTOR_NAME, channel });

async function boardHandles(ids: readonly string[]): Promise<string[]> {
  const rows = await db
    .select({ id: documents.id, handle: documents.handle, boardKey: documents.boardKey })
    .from(documents)
    .where(inArray(documents.id, [...ids]));
  return rows
    .map((r) => ({ id: r.id, handle: r.handle, boardKey: r.boardKey as string }))
    .sort(compareBoardOrder)
    .map((r) => r.handle);
}

/** Run `work` with placeSpecs forced to fail and console.error silenced; restored after. */
async function withFailingPlacement<T>(work: () => Promise<T>): Promise<T> {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  placement.fail = true;
  try {
    return await work();
  } finally {
    placement.fail = false;
    logged.mockRestore();
  }
}

describe("MCP spec update records scope changes (ac-23, ac-8)", () => {
  it("tags: joins the milestone, attributed to the MCP actor; removeTags: leaves it", async () => {
    tagAc(AC(23));
    tagAc(AC(8));
    tagAc(AC(3));
    const ms = await milestone();
    const spec = await makeSpec("MCP join");

    const joined = await tool("spec").handler({ verb: "update", ref: spec.ref, tags: [ms.label] }, mcpCtx());
    expect(joined).toContain("updated");
    expect(joined).not.toContain("⚠");
    await tool("spec").handler({ verb: "update", ref: spec.ref, removeTags: [ms.label] }, mcpCtx());

    expect(await scopeRows(spec.id)).toEqual([
      { kind: "spec_joined", milestoneId: ms.id, ...attributed("mcp") },
      { kind: "spec_left", milestoneId: ms.id, ...attributed("mcp") },
    ]);
  });

  // Not tagged to ac-3: this move carries no reason, and ac-3's "moves only with a
  // reason" is the surface's to enforce (spec-590 dec-15). It proves ac-23 only.
  it("tagging a Spec into another milestone moves it: spec_left on the old one, spec_joined on the new", async () => {
    tagAc(AC(23));
    const from = await milestone();
    const to = await milestone();
    const spec = await makeSpec("MCP move");
    await tool("spec").handler({ verb: "update", ref: spec.ref, tags: [from.label] }, mcpCtx());

    await tool("spec").handler({ verb: "update", ref: spec.ref, tags: [to.label] }, mcpCtx());

    expect((await listDocTags(memexId, spec.id)).map((t) => t.id)).toEqual([to.tag.id]);
    const moved = (await scopeRows(spec.id)).slice(1);
    expect(moved.map((r) => `${r.kind}:${r.milestoneId}`).sort()).toEqual(
      [`spec_joined:${to.id}`, `spec_left:${from.id}`].sort(),
    );
    for (const row of moved) expect(row).toMatchObject(attributed("mcp"));
  });
});

describe("REST attach and remove record scope changes (ac-23)", () => {
  it("POST /docs/:id/tags joins and POST /docs/:id/tags/remove leaves, attributed to rest_ui", async () => {
    tagAc(AC(23));
    tagAc(AC(8));
    const ms = await milestone();
    const spec = await makeSpec("REST join");

    const attach = await rest("POST", `/docs/${spec.id}/tags`, { tags: [ms.label] });
    expect(attach.status).toBe(200);
    const body = (await attach.json()) as Record<string, unknown>;
    expect(body.warnings).toBeUndefined();
    const remove = await rest("POST", `/docs/${spec.id}/tags/remove`, { tagId: ms.tag.id });
    expect(remove.status).toBe(200);

    expect(await scopeRows(spec.id)).toEqual([
      { kind: "spec_joined", milestoneId: ms.id, ...attributed("rest_ui") },
      { kind: "spec_left", milestoneId: ms.id, ...attributed("rest_ui") },
    ]);
  });
});

describe("catalogue rename and delete guard a bound tag (ac-30, ac-11)", () => {
  it("REST: DELETE of a bound tag is 400 naming the milestone (archived too); PATCH out of the group is refused, within it allowed", async () => {
    tagAc(AC(30));
    tagAc(AC(11));
    const ms = await milestone();
    const spec = await makeSpec("REST guard");
    await setTagOnDoc({ actorUserId: userId, channel: "rest_ui" }, memexId, spec.id, ms.tag);

    const del = await rest("DELETE", `/docs/tags/${ms.tag.id}`);
    expect(del.status).toBe(400);
    expect(JSON.stringify(await del.json())).toContain(ms.handle);

    const out = await rest("PATCH", `/docs/tags/${ms.tag.id}`, { scope: "release", value: ms.tag.value });
    expect(out.status).toBe(400);
    expect(JSON.stringify(await out.json())).toContain(ms.handle);

    const within = await rest("PATCH", `/docs/tags/${ms.tag.id}`, { scope: "milestone", value: `${ms.tag.value}-v2` });
    expect(within.status).toBe(200);
    expect((await listDocTags(memexId, spec.id)).map((t) => t.id)).toEqual([ms.tag.id]);

    await archiveMilestone({ actorUserId: userId, channel: "rest_ui" }, memexId, ms.handle, "Archived in a test");
    const archived = await rest("DELETE", `/docs/tags/${ms.tag.id}`);
    expect(archived.status).toBe(400);
    expect(JSON.stringify(await archived.json())).toContain(ms.handle);
  });

  it("MCP: tag rename out of the group and tag_delete are refused naming the milestone, also with Milestones off", async () => {
    tagAc(AC(30));
    const ms = await milestone();
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, memexId));
    try {
      const rename = tool("tag").handler({ verb: "rename", tag: ms.label, newTag: `release::${ms.tag.value}` }, mcpCtx());
      await expect(rename).rejects.toThrow(ms.handle);
      await expect(tool("tag_delete").handler({ tag: ms.label }, mcpCtx())).rejects.toThrow(ms.handle);
    } finally {
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, memexId));
    }
    const [still] = await db.select().from(tags).where(eq(tags.id, ms.tag.id));
    expect(still).toMatchObject({ scope: "milestone", value: ms.tag.value });
  });
});

describe("join placement on the routes (ac-35)", () => {
  it("MCP spec update places a joining Spec directly after the milestone's last Spec", async () => {
    tagAc(AC(35));
    const ms = await milestone();
    const first = await makeSpec("Placement first");
    const last = await makeSpec("Placement last");
    const joiner = await makeSpec("Placement joiner");
    const outside = await makeSpec("Placement outside");
    for (const s of [first, last]) {
      await tool("spec").handler({ verb: "update", ref: s.ref, tags: [ms.label] }, mcpCtx());
    }
    // Put the joiner at the top of the board, so landing after `last` is a real move.
    await tool("spec").handler({ verb: "place", ref: joiner.ref, top: true }, mcpCtx());

    await tool("spec").handler({ verb: "update", ref: joiner.ref, tags: [ms.label] }, mcpCtx());

    const order = await boardHandles([first.id, last.id, joiner.id, outside.id]);
    expect(order.indexOf(joiner.handle)).toBe(order.indexOf(last.handle) + 1);
    expect(order.indexOf(first.handle)).toBeLessThan(order.indexOf(last.handle));
  });

  it("a Spec created after the milestone's Specs starts at the top of its column (spec-455 t-9), and joining still lands it after the last", async () => {
    tagAc(AC(35));
    const ms = await milestone();
    const first = await makeSpec("Newest-first member one");
    const last = await makeSpec("Newest-first member two");
    for (const s of [first, last]) {
      await tool("spec").handler({ verb: "update", ref: s.ref, tags: [ms.label] }, mcpCtx());
    }
    // Created with no key: 0165's trigger puts it at the top of the Draft column, above
    // both members — the opposite end from where a new Spec landed before spec-455 t-9.
    const newcomer = await makeSpec("Newest-first newcomer");
    const before = await boardHandles([first.id, last.id, newcomer.id]);
    expect(before.indexOf(newcomer.handle)).toBeLessThan(before.indexOf(first.handle));

    await tool("spec").handler({ verb: "update", ref: newcomer.ref, tags: [ms.label] }, mcpCtx());

    const after = await boardHandles([first.id, last.id, newcomer.id]);
    expect(after).toEqual([first.handle, last.handle, newcomer.handle]);
  });

  it("a failed placement: the MCP reply says updated, then the warning naming `spec place`; the tag stands", async () => {
    tagAc(AC(35));
    const ms = await milestone();
    const member = await makeSpec("Failure member");
    const joiner = await makeSpec("Failure joiner MCP");
    await tool("spec").handler({ verb: "update", ref: member.ref, tags: [ms.label] }, mcpCtx());

    const reply = await withFailingPlacement(() =>
      tool("spec").handler({ verb: "update", ref: joiner.ref, tags: [ms.label] }, mcpCtx()),
    );

    expect(reply).toMatch(new RegExp(`^ref: \\S+ updated\\. \\(tagged ${ms.label}\\)`));
    // std-53 cl-3..5: the outcome, the negative retry instruction, then a repair the
    // caller can make as written (canonical refs — `spec place` refuses bare handles).
    const home = `${nsSlug}/${memexSlug}`;
    const expected =
      `\n\nTagged: ${joiner.handle} joined milestone ${ms.handle}, but it could not be placed after ` +
      `${member.handle} on the board, so it keeps its old place there. ⚠️ The tag and the join are saved — ` +
      "do not apply the tag again. To fix the order, call " +
      `spec(verb: "place", ref: "${home}/specs/${joiner.handle}", after: "${home}/specs/${member.handle}"), ` +
      `or drag ${joiner.handle} below ${member.handle} on the board.`;
    expect(reply.slice(reply.length - expected.length)).toBe(expected);
    expect((await listDocTags(memexId, joiner.id)).map((t) => t.id)).toEqual([ms.tag.id]);
    expect((await scopeRows(joiner.id)).map((r) => r.kind)).toEqual(["spec_joined"]);

    // The repair, fed verbatim to the real `spec place` handler, succeeds.
    const call = reply.match(/spec\(verb: "place", ref: "([^"]+)", after: "([^"]+)"\)/);
    expect(call).not.toBeNull();
    const [, ref, after] = call as RegExpMatchArray;
    const placed = await tool("spec").handler({ verb: "place", ref, after }, mcpCtx());
    expect(placed).toMatch(new RegExp(`placed \\S*${joiner.handle} directly after \\S*${member.handle}\\b`));
    expect(await boardHandles([member.id, joiner.id])).toEqual([member.handle, joiner.handle]);
  });

  it("a failed placement: the REST attach succeeds with the tags and a `warnings` list", async () => {
    tagAc(AC(35));
    const ms = await milestone();
    const member = await makeSpec("Failure member REST");
    const joiner = await makeSpec("Failure joiner REST");
    await rest("POST", `/docs/${member.id}/tags`, { tags: [ms.label] });

    const res = await withFailingPlacement(() => rest("POST", `/docs/${joiner.id}/tags`, { tags: [ms.label] }));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { applied: Array<Record<string, unknown>>; tags: unknown[]; warnings?: string[] };
    expect(body.applied.map((t) => t.id)).toEqual([ms.tag.id]);
    expect(body.applied[0]).not.toHaveProperty("placementWarning");
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings?.[0]).toMatch(new RegExp(`^Tagged: ${joiner.handle} joined milestone ${ms.handle}`));
    expect(body.warnings?.[0]).toContain(`after ${member.handle}`);
    expect((await scopeRows(joiner.id)).map((r) => r.kind)).toEqual(["spec_joined"]);
  });
});
