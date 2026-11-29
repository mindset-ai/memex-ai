// spec-650 (t-1) — the Drift map's additions to the knowledge-graph read model:
//   • facet.resolvedDecisionCount — every resolved decision balloted to a discipline,
//     independent of the decisions filter (ac-8),
//   • standard.driftAssignees / unassignedDriftCount — who open drift is assigned to,
//     names only (ac-7),
//   • semantic=false skips the pairwise similarity query (ac-12),
//   • the discipline drill-in: capped, newest-resolved first, with the total (ac-9).

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray } from "drizzle-orm";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "";
  return undefined;
});
vi.mock("../services/memex-embeddings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/memex-embeddings.js")>()),
  embedAndStoreSection: async () => {},
  embedAndStoreDoc: async () => {},
}));

import { db } from "../db/connection.js";
import { documents, decisions, docComments, facets, namespaces, memexes, users } from "../db/schema.js";
import { app } from "../app.js";
import { makeTestMemex, makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { seedDefaultFacetsForOwner } from "./default-facets.js";
import { listFacetsForMemex } from "./facet-vocab.js";
import { castDecisionBallot, type BallotInput } from "./facet-ballot.js";
import { createDocDraft } from "./documents.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { addSection } from "./sections.js";
import { flagDrift } from "./standards.js";
import * as standardsGraphModule from "./standards-graph.js";
import { knowledgeGraph, disciplineDecisions } from "./knowledge-graph.js";
import { NotFoundError } from "../types/errors.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-650";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const createdDocIds: string[] = [];
const memexIds: string[] = [];
const userIds: string[] = [];

async function fullBallot(memexId: string, trueKeys: string[]): Promise<BallotInput> {
  const vocab = await listFacetsForMemex(memexId);
  const verdict: Record<string, boolean> = {};
  for (const f of vocab) verdict[f.key] = trueKeys.includes(f.key);
  return { verdict, none: trueKeys.length === 0 };
}

async function orgIdFor(memexId: string): Promise<string> {
  const [row] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  return row!.orgId!;
}

// One standard with three open drift comments: two assigned (to two people, one of
// them twice would collapse — we assign A and B), one unassigned. One spec owning
// 14 decisions: 13 resolved + security, 1 open + security (excluded everywhere).
let memexId: string;
let standardDocId: string;
let specHandle: string;
const resolvedSecurity: Array<{ id: string; seq: number }> = [];
let driftedDecisionId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("kg650");
  memexIds.push(memexId);
  await seedDefaultFacetsForOwner({ ownerType: "org", ownerId: await orgIdFor(memexId) });

  const suffix = Math.random().toString(36).slice(2, 8); // per-worker unique (std-37)
  const [alice] = await db
    .insert(users)
    .values({ email: `kg650-a-${suffix}@example.com`, name: "Avery Example" } as typeof users.$inferInsert)
    .returning();
  const [bob] = await db
    .insert(users)
    .values({ email: `kg650-b-${suffix}@example.com`, name: "Blake Example" } as typeof users.$inferInsert)
    .returning();
  userIds.push(alice.id, bob.id);

  const [std] = await db
    .insert(documents)
    .values({ memexId, handle: "std-1", title: "Security standard", docType: "standard" })
    .returning();
  standardDocId = std.id;
  createdDocIds.push(std.id);
  const section = await addSection(memexId, std.id, "rule", "Rule prose.");

  const spec = await createDocDraft(memexId, "KG650 spec", "purpose", "spec");
  specHandle = spec.handle;
  createdDocIds.push(spec.id);

  for (let i = 0; i < 13; i++) {
    const d = await createDecision(memexId, spec.id, `Security choice ${i}`);
    await castDecisionBallot(memexId, spec.id, d.id, await fullBallot(memexId, ["security"]));
    await resolveDecision(memexId, d.id, `resolved ${i}`);
    resolvedSecurity.push({ id: d.id, seq: d.seq });
  }
  // Pin distinct resolved_at so "newest first" is deterministic: decision i resolved i
  // minutes after the epoch base.
  for (let i = 0; i < resolvedSecurity.length; i++) {
    await db
      .update(decisions)
      .set({ resolvedAt: new Date(Date.UTC(2026, 0, 1, 0, i)) })
      .where(eq(decisions.id, resolvedSecurity[i].id));
  }
  const open = await createDecision(memexId, spec.id, "Still open");
  await castDecisionBallot(memexId, spec.id, open.id, await fullBallot(memexId, ["security"]));

  driftedDecisionId = resolvedSecurity[12].id; // the newest
  const c1 = await flagDrift(memexId, section.id, "drift one", { driftDecisionId: driftedDecisionId });
  const c2 = await flagDrift(memexId, section.id, "drift two");
  await flagDrift(memexId, section.id, "drift three");
  await db.update(docComments).set({ assigneeUserId: alice.id }).where(eq(docComments.id, c1.id));
  await db.update(docComments).set({ assigneeUserId: bob.id }).where(eq(docComments.id, c2.id));
});

