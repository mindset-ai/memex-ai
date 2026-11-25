// spec-643 (t-3, t-4): the onboarding agent's server surface, called directly the way a
// tampered page could call it. Its definitions are exactly its allow-list plus the shared
// host tools, its onboarding_state read and its action-panel tools; /execute refuses every
// other tool and every decision verb but resolve; the read answers with the signed-in
// person's facts in THIS Memex only.
//
// Real Postgres, real handlers. Only canWriteMemex is stubbed, as in the spec-585 suite.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, decisions, documents, memexes, namespaces, users } from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { agentToolsRouter } from "./agent-tools.js";

vi.mock("../mcp/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcp/auth.js")>()),
  canWriteMemex: vi.fn(async () => true),
}));

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

let memexId: string;
let otherMemexId: string;
let slug: string;
let otherSlug: string;
let userId: string;
let specRef: string;
let decisionRef: string;
const createdUsers: string[] = [];

function app(boundMemex: string) {
  const a = new Hono();
  a.use(
    "*",
    createMiddleware(async (c, next) => {
      c.set("user" as never, { id: userId, email: `${userId}@example.com`, name: "Onboarding User", status: "active" });
      c.set("currentMemexId" as never, boundMemex);
      await next();
    }),
  );
  a.route("/api/:namespace/:memex/t", agentToolsRouter);
  return a;
}

async function call(path: string, init?: RequestInit, bound = memexId, at = slug) {
  const res = await app(bound).request(`/api/${at}/t${path}`, init);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> & { result?: string; error?: string } };
}

const exec = (body: Record<string, unknown>, bound = memexId, at = slug) =>
  call("/execute", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, bound, at);

async function slugOf(id: string): Promise<string> {
  const [row] = await db
    .select({ ns: namespaces.slug, mx: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, id));
  return `${row.ns}/${row.mx}`;
}

async function createSpec(bound: string, at: string, title: string): Promise<{ handle: string; id: string }> {
  const created = await exec({ mode: "creation", toolName: "create_doc", input: { memex: at, title, purpose: "A spec the onboarding agent walks through." } }, bound, at);
  expect(created.status, created.json.error).toBe(200);
  const handle = /spec-\d+/.exec(created.json.result ?? "")![0];
  const [doc] = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.memexId, bound), eq(documents.handle, handle)));
  return { handle, id: doc.id };
}

beforeAll(async () => {
  memexId = await makeTestMemex("onb");
  otherMemexId = await makeTestMemex("onb-other");
  slug = await slugOf(memexId);
  otherSlug = await slugOf(otherMemexId);
  const [u] = await db.insert(users).values({ email: `onboarding-${randomUUID()}@example.com` } as never).returning();
  userId = u.id;
  createdUsers.push(u.id);

  const spec = await createSpec(memexId, slug, "Onboarding walk-through fixture");
  specRef = `${slug}/specs/${spec.handle}`;
  await db.insert(decisions).values({ memexId, docId: spec.id, seq: 1, title: "Which store backs the cache?", status: "open" } as never);
  decisionRef = `${specRef}/decisions/dec-1`;
  // The same person's spec in ANOTHER Memex must never show up here.
  await createSpec(otherMemexId, otherSlug, "Somewhere else entirely");
});

afterAll(async () => {
  await db.delete(memexes).where(inArray(memexes.id, [memexId, otherMemexId])).catch(() => {});
  if (createdUsers.length) await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

describe("the onboarding mode's definitions", () => {
  it("are exactly its allow-list, the shared host tools, onboarding_state and the panel tools", async () => {
    tagAc(AC(11));
    tagAc(AC(10));
    const r = await call("/definitions?mode=onboarding");
    expect(r.status).toBe(200);
    const names = (r.json.tools as { name: string }[]).map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "search_memex",
        "get_doc",
        "decision",
        "render_confirmation",
        "render_navigate",
        "render_handoff",
        "onboarding_state",
        "render_install_picker",
        "render_prompt_buttons",
        "render_spec_card",
        "render_decision",
        "render_invite",
      ].sort(),
    );
  });
});

