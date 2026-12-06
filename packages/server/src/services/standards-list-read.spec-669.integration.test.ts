// spec-669 t-2 (dec-4, dec-5): what the Standards page reads in one go.
//
//   • ac-14 — open drift and open proposed rule changes come back as two SEPARATE
//     numbers per Standard, and the read costs the same number of queries for one
//     Standard as for many.
//   • ac-16 — a Standard carries every discipline it has a tagged clause in, with the
//     number of clauses tagged to each, most first.
//   • ac-17 — a Standard with no tagged clause carries an empty list (the page's
//     "no discipline yet" tile is built from exactly that).
//
// DB-backed: the claims are about what the real joins return and how many statements
// reach Postgres, neither of which a mocked query can show.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db, sqlClient } from "../db/connection.js";
import {
  documents,
  docComments,
  docSections,
  facets,
  memexes,
  namespaces,
  standardClauses,
  standardClauseFacets,
} from "../db/schema.js";
import { makeTestMemex, makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { createDocDraft, listDocs } from "./documents.js";
import { createStandard, flagDrift } from "./standards.js";
import { addComment } from "./comments.js";
import { updateMemexVisibility } from "./memexes.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-669";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const cleanup = { docs: [] as string[], orgs: [] as string[], publicMemexes: [] as string[] };

afterAll(async () => {
  for (const id of cleanup.publicMemexes) await updateMemexVisibility(id, "private").catch(() => {});
  if (cleanup.docs.length) {
    await db.delete(documents).where(inArray(documents.id, cleanup.docs)).catch(() => {});
  }
  for (const orgId of cleanup.orgs) {
    await db.delete(facets).where(and(eq(facets.ownerType, "org"), eq(facets.ownerId, orgId))).catch(() => {});
  }
});

async function orgIdFor(memexId: string): Promise<string> {
  const [row] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (!row?.orgId) throw new Error("test memex has no owning org");
  return row.orgId;
}

// A fresh org per test Memex, so its vocabulary is exactly what is seeded here (std-37).
async function seedVocabulary(
  memexId: string,
  entries: Array<{ key: string; name?: string; ord: number }>,
): Promise<Map<string, string>> {
  const orgId = await orgIdFor(memexId);
  cleanup.orgs.push(orgId);
  const ids = new Map<string, string>();
  for (const e of entries) {
    const [f] = await db
      .insert(facets)
      .values({ ownerType: "org", ownerId: orgId, key: e.key, name: e.name ?? null, description: `About ${e.key}`, ord: e.ord })
      .returning();
    ids.set(e.key, f.id);
  }
  return ids;
}

// One Standard whose clauses are tagged per `clauseTags` — one entry per clause, each
// the discipline keys that clause governs ([] = a clause explicitly tagged to nothing).
async function seedStandard(
  memexId: string,
  title: string,
  facetIds: Map<string, string>,
  clauseTags: string[][],
) {
  const standard = await createStandard(memexId, {
    title,
    sections: [{ sectionType: "rule", content: `${title}.` }],
  });
  cleanup.docs.push(standard.id);
  const sectionId = standard.sections[0].id;
  for (let i = 0; i < clauseTags.length; i++) {
    const [clause] = await db
      .insert(standardClauses)
      .values({ memexId, docId: standard.id, sectionId, seq: 100 + i, position: 100 + i, body: `clause ${i}` })
      .returning();
    if (clauseTags[i].length === 0) {
      await db.insert(standardClauseFacets).values({ memexId, clauseId: clause.id, facetId: null });
    }
    for (const key of clauseTags[i]) {
      await db.insert(standardClauseFacets).values({ memexId, clauseId: clause.id, facetId: facetIds.get(key)! });
    }
  }
  return { id: standard.id, handle: standard.handle, sectionId };
}

describe("spec-669 ac-14: drift and proposed changes are two separate counts", () => {
  let memexId: string;
  beforeAll(async () => {
    memexId = await makeTestMemex("s669cnt");
  });

  it("counts open drift and open proposed rule changes separately, per Standard", async () => {
    tagAc(AC(14));
    const none = new Map<string, string>();
    const both = await seedStandard(memexId, "Has drift and proposals", none, []);
    const quiet = await seedStandard(memexId, "Nothing waiting", none, []);
    const driftOnly = await seedStandard(memexId, "Drift only", none, []);

    await flagDrift(memexId, both.sectionId, "the code drifted");
    await addComment(memexId, both.sectionId, "Author", "reword the rule", { type: "plan_revision" });
    await addComment(memexId, both.sectionId, "Author", "reword it again", { type: "plan_revision" });
    await flagDrift(memexId, driftOnly.sectionId, "drift one");
    await flagDrift(memexId, driftOnly.sectionId, "drift two");

    const rows = await listDocs(memexId, { docType: "standard", includeDriftCount: true });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(both.id)).toMatchObject({ driftCount: 1, proposedChangeCount: 2 });
    expect(byId.get(quiet.id)).toMatchObject({ driftCount: 0, proposedChangeCount: 0 });
    expect(byId.get(driftOnly.id)).toMatchObject({ driftCount: 2, proposedChangeCount: 0 });
  });

  it("a resolved proposal stops counting, and an ordinary comment never counts", async () => {
    tagAc(AC(14));
    const standard = await seedStandard(memexId, "One proposal, then resolved", new Map(), []);
    const proposal = await addComment(memexId, standard.sectionId, "Author", "change it", { type: "plan_revision" });
    await addComment(memexId, standard.sectionId, "Author", "just a note", { type: "discussion" });

    const before = (await listDocs(memexId, { docType: "standard", includeDriftCount: true })).find((r) => r.id === standard.id);
    expect(before).toMatchObject({ driftCount: 0, proposedChangeCount: 1 });

    await db.update(docComments).set({ resolvedAt: new Date() }).where(eq(docComments.id, proposal.id));
    const after = (await listDocs(memexId, { docType: "standard", includeDriftCount: true })).find((r) => r.id === standard.id);
    expect(after).toMatchObject({ driftCount: 0, proposedChangeCount: 0 });
  });

  it("a Spec never carries either count, and neither is set unless asked for", async () => {
    tagAc(AC(14));
    const spec = await createDocDraft(memexId, "A Spec with a forced proposal", "purpose", "spec");
    cleanup.docs.push(spec.id);
    await addComment(memexId, spec.sections[0].id, "Author", "forced", { type: "plan_revision" });

    const asked = (await listDocs(memexId, { includeDriftCount: true })).find((r) => r.id === spec.id);
    expect(asked?.driftCount).toBeUndefined();
    expect(asked?.proposedChangeCount).toBeUndefined();

    const notAsked = await listDocs(memexId, { docType: "standard" });
    expect(notAsked.length).toBeGreaterThan(0);
    for (const r of notAsked) expect(r.proposedChangeCount).toBeUndefined();
  });
});

