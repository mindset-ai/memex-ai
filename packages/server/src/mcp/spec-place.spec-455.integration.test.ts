// spec-455 t-5 — `spec(verb: "place")`, end to end through the MCP surface
// (createMcpServer's registered handler: membership + write gate, RLS store, the
// spec-traffic seam, the real `spec` tool handler, placeSpecs, the DB).
//
// The verb carries no placement logic of its own. What is pinned here is the
// surface: the argument shape (ref + optional refs, exactly one of after / before /
// top, never a position or key), the Memex derived from the refs (std-5) with a ref
// in any other Memex a not-found (std-7, the service's own message), the mcp channel
// on the row (std-32), and a terse confirmation that names what moved and where.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgs, orgMemberships, documents, users } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { archiveDoc, createDocDraft } from "../services/documents.js";
import { toolSpecs } from "../agent/tool-specs.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

const created = { users: [] as string[], namespaces: [] as string[] };

afterAll(async () => {
  if (created.namespaces.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  }
  if (created.users.length) {
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  }
});

async function makeOrgMemexes(userId: string | null, memexSlugs: string[]) {
  const sub = `s455p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  created.namespaces.push(ns.id);
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const ids: Record<string, string> = {};
  for (const slug of memexSlugs) {
    const [m] = await db.insert(memexes).values({ namespaceId: ns.id, slug, name: slug }).returning();
    ids[slug] = m.id;
  }
  if (userId) await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "member" });
  return { nsSlug: ns.slug, ids };
}

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

async function callTool(userId: string, args: Record<string, unknown>, tool = "spec"): Promise<ToolResult> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  return await registry[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let userId: string;
let nsSlug: string;
let memexId: string;
let otherMemexId: string;
let foreignNs: string;
let foreignMemexId: string;

const ref = (handle: string, mx = "main", ns = nsSlug) => `${ns}/${mx}/specs/${handle}`;

async function newSpec(title: string, inMemex = memexId): Promise<string> {
  return (await createDocDraft(inMemex, title, "purpose", "spec")).handle;
}

async function order(): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT handle FROM documents
     WHERE memex_id = ${memexId}::uuid AND doc_type = 'spec' AND archived_at IS NULL
     ORDER BY board_key, id`)) as unknown as Array<{ handle: string }>;
  return rows.map((r) => r.handle);
}

async function rowOf(handle: string, inMemex = memexId) {
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.memexId, inMemex), eq(documents.handle, handle)));
  return row;
}

async function keysSnapshot(): Promise<string> {
  const rows = await db
    .select({ h: documents.handle, k: documents.boardKey, c: documents.placedChannel })
    .from(documents)
    .where(inArray(documents.memexId, [memexId, otherMemexId]));
  return JSON.stringify(rows.sort((a, b) => a.h.localeCompare(b.h)));
}

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `s455-place-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@memex.ai` } as never)
    .returning();
  created.users.push(u.id);
  userId = u.id;
  const mine = await makeOrgMemexes(userId, ["main", "other"]);
  nsSlug = mine.nsSlug;
  memexId = mine.ids.main;
  otherMemexId = mine.ids.other;
  // An org the caller is NOT a member of.
  const foreign = await makeOrgMemexes(null, ["main"]);
  foreignNs = foreign.nsSlug;
  foreignMemexId = foreign.ids.main;
});