describe("/execute refuses anything outside the onboarding surface", () => {
  it("refuses other tools, other decision verbs and the panel tools, even called directly", async () => {
    tagAc(AC(11));
    for (const [toolName, input] of [
      ["create_doc", { memex: slug, title: "x", purpose: "y" }],
      ["decision", { verb: "create", ref: specRef, title: "x" }],
      ["decision", { verb: "delete", ref: decisionRef }],
      ["issue", { verb: "register", ref: specRef, title: "x", type: "todo" }],
      ["spec", { verb: "update", ref: specRef, status: "build" }],
      ["render_spec_card", { ref: specRef }],
    ] as const) {
      const r = await exec({ mode: "onboarding", toolName, input });
      expect(r.status, `${toolName} ${JSON.stringify(input)}`).toBe(403);
    }
  });

  it("refuses onboarding_state to every other mode, and other modes' reads to onboarding", async () => {
    tagAc(AC(11));
    expect((await call("/read?mode=issues&tool=onboarding_state")).status).toBe(403);
    expect((await call("/read?mode=onboarding&tool=all_standards")).status).toBe(403);
  });
});

describe("onboarding_state reads the signed-in person's facts in this Memex", () => {
  it("names the open decision as the next action on their spec, and nothing from another Memex", async () => {
    tagAc(AC(5));
    tagAc(AC(6));
    const r = await call("/read?mode=onboarding&tool=onboarding_state");
    expect(r.status).toBe(200);
    const text = r.json.result!;
    expect(text).toContain("stage: specify");
    // The one-line prompt for their coding agent comes first; the decision itself follows.
    expect(text).toMatch(/1\. Resolve the spec’s decisions — kind prompt/);
    expect(text).toMatch(new RegExp(`2\\. Answer a decision — kind answer_decision, target ${decisionRef.replace(/[/]/g, "\\/")}`));
    expect(text).toContain(specRef);
    expect(text).not.toContain(otherSlug);
    expect(text).not.toContain("Somewhere else entirely");
  });

  it("serves the page the same answer as JSON, with the waiting decision's title", async () => {
    tagAc(AC(5));
    const r = await call("/onboarding-state");
    expect(r.status).toBe(200);
    const body = r.json as unknown as {
      step: { stage: string; actions: { kind: string; target: { ref?: string } }[] };
      facts: { specs: { ref: string }[] };
      decisions: { ref: string; title: string }[];
    };
    expect(body.step.stage).toBe("specify");
    expect(body.step.actions[0]).toMatchObject({ kind: "prompt", target: { buttonId: "gsb-decisions", specRef } });
    expect(body.step.actions[1]).toMatchObject({ kind: "answer_decision", target: { ref: decisionRef } });
    expect(body.facts.specs.map((s) => s.ref)).toEqual([specRef]);
    expect(body.decisions).toEqual([{ ref: decisionRef, specRef, title: "Which store backs the cache?", options: [] }]);
  });

  it("answers a decision through decision:resolve, and the next answer moves on", async () => {
    tagAc(AC(11));
    tagAc(AC(5));
    const r = await exec({ mode: "onboarding", toolName: "decision", input: { verb: "resolve", ref: decisionRef, resolution: "Postgres, it is already there." } });
    expect(r.status, r.json.error).toBe(200);
    const after = await call("/onboarding-state");
    const step = (after.json as unknown as { step: { actions: { kind: string }[] } }).step;
    expect(step.actions.map((a) => a.kind)).not.toContain("answer_decision");
  });

  it("readiness is the spec page's own gate: a stale narrative holds the move to build", async () => {
    tagAc(AC(6));
    // After the decision test above dec-1 is resolved. Put the spec in specify with a
    // criterion, and its narrative last consolidated BEFORE that decision was answered.
    const handle = specRef.split("/").pop()!;
    const [doc] = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.memexId, memexId), eq(documents.handle, handle)));
    await db.insert(acs).values({ memexId, briefId: doc.id, seq: 1, kind: "scope", statement: "It works.", status: "active" } as never);
    await db.update(documents).set({ status: "specify", narrativeLastConsolidatedAt: new Date(0) } as never).where(eq(documents.id, doc.id));
    const labels = async () =>
      ((await call("/onboarding-state")).json as unknown as { step: { actions: { label: string }[] } }).step.actions.map((a) => a.label);
    expect(await labels()).not.toContain("prompt_build");

    // The narrative is brought up to date: now the spec page would let it move, and so do we.
    await db.update(documents).set({ narrativeLastConsolidatedAt: new Date() } as never).where(eq(documents.id, doc.id));
    expect(await labels()).toContain("prompt_build");
  });
});