describe("spec-669 ac-16 / ac-17: each Standard carries its disciplines", () => {
  let memexId: string;
  let ids: Map<string, string>;
  beforeAll(async () => {
    memexId = await makeTestMemex("s669dis");
    ids = await seedVocabulary(memexId, [
      { key: "security", name: "Security", ord: 1 },
      { key: "api-design", ord: 2 },
      { key: "performance", name: "Performance", ord: 3 },
    ]);
  });

  it("lists every discipline a Standard has a tagged clause in, most clauses first", async () => {
    tagAc(AC(16));
    // security ×1, api-design ×3 (one clause carries both), performance ×0.
    const standard = await seedStandard(memexId, "Public API shape", ids, [
      ["api-design"],
      ["api-design", "security"],
      ["api-design"],
    ]);
    const row = (await listDocs(memexId, { docType: "standard", includeDisciplines: true })).find((r) => r.id === standard.id);
    expect(row?.disciplines).toEqual([
      // No display name stored → the key is the name, the same rule the pills use.
      { key: "api-design", name: "api-design", clauseCount: 3 },
      { key: "security", name: "Security", clauseCount: 1 },
    ]);
  });

  it("breaks a tie in clause count by the vocabulary's own order", async () => {
    tagAc(AC(16));
    const standard = await seedStandard(memexId, "Tied", ids, [["performance"], ["security"]]);
    const row = (await listDocs(memexId, { docType: "standard", includeDisciplines: true })).find((r) => r.id === standard.id);
    expect(row?.disciplines?.map((d) => d.key)).toEqual(["security", "performance"]);
  });

  it("does not count a deleted clause", async () => {
    tagAc(AC(16));
    const standard = await seedStandard(memexId, "One live clause, one deleted", ids, [["security"], ["security"]]);
    const [gone] = await db
      .select({ id: standardClauses.id })
      .from(standardClauses)
      .where(and(eq(standardClauses.docId, standard.id), eq(standardClauses.seq, 101)));
    await db.update(standardClauses).set({ status: "deleted" }).where(eq(standardClauses.id, gone.id));
    const row = (await listDocs(memexId, { docType: "standard", includeDisciplines: true })).find((r) => r.id === standard.id);
    expect(row?.disciplines).toEqual([{ key: "security", name: "Security", clauseCount: 1 }]);
  });

  it("a Standard with no tagged clause carries an empty list, not a missing field", async () => {
    tagAc(AC(17));
    const untagged = await seedStandard(memexId, "Never classified", ids, []);
    // A clause explicitly tagged "governs nothing" is still no discipline.
    const nothing = await seedStandard(memexId, "Classified as nothing", ids, [[]]);
    const rows = await listDocs(memexId, { docType: "standard", includeDisciplines: true });
    expect(rows.find((r) => r.id === untagged.id)?.disciplines).toEqual([]);
    expect(rows.find((r) => r.id === nothing.id)?.disciplines).toEqual([]);
  });

  it("is absent unless asked for, and a Spec never carries it", async () => {
    tagAc(AC(16));
    const plain = await listDocs(memexId, { docType: "standard" });
    for (const r of plain) expect(r.disciplines).toBeUndefined();

    const spec = await createDocDraft(memexId, "A Spec", "purpose", "spec");
    cleanup.docs.push(spec.id);
    const asked = (await listDocs(memexId, { includeDisciplines: true })).find((r) => r.id === spec.id);
    expect(asked?.disciplines).toBeUndefined();
  });
});