describe("spec(verb: place) — places, end to end (ac-10)", () => {
  it("after: puts the Spec directly after the anchor and says so", async () => {
    tagAc(AC(10));
    const a = await newSpec("A");
    const b = await newSpec("B");
    const c = await newSpec("C");
    const res = await callTool(userId, { verb: "place", ref: ref(c), after: ref(a) });
    expect(res.isError, text(res)).toBeFalsy();
    const now = await order();
    expect(now.indexOf(c)).toBe(now.indexOf(a) + 1);
    expect(now.indexOf(b)).toBe(now.indexOf(c) + 1);
    const out = text(res);
    expect(out).toContain(`ref: ${ref(c)}`);
    expect(out).toContain(`directly after ${ref(a)}`);
    expect(out).toMatch(/last write wins/i);
    // Terse: no board keys leak into the response.
    expect(out).not.toContain((await rowOf(c)).boardKey!);
  });

  it("before: puts the Spec directly before the anchor", async () => {
    tagAc(AC(10));
    const a = await newSpec("Before A");
    const b = await newSpec("Before B");
    const res = await callTool(userId, { verb: "place", ref: ref(b), before: ref(a) });
    expect(res.isError, text(res)).toBeFalsy();
    const now = await order();
    expect(now.indexOf(b)).toBe(now.indexOf(a) - 1);
    expect(text(res)).toContain(`directly before ${ref(a)}`);
  });

  it("top: puts the Spec at the very top of the board", async () => {
    tagAc(AC(10));
    await newSpec("Top filler");
    const t = await newSpec("Hot fix");
    const res = await callTool(userId, { verb: "place", ref: ref(t), top: true });
    expect(res.isError, text(res)).toBeFalsy();
    expect((await order())[0]).toBe(t);
    expect(text(res)).toMatch(/at the top of the board/);
  });

  it("a group (ref + refs) lands together, in the order given, in one call", async () => {
    tagAc(AC(10));
    const anchor = await newSpec("Group anchor");
    const x = await newSpec("Group X");
    const y = await newSpec("Group Y");
    const z = await newSpec("Group Z");
    const res = await callTool(userId, { verb: "place", ref: ref(z), refs: [ref(x), ref(y)], after: ref(anchor) });
    expect(res.isError, text(res)).toBeFalsy();
    const now = await order();
    const i = now.indexOf(anchor);
    expect(now.slice(i, i + 4)).toEqual([anchor, z, x, y]);
    const out = text(res);
    for (const h of [z, x, y]) expect(out).toContain(ref(h));
  });

  it("records the mcp channel and the caller on every placed row (std-32)", async () => {
    tagAc(AC(10));
    tagAc(AC(23));
    const a = await newSpec("Chan A");
    const b = await newSpec("Chan B");
    const res = await callTool(userId, { verb: "place", ref: ref(a), refs: [ref(b)], top: true });
    expect(res.isError, text(res)).toBeFalsy();
    for (const h of [a, b]) {
      const row = await rowOf(h);
      expect(row.placedChannel).toBe("mcp");
      expect(row.placedByUserId).toBe(userId);
    }
  });

  it("verbose returns the lead Spec's full state, like the tool's other verbs", async () => {
    const a = await newSpec("Verbose A");
    const res = await callTool(userId, { verb: "place", ref: ref(a), top: true, verbose: true });
    expect(res.isError, text(res)).toBeFalsy();
    expect(text(res)).toContain("Verbose A");
  });
});

describe("list_docs reads the board order an agent places against (ac-10)", () => {
  it("lists Specs top of the board first, in board order, and renders no key", async () => {
    tagAc(AC(10));
    const a = await newSpec("Order A");
    const b = await newSpec("Order B");
    const c = await newSpec("Order C");
    // c to the top, a directly after it: the board now reads c, a, …, b.
    expect((await callTool(userId, { verb: "place", ref: ref(c), top: true })).isError).toBeFalsy();
    expect((await callTool(userId, { verb: "place", ref: ref(a), after: ref(c) })).isError).toBeFalsy();

    const res = await callTool(userId, { memex: `${nsSlug}/main` }, "list_docs");
    expect(res.isError, text(res)).toBeFalsy();
    const listed = [...text(res).matchAll(/ref: \S+\/specs\/(spec-\d+)/g)].map((m) => m[1]);
    // The listing is exactly the database's board order (board_key, id) — newest
    // first would put c at the top too, so the whole sequence is compared.
    expect(listed).toEqual(await order());
    expect(listed.slice(0, 2)).toEqual([c, a]);
    expect(listed.indexOf(b)).toBeGreaterThan(1);
    for (const h of [a, b, c]) expect(text(res)).not.toContain((await rowOf(h)).boardKey!);
  });

  it("says in its description that Specs come back in board order", () => {
    tagAc(AC(10));
    const tool = toolSpecs.find((s) => s.name === "list_docs")!;
    expect(tool.description).toMatch(/board order/i);
  });
});

