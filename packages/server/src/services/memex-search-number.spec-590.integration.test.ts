// spec-590 t-29 (ac-52) — searchMemex finds a Spec by its number.
//
// Will found on int that typing a Spec number ("52") into the milestone page's "Search
// Specs to add…" found nothing, while ⌘K found it. The bare-number and short-handle jump
// (spec-191: "52", "s52") lived only in resolveJumpTo, which only ⌘K's REST route calls;
// searchMemex short-circuited on a full handle ("spec-52") alone, and its title lane needs
// three characters (dec-17). ac-52 gives searchMemex the SAME number resolution as the
// Jump-to lane (std-51: one parser, one lookup), so the milestone page, MCP
// `search_memex` and the in-app agent all find a Spec by typing its number.
//
// What this file proves, against a real Postgres with NO embedding provider:
//   - a bare number, a short handle ("s7", "s-7", "spec7") and a full handle find the Spec
//     FIRST with kind 'spec', at any length — a single digit included;
//   - the matched Spec is one hit: the text and title lanes never list it again, and the
//     rest of their results follow it;
//   - kind scoping: with no kind a bare number fans out spec → std → doc, as ⌘K's does;
//     with another kind the number resolves only to that kind, or not at all;
//   - visibility is the content tier's: archived and demo Specs left out, includeArchived
//     honoured; excludeDocIds (⌘K's Jump to) leaves the matched Spec out;
//   - the result cap holds, and a number matching nothing fabricates nothing;
//   - a milestone is found by its number, last in a fan-out, and never with Milestones
//     off (ac-38);
//   - MCP `search_memex` finds a Spec by a bare number, with std-10 refs and no UUIDs,
//     and renders the hit as "(handle match)" rather than every section of the doc.
//
// Fixtures follow std-37: a fresh org, Memex and user per run. Each fresh Memex mints
// spec-1 / std-1 / doc-1 (independent per-kind sequences), which the kind cases rely on.
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  // No embedding provider anywhere in this file: the number lane must work without one.
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { documents, memexes, namespaces, orgMemberships, orgs, users } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { createStandard } from "./standards.js";
import { searchMemex } from "./memex-search.js";
import { createMcpServer } from "../mcp/tools.js";
import { createMilestone } from "./milestones/index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex } from "./milestones/__test__/fixtures.js";

const AC_52 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-52";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const run = crypto.randomUUID().replace(/[^a-z]/g, "").slice(0, 6);

const created = { users: [] as string[], namespaces: [] as string[] };
let userId: string;

interface Tenant {
  id: string;
  ns: string;
}

async function memexIn(label: string): Promise<Tenant> {
  const slug = `s590t29${label}-${run}-${Math.random().toString(36).slice(2, 6)}`;
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" }).returning();
  created.namespaces.push(ns.id);
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${slug}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [m] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: "main" }).returning();
  await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "member" });
  return { id: m.id, ns: ns.slug };
}

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `s590-t29-${run}-${Math.random().toString(36).slice(2, 6)}@example.com` } as never)
    .returning();
  created.users.push(u.id);
  userId = u.id;
});

afterAll(async () => {
  if (created.namespaces.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  }
  if (created.users.length) {
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  }
});

const numberOf = (handle: string) => Number(handle.split("-")[1]);
const pathIn = (t: Tenant, segment: string, handle: string) => `${t.ns}/main/${segment}/${handle}`;
const paths = (hits: Array<{ path: string }>) => hits.map((h) => h.path);

describe("searchMemex finds a Spec by its number (ac-52)", () => {
  let t: Tenant;
  let specHandle: string;
  let n: number;

  beforeAll(async () => {
    t = await memexIn("num");
    // A body with no digit in it, so only the number lane can find this Spec by "1".
    const s = await createDocDraft(t.id, "Lantern export", "A fixture Spec about nothing in particular.", "spec");
    specHandle = s.handle;
    n = numberOf(s.handle);
  });

  it("a bare number finds the Spec first with kind 'spec', a single digit included", async () => {
    tagAc(AC_52);
    expect(String(n)).toHaveLength(1);
    const hits = await searchMemex(t.id, String(n), { kind: "spec", provider: null });
    expect(hits[0]).toMatchObject({ kind: "spec", path: pathIn(t, "specs", specHandle), title: "Lantern export" });
  });

  it("a short handle and a full handle find it too: s7, s-7, S7, spec7, spec-7, ' s7 '", async () => {
    tagAc(AC_52);
    for (const query of [`s${n}`, `s-${n}`, `S${n}`, `spec${n}`, `spec-${n}`, `  s${n} `]) {
      const hits = await searchMemex(t.id, query, { kind: "spec", provider: null });
      expect(hits[0]?.path, `"${query}"`).toBe(pathIn(t, "specs", specHandle));
    }
  });

  // t-29 review L1: "spec-01" has the full-handle shape, so the short-circuit runs and
  // misses (no doc's handle is zero-padded). The number lane must still run, as ⌘K's
  // Jump to does, and read 01 as 1.
  it("a zero-padded full handle finds the Spec: spec-0N, SPEC-00N", async () => {
    tagAc(AC_52);
    for (const query of [`spec-0${n}`, `SPEC-00${n}`]) {
      const hits = await searchMemex(t.id, query, { kind: "spec", provider: null });
      expect(hits[0]?.path, `"${query}"`).toBe(pathIn(t, "specs", specHandle));
    }
  });

  it("with no kind a bare number finds the Spec first", async () => {
    tagAc(AC_52);
    const hits = await searchMemex(t.id, String(n), { provider: null });
    expect(hits[0]?.path).toBe(pathIn(t, "specs", specHandle));
  });
});

