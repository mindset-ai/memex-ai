// spec-630: the coding agent's real paths. An MCP tool call and a real test-event POST,
// through their own handlers, against a cut-down Memex.

import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { MemexFeatureState } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, users } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { testEventsRouter } from "../routes/test-events.js";
import { createDocDraft } from "./documents.js";
import { mintEmissionKey } from "./emission-keys.js";
import { drainAllPending } from "./test-event-drain.js";
import { initialiseCutDownFeatures, setFeatureEnabled, startMemexFeatureTriggers } from "./memex-features.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

let userId: string;
let namespaceId: string;
let nsSlug: string;
let stopTriggers: () => void;

async function callTool(tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

async function newMemex(slug: string): Promise<{ memexId: string; ref: string }> {
  const [memex] = await db.insert(memexes).values({ namespaceId, slug, name: slug }).returning();
  await initialiseCutDownFeatures(memex.id, { channel: "server" });
  return { memexId: memex.id, ref: `${nsSlug}/${slug}` };
}

async function stateOf(memexId: string): Promise<MemexFeatureState> {
  const [row] = await db.select({ s: memexes.featureState }).from(memexes).where(eq(memexes.id, memexId));
  return row.s as MemexFeatureState;
}

beforeAll(async () => {
  stopTriggers = startMemexFeatureTriggers();
  const [user] = await db
    .insert(users)
    .values({ email: `s630-agent-${crypto.randomUUID()}@example.com`, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  userId = user.id;
  nsSlug = `s630a-${crypto.randomUUID().slice(0, 8)}`;
  const [ns] = await db.insert(namespaces).values({ slug: nsSlug, kind: "org" }).returning();
  namespaceId = ns.id;
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: "Agent Org" }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "administrator" });
});
afterAll(async () => {
  stopTriggers();
  await db.delete(namespaces).where(eq(namespaces.id, namespaceId)).catch(() => {});
  await db.delete(users).where(eq(users.id, userId)).catch(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("MCP against a cut-down Memex", () => {
  it("a switched-off feature blocks no tool, and using the tool turns it on when not refused by an admin", async () => {
    tagAc(AC(6));
    tagAc(AC(11));
    tagAc(AC(8));
    const { memexId, ref } = await newMemex("off");
    await runWithMemexId(memexId, () => createDocDraft(memexId, "Host Spec", "Why"));
    await setFeatureEnabled(memexId, "issues", false, { channel: "rest_ui" });

    const refused = await callTool("issue", {
      verb: "register",
      spec_ref: `${ref}/specs/spec-1`,
      title: "Found by the agent",
      body: "Details",
      type: "bug",
    });
    expect(refused.isError).toBeFalsy();
    await new Promise((r) => setTimeout(r, 100));
    expect((await stateOf(memexId)).features.issues).toBeUndefined();

    await callTool("issue", {
      verb: "register",
      spec_ref: `${ref}/specs/spec-1`,
      title: "Another",
      body: "Details",
      type: "todo",
    });
    await setFeatureEnabled(memexId, "issues", true, { channel: "rest_ui" });
    expect((await stateOf(memexId)).features.issues?.via).toBe("manual");
  });

  it("an agent's Issue and first document turn features on", async () => {
    tagAc(AC(2));
    tagAc(AC(8));
    tagAc(AC(9));
    const { memexId, ref } = await newMemex("on");
    const created = await callTool("create_doc", {
      memex: ref,
      title: "Written by the agent",
      purpose: "Why it exists",
      docType: "spec",
    });
    expect(created.isError).toBeFalsy();
    await vi.waitFor(async () => {
      expect((await stateOf(memexId)).features.trails?.via).toBe("unlocked");
    });
    await callTool("issue", { verb: "register", spec_ref: `${ref}/specs/spec-1`, title: "T", body: "B", type: "bug" });
    await vi.waitFor(async () => {
      expect((await stateOf(memexId)).features.issues?.via).toBe("used");
    });
  });
});

describe("POST /api/test-events", () => {
  const app = new Hono();
  app.route("/api/test-events", testEventsRouter);

  async function post(memexId: string, ref: string, status: string) {
    const { raw } = await mintEmissionKey(memexId, `k-${crypto.randomUUID().slice(0, 6)}`, userId);
    const res = await app.request("/api/test-events", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${raw}` },
      body: JSON.stringify({ ac_uid: `${ref}/specs/spec-1/acs/ac-1`, status, test_identifier: "t" }),
    });
    expect(res.status).toBeLessThan(300);
  }

  it("only a passing event unlocks Insights (spec-646: and no longer Pulse)", async () => {
    tagAc(AC(9));
    tagAc(AC(7));
    tagAc("mindset-prod/memex-building-itself/specs/spec-646/acs/ac-6");
    // spec-665 ac-13: the unlock now fires from the drain worker, not the request.
    tagAc("mindset-prod/memex-building-itself/specs/spec-665/acs/ac-13");
    const { memexId, ref } = await newMemex("ac");
    await post(memexId, ref, "fail");
    // The route only queues; apply the failure with the worker's own path before asserting
    // it unlocked nothing.
    await drainAllPending();
    await new Promise((r) => setTimeout(r, 100));
    expect((await stateOf(memexId)).firstVerifiedAcAt).toBeUndefined();
    await post(memexId, ref, "pass");
    await drainAllPending();
    await vi.waitFor(async () => {
      const state = await stateOf(memexId);
      expect(state.features.insights?.via).toBe("unlocked");
      expect(Object.keys(state.features)).not.toContain("pulse");
    });
  });
});
