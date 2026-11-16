// spec-583 ac-30 — the cross-Spec accept's role check on the WEB path: the in-app
// drift agent, through POST /llm/tools/execute in drift mode.
//
// The Drift Inbox row has no action controls (spec-143 dec-3); a person accepts a
// proposal by asking the drift agent, which calls ac_supersession(verb: 'accept')
// through this route as the signed-in user. So this — not MCP alone — is where a
// non-editor clicking through the agent must be refused, and where Y's owner must get
// through. (PR #890 review: the earlier ac-30 rewording said accept had "no browser
// path"; it has this one.)

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";
import { eq, inArray } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, documents, memexes, namespaces, orgMemberships, users } from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { createAc } from "../services/acs.js";
import { createDecision, resolveDecision } from "../services/decisions.js";
import { createDocDraft } from "../services/documents.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { llmRouter } from "./llm.js";

vi.mock("../mcp/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcp/auth.js")>()),
  canWriteMemex: vi.fn().mockResolvedValue(true),
}));

const AC_30 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-30";
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let prefix: string;
const people: Record<"owner" | "outsider", { id: string; email: string }> = {} as never;
const createdDocIds: string[] = [];
const createdUserIds: string[] = [];

function appAs(who: { id: string; email: string }) {
  const app = new Hono();
  app.use(
    "*",
    createMiddleware(async (c, next) => {
      c.set("user" as never, { id: who.id, email: who.email, status: "active" });
      c.set("currentAccount" as never, { id: memexId, name: "Test", slug: "test" });
      c.set("currentMemexId" as never, memexId);
      c.set("currentRole" as never, "member");
      await next();
    }),
  );
  app.route("/llm", llmRouter);
  return app;
}

async function acceptThroughDriftAgent(who: { id: string; email: string }, commentRef: string) {
  const res = await appAs(who).request("/llm/tools/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "drift", toolName: "ac_supersession", input: { verb: "accept", ref: commentRef } }),
  });
  return { status: res.status, body: (await res.json()) as { result?: string; error?: string } };
}

beforeAll(async () => {
  memexId = await makeTestMemex("llm583");
  const [row] = await db
    .select({ m: memexes.slug, n: namespaces.slug, orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  prefix = `${row!.n}/${row!.m}`;
  for (const key of ["owner", "outsider"] as const) {
    const email = `llm583-${key}-${Date.now()}@memex.ai`;
    const [u] = await db.insert(users).values({ email, name: `The ${key}` } as typeof users.$inferInsert).returning();
    createdUserIds.push(u!.id);
    await db.insert(orgMemberships).values({ userId: u!.id, orgId: row!.orgId!, role: "member" });
    people[key] = { id: u!.id, email };
  }
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  if (createdUserIds.length) await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 ac-30 — a cross-Spec accept through the in-app drift agent", () => {
  it("refuses a member with no role on Y, then lets Y's owner accept", async () => {
    tagAc(AC_30);
    const x = await createDocDraft(memexId, "causing Spec X", "purpose", "spec", undefined, undefined, people.outsider.id);
    const y = await createDocDraft(memexId, "criterion Spec Y", "purpose", "spec", undefined, undefined, people.owner.id);
    createdDocIds.push(x.id, y.id);
    const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: ORIGINAL });
    const decision = await createDecision(memexId, x.id, "Per line item everywhere");
    await resolveDecision(memexId, decision.id, "Yes.");
    const { comment } = await proposeAcSupersession({
      memexId, acId: ac.id, decisionId: decision.id, proposedStatement: REPLACEMENT,
    });
    const commentRef = `${prefix}/specs/${y.handle}/comments/c-${comment.seq}`;

    const refused = await acceptThroughDriftAgent(people.outsider, commentRef);
    // The mode gate admits the verb; the SERVICE refuses the person.
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("The owner");
    const [still] = await db.select().from(acs).where(eq(acs.id, ac.id));
    expect(still!.statement).toBe(ORIGINAL);

    const accepted = await acceptThroughDriftAgent(people.owner, commentRef);
    expect(accepted.status).toBe(200);
    const [after] = await db.select().from(acs).where(eq(acs.id, ac.id));
    expect(after!.statement).toBe(REPLACEMENT);
  });
});