describe("spec(verb: place) — the argument contract (ac-21)", () => {
  it.each([
    ["position", { position: 0 }],
    ["index", { index: 2 }],
    ["key", { key: "V000V" }],
    ["boardKey", { boardKey: "V000V" }],
    ["rank", { rank: 1 }],
  ])("refuses a %s argument, naming after / before / top, and writes nothing", async (_n, extra) => {
    tagAc(AC(21));
    tagAc(AC(10));
    const a = await newSpec("Positional");
    const snapshot = await keysSnapshot();
    const res = await callTool(userId, { verb: "place", ref: ref(a), top: true, ...extra });
    expect(res.isError).toBe(true);
    const out = text(res);
    expect(out).toMatch(/^Validation error:/);
    expect(out).toContain(Object.keys(extra)[0]);
    expect(out).toMatch(/after.*before.*top/);
    expect(await keysSnapshot()).toBe(snapshot);
  });

  it.each([
    ["no drop point", {}],
    ["two drop points", { top: true, after: "X" }],
    ["top: false", { top: false }],
  ])("refuses %s with a ValidationError naming the three choices", async (_n, extra) => {
    tagAc(AC(21));
    const a = await newSpec("Bad target");
    const anchorRef = ref(await newSpec("Bad target anchor"));
    const args = { verb: "place", ref: ref(a), ...extra } as Record<string, unknown>;
    if (args.after === "X") args.after = anchorRef;
    const res = await callTool(userId, args);
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/^Validation error:.*exactly one of `after`, `before` or `top: true`/s);
  });

  it("refuses another verb's arguments, and other verbs refuse place's", async () => {
    tagAc(AC(21));
    const a = await newSpec("Cross args");
    const b = await newSpec("Cross args anchor");
    const res = await callTool(userId, { verb: "place", ref: ref(a), after: ref(b), status: "build" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("`status`");
    const upd = await callTool(userId, { verb: "update", ref: ref(a), title: "x", after: ref(b) });
    expect(upd.isError).toBe(true);
    expect(text(upd)).toMatch(/does not take `after`/);
  });

  it("takes canonical refs only — a bare handle is refused (std-10)", async () => {
    tagAc(AC(21));
    const a = await newSpec("Bare");
    const b = await newSpec("Bare anchor");
    const res1 = await callTool(userId, { verb: "place", ref: a, top: true });
    expect(res1.isError).toBe(true);
    expect(text(res1)).toMatch(/^Validation error:/);
    const res2 = await callTool(userId, { verb: "place", ref: ref(a), after: b });
    expect(res2.isError).toBe(true);
    expect(text(res2)).toMatch(/^Validation error:/);
  });

  it("refuses a UUID in every identity argument — ref, refs, after and before (std-10)", async () => {
    tagAc(AC(21));
    const a = await newSpec("Uuid");
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    for (const args of [
      { verb: "place", ref: uuid, top: true },
      { verb: "place", ref: ref(a), refs: [uuid], top: true },
      { verb: "place", ref: ref(a), after: uuid },
      { verb: "place", ref: ref(a), before: uuid },
    ]) {
      const res = await callTool(userId, args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(text(res)).toMatch(/^Validation error: UUID inputs no longer accepted; pass the ref\./);
    }
  });

  it("refuses a non-Spec ref and a child ref", async () => {
    tagAc(AC(21));
    const a = await newSpec("Kind");
    const res1 = await callTool(userId, { verb: "place", ref: `${nsSlug}/main/docs/doc-1`, top: true });
    expect(res1.isError).toBe(true);
    expect(text(res1)).toMatch(/Spec ref/);
    const res2 = await callTool(userId, { verb: "place", ref: `${ref(a)}/tasks/t-1`, top: true });
    expect(res2.isError).toBe(true);
    expect(text(res2)).toMatch(/Spec ref/);
  });

  it("declares refs / after / before / top on the runtime schema, and no position or key field", () => {
    tagAc(AC(21));
    const tool = toolSpecs.find((s) => s.name === "spec")!;
    for (const field of ["refs", "after", "before", "top"]) expect(Object.keys(tool.schema)).toContain(field);
    for (const field of ["position", "index", "key", "boardKey", "rank"]) {
      expect(Object.keys(tool.schema)).not.toContain(field);
    }
    expect(tool.description).toMatch(/relative/i);
    expect(tool.description).toMatch(/last write wins/i);
  });
});

describe("spec(verb: place) — one Memex, one not-found (ac-23)", () => {
  it("a ref in another Memex is the service's not-found — even when the home Memex has that handle", async () => {
    tagAc(AC(23));
    const a = await newSpec("Home");
    // The trap: a handle the HOME Memex also holds. Without the same-Memex check the
    // handle alone would resolve to the home Spec and place IT — a write the caller
    // never asked for. The other Memex gets a row under exactly that handle.
    const shared = await newSpec("Home twin");
    await db.insert(documents).values({
      memexId: otherMemexId,
      handle: shared,
      title: "elsewhere, same handle",
      docType: "spec",
    } as typeof documents.$inferInsert);
    const elsewhere = ref(shared, "other");
    const homeBefore = await rowOf(shared);
    const snapshot = await keysSnapshot();

    for (const args of [
      { verb: "place", ref: ref(a), refs: [elsewhere], top: true },
      { verb: "place", ref: ref(a), after: elsewhere },
      { verb: "place", ref: ref(a), before: elsewhere },
    ]) {
      const res = await callTool(userId, args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(text(res)).toBe(`Not found: Spec ${shared} not found`);
    }
    const homeAfter = await rowOf(shared);
    expect(homeAfter.boardKey).toBe(homeBefore.boardKey);
    expect(homeAfter.placedChannel).toBe(homeBefore.placedChannel);
    expect(homeAfter.placedByUserId).toBe(homeBefore.placedByUserId);
    expect(homeAfter.placedAt).toEqual(homeBefore.placedAt);
    expect(await keysSnapshot()).toBe(snapshot);
    expect((await rowOf(shared, otherMemexId)).placedChannel).toBeNull();
  });

  it("absent and archived refs give the identical not-found as the service", async () => {
    tagAc(AC(23));
    const a = await newSpec("NF anchor");
    const archived = await newSpec("Archived");
    await archiveDoc(memexId, (await rowOf(archived)).id, { actorUserId: userId, channel: "rest_ui" });
    const bodies: string[] = [];
    for (const h of ["spec-99455", archived]) {
      const placed = await callTool(userId, { verb: "place", ref: ref(a), refs: [ref(h)], top: true });
      expect(placed.isError).toBe(true);
      expect(text(placed)).toBe(`Not found: Spec ${h} not found`);
      bodies.push(text(placed).replace(h, "<h>"));
      const anchored = await callTool(userId, { verb: "place", ref: ref(a), before: ref(h) });
      expect(text(anchored)).toBe(`Not found: Spec ${h} not found`);
      bodies.push(text(anchored).replace(h, "<h>"));
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it("a Memex the caller cannot reach is refused at the Memex gate, before anything is read or written", async () => {
    tagAc(AC(23));
    const foreign = await newSpec("Foreign", foreignMemexId);
    const res = await callTool(userId, { verb: "place", ref: ref(foreign, "main", foreignNs), top: true });
    expect(res.isError).toBe(true);
    expect(text(res)).toBe(
      `You are not a member of Memex "${foreignNs}". Use list_memexes() to see your Memexes.`,
    );
    expect((await rowOf(foreign, foreignMemexId)).placedChannel).toBeNull();

    // KNOWN GAP, not this verb's: the shared MCP Memex resolver (mcp/auth.ts
    // resolveWorkspace) words a missing namespace differently from a Memex the
    // caller is not a member of, for EVERY Memex-scoped tool. `place` inherits it
    // rather than special-casing it; pinned here so a fix there shows up as a diff.
    const ghostNs = `${foreignNs}x`;
    const ghost = await callTool(userId, { verb: "place", ref: ref(foreign, "main", ghostNs), top: true });
    expect(ghost.isError).toBe(true);
    expect(text(ghost)).toBe(`Namespace "${ghostNs}" not found. Call list_memexes() to see available identifiers.`);
  });

  it("a signed-in visitor of a PUBLIC Memex is refused: placement is a write", async () => {
    tagAc(AC(23));
    const target = await newSpec("Public target", foreignMemexId);
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, foreignMemexId));
    try {
      const before = await rowOf(target, foreignMemexId);
      const res = await callTool(userId, { verb: "place", ref: ref(target, "main", foreignNs), top: true });
      expect(res.isError).toBe(true);
      expect(text(res)).toBe("Public Memexes are read-only for non-members");
      const after = await rowOf(target, foreignMemexId);
      expect(after.boardKey).toBe(before.boardKey);
      expect(after.placedChannel).toBeNull();
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, foreignMemexId));
    }
  });

});