describe("the number lane and the other lanes (ac-52)", () => {
  let t: Tenant;

  beforeAll(async () => {
    t = await memexIn("lanes");
  });

  it("the matched Spec is one hit, first, though its title and text both say the number", async () => {
    tagAc(AC_52);
    // A number long enough to run the title lane (3+ characters) and unlikely to be minted.
    const big = 40000 + Math.floor(Math.random() * 9000);
    const target = await createDocDraft(t.id, `Release ${big} plan`, `Ship release ${big} on time.`, "spec");
    await db.execute(sql`UPDATE documents SET handle = ${`spec-${big}`} WHERE id = ${target.id}`);
    const byTitle = await createDocDraft(t.id, `Follow-up to ${big}`, "No number in this text.", "spec");
    const byText = await createDocDraft(t.id, "Depot notes", `Mentions ${big} once.`, "spec");

    const hits = await searchMemex(t.id, String(big), { kind: "spec", provider: null });
    const targetPath = pathIn(t, "specs", `spec-${big}`);
    expect(hits[0]?.path).toBe(targetPath);
    expect(paths(hits).filter((p) => p === targetPath)).toHaveLength(1);
    // The title and text lanes still contribute everything else, after the matched Spec.
    expect(paths(hits).slice(1).sort()).toEqual(
      [pathIn(t, "specs", byTitle.handle), pathIn(t, "specs", byText.handle)].sort(),
    );
  });

  it("a number matching no Spec fabricates nothing and leaves the text lanes as they were", async () => {
    tagAc(AC_52);
    const missing = 90000 + Math.floor(Math.random() * 9000);
    const byText = await createDocDraft(t.id, "Quay ledger", `Ledger line ${missing}.`, "spec");
    const hits = await searchMemex(t.id, String(missing), { kind: "spec", provider: null });
    expect(paths(hits)).toEqual([pathIn(t, "specs", byText.handle)]);
    expect(hits[0].strategies).not.toContain("handle");
  });

  it("text queries keep the title lane's three-character minimum: a letter or two is not a number", async () => {
    tagAc(AC_52);
    await createDocDraft(t.id, "Plan for the sb rollout", "Body.", "spec");
    for (const query of ["s", "sb", "spec"]) {
      const hits = await searchMemex(t.id, query, { kind: "spec", provider: null });
      expect(
        hits.filter((h) => h.strategies.includes("handle")),
        `"${query}"`,
      ).toEqual([]);
    }
    // The fixture's title contains both "s" and "sb"; under three characters the title
    // lane does not run, so neither query finds it by title.
    for (const query of ["s", "sb"]) {
      const hits = await searchMemex(t.id, query, { kind: "spec", provider: null });
      expect(hits.filter((h) => h.strategies.includes("title")), `"${query}"`).toEqual([]);
    }
  });
});

describe("kind scoping of the number lane (ac-52)", () => {
  let t: Tenant;
  let n: number;
  let spec: string;
  let std: string;
  let doc: string;

  beforeAll(async () => {
    t = await memexIn("kinds");
    const s = await createDocDraft(t.id, "Number kind Spec", "Spec body.", "spec");
    const st = await createStandard(t.id, { title: "Number kind rule", sections: [{ sectionType: "do", content: "Rule body." }] });
    const d = await createDocDraft(t.id, "Number kind note", "Note body.", "document");
    n = numberOf(s.handle);
    // A fresh Memex mints number 1 for each kind, so one number names all three.
    expect([st.handle, d.handle]).toEqual([`std-${n}`, `doc-${n}`]);
    spec = pathIn(t, "specs", s.handle);
    std = pathIn(t, "standards", st.handle);
    doc = pathIn(t, "docs", d.handle);
  });

  it("with no kind a bare number fans out spec → std → doc, as ⌘K's Jump to does", async () => {
    tagAc(AC_52);
    const hits = await searchMemex(t.id, String(n), { provider: null });
    expect(paths(hits).slice(0, 3)).toEqual([spec, std, doc]);
  });

  it("with another kind the number resolves only to that kind, or not at all", async () => {
    tagAc(AC_52);
    const first = async (query: string, kind: "standard" | "document" | "decision" | "issue" | "spec") =>
      (await searchMemex(t.id, query, { kind, provider: null })).filter((h) => h.strategies.includes("handle"));
    expect(paths(await first(String(n), "spec"))).toEqual([spec]);
    expect(paths(await first(String(n), "standard"))).toEqual([std]);
    expect(paths(await first(String(n), "document"))).toEqual([doc]);
    expect(await first(String(n), "decision")).toEqual([]);
    expect(await first(String(n), "issue")).toEqual([]);
    // A Spec short handle under another kind resolves to nothing.
    expect(await first(`s${n}`, "standard")).toEqual([]);
    expect(await first(`std${n}`, "spec")).toEqual([]);
  });

  it("keeps the result cap: limit 1 is the Spec alone", async () => {
    tagAc(AC_52);
    expect(paths(await searchMemex(t.id, String(n), { provider: null, limit: 1 }))).toEqual([spec]);
  });
});

