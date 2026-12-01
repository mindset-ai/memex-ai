// spec-656 dec-2 (ac-8, ac-2) — the governing-standards readout is inlined once per
// decision per session.
//
// Through the real MCP server and the real decision handler, ballot store and claim
// store. Only the router is stubbed (it needs embeddings and a re-ranker): it
// surfaces one standard whose inlined section carries a marker, so the test can tell
// the full readout from the compact one.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgs, orgMemberships, documents, users } from "../db/schema.js";
import { splitToolResult } from "../mcp/footer-delimiter.js";
import { seedDefaultFacetsForOwner } from "../services/default-facets.js";
import { DEFAULT_FACETS } from "../db/default-facets.fixture.js";

const SECTION_MARKER = "SPEC-656-INLINED-SECTION-BODY";

vi.mock("../services/facet-routing.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/facet-routing.js")>();
  const standard = {
    handle: "std-99",
    title: "A governing standard",
    facetKeys: ["architecture"],
    score: 1,
    surfaced: true,
    sections: [
      {
        standardHandle: "std-99",
        standardTitle: "A governing standard",
        sectionTitle: "Rule",
        content: SECTION_MARKER,
        clauseRefs: ["x/standards/std-99/clauses/cl-1"],
        docRef: "x/standards/std-99",
      },
    ],
  };
  return {
    ...real,
    routeFacets: vi.fn(async () => ({
      surfaced: [standard],
      all: [standard],
      k: 10,
      rankerModel: "keyless-density",
      timings: {},
    })),
  };
});
vi.mock("../services/facet-routing-log.js", () => ({ logRouting: vi.fn(async () => {}) }));

const { createMcpServer } = await import("../mcp/tools.js");

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-656/acs/ac-${n}`;
const created = { users: [] as string[], memexes: [] as string[], sessions: [] as string[] };

let userId: string;
let memex: string;

beforeAll(async () => {
  const sub = `s656std-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  userId = u.id;
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [a] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: `Test ${sub}` }).returning();
  created.memexes.push(a.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
  await seedDefaultFacetsForOwner({ ownerType: "org", ownerId: org.id });
  memex = `${ns.slug}/main`;
});

afterAll(async () => {
  if (created.sessions.length) {
    await db
      .execute(
        sql`DELETE FROM agent_session_claims WHERE session_id IN (${sql.join(
          created.sessions.map((k) => sql`${k}`),
          sql`, `,
        )})`,
      )
      .catch(() => {});
  }
  if (created.memexes.length) {
    await db.delete(documents).where(inArray(documents.memexId, created.memexes)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  }
  if (created.users.length) await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

function client(sessionId: string | undefined) {
  const server = createMcpServer(userId, undefined, sessionId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  return async (name: string, args: Record<string, unknown>): Promise<string> => {
    const res = await registry[name].handler(args, {} as unknown);
    const text = res.content.map((c) => c.text).join("\n");
    if (res.isError) throw new Error(`${name} failed: ${text}`);
    return splitToolResult(text).body;
  };
}

const ballot = {
  none: false,
  verdict: Object.fromEntries(DEFAULT_FACETS.map((f) => [f.key, f.key === "architecture"])),
};

async function decisionOnFreshSpec(call: ReturnType<typeof client>): Promise<{ created: string; decRef: string }> {
  const out = await call("create_doc", { memex, title: `readout probe ${Math.random()}`, purpose: "Probe." });
  const ref = `${memex}/specs/${out.match(/specs\/(spec-\d+)/)?.[1]}`;
  await call("spec", { verb: "update", ref, status: "specify" });
  const createdText = await call("decision", { verb: "create", ref, title: "A fork", facetBallot: ballot });
  return { created: createdText, decRef: `${ref}/decisions/${createdText.match(/decisions\/(dec-\d+)/)?.[1]}` };
}

describe("spec-656 dec-2 — the standards readout is inlined once per decision per session", () => {
  it("resolve in the same session lists the standards in one line instead of inlining them again", async () => {
    tagAc(AC(8));
    tagAc(AC(2));
    const sessionId = `s656-std-${process.pid}-${Date.now()}`;
    created.sessions.push(sessionId);
    const call = client(sessionId);
    const { created: createdText, decRef } = await decisionOnFreshSpec(call);
    expect(createdText).toContain(SECTION_MARKER);
    const resolved = await call("decision", { verb: "resolve", ref: decRef, resolution: "Option A." });
    expect(resolved).not.toContain(SECTION_MARKER);
    expect(resolved).toContain("std-99");
    expect(resolved).toContain("get_doc x/standards/std-99");
  });

  it("without a session id, resolve inlines the readout in full (today's behaviour)", async () => {
    tagAc(AC(8));
    const call = client(undefined);
    const { decRef } = await decisionOnFreshSpec(call);
    const resolved = await call("decision", { verb: "resolve", ref: decRef, resolution: "Option A." });
    expect(resolved).toContain(SECTION_MARKER);
  });
});
