// spec-423 t-5 — the forced ballot + payoff readout wired into the create_task and
// resolve_decision tool handlers (dec-5/dec-6). End-to-end through executeServerTool
// against a seeded facet vocabulary + a facet-tagged standard.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  users,
  namespaces,
  orgs,
  orgMemberships,
  memexes,
  documents,
  docSections,
  standardClauses,
  standardClauseFacets,
  facets,
  decisions,
  taskFacetBallots,
  decisionFacetBallots,
  facetRoutingLog,
} from "../db/schema.js";
import { executeServerTool } from "./tools.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-423";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

let userId: string;
let memexId: string;
let nsSlug: string;
let specRef: string;
let decisionId: string;
const facetId = new Map<string, string>();

beforeAll(async () => {
  const sub = `t5-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  userId = u.id;
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  nsSlug = ns.slug;
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: "Main" }).returning();
  memexId = mx.id;
  await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "administrator" });

  // Seed a two-facet vocabulary for the org owner.
  for (const key of ["xc-security", "xc-perf"]) {
    const [f] = await db.insert(facets).values({ ownerType: "org", ownerId: org.id, key, description: key }).returning();
    facetId.set(key, f.id);
  }

  // A standard whose clause governs xc-security → routing surfaces it.
  const [std] = await db
    .insert(documents)
    .values({ memexId, handle: "std-1", title: "Auth guard standard", docType: "standard", status: "approved" })
    .returning();
  const [sec] = await db
    .insert(docSections)
    .values({ memexId, docId: std.id, sectionType: "rule", content: "Unauthorized access returns 404.", seq: 1, position: 1 })
    .returning();
  const [cl] = await db
    .insert(standardClauses)
    .values({ memexId, docId: std.id, sectionId: sec.id, seq: 1, position: 1, body: "404 not 403" })
    .returning();
  await db.insert(standardClauseFacets).values({ memexId, clauseId: cl.id, facetId: facetId.get("xc-security")! });

  // A spec in BUILD (so create_task is allowed) + a decision to resolve.
  const [spec] = await db
    .insert(documents)
    .values({ memexId, handle: "spec-1", title: "Consumer spec", docType: "spec", status: "build" })
    .returning();
  specRef = `${nsSlug}/main/specs/spec-1`;
  const [dec] = await db.insert(decisions).values({ memexId, docId: spec.id, seq: 1, title: "A decision", status: "open" }).returning();
  decisionId = dec.id;
});

afterAll(async () => {
  await db.delete(documents).where(eq(documents.memexId, memexId)).catch(() => {});
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  await db.delete(users).where(eq(users.id, userId)).catch(() => {});
});

const fullBallot = { verdict: { "xc-security": true, "xc-perf": false }, none: false };

describe("create_task requires a facet ballot where the Memex has a vocabulary (spec-423 t-5, dec-5)", () => {
  it("REJECTS a missing ballot with the remediation kit, and rejects a present-but-incomplete one, re-handing the vocabulary (ac-13, ac-2)", async () => {
    tagAc(AC(13));
    tagAc(AC(2));
    // MISSING ballot where a vocabulary exists → hard fail with the remediation kit
    // (re-tightened from the temporary optional relaxation; no task is created).
    await expect(
      executeServerTool(memexId, "task", { verb: "create", ref: specRef, title: "no ballot", description: "x" }, userId),
    ).rejects.toThrow(/facet ballot is REQUIRED/);
    // A PRESENT but incomplete ballot is ALSO rejected, re-handing the missing facet.
    await expect(
      executeServerTool(
        memexId,
        "task",
        { verb: "create", ref: specRef, title: "partial", description: "x", facetBallot: { verdict: { "xc-security": true }, none: false } },
        userId,
      ),
    ).rejects.toThrow(/xc-perf/);
  });

  it("accepts a complete ballot, stores it, and appends the ranked top-K readout (ac-13, ac-1, ac-6)", async () => {
    tagAc(AC(13));
    tagAc(AC(1)); // scope: the agent is handed an explicit ranked <=K list with scores
    tagAc(AC(6)); // scope: every routing call is logged with query/candidates/scores/cut
    const out = await executeServerTool(
      memexId,
      "task",
      { verb: "create", ref: specRef, title: "Build the auth guard", description: "harden authz", facetBallot: fullBallot },
      userId,
    );
    // The payoff readout names the governing standard.
    expect(out).toContain("std-1");
    // The ballot landed.
    const ballots = await db.select().from(taskFacetBallots).where(eq(taskFacetBallots.memexId, memexId));
    expect(ballots).toHaveLength(1);
    expect(ballots[0].verdict).toEqual({ "xc-security": true, "xc-perf": false });
    // The routing decision was logged (dec-4) on the task hook.
    const logs = await db.select().from(facetRoutingLog).where(and(eq(facetRoutingLog.memexId, memexId), eq(facetRoutingLog.noun, "task")));
    expect(logs.length).toBeGreaterThanOrEqual(1);
    expect(logs[0].candidates.some((c) => c.handle === "std-1")).toBe(true);
  });
});

describe("resolve_decision reuses the creation ballot — it never forces one (spec-423 t-5, dec-5/dec-6)", () => {
  const refOf = (out: string) => out.match(/ref:\s+(\S+)/)![1];

  it("does NOT force a ballot: a decision with no stored ballot resolves without one, routing nothing (ac-14, ac-5)", async () => {
    tagAc(AC(14));
    tagAc(AC(5)); // scope: the ballot is declared at creation, so resolution never hard-fails on its absence
    // dec-1 was inserted directly (a legacy/candidate decision that never went through
    // create_decision's ballot) → it has NO stored ballot. Resolving it WITHOUT a ballot
    // no longer fails; it resolves cleanly and simply routes nothing.
    const decRef = `${nsSlug}/main/specs/spec-1/decisions/dec-1`;
    const out = await executeServerTool(
      memexId,
      "decision",
      { verb: "resolve", ref: decRef, resolution: "done" },
      userId,
    );
    expect(out).not.toContain("std-1"); // no stored ballot → nothing routed
    expect(
      await db.select().from(decisionFacetBallots).where(eq(decisionFacetBallots.decisionId, decisionId)),
    ).toHaveLength(0);
  });

  it("reuses the creation ballot at resolution — footer only, no re-cast needed (ac-14, ac-5)", async () => {
    tagAc(AC(14));
    // A decision minted THROUGH create_decision carries a stored ballot. Resolving it with
    // NO ballot re-surfaces the governing standards from that stored ballot (the footer).
    const created = await executeServerTool(
      memexId,
      "decision",
      { verb: "create", ref: specRef, title: "Guard the auth path", context: "harden authz", facetBallot: fullBallot },
      userId,
    );
    const decRef = refOf(created);
    const out = await executeServerTool(
      memexId,
      "decision",
      { verb: "resolve", ref: decRef, resolution: "go with the guard" },
      userId,
    );
    expect(out).toContain("std-1"); // reused the creation ballot → readout appended
  });

  it("a fresh ballot at resolution validates + overrides the stored one (ac-14, ac-5)", async () => {
    tagAc(AC(14));
    tagAc(AC(5));
    // Mint with the INVERSE ballot, then override it at resolution with the full ballot.
    const created = await executeServerTool(
      memexId,
      "decision",
      {
        verb: "create",
        ref: specRef,
        title: "Cache approach",
        context: "which layer",
        facetBallot: { verdict: { "xc-security": false, "xc-perf": true }, none: false },
      },
      userId,
    );
    const decRef = refOf(created);
    const out = await executeServerTool(
      memexId,
      "decision",
      { verb: "resolve", ref: decRef, resolution: "layer it", facetBallot: fullBallot },
      userId,
    );
    expect(out).toContain("std-1");
    // The override landed: the stored verdict is now the fresh full ballot.
    const decId = decRef.match(/dec-(\d+)/)![1];
    const ballots = await db
      .select()
      .from(decisionFacetBallots)
      .innerJoin(decisions, eq(decisionFacetBallots.decisionId, decisions.id))
      .where(and(eq(decisions.memexId, memexId), eq(decisions.seq, Number(decId))));
    expect(ballots[0].decision_facet_ballots.verdict).toEqual({ "xc-security": true, "xc-perf": false });
  });
});

describe("update_task re-surfaces the routed standards at in_progress (spec-423 t-9, dec-10)", () => {
  const refOf = (out: string) => out.match(/ref:\s+(\S+)/)![1];

  it("appends an execution-framed readout re-derived from the stored ballot, logged occasion in_progress (ac-17)", async () => {
    tagAc(AC(17));
    const created = await executeServerTool(
      memexId,
      "task",
      { verb: "create", ref: specRef, title: "Wire the auth guard", description: "harden authz", facetBallot: fullBallot },
      userId,
    );
    const taskRef = refOf(created);

    const out = await executeServerTool(memexId, "task", { verb: "update", ref: taskRef, status: "in_progress" }, userId);
    // The governing standard is re-surfaced, with the execution-framed lead.
    expect(out).toContain("std-1");
    expect(out).toContain("You're starting this task");

    // The re-route was logged with occasion 'in_progress' (no new ballot cast).
    const logs = await db
      .select()
      .from(facetRoutingLog)
      .where(and(eq(facetRoutingLog.memexId, memexId), eq(facetRoutingLog.ownerRef, taskRef)));
    expect(logs.some((l) => (l.rankerParams as { occasion?: string } | null)?.occasion === "in_progress")).toBe(true);
  });

  it("appends a retrospective-audit readout at completion, logged occasion completed (ac-20)", async () => {
    tagAc(AC(20));
    const created = await executeServerTool(
      memexId,
      "task",
      { verb: "create", ref: specRef, title: "Wire the auth guard", description: "harden authz", facetBallot: fullBallot },
      userId,
    );
    const taskRef = refOf(created);
    await executeServerTool(memexId, "task", { verb: "update", ref: taskRef, status: "in_progress" }, userId);

    const out = await executeServerTool(memexId, "task", { verb: "update", ref: taskRef, status: "complete" }, userId);
    // Same governing standard, re-surfaced — but framed as the last-checkpoint audit.
    expect(out).toContain("std-1");
    expect(out).toContain("You've marked this task complete");

    // The completion re-route was logged with occasion 'completed' (no new ballot cast).
    const logs = await db
      .select()
      .from(facetRoutingLog)
      .where(and(eq(facetRoutingLog.memexId, memexId), eq(facetRoutingLog.ownerRef, taskRef)));
    expect(logs.some((l) => (l.rankerParams as { occasion?: string } | null)?.occasion === "completed")).toBe(true);
  });

  it("surfaces no footer for a task whose ballot governs no facet (ac-17)", async () => {
    tagAc(AC(17));
    const created = await executeServerTool(
      memexId,
      "task",
      {
        verb: "create",
        ref: specRef,
        title: "A no-facet chore",
        description: "docs only",
        facetBallot: { verdict: { "xc-security": false, "xc-perf": false }, none: true },
      },
      userId,
    );
    const out = await executeServerTool(memexId, "task", { verb: "update", ref: refOf(created), status: "in_progress" }, userId);
    expect(out).not.toContain("std-1");
    expect(out).not.toContain("You're starting this task");
  });
});
