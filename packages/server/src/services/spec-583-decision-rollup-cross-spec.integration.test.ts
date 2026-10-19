// spec-583 t-12 (dec-6 point 4, ac-31) — a criterion on another Spec never counts
// toward the causing decision's implementation-AC coverage.
//
// Accepting a supersession links the criterion to the decision it was made under
// (spec-566 ac-33: the change is reachable from the decision). Cross-Spec, that puts
// Y's criterion under X/dec-N. The per-decision roll-up joined `ac_parent_links →
// acs` with no Spec filter, so the link made X's decision look covered and silenced
// the decisions-need-acs nudge with a criterion X does not own. The link is kept —
// the traversal needs it — and the roll-up counts only the decision's own Spec.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acParentLinks, documents, memexes, namespaces, orgMemberships, specLifecycleEvents, users } from "../db/schema.js";
import { createAc, listResolvedDecisionImplAcCoverage } from "./acs.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { createDocDraft } from "./documents.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const AC_31 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-31";

let memexId: string;
let ownerId: string;
const createdDocIds: string[] = [];

async function seedSpec(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec", undefined, undefined, ownerId);
  createdDocIds.push(doc.id);
  return doc;
}

/** X/dec-1 resolved with no implementation AC of its own; it revises Y's criterion. */
async function seedAcceptedCrossSpec() {
  const x = await seedSpec("causing Spec X");
  const y = await seedSpec("criterion Spec Y");
  const yAc = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: "writes a CSV" });
  const decision = await createDecision(memexId, x.id, "Export PDF everywhere");
  await resolveDecision(memexId, decision.id, "PDF.");
  const { comment } = await proposeAcSupersession({
    memexId, acId: yAc.id, decisionId: decision.id, proposedStatement: "writes a PDF",
  });
  await acceptAcSupersession(memexId, comment.id, { actorUserId: ownerId, channel: "mcp" });
  return { x, y, yAcId: yAc.id, decisionId: decision.id };
}

const coverageOf = async (briefId: string, decisionId: string) =>
  (await listResolvedDecisionImplAcCoverage(memexId, briefId)).find((c) => c.decisionId === decisionId)!;

beforeAll(async () => {
  memexId = await makeTestMemex("dr583");
  const [ns] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  const [u] = await db
    .insert(users)
    .values({ email: `dr583-${Date.now()}@memex.ai`, name: "Owner" } as typeof users.$inferInsert)
    .returning();
  ownerId = u!.id;
  await db.insert(orgMemberships).values({ userId: ownerId, orgId: ns!.orgId!, role: "member" });
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  await db.delete(users).where(eq(users.id, ownerId)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-12 — the decision roll-up counts only the decision's own Spec (ac-31)", () => {
  it("leaves a naked decision naked after a cross-Spec accept, while the link is kept", async () => {
    tagAc(AC_31);
    const s = await seedAcceptedCrossSpec();

    // Precondition: the accept DID link Y's criterion under X's decision.
    const links = await db.select().from(acParentLinks).where(eq(acParentLinks.acId, s.yAcId));
    expect(links.some((l) => l.parentKind === "decision" && l.parentId === s.decisionId)).toBe(true);

    expect((await coverageOf(s.x.id, s.decisionId)).implementationAcCount).toBe(0);
  });

  it("still counts the decision's own implementation ACs (positive control)", async () => {
    tagAc(AC_31);
    const s = await seedAcceptedCrossSpec();
    await createAc({
      memexId, briefId: s.x.id, kind: "implementation", statement: "X's own proof",
      parent: { kind: "decision", id: s.decisionId },
    });

    // Exactly one: X's own criterion counts, Y's revised one still does not.
    expect((await coverageOf(s.x.id, s.decisionId)).implementationAcCount).toBe(1);
  });
});
