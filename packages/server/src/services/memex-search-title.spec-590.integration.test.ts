// spec-590 dec-17 (ac-51) — searchMemex matches a Spec by its title.
//
// dec-4 promises that the milestone page's Spec search matches "handle, title and text",
// and that the page and a coding agent's `search_memex` find the same Specs. Until t-27
// searchMemex matched section text (FTS / vectors) and exact handles only, so typing a
// live Spec's title found nothing wherever no embedding provider runs (locally, in e2e).
// dec-17 option A gives searchMemex a Spec title lane built on the SAME title query as
// ⌘K's Jump-to lane (spec-64 ac-18), so every caller gains it.
//
// What this file proves, against a real Postgres with NO embedding provider:
//   - a Spec is found by a case-insensitive part of its title, though its text never
//     says those words;
//   - the visibility posture is the content tier's: archived and demo Specs left out,
//     drafts in, another Memex's Specs never; includeArchived and excludeDocId honoured;
//   - titles apply to Specs only: kind 'spec' or no kind includes them, any other kind
//     does not, and a Standard or document is never found by its title;
//   - one doc is one hit: a Spec matched by title AND text appears once;
//   - ranking: a word-start title match ranks at least as high as any single-arm content
//     match; a mid-word match is rank-decayed and never outranks one; a query under three
//     characters runs no title lane at all (t-27 review, MEDIUM-1);
//   - the result cap holds;
//   - MCP `search_memex` returns the Spec by part of its title, with std-10 refs, no
//     UUIDs, and inside the spec-538 response budget at the largest limit it accepts.
//
// Fixtures follow std-37: a fresh org, Memex and user per run, unique words per case.
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  // No embedding provider anywhere in this file: the title lane must work without one.
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, users } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { createStandard } from "./standards.js";
import { searchMemex, resolveJumpTo } from "./memex-search.js";
import { createMcpServer } from "../mcp/tools.js";
import { RESPONSE_BUDGET_CHARS } from "../mcp/response-budget.js";

const AC_51 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-51";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const run = crypto.randomUUID().replace(/[^a-z]/g, "").slice(0, 6);
/** A word no other fixture or test in the database carries. */
const word = (stem: string) => `${stem}${run}`;

const created = { users: [] as string[], namespaces: [] as string[] };
let userId: string;
let nsSlug: string;
let memexId: string;
let otherMemexId: string;

async function memexIn(label: string): Promise<{ id: string; ns: string }> {
  const slug = `s590t27${label}-${run}-${Math.random().toString(36).slice(2, 6)}`;
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" }).returning();
  created.namespaces.push(ns.id);
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${slug}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [m] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: "main" }).returning();
  if (label === "home") {
    await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "member" });
  }
  return { id: m.id, ns: ns.slug };
}

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `s590-t27-${run}-${Math.random().toString(36).slice(2, 6)}@example.com` } as never)
    .returning();
  created.users.push(u.id);
  userId = u.id;
  const home = await memexIn("home");
  memexId = home.id;
  nsSlug = home.ns;
  otherMemexId = (await memexIn("away")).id;
});

afterAll(async () => {
  if (created.namespaces.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  }
  if (created.users.length) {
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  }
});

const spec = (title: string, body = "A fixture Spec about nothing in particular.", inMemex = memexId) =>
  createDocDraft(inMemex, title, body, "spec");

const pathOf = (handle: string) => `${nsSlug}/main/specs/${handle}`;

