// spec-590 t-5 (dec-9 §3, std-32 cl-8) — tag attach and remove are attributed on every
// route. Before this, the MCP path handed the tags service `{channel, userId}` (userId
// is not a RequestCtx field) and the REST routes handed it `{channel:'rest_ui'}` only,
// so the activity_log row each tag write produced had a NULL actor_user_id and
// actor_name, which std-32 cl-8 calls a defect.
//
// Drives the real surfaces end to end against Postgres: the MCP `spec update` handler
// (toolSpecs) and the fully-assembled Hono app over HTTP with a bearer session, with the
// real activity-log sink subscribed. Every document/updated row a tag write leaves for
// the Spec must carry actor_user_id, actor_name and channel.
//
// UNTAGGED on purpose: no spec-590 AC states tag attach/remove attribution on its own
// (ac-23 covers the spec_joined / spec_left milestone events t-8 adds, not this), so
// tagging one here would claim coverage this file does not prove. Fixtures follow
// std-37: a unique user, org and Memex per file run, a fresh Spec per case.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

// Force AUTH-mode session middleware so the Bearer token is honoured (else dev mode
// resolves every request to the dev user). Mirrors documents.tag-curation.spec-418.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { activityLog, memexes, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { getOrCreateTag, setTagOnDoc, listDocTags, applyTagString } from "../services/tags.js";
import { startActivityLogSink, _stopActivityLogSink } from "../services/activity-log.js";
import { parseRef } from "../services/refs.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { toolSpecs, type ToolCtx } from "../agent/tool-specs.js";

const ACTOR_NAME = "Tag Attribution Fixture";
const memexSlug = "main";

let userId: string;
let bearer: string;
let nsSlug: string;
let memexId: string;
const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

beforeAll(async () => {
  startActivityLogSink();
  const email = `s590-tagattr-${crypto.randomUUID()}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ email, name: ACTOR_NAME, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  userId = user.id;
  bearer = signSessionToken(user.id);
  const created = await createOrgForUser({
    slug: `s590ta-${user.id.slice(0, 8)}`,
    name: "Tag Attribution Co",
    userId: user.id,
  });
  createdNamespaceIds.push(created.namespace.id);
  nsSlug = created.namespace.slug;
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: memexSlug, name: "Main" })
    .returning();
  memexId = memex.id;
});

afterAll(async () => {
  _stopActivityLogSink();
  if (memexId) await db.delete(activityLog).where(eq(activityLog.memexId, memexId)).catch(() => {});
  if (createdNamespaceIds.length) {
    // Deleting a namespace cascades to org / memex / membership / tags / docs.
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

function rest(path: string, body: unknown): Promise<Response> {
  const headers = new Headers({
    Authorization: `Bearer ${bearer}`,
    "Content-Type": "application/json",
    Host: "memex.ai",
  });
  return Promise.resolve(
    app.request(`/api/${nsSlug}/${memexSlug}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

// The MCP ToolCtx as the MCP surface builds it: the actor's id and channel, and NO
// display name (reqCtx leaves the name for the service to resolve).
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

function specTool() {
  const spec = toolSpecs.find((s) => s.name === "spec");
  if (!spec) throw new Error("spec tool not found");
  return spec;
}

async function makeSpec(title: string): Promise<{ id: string; ref: string }> {
  const doc = await createDocDraft(memexId, title, "Tag attribution fixture.", "spec");
  return { id: doc.id, ref: `${nsSlug}/${memexSlug}/specs/${doc.handle}` };
}

type Row = { actorUserId: string | null; actorName: string | null; channel: string };

async function readTagRows(docId: string): Promise<Row[]> {
  return db
    .select({
      actorUserId: activityLog.actorUserId,
      actorName: activityLog.actorName,
      channel: activityLog.channel,
    })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.briefId, docId),
        eq(activityLog.entity, "document"),
        eq(activityLog.action, "updated"),
      ),
    );
}

/** The document/updated rows for the Spec, once exactly `n` have landed: the sink
 *  persists on a detached promise, so poll until `n` arrive, then settle briefly and
 *  read again so a late extra row fails the count instead of slipping past it. Fails
 *  loudly instead of judging an empty set. */
