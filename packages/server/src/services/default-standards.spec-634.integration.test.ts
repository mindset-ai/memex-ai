// spec-634 issue-5 — the seeded default Standards carry correct facet verdicts against both
// kinds of vocabulary, are refused rather than written ballotless, and reach the Standards
// map and facet routing. DB-backed: the verdicts are rows, and routing reads them.

import { afterAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, facets, standardClauseFacets, standardClauses } from "../db/schema.js";
import { DEFAULT_STANDARDS } from "../db/default-standards.fixture.js";
import { LEGACY_DEFAULT_STANDARDS } from "../db/default-standards.legacy.fixture.js";
import { addSectionWithClauses } from "./clauses.js";
import { seedDefaultFacetsForOwner } from "./default-facets.js";
import {
  DefaultStandardsRefusedError,
  seedDefaultStandards,
  seedMissingDefaultStandards,
} from "./default-standards.js";
import { createDocDraft } from "./documents.js";
import { routeFacets } from "./facet-routing.js";
import { ownerForMemex } from "./shared/memex-ownership.js";
import { standardsGraph } from "./standards-graph.js";
import { makePersonalTestMemex, makeTestMemex } from "./test-helpers.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

const memexIds: string[] = [];
afterAll(async () => {
  if (memexIds.length) await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
});

async function memexWithVocabulary(kind: "org" | "memex"): Promise<string> {
  const memexId = kind === "org" ? await makeTestMemex("s634") : await makePersonalTestMemex("s634p");
  memexIds.push(memexId);
  const owner = await ownerForMemex(memexId);
  expect(owner?.ownerType).toBe(kind);
  await seedDefaultFacetsForOwner(owner!);
  return memexId;
}

const standardDocs = (memexId: string) =>
  db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, "standard")));

// Each live clause with the facet keys its verdict names (an empty list = no member rows).
async function clauseVerdicts(memexId: string) {
  const rows = await db
    .select({ clauseId: standardClauses.id, body: standardClauses.body, key: facets.key })
    .from(standardClauses)
    .leftJoin(standardClauseFacets, eq(standardClauseFacets.clauseId, standardClauses.id))
    .leftJoin(facets, eq(facets.id, standardClauseFacets.facetId))
    .where(eq(standardClauses.memexId, memexId));
  const byBody = new Map<string, string[]>();
  for (const row of rows) {
    const keys = byBody.get(row.body) ?? [];
    if (row.key) keys.push(row.key);
    byBody.set(row.body, keys);
  }
  return byBody;
}

const expectedVerdicts = () =>
  new Map(
    DEFAULT_STANDARDS.flatMap((std) =>
      std.sections.flatMap((s) => s.clauses.map((body, i) => [body, [...s.facets[i]].sort()] as const)),
    ),
  );

describe.each(["org", "memex"] as const)("seeding against a %s-owned vocabulary", (kind) => {
  it("writes the three defaults with every clause's verdict persisted", async () => {
    tagAc(AC(11));
    tagAc(AC(12));
    tagAc(AC(8));
    const memexId = await memexWithVocabulary(kind);
    await seedDefaultStandards(memexId);

    expect((await standardDocs(memexId)).map((d) => d.title).sort()).toEqual(
      DEFAULT_STANDARDS.map((s) => s.title).sort(),
    );
    const actual = await clauseVerdicts(memexId);
    const expected = expectedVerdicts();
    expect(actual.size).toBe(expected.size);
    for (const [body, keys] of expected) {
      expect([...(actual.get(body) ?? [])].sort(), body).toEqual(keys);
    }
  });
});

describe("refusing a ballotless seed", () => {
  it("refuses a Memex with no vocabulary and writes no Standard", async () => {
    tagAc(AC(12));
    const memexId = await makePersonalTestMemex("s634n");
    memexIds.push(memexId);
    await expect(seedDefaultStandards(memexId)).rejects.toBeInstanceOf(DefaultStandardsRefusedError);
    await expect(seedMissingDefaultStandards(memexId)).rejects.toThrow(/no facet vocabulary/i);
    expect(await standardDocs(memexId)).toHaveLength(0);
  });

  it("refuses a vocabulary that lacks a facet the defaults name, naming it", async () => {
    tagAc(AC(12));
    const memexId = await memexWithVocabulary("org");
    const owner = (await ownerForMemex(memexId))!;
    await db
      .delete(facets)
      .where(and(eq(facets.ownerType, owner.ownerType), eq(facets.ownerId, owner.ownerId), eq(facets.key, "observability")));
    await expect(seedMissingDefaultStandards(memexId)).rejects.toThrow(/observability/);
    expect(await standardDocs(memexId)).toHaveLength(0);
  });
});

describe("where the defaults surface", () => {
  it("appear as nodes in the Standards map graph", async () => {
    tagAc(AC(13));
    const memexId = await memexWithVocabulary("org");
    await seedDefaultStandards(memexId);
    const graph = await standardsGraph(memexId, { semanticThreshold: 1 });
    expect(graph.nodes.map((n) => n.title).sort()).toEqual(DEFAULT_STANDARDS.map((s) => s.title).sort());
    expect(graph.nodes.every((n) => n.clauseCount > 0)).toBe(true);
  });

  it.each([
    ["test-coverage", "testing"],
    ["security", "security"],
    ["observability", "errors-and-logging"],
  ])("facet routing for %s surfaces the %s default", async (facetKey, stdKey) => {
    tagAc(AC(13));
    const memexId = await memexWithVocabulary("memex");
    await seedDefaultStandards(memexId);
    const result = await routeFacets(memexId, [facetKey], "change how this service behaves", null, null);
    const title = DEFAULT_STANDARDS.find((s) => s.key === stdKey)!.title;
    const hit = result.surfaced.find((r) => r.title === title);
    expect(hit, `${title} not surfaced for ${facetKey}`).toBeDefined();
    expect(hit!.facetKeys).toContain(facetKey);
  });
});

describe("existing Memexes keep their Standards", () => {
  it("leaves a Memex holding the earlier six untouched", async () => {
    tagAc(AC(15));
    const memexId = await memexWithVocabulary("org");
    for (const std of LEGACY_DEFAULT_STANDARDS.slice(0, 2)) {
      const doc = await createDocDraft(memexId, std.title, "", "standard");
      const section = std.sections[0];
      await addSectionWithClauses(
        memexId,
        doc.id,
        section.sectionType,
        section.clauses.map((body, i) => ({ body, facets: section.facets?.[i] ?? [] })),
        section.title,
      );
    }
    const before = await standardDocs(memexId);
    const clausesBefore = await clauseVerdicts(memexId);

    await seedDefaultStandards(memexId);

    expect(await standardDocs(memexId)).toEqual(before);
    expect(await clauseVerdicts(memexId)).toEqual(clausesBefore);
  });
});