describe("searchMemex matches a Spec by part of its title (ac-51)", () => {
  it("finds a draft Spec by a case-insensitive part of its title, with no embedding provider", async () => {
    tagAc(AC_51);
    const w = word("lanternquay");
    const s = await spec(`Weekly ${w} export`);

    for (const query of [`Weekly ${w} export`, `${w} EXPORT`, w.toUpperCase()]) {
      const hits = await searchMemex(memexId, query, { provider: null });
      const hit = hits.find((h) => h.path === pathOf(s.handle));
      expect(hit, `"${query}" finds ${s.handle}`).toBeDefined();
      expect(hit).toMatchObject({ kind: "spec", title: `Weekly ${w} export`, status: "specify" });
      expect(hit?.strategies).toContain("title");
    }
  });

  it("treats % and _ in the query as literal characters, not wildcards", async () => {
    tagAc(AC_51);
    const w = word("pctwick");
    const literal = await spec(`${w} 50% faster_rollout`);
    await spec(`${w} 500 faster rollout`);
    const paths = async (q: string) => (await searchMemex(memexId, q, { provider: null })).map((h) => h.path);
    expect(await paths(`${w} 50%`)).toEqual([pathOf(literal.handle)]);
    expect(await paths("faster_rollout")).toEqual([pathOf(literal.handle)]);
  });

  it("treats a backslash in the query as a literal character, not a LIKE escape", async () => {
    tagAc(AC_51);
    const w = word("slashwick");
    // One real backslash between a and b. Unescaped, LIKE would read `\b` as a literal
    // b and match "ab" instead.
    const literal = await spec(`${w} a\\b`);
    await spec(`${w} ab`);
    const paths = (await searchMemex(memexId, `${w} a\\b`, { provider: null })).map((h) => h.path);
    expect(paths).toEqual([pathOf(literal.handle)]);
  });

  it("a query under three characters runs no title lane, so 'a' or 'e' never floods the results", async () => {
    tagAc(AC_51);
    await spec(`A ${word("floodwick")} plan with every vowel: a e i o u`);
    for (const query of ["a", "e", "ab"]) {
      const hits = await searchMemex(memexId, query, { provider: null });
      expect(hits.filter((h) => h.strategies.includes("title")), `"${query}"`).toEqual([]);
    }
  });

  it("archived and demo Specs are left out, and another Memex's Specs are never found", async () => {
    tagAc(AC_51);
    const w = word("hollowmere");
    const live = await spec(`${w} live`);
    const archived = await spec(`${w} archived`);
    const demo = await spec(`${w} demo`);
    await spec(`${w} foreign`, "Elsewhere.", otherMemexId);
    await db.execute(sql`UPDATE documents SET archived_at = now() WHERE id = ${archived.id}`);
    await db.execute(sql`UPDATE documents SET is_demo = true WHERE id = ${demo.id}`);

    const paths = (await searchMemex(memexId, w, { provider: null })).map((h) => h.path);
    expect(paths).toEqual([pathOf(live.handle)]);

    // includeArchived opts the archived Spec back in, as it does for the text arms.
    const withArchived = (await searchMemex(memexId, w, { provider: null, includeArchived: true })).map((h) => h.path);
    expect(withArchived.sort()).toEqual([pathOf(live.handle), pathOf(archived.handle)].sort());
  });

  it("excludeDocId leaves the caller's own Spec out of the title lane too", async () => {
    tagAc(AC_51);
    const w = word("selfwick");
    const mine = await spec(`${w} mine`);
    const theirs = await spec(`${w} theirs`);
    const paths = (await searchMemex(memexId, w, { provider: null, excludeDocId: mine.id })).map((h) => h.path);
    expect(paths).toEqual([pathOf(theirs.handle)]);
  });

  it("titles apply to Specs only: kind 'spec' or no kind includes them, other kinds do not", async () => {
    tagAc(AC_51);
    const w = word("brackenfold");
    const s = await spec(`${w} plan`);
    // A Standard and a document whose TITLES carry the word but whose text does not.
    await createStandard(memexId, { title: `${w} rule`, sections: [{ sectionType: "do", content: "Unrelated." }] });
    await createDocDraft(memexId, `${w} notes`, "Unrelated.", "document");

    expect((await searchMemex(memexId, w, { provider: null })).map((h) => h.path)).toEqual([pathOf(s.handle)]);
    expect((await searchMemex(memexId, w, { provider: null, kind: "spec" })).map((h) => h.path)).toEqual([
      pathOf(s.handle),
    ]);
    for (const kind of ["standard", "document", "decision", "issue"] as const) {
      expect(await searchMemex(memexId, w, { provider: null, kind }), `kind ${kind}`).toEqual([]);
    }
  });

  it("a Spec matched by its title AND its text is one hit, carrying its matched section", async () => {
    tagAc(AC_51);
    const w = word("fernlock");
    const s = await spec(`${w} both`, `This Spec's text says ${w} too.`);
    const hits = (await searchMemex(memexId, w, { provider: null })).filter((h) => h.path === pathOf(s.handle));
    expect(hits).toHaveLength(1);
    expect(hits[0].strategies).toEqual(["fts", "title"]);
    expect(hits[0].matchingSections.length).toBeGreaterThan(0);
  });

  it("ranks a word-start title match at least as high as a content match, and title-plus-text highest", async () => {
    tagAc(AC_51);
    const w = word("marrowgate");
    const contentOnly = await spec("Depot stock report", `Mentions ${w} once in its text.`);
    // Longer titles than `both`, so the title lane orders them after it.
    const titleOnly = await spec(`${w} planner for depots`);
    const titleOnlyLonger = await spec(`${w} planner for depots and stores`);
    const both = await spec(`${w} both`, `Its text says ${w} as well.`);

    const order = (await searchMemex(memexId, w, { provider: null })).map((h) => h.path);
    expect(order).toEqual([
      pathOf(both.handle),
      pathOf(titleOnly.handle),
      pathOf(titleOnlyLonger.handle),
      pathOf(contentOnly.handle),
    ]);
  });

  it("a mid-word title match is rank-decayed: it does not outrank a single-arm content match", async () => {
    tagAc(AC_51);
    const w = word("artwick");
    const content = await spec("Unrelated depot report", `The strongest text hit says ${w}.`);
    // `w` sits inside a word here ("art" in "start"), not at a word start.
    const midWord = await spec(`St${w}er kit`);
    const order = (await searchMemex(memexId, w, { provider: null })).map((h) => h.path);
    expect(order).toEqual([pathOf(content.handle), pathOf(midWord.handle)]);
  });

  it("a Spec's whole title ranks it first, above a content hit that says the same words", async () => {
    tagAc(AC_51);
    const w = word("harbourwick");
    const title = `Harbour ${w} ledger`;
    const content = await spec("Quay notes", `Harbour ${w} ledger, said three times: harbour ${w} ledger.`);
    const exact = await spec(title);
    const order = (await searchMemex(memexId, title, { provider: null })).map((h) => h.path);
    expect(order).toEqual([pathOf(exact.handle), pathOf(content.handle)]);
  });

  it("keeps the result cap: the title lane never pushes the hit count past the limit", async () => {
    tagAc(AC_51);
    const w = word("capstan");
    for (let i = 0; i < 4; i++) await spec(`${w} number ${i}`, `Text ${i} mentions ${w}.`);
    expect(await searchMemex(memexId, w, { provider: null, limit: 2 })).toHaveLength(2);
    expect(await searchMemex(memexId, w, { provider: null })).toHaveLength(4);
  });

  it("the ⌘K Jump-to lane still lists the same Specs by title (one query, two callers)", async () => {
    tagAc(AC_51);
    const w = word("tillerbay");
    const s = await spec(`${w} jump`);
    const jump = await resolveJumpTo(memexId, w.toUpperCase());
    expect(jump.map((h) => h.path)).toEqual([pathOf(s.handle)]);
    // The navigation lane renders no byline or recency (spec-285 dec-3, spec-521 ac-9).
    expect(jump[0]).toMatchObject({ authorName: null, lastUpdatedAt: null, recencyAt: null, matchingSections: [] });
  });
});