describe("visibility of the number lane (ac-52)", () => {
  it("archived and demo Specs are not found by number; includeArchived and excludeDocIds are honoured", async () => {
    tagAc(AC_52);
    const t = await memexIn("vis");
    const live = await createDocDraft(t.id, "Live target", "body", "spec");
    const archived = await createDocDraft(t.id, "Archived target", "body", "spec");
    const demo = await createDocDraft(t.id, "Demo target", "body", "spec", undefined, { isDemo: true });
    await db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, archived.id));
    const search = (handle: string, options = {}) =>
      searchMemex(t.id, String(numberOf(handle)), { kind: "spec", provider: null, ...options });

    expect(paths(await search(live.handle))).toEqual([pathIn(t, "specs", live.handle)]);
    expect(await search(archived.handle)).toEqual([]);
    expect(await search(demo.handle)).toEqual([]);
    expect(paths(await search(archived.handle, { includeArchived: true }))).toEqual([pathIn(t, "specs", archived.handle)]);
    // ⌘K passes its Jump-to doc ids, so content never repeats the Spec it already offers.
    expect(await search(live.handle, { excludeDocIds: [live.id] })).toEqual([]);
  });
});

// ── MCP search_memex (std-10) ───────────────────────────────────────────────

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function searchTool(t: Tenant, args: Record<string, unknown>): Promise<string> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  const result = await registry.search_memex.handler({ memex: `${t.ns}/main`, ...args }, {} as unknown);
  expect(result.isError ?? false).toBe(false);
  return result.content.map((c) => c.text).join("\n");
}

describe("MCP search_memex finds a Spec by a bare number (ac-52)", () => {
  it("returns the Spec's canonical ref first, with no UUID and no embedding provider", async () => {
    tagAc(AC_52);
    const t = await memexIn("mcp");
    const s = await createDocDraft(t.id, "Cinder dashboard", "Body without a digit.", "spec");
    for (const query of [String(numberOf(s.handle)), `s${numberOf(s.handle)}`]) {
      const out = await searchTool(t, { query, kind: "spec" });
      const first = out.split("\n").find((l) => l.startsWith("### "));
      expect(first, `"${query}"`).toContain(`### ${pathIn(t, "specs", s.handle)} — "Cinder dashboard" (spec, specify`);
      // A number hit carries no sections (t-29 review M1); one line says how it matched.
      const lines = out.split("\n");
      expect(lines[lines.indexOf(first as string) + 1]).toBe("- (handle match)");
      expect(out).not.toMatch(UUID);
    }
  });
});

// ── Milestones (spec-590 ac-38) ─────────────────────────────────────────────

describe("the number lane and milestones (ac-52)", () => {
  afterAll(async () => {
    await cleanupMilestoneFixtures();
  });

  it("finds a milestone by number, last in a bare-number fan-out, and nothing once Milestones is off", async () => {
    tagAc(AC_52);
    tagAc("mindset-prod/memex-building-itself/specs/spec-590/acs/ac-38");
    const fx = await seedMilestoneMemex("s590t29ms");
    const s = await createDocDraft(fx.memexId, "Milestone number neighbour", "Body.", "spec");
    const ms = await createMilestone({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, {
      title: "Number launch",
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: `number-launch-${run}` },
    });
    const k = numberOf(ms.handle);
    // Give the Spec the milestone's number, so the fan-out holds both (t-29 review L6).
    await db.update(documents).set({ handle: `spec-${k}` }).where(eq(documents.id, s.id));
    const isMs = (h: { path: string }) => h.path.endsWith(`/milestones/${ms.handle}`);
    const numberRows = async (query: string, kind?: "milestone" | "spec") =>
      (await searchMemex(fx.memexId, query, { kind, provider: null })).filter((h) => h.strategies.includes("handle"));

    expect((await numberRows(`ms${k}`))[0]).toMatchObject({ kind: "milestone" });
    expect((await numberRows(String(k), "milestone")).map(isMs)).toEqual([true]);
    const fanOut = await numberRows(String(k));
    expect(fanOut.some(isMs)).toBe(true);
    expect(fanOut.findIndex(isMs)).toBe(fanOut.length - 1);
    expect(fanOut[0]).toMatchObject({ kind: "spec", path: expect.stringMatching(new RegExp(`/specs/spec-${k}$`)) });

    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
    expect(await numberRows(`ms${k}`)).toEqual([]);
    expect(await numberRows(String(k), "milestone")).toEqual([]);
    expect((await numberRows(String(k))).some(isMs)).toBe(false);
  });
});