afterAll(async () => {
  if (createdDocIds.length) {
    await db.delete(docComments).where(inArray(docComments.docId, createdDocIds)).catch(() => {});
    await db.delete(decisions).where(inArray(decisions.docId, createdDocIds)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  }
  const rows = await db.select().from(memexes).where(inArray(memexes.id, memexIds));
  await db.delete(facets).where(and(eq(facets.ownerType, "org"))).catch(() => {});
  await db.delete(namespaces).where(inArray(namespaces.id, rows.map((m) => m.namespaceId))).catch(() => {});
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
});

describe("resolvedDecisionCount is independent of the decisions filter (ac-8)", () => {
  it("counts every resolved decision on a discipline even with decisions=none (ac-8)", async () => {
    tagAc(AC(8));
    const none = await knowledgeGraph(memexId, { decisions: "none", semantic: false });
    expect(none.nodes.decisions).toHaveLength(0);
    const security = none.nodes.facets.find((f) => f.key === "security")!;
    expect(security.resolvedDecisionCount).toBe(13); // the open one is excluded
    expect(security.decisionCount).toBe(0); // the filter-dependent count is unchanged
    const other = none.nodes.facets.find((f) => f.key === "db-migrations")!;
    expect(other.resolvedDecisionCount).toBe(0);

    const all = await knowledgeGraph(memexId, { decisions: "all", semantic: false });
    expect(all.nodes.facets.find((f) => f.key === "security")!.resolvedDecisionCount).toBe(13);
  });
});

describe("drift assignees per standard, names only (ac-7)", () => {
  it("lists distinct assignee names, sorted, plus the unassigned count (ac-7)", async () => {
    tagAc(AC(7));
    const g = await knowledgeGraph(memexId, { decisions: "none", semantic: false });
    const node = g.nodes.standards.find((s) => s.docId === standardDocId)!;
    expect(node.openDriftCount).toBe(3);
    expect(node.driftAssignees).toEqual(["Avery Example", "Blake Example"]);
    expect(node.unassignedDriftCount).toBe(1);
    // No email leaks anywhere in the payload (public-readable endpoint).
    expect(JSON.stringify(g)).not.toContain("@example.com");
  });
});

describe("semantic=false skips the similarity query (ac-12)", () => {
  it("never calls standardsGraphSemanticEdges and returns [] (ac-12)", async () => {
    tagAc(AC(12));
    const spy = vi.spyOn(standardsGraphModule, "standardsGraphSemanticEdges");
    try {
      const g = await knowledgeGraph(memexId, { decisions: "none", semantic: false });
      expect(g.edges.semantic).toEqual([]);
      expect(spy).not.toHaveBeenCalled();
      // Red-capable: the default call DOES reach the spy, so the assertion above is
      // not vacuous (an un-interceptable ESM export would fail here, not pass).
      await knowledgeGraph(memexId, { decisions: "none" });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("discipline drill-in (ac-9)", () => {
  it("returns at most `limit` resolved decisions, newest resolved first, with the total (ac-9)", async () => {
    tagAc(AC(9));
    const r = await disciplineDecisions(memexId, "security");
    expect(r.discipline.key).toBe("security");
    expect(r.total).toBe(13);
    expect(r.limit).toBe(12);
    expect(r.decisions).toHaveLength(12);
    // Newest resolved first: decision 12, 11, … 1 (decision 0, the oldest, is cut).
    expect(r.decisions.map((d) => d.handle)).toEqual(
      resolvedSecurity
        .slice(1)
        .reverse()
        .map((d) => `dec-${d.seq}`),
    );
    expect(r.decisions[0].specHandle).toBe(specHandle);
    expect(r.decisions[0].drifted).toBe(true);
    expect(r.decisions[1].drifted).toBe(false);

    const small = await disciplineDecisions(memexId, "security", 3);
    expect(small.decisions).toHaveLength(3);
    expect(small.total).toBe(13);

    const empty = await disciplineDecisions(memexId, "db-migrations");
    expect(empty).toMatchObject({ total: 0, decisions: [] });
  });

  it("an unknown discipline is NotFound (std-7, ac-9)", async () => {
    tagAc(AC(9));
    await expect(disciplineDecisions(memexId, "no-such-discipline")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("routes (ac-9, ac-12)", () => {
  function withApexHost(init: RequestInit = {}): RequestInit {
    return { ...init, headers: { ...(init.headers ?? {}), Host: "memex.ai" } };
  }

  it("validates semantic and limit, and 404s an unknown discipline (ac-9, ac-12)", async () => {
    tagAc(AC(9));
    tagAc(AC(12));
    const m = await makeTestMemexWithDevAdmin("kg650route");
    memexIds.push(m.memexId);
    await seedDefaultFacetsForOwner({ ownerType: "org", ownerId: await orgIdFor(m.memexId) });
    const path = `/api/${m.slug}/main/analytics`;

    const ok = await app.request(`${path}/knowledge-graph?decisions=none&semantic=false`, withApexHost());
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { edges: { semantic: unknown[] } };
    expect(body.edges.semantic).toEqual([]);
    expect((await app.request(`${path}/knowledge-graph?semantic=maybe`, withApexHost())).status).toBe(400);

    const drill = await app.request(`${path}/knowledge-graph/disciplines/security/decisions`, withApexHost());
    expect(drill.status).toBe(200);
    expect(await drill.json()).toMatchObject({ total: 0, limit: 12, decisions: [] });
    expect(
      (await app.request(`${path}/knowledge-graph/disciplines/security/decisions?limit=51`, withApexHost())).status,
    ).toBe(400);
    expect(
      (await app.request(`${path}/knowledge-graph/disciplines/nope/decisions`, withApexHost())).status,
    ).toBe(404);
  });
});