// ── MCP search_memex (std-10, spec-538) ─────────────────────────────────────

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function searchTool(args: Record<string, unknown>): Promise<string> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  const result = await registry.search_memex.handler({ memex: `${nsSlug}/main`, ...args }, {} as unknown);
  expect(result.isError ?? false).toBe(false);
  return result.content.map((c) => c.text).join("\n");
}

describe("MCP search_memex finds a Spec by part of its title (ac-51)", () => {
  it("returns the Spec's canonical ref and no UUID, with no embedding provider", async () => {
    tagAc(AC_51);
    const w = word("cindermoss");
    const s = await spec(`Regional ${w} dashboard`);
    const out = await searchTool({ query: `${w} DASHBOARD` });
    expect(out).toContain(`### ${pathOf(s.handle)} — "Regional ${w} dashboard" (spec, specify`);
    expect(out).not.toMatch(UUID);
  });

  it("says a hit was a title match when no section matched, and not when one did", async () => {
    tagAc(AC_51);
    const w = word("tidewick");
    const titleOnly = await spec(`${w} title only`);
    const both = await spec(`${w} both ways`, `Its text says ${w} too.`);
    const lines = (await searchTool({ query: w })).split("\n");
    const after = (handle: string) => lines[lines.findIndex((l) => l.startsWith(`### ${pathOf(handle)} `)) + 1];
    expect(after(titleOnly.handle)).toBe("- (title match)");
    expect(after(both.handle)).toMatch(/^- Section /);
  });

  it("stays inside the response budget at the largest limit, every Spec matching by title and text", async () => {
    tagAc(AC_51);
    const w = word("budgetwren");
    const filler = "Long section text that the formatter will cut at its snippet cap. ".repeat(8);
    for (let i = 0; i < 52; i++) await spec(`${w} sizing ${i}`, `${w} ${filler}`);
    const out = await searchTool({ query: w, limit: 50 });
    expect(out.match(/^### /gm)).toHaveLength(50);
    expect(out.length).toBeLessThan(RESPONSE_BUDGET_CHARS);
    expect(out).not.toMatch(UUID);
  });
});