describe("spec-669 ac-14: the read does not cost more queries for more Standards", () => {
  // Every query Drizzle sends goes through the pooled client's `unsafe`, so counting
  // those calls counts statements. Each measurement is taken twice and the smaller kept,
  // so a stray background write from seeding cannot inflate one side.
  async function queriesFor(memexId: string): Promise<{ queries: number; rows: number }> {
    let best = Number.POSITIVE_INFINITY;
    let rows = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const spy = vi.spyOn(sqlClient, "unsafe");
      try {
        const result = await listDocs(memexId, {
          docType: "standard",
          includeDriftCount: true,
          includeDisciplines: true,
        });
        rows = result.length;
        best = Math.min(best, spy.mock.calls.length);
      } finally {
        spy.mockRestore();
      }
    }
    return { queries: best, rows };
  }

  it("one Standard and eight Standards cost the same number of queries", async () => {
    tagAc(AC(14));
    const small = await makeTestMemex("s669q1");
    const large = await makeTestMemex("s669q8");
    const smallIds = await seedVocabulary(small, [{ key: "security", ord: 1 }]);
    const largeIds = await seedVocabulary(large, [{ key: "security", ord: 1 }, { key: "testing", ord: 2 }]);

    const only = await seedStandard(small, "The only one", smallIds, [["security"]]);
    await flagDrift(small, only.sectionId, "drift");
    for (let i = 0; i < 8; i++) {
      const s = await seedStandard(large, `Standard ${i}`, largeIds, [["security"], ["testing"]]);
      await flagDrift(large, s.sectionId, `drift ${i}`);
      await addComment(large, s.sectionId, "Author", `proposal ${i}`, { type: "plan_revision" });
    }
    // Let any fire-and-forget work from seeding settle before counting.
    await new Promise((resolve) => setTimeout(resolve, 250));

    const one = await queriesFor(small);
    const eight = await queriesFor(large);
    expect(one.rows).toBe(1);
    expect(eight.rows).toBe(8);
    expect(one.queries).toBeGreaterThan(0);
    expect(eight.queries).toBe(one.queries);
  });
});

describe("spec-669 t-2: the page's reads over HTTP", () => {
  let slug: string;
  let memexId: string;
  let standardId: string;

  beforeAll(async () => {
    const made = await makeTestMemexWithDevAdmin("s669http");
    slug = made.slug;
    memexId = made.memexId;
    const ids = await seedVocabulary(memexId, [
      { key: "security", name: "Security", ord: 1 },
      { key: "accessibility", name: "Accessibility", ord: 2 },
    ]);
    const standard = await seedStandard(memexId, "Hide what you cannot see", ids, [["security"]]);
    standardId = standard.id;
    await flagDrift(memexId, standard.sectionId, "drift");
    await addComment(memexId, standard.sectionId, "Author", "proposal", { type: "plan_revision" });
  });

  it("a private Memex answers an anonymous reader 404 on the vocabulary read", async () => {
    tagAc(AC(14));
    const { app } = await import("../app.js");
    const res = await app.request(`/api/${slug}/main/standards/disciplines`);
    expect(res.status).toBe(404);
  });

  it("the list read returns both counts and the disciplines; the vocabulary read names every discipline", async () => {
    tagAc(AC(14));
    tagAc(AC(16));
    await updateMemexVisibility(memexId, "public");
    cleanup.publicMemexes.push(memexId);
    const { app } = await import("../app.js");

    const list = await app.request(`/api/${slug}/main/docs?type=standard&include=driftCount,disciplines`);
    expect(list.status).toBe(200);
    const rows = (await list.json()) as Array<Record<string, unknown>>;
    const row = rows.find((r) => r.id === standardId);
    expect(row).toMatchObject({
      driftCount: 1,
      proposedChangeCount: 1,
      disciplines: [{ key: "security", name: "Security", clauseCount: 1 }],
      shortName: null,
      plainSummary: null,
    });

    // The vocabulary includes a discipline no Standard uses yet — the page names those
    // ("No rules yet for …"), so it cannot be derived from the list read alone.
    const vocab = await app.request(`/api/${slug}/main/standards/disciplines`);
    expect(vocab.status).toBe(200);
    expect(await vocab.json()).toEqual([
      { key: "security", name: "Security", description: "About security" },
      { key: "accessibility", name: "Accessibility", description: "About accessibility" },
    ]);
  });
});
