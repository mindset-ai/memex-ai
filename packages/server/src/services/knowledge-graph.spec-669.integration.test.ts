// spec-669 t-11 (dec-8 point 4, ac-29): the Drift map counts what the Standards page
// counts. A Standard's open items are its drift reports AND its proposed rule changes;
// before this, the map read drift reports only, so a Standard with only rule changes
// waiting looked clean on the map while the Standards page said otherwise.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq } from "drizzle-orm";

// Writing a Standard embeds it; this test is about counts, so no provider is called.
vi.mock("../services/memex-embeddings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/memex-embeddings.js")>()),
  embedAndStoreSection: async () => {},
  embedAndStoreDoc: async () => {},
}));

import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { createStandard, flagDrift, proposeStandardChange } from "./standards.js";
import { createClause } from "./clauses.js";
import { knowledgeGraph } from "./knowledge-graph.js";

const AC29 = "mindset-prod/memex-building-itself/specs/spec-669/acs/ac-29";

let memexId: string;

beforeAll(async () => {
  memexId = (await makeTestMemexWithDevAdmin("kg669")).memexId;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

async function standardWithClause(title: string) {
  const std = await createStandard(memexId, { title, sections: [{ sectionType: "rule", content: "Do X." }] });
  const clause = await createClause(memexId, std.sections[0]!.id, "Do X.");
  return { std, sectionId: std.sections[0]!.id, clauseId: clause.id };
}

describe("spec-669 ac-29: the Drift map counts drift reports and rule changes per Standard", () => {
  it("counts each kind, and lists a Standard whose only open item is a rule change", async () => {
    tagAc(AC29);
    const both = await standardWithClause("Has both");
    await flagDrift(memexId, both.sectionId, "Drifted.");
    await flagDrift(memexId, both.sectionId, "Drifted again.");
    await proposeStandardChange(memexId, [{ op: "edit", clauseId: both.clauseId, after: "Do Y." }], "Why.");

    const onlyChange = await standardWithClause("Only a rule change");
    await proposeStandardChange(memexId, [{ op: "edit", clauseId: onlyChange.clauseId, after: "Do Z." }], "Why.");

    const g = await knowledgeGraph(memexId, { decisions: "none", semantic: false });
    const node = (id: string) => g.nodes.standards.find((s) => s.docId === id)!;

    expect(node(both.std.id).openDriftCount).toBe(2);
    expect(node(both.std.id).openRuleChangeCount).toBe(1);
    expect(node(onlyChange.std.id).openDriftCount).toBe(0);
    expect(node(onlyChange.std.id).openRuleChangeCount).toBe(1);
  });

  it("keeps the assignee summary about drift reports only", async () => {
    tagAc(AC29);
    const s = await standardWithClause("Unassigned change");
    await proposeStandardChange(memexId, [{ op: "edit", clauseId: s.clauseId, after: "Do W." }], "Why.");
    const g = await knowledgeGraph(memexId, { decisions: "none", semantic: false });
    expect(g.nodes.standards.find((n) => n.docId === s.std.id)!.unassignedDriftCount).toBe(0);
  });
});
