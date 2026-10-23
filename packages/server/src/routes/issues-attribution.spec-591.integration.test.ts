// spec-591 t-4 (dec-8, std-32) — every issue status change or promotion records WHO
// and HOW on the activity it emits, whatever the surface: the REST status route, MCP
// `issue resolve` and create_doc's `promoteFromIssueRef`. The issues table has no actor
// columns, so the attribution is the mutate() event's (activity_log's) actor + channel.
// Sign-off's own issue writes are pinned in settle-issue.spec-591.integration.test.ts.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  // Auth-mode session middleware, so a per-user Bearer is honoured (as issues-list does).
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { app } from "../app.js";
import { db } from "../db/connection.js";
import { documents, issues, memexes } from "../db/schema.js";
import { bus, type ChangeEvent } from "../services/bus.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { createIssue } from "../services/issues.js";
import { upsertUserByEmail } from "../services/users.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { parseRef } from "../services/refs.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { toolSpecs, type ToolCtx } from "../agent/tool-specs.js";

const AC_20 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-20";

let memexId: string;
let nsSlug: string;
let devUser: { id: string; name: string | null };
let bearer: string;
let specId: string;
let specHandle: string;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  const made = await makeTestMemexWithDevAdmin("s591iat");
  memexId = made.memexId;
  nsSlug = made.slug;
  const dev = await upsertUserByEmail("dev@memex.ai");
  devUser = { id: dev.id, name: dev.name ?? null };
  bearer = signSessionToken(dev.id);
  const spec = await createDocDraft(memexId, "Attribution spec", "Issue writes carry their actor.", "spec");
  specId = spec.id;
  specHandle = spec.handle;
  await updateDocStatus(memexId, spec.id, "build");
  unsubscribe = bus.subscribe({ memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
});

afterAll(async () => {
  unsubscribe();
  await db.delete(issues).where(eq(issues.memexId, memexId)).catch(() => {});
  await db.delete(documents).where(eq(documents.memexId, memexId)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

async function openIssue(title: string) {
  return createIssue({ memexId, docId: specId, title, body: "x", type: "todo" });
}

function issueUpdates(): ChangeEvent[] {
  return captured.filter((e) => e.entity === "issue" && e.action === "updated");
}

function mcpCtx(): ToolCtx {
  return {
    userId: devUser.id,
    channel: "mcp",
    resolveMemexFromEntity: async () => memexId,
    resolveMemex: async () => memexId,
    resolveRef: async (ref: string) => {
      const parsed = parseRef(ref);
      if (!parsed.ok) throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
      const result = await resolveCanonicalRef(parsed.ref);
      if ("redirected" in result || "notFound" in result || "archivedDoc" in result) {
        throw new NotFoundError(`Ref "${ref}" not found.`);
      }
      const entity = result.entity;
      const doc = "doc" in entity ? entity.doc : entity.row;
      return { entity, memexId, doc, slugs: { namespace: parsed.ref.namespace, memex: parsed.ref.memex } };
    },
    workspaceUrl: async () => "",
    verbose: false,
  };
}

function tool(name: string) {
  const spec = toolSpecs.find((s) => s.name === name);
  if (!spec) throw new Error(`tool ${name} not found`);
  return spec;
}

const issueRef = (seq: number) => `${nsSlug}/main/specs/${specHandle}/issues/issue-${seq}`;

describe("issue writes record their actor and channel on every surface (ac-20)", () => {
  it("REST POST /issues/:id/status attributes the change to the signed-in user, channel rest_ui", async () => {
    tagAc(AC_20);
    const issue = await openIssue("REST status");

    const res = await app.request(`/api/${nsSlug}/main/issues/${issue.id}/status`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });

    expect(res.status).toBe(200);
    expect(issueUpdates()).toEqual([
      expect.objectContaining({ docId: specId, actorUserId: devUser.id, channel: "rest_ui" }),
    ]);
  });

  it("MCP issue(verb: 'resolve') attributes the change to the agent's user, channel mcp", async () => {
    tagAc(AC_20);
    const issue = await openIssue("MCP resolve");

    await tool("issue").handler({ verb: "resolve", ref: issueRef(issue.seq), resolution: "wont_fix" }, mcpCtx());

    const [row] = await db.select().from(issues).where(eq(issues.id, issue.id));
    expect(row.status).toBe("wont_fix");
    expect(issueUpdates()).toEqual([
      expect.objectContaining({ docId: specId, actorUserId: devUser.id, channel: "mcp" }),
    ]);
  });

  it("create_doc with promoteFromIssueRef attributes the issue's promotion, channel mcp", async () => {
    tagAc(AC_20);
    const issue = await openIssue("Promote me");

    await tool("create_doc").handler(
      { title: "Promoted from an issue", promoteFromIssueRef: issueRef(issue.seq) },
      mcpCtx(),
    );

    const [row] = await db.select().from(issues).where(eq(issues.id, issue.id));
    expect(row.status).toBe("converted");
    expect(row.promotedDocId).not.toBeNull();
    expect(issueUpdates()).toEqual([
      expect.objectContaining({ docId: specId, actorUserId: devUser.id, channel: "mcp" }),
    ]);
  });
});