async function tagRows(docId: string, n: number, timeoutMs = 5000): Promise<Row[]> {
  const start = Date.now();
  let rows: Row[] = [];
  while (Date.now() - start < timeoutMs) {
    rows = await readTagRows(docId);
    if (rows.length >= n) {
      await new Promise((r) => setTimeout(r, 250));
      const settled = await readTagRows(docId);
      expect(settled).toHaveLength(n);
      return settled;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`tagRows: ${rows.length} of ${n} document/updated rows for ${docId} after ${timeoutMs}ms`);
}

function expectAttributed(rows: Row[], channel: string): void {
  for (const row of rows) {
    expect(row).toEqual({ actorUserId: userId, actorName: ACTOR_NAME, channel });
  }
}

describe("spec-590 t-5: tag attach and remove are attributed over MCP", () => {
  it("spec update tags → the activity row carries actor_user_id, actor_name and channel 'mcp'", async () => {
    const spec = await makeSpec("MCP attach");
    await specTool().handler({ verb: "update", ref: spec.ref, tags: ["milestone::mcp-a"] }, mcpCtx());
    expectAttributed(await tagRows(spec.id, 1), "mcp");
  });

  it("spec update removeTags → the activity row carries actor_user_id, actor_name and channel 'mcp'", async () => {
    const spec = await makeSpec("MCP remove");
    const t = await getOrCreateTag({ channel: "server" }, memexId, "milestone", "mcp-r");
    await setTagOnDoc({ channel: "server" }, memexId, spec.id, t);
    await tagRows(spec.id, 1); // the unattributed seed row lands first; judge only what follows
    await db.delete(activityLog).where(eq(activityLog.briefId, spec.id));

    await specTool().handler(
      { verb: "update", ref: spec.ref, removeTags: ["milestone::mcp-r"] },
      mcpCtx(),
    );
    expect(await listDocTags(memexId, spec.id)).toEqual([]);
    expectAttributed(await tagRows(spec.id, 1), "mcp");
  });
});

describe("spec-590 t-5: tag attach and remove are attributed over REST", () => {
  it("POST /docs/:id/tags → the activity row carries actor_user_id, actor_name and channel 'rest_ui'", async () => {
    const spec = await makeSpec("REST attach");
    const res = await rest(`/docs/${spec.id}/tags`, { tags: ["milestone::rest-a"] });
    expect(res.status).toBe(200);
    expectAttributed(await tagRows(spec.id, 1), "rest_ui");
  });

  it("POST /docs/:id/tags/remove → the activity row carries actor_user_id, actor_name and channel 'rest_ui'", async () => {
    const spec = await makeSpec("REST remove");
    const t = await getOrCreateTag({ channel: "server" }, memexId, "milestone", "rest-r");
    await setTagOnDoc({ channel: "server" }, memexId, spec.id, t);
    await tagRows(spec.id, 1);
    await db.delete(activityLog).where(eq(activityLog.briefId, spec.id));

    const res = await rest(`/docs/${spec.id}/tags/remove`, { tagId: t.id });
    expect(res.status).toBe(200);
    expect(await listDocTags(memexId, spec.id)).toEqual([]);
    expectAttributed(await tagRows(spec.id, 1), "rest_ui");
  });
});

// spec-590 t-5 review (MEDIUM 1): an actor id that names no user must degrade to an
// unattributed row, never lose the row. activity_log.actor_user_id is an FK to users, so
// carrying the phantom id onto the event made the sink's insert fail (swallowed), and
// the tag write vanished from the timeline. Mirrors resolveActorColumns.
describe("spec-590 t-5: an unknown actor id still leaves an activity row", () => {
  it("a tag attach whose actor id names no user writes a row with a NULL actor and the channel", async () => {
    const spec = await makeSpec("Phantom actor");
    await applyTagString(
      { actorUserId: crypto.randomUUID(), channel: "mcp" },
      memexId,
      spec.id,
      "milestone::phantom",
    );
    expect(await tagRows(spec.id, 1)).toEqual([{ actorUserId: null, actorName: null, channel: "mcp" }]);
  });
});
