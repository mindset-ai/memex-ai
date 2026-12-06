// spec-669 t-3, t-16 (dec-3, dec-9): the Standards search reads.
//
// dec-9 (option C): the page's search previews what the coding agent is told. It runs
// the agent's own lookup (routeFacets) and shows its result.
//   • ac-34 — same Standards, same order, same inline set and readout text as the agent.
//   • ac-35 — disciplines suggested with no model call; an explicit choice is used as is.
//   • ac-12 — in-full Standards carry their sections with clause refs; the rest are named.
//   • ac-13 — words sharing a query word's stem are highlighted in the quoted text.
//   • ac-11 — a result's chips are the chosen disciplines it governs.
//   • ac-31 — at most ten, in the agent's order.
//   • ac-9  — no generative model call.
//   • ac-18 — scoped to the caller's readable Memex; a private Memex is 404 to outsiders.
//   • ac-5  — the exact-text fallback matches the literal phrase, not its stem.
//
// DB-backed: the preview runs over what the real lookup and the real clause rows
// return, so a mocked lookup could pass while the join that feeds it is wrong.

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray } from "drizzle-orm";

// ac-9: any reach for the model client from this read is a failure, so the client is
// replaced with one that records the call and throws.
const { getAnthropicClient } = vi.hoisted(() => ({
  getAnthropicClient: vi.fn(() => {
    throw new Error("the Standards search must not reach the model client");
  }),
}));
vi.mock("../agent/anthropic-client.js", () => ({ getAnthropicClient }));

import { db } from "../db/connection.js";
import {
  documents,
  facets,
  memexes,
  namespaces,
  standardClauses,
  standardClauseFacets,
} from "../db/schema.js";
import { makeTestMemex, makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { createStandard, flagDrift, setStandardPlainTerms } from "./standards.js";
import { addComment } from "./comments.js";
import { embedAndStoreDoc } from "./memex-embeddings.js";
import { updateMemexVisibility } from "./memexes.js";
import type { EmbeddingProvider } from "./embedding-provider.js";
import type { Reranker, RerankDoc } from "./facet-rerank.js";
import {
  previewAgentStandards,
  searchStandards,
  type AgentPreviewStandard,
  type StandardsSearchResult,
} from "./standards-search.js";
import { formatRoutedStandards, routeFacets } from "./facet-routing.js";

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

afterEach(() => {
  vi.restoreAllMocks();
  getAnthropicClient.mockClear();
});

async function seedVocabulary(memexId: string, keys: Array<{ key: string; name: string }>) {
  const [row] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  const orgId = row!.orgId!;
  cleanup.orgs.push(orgId);
  const ids = new Map<string, string>();
  for (let i = 0; i < keys.length; i++) {
    const [f] = await db
      .insert(facets)
      .values({ ownerType: "org", ownerId: orgId, key: keys[i].key, name: keys[i].name, description: keys[i].key, ord: i })
      .returning();
    ids.set(keys[i].key, f.id);
  }
  return ids;
}

interface ClauseSeed {
  body: string;
  tags?: string[];
}

// One Standard, one "rule" section, composed of the given clauses (cl-1, cl-2, … in order).
async function seedStandard(
  memexId: string,
  title: string,
  clauses: ClauseSeed[],
  opts: { facetIds?: Map<string, string>; provider?: EmbeddingProvider } = {},
) {
  const standard = await createStandard(memexId, {
    title,
    sections: [{ sectionType: "rule", content: clauses.map((c) => c.body).join("\n\n") }],
  });
  cleanup.docs.push(standard.id);
  const sectionId = standard.sections[0].id;
  for (let i = 0; i < clauses.length; i++) {
    const [clause] = await db
      .insert(standardClauses)
      .values({ memexId, docId: standard.id, sectionId, seq: i + 1, position: i + 1, body: clauses[i].body })
      .returning();
    for (const key of clauses[i].tags ?? []) {
      await db.insert(standardClauseFacets).values({ memexId, clauseId: clause.id, facetId: opts.facetIds!.get(key)! });
    }
  }
  if (opts.provider) await embedAndStoreDoc(standard.id, { provider: opts.provider });
  return { id: standard.id, handle: standard.handle, sectionId };
}

// A re-ranker that scores each clause by the first rule whose text it contains.
function fakeReranker(rules: Array<[needle: string, score: number]>): Reranker & { calls: RerankDoc[][] } {
  const calls: RerankDoc[][] = [];
  return {
    model: "fake:rerank",
    calls,
    async rerank(_query, docs) {
      calls.push(docs);
      const scores = new Map<string, number>();
      for (const d of docs) {
        const rule = rules.find(([needle]) => d.text.includes(needle));
        scores.set(d.handle, rule ? rule[1] : 0);
      }
      return scores;
    },
  };
}

// Places text in one of two orthogonal directions: anything about zebras (by either
// name) on one axis, everything else on the other. A query that says "stripedhorse"
// is therefore nearest to a section that only ever says "zebra" — a match by meaning
// with no word in common.
function meaningProvider(): EmbeddingProvider & { queryCalls: number } {
  const provider = {
    name: "fake-s669-meaning-1536",
    dim: 1536,
    maxBatchSize: 16,
    queryCalls: 0,
    async embed(texts: string[], kind: "document" | "query"): Promise<number[][]> {
      if (kind === "query") provider.queryCalls += 1;
      return texts.map((t) => {
        const v = new Array(1536).fill(0);
        v[/zebra|stripedhorse/i.test(t) ? 0 : 1] = 1;
        return v;
      });
    },
  };
  return provider;
}

function highlighted(result: StandardsSearchResult): string[] {
  return result.clause.highlights.map((h) => result.clause.body.slice(h.start, h.end));
}

function sectionHighlights(std: AgentPreviewStandard): string[] {
  return std.sections.flatMap((sec) => sec.highlights.map((h) => sec.content.slice(h.start, h.end)));
}

const all = (r: { results: StandardsSearchResult[] }) => r.results;

describe("spec-669 ac-34: the page shows what the agent's lookup returns", () => {
  let memexId: string;
  const handles: string[] = [];

  beforeAll(async () => {
    memexId = await makeTestMemex("s669agent");
    const facetIds = await seedVocabulary(memexId, [
      { key: "security", name: "Security" },
      { key: "api-design", name: "API design" },
    ]);
    // Seven Standards, all governing security, so the readout inlines five and points to two.
    for (const word of ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf"]) {
      const std = await seedStandard(
        memexId,
        `Rule ${word}`,
        [
          { body: `Every ${word} token is kept out of logs.`, tags: ["security"] },
          { body: `The ${word} route returns 404 to strangers.`, tags: ["api-design"] },
        ],
        { facetIds },
      );
      handles.push(std.handle);
    }
  });

  it("returns routeFacets' Standards in its order, inlining exactly what the readout inlines", async () => {
    tagAc(AC(34));
    tagAc(AC(31));
    const query = "keep tokens out of logs";
    const agent = await routeFacets(memexId, ["security"], query, null, null);
    const preview = await previewAgentStandards(memexId, query, { facetKeys: ["security"], provider: null, reranker: null });

    expect(preview.standards.map((s) => s.handle)).toEqual(agent.surfaced.map((s) => s.handle));
    expect(preview.readout).toBe(formatRoutedStandards(agent, "created"));
    expect(preview.rankerModel).toBe(agent.rankerModel);

    // The readout inlines the top five; the page marks exactly those as in full.
    const inFull = preview.standards.filter((s) => s.inFull).map((s) => s.handle);
    expect(inFull).toEqual(agent.surfaced.slice(0, 5).map((s) => s.handle));
    for (const h of inFull) expect(preview.readout).toContain(`▸ ${h} —`);
    for (const s of preview.standards.filter((x) => !x.inFull)) {
      expect(preview.readout).toContain(`▸ ${s.handle} —`);
      expect(s.sections).toEqual([]);
    }
  });

  it("an in-full Standard carries the readout's sections with their clause refs (ac-12)", async () => {
    tagAc(AC(34));
    tagAc(AC(12));
    const agent = await routeFacets(memexId, ["security"], "tokens in logs", null, null);
    const preview = await previewAgentStandards(memexId, "tokens in logs", {
      facetKeys: ["security"],
      provider: null,
      reranker: null,
    });
    const first = preview.standards[0];
    const agentFirst = agent.surfaced[0];
    expect(first.inFull).toBe(true);
    expect(first.sections.map((s) => s.title)).toEqual(agentFirst.sections!.map((s) => s.sectionTitle));
    expect(first.sections[0].content).toBe(agentFirst.sections![0].content);
    expect(first.sections[0].clauses.map((c) => c.ref)).toEqual(agentFirst.sections![0].clauseRefs);
    expect(first.sections[0].clauses.map((c) => c.handle)).toEqual(["cl-1"]);
    // No internal id leaves the read.
    expect(JSON.stringify(preview)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it("an empty query looks nothing up and returns nothing", async () => {
    tagAc(AC(34));
    const preview = await previewAgentStandards(memexId, "   ", { facetKeys: ["security"], provider: null, reranker: null });
    expect(preview.standards).toEqual([]);
    expect(preview.readout).toBe("");
  });

  it("never lists more than ten Standards (ac-31)", async () => {
    tagAc(AC(31));
    const memex2 = await makeTestMemex("s669ten");
    const ids = await seedVocabulary(memex2, [{ key: "security", name: "Security" }]);
    for (let i = 0; i < 12; i++) {
      await seedStandard(memex2, `Secret rule ${i}`, [{ body: `Secret ${i} stays out of code.`, tags: ["security"] }], {
        facetIds: ids,
      });
    }
    const preview = await previewAgentStandards(memex2, "secret in code", { facetKeys: ["security"], provider: null, reranker: null });
    expect(preview.standards).toHaveLength(10);
    expect(preview.standards.filter((s) => s.inFull)).toHaveLength(5);
  });
});

describe("spec-669 ac-35: disciplines are suggested without a model, and a choice is used as is", () => {
  let memexId: string;

  beforeAll(async () => {
    memexId = await makeTestMemex("s669sugg");
    const facetIds = await seedVocabulary(memexId, [
      { key: "security", name: "Security" },
      { key: "db-migrations", name: "Database & migrations" },
      { key: "design-ux", name: "Design & UX" },
      { key: "observability", name: "Observability" },
    ]);
    await seedStandard(
      memexId,
      "Schema changes",
      [{ body: "A migration that drops a column ships in two releases.", tags: ["db-migrations"] }],
      { facetIds },
    );
    await seedStandard(
      memexId,
      "Empty states",
      [{ body: "Every list screen has an empty state that says what to do next.", tags: ["design-ux"] }],
      { facetIds },
    );
    await seedStandard(memexId, "Logging", [{ body: "Every failure is logged with its cause.", tags: ["observability"] }], {
      facetIds,
    });
  });

  it("suggests a discipline whose key or name shares a stem with a word of the search", async () => {
    tagAc(AC(35));
    tagAc(AC(9));
    const preview = await previewAgentStandards(memexId, "write the migrations for orders", { provider: null, reranker: null });
    const suggested = preview.disciplines.filter((d) => d.suggested).map((d) => d.key);
    expect(suggested).toContain("db-migrations");
    expect(suggested).not.toContain("observability");
    expect(getAnthropicClient).not.toHaveBeenCalled();
  });

  it("suggests the disciplines of clauses the search finds that share its words", async () => {
    tagAc(AC(35));
    // No discipline is named "empty", "list" or "screen", but the clause that says so is
    // design-ux. (Full-text search wants every word; locally there is no vector arm.)
    const preview = await previewAgentStandards(memexId, "empty list screen", { provider: null, reranker: null });
    const suggested = preview.disciplines.filter((d) => d.suggested).map((d) => d.key);
    expect(suggested).toEqual(["design-ux"]);
    // The suggestions are what the lookup used, and they read as selected.
    expect(preview.disciplines.filter((d) => d.selected).map((d) => d.key)).toEqual(["design-ux"]);
    expect(preview.standards[0].title).toBe("Empty states");
  });

  it("lists the whole vocabulary in its own order, so any discipline can be turned on", async () => {
    tagAc(AC(35));
    const preview = await previewAgentStandards(memexId, "a new list screen", { provider: null, reranker: null });
    expect(preview.disciplines.map((d) => d.key)).toEqual(["security", "db-migrations", "design-ux", "observability"]);
    expect(preview.disciplines.find((d) => d.key === "db-migrations")!.name).toBe("Database & migrations");
  });

  it("uses exactly the disciplines a person chose, suggesting nothing over them", async () => {
    tagAc(AC(35));
    const preview = await previewAgentStandards(memexId, "a new list screen", {
      facetKeys: ["observability"],
      provider: null,
      reranker: null,
    });
    expect(preview.disciplines.filter((d) => d.selected).map((d) => d.key)).toEqual(["observability"]);
    expect(preview.disciplines.some((d) => d.suggested)).toBe(false);
    expect(preview.readout).toBe(
      formatRoutedStandards(await routeFacets(memexId, ["observability"], "a new list screen", null, null), "created"),
    );
  });

  it("an empty choice means no disciplines: only the search's own words find Standards", async () => {
    tagAc(AC(35));
    const preview = await previewAgentStandards(memexId, "list screen", { facetKeys: [], provider: null, reranker: null });
    expect(preview.disciplines.some((d) => d.selected)).toBe(false);
    expect(preview.standards.map((s) => s.title)).toEqual(["Empty states"]);
  });

  it("a key the vocabulary does not have is ignored", async () => {
    tagAc(AC(35));
    const preview = await previewAgentStandards(memexId, "list screen", {
      facetKeys: ["no-such-thing", "design-ux"],
      provider: null,
      reranker: null,
    });
    expect(preview.disciplines.filter((d) => d.selected).map((d) => d.key)).toEqual(["design-ux"]);
  });
});

describe("spec-669 ac-11, ac-12, ac-13: what each result shows", () => {
  let memexId: string;
  let apiShape: { id: string; handle: string; sectionId: string };
  const provider = meaningProvider();

  beforeAll(async () => {
    memexId = await makeTestMemex("s669show");
    const facetIds = await seedVocabulary(memexId, [
      { key: "security", name: "Security" },
      { key: "api-design", name: "API design" },
    ]);
    apiShape = await seedStandard(
      memexId,
      "Public API shape",
      [
        { body: "Deleting a knowledge bank removes it for good; the bank is not recoverable.", tags: ["security", "api-design"] },
        { body: "Published routes are versioned.", tags: ["api-design"] },
      ],
      { facetIds },
    );
    await seedStandard(memexId, "Enclosure rules", [{ body: "A zebra enclosure has two gates." }], { provider });
    await seedStandard(memexId, "Insolvency", [{ body: "A bankrupt customer keeps their bank account." }]);
  });

  it("chips are the chosen disciplines the Standard governs, in the vocabulary's order (ac-11)", async () => {
    tagAc(AC(11));
    const both = await previewAgentStandards(memexId, "deleting a knowledge bank", {
      facetKeys: ["api-design", "security"],
      provider: null,
      reranker: null,
    });
    expect(both.standards.find((s) => s.handle === apiShape.handle)!.disciplines).toEqual([
      { key: "security", name: "Security" },
      { key: "api-design", name: "API design" },
    ]);
    const one = await previewAgentStandards(memexId, "deleting a knowledge bank", {
      facetKeys: ["security"],
      provider: null,
      reranker: null,
    });
    expect(one.standards.find((s) => s.handle === apiShape.handle)!.disciplines).toEqual([{ key: "security", name: "Security" }]);
    // Found by its words alone, a Standard governs none of the chosen disciplines.
    expect(one.standards.find((s) => s.title === "Insolvency")?.disciplines ?? []).toEqual([]);
  });

  it("carries the short name, the sentence and both waiting counts", async () => {
    tagAc(AC(12));
    await setStandardPlainTerms(memexId, apiShape.id, {
      shortName: "Public API shape",
      plainSummary: "Published routes are versioned; everything else is private.",
    });
    await flagDrift(memexId, apiShape.sectionId, "drifted");
    await addComment(memexId, apiShape.sectionId, "Author", "reword", { type: "plan_revision" });
    const preview = await previewAgentStandards(memexId, "deleting a knowledge bank", {
      facetKeys: ["security"],
      provider: null,
      reranker: null,
    });
    expect(preview.standards.find((s) => s.handle === apiShape.handle)).toMatchObject({
      title: "Public API shape",
      shortName: "Public API shape",
      plainSummary: "Published routes are versioned; everything else is private.",
      driftCount: 1,
      proposedChangeCount: 1,
      path: expect.stringMatching(new RegExp(`/standards/${apiShape.handle}$`)),
    });
  });

  it("highlights words sharing a query word's stem, never a common word or a longer word (ac-13)", async () => {
    tagAc(AC(13));
    const preview = await previewAgentStandards(memexId, "deleting the knowledge BANK remove", {
      facetKeys: ["security"],
      provider: null,
      reranker: null,
    });
    const hit = preview.standards.find((s) => s.handle === apiShape.handle)!;
    expect(sectionHighlights(hit)).toEqual(["Deleting", "knowledge", "bank", "removes", "bank"]);
    const insolvency = preview.standards.find((s) => s.title === "Insolvency");
    if (insolvency?.inFull) expect(sectionHighlights(insolvency)).toEqual(["bank"]);
  });

  it("text matched by meaning alone is quoted with nothing highlighted", async () => {
    tagAc(AC(13));
    tagAc(AC(9));
    const preview = await previewAgentStandards(memexId, "stripedhorse", { facetKeys: [], provider, reranker: null });
    const hit = preview.standards.find((s) => s.title === "Enclosure rules");
    expect(hit, "the vector arm found the section with no shared word").toBeDefined();
    expect(hit!.inFull).toBe(true);
    expect(hit!.sections[0].content).toBe("A zebra enclosure has two gates.");
    expect(hit!.sections[0].highlights).toEqual([]);
    expect(getAnthropicClient).not.toHaveBeenCalled();
  });
});

describe("spec-669 ac-5: the exact-text fallback matches the literal phrase", () => {
  let memexId: string;
  beforeAll(async () => {
    memexId = await makeTestMemex("s669exact");
    await seedStandard(memexId, "Literal", [
      { body: "Nothing here." },
      { body: "A knowledge bank is removed for good only by a person." },
    ]);
    await seedStandard(memexId, "Stem only", [{ body: "Removing knowledge banks needs a person." }]);
    await seedStandard(memexId, "Percent", [{ body: "Coverage is 100% of obligations." }]);
  });

  it("returns the Standards whose wording contains the phrase, quoting that clause", async () => {
    tagAc(AC(5));
    const result = await searchStandards(memexId, "Removed For Good", { exact: true });
    expect(result.results.map((r) => r.title)).toEqual(["Literal"]);
    expect(result.results[0].clause.handle).toBe("cl-2");
    expect(highlighted(result.results[0])).toEqual(["removed for good"]);
  });

  it("treats % and _ as text, not as wildcards", async () => {
    tagAc(AC(5));
    const percent = await searchStandards(memexId, "100%", { exact: true });
    expect(percent.results.map((r) => r.title)).toEqual(["Percent"]);
    const underscore = await searchStandards(memexId, "kn_wledge", { exact: true });
    expect(all(underscore)).toEqual([]);
  });

  it("makes no provider call at all", async () => {
    tagAc(AC(9));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const provider = meaningProvider();
    const reranker = fakeReranker([]);
    await searchStandards(memexId, "knowledge bank", { exact: true });
    expect(provider.queryCalls).toBe(0);
    expect(reranker.calls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getAnthropicClient).not.toHaveBeenCalled();
  });
});

describe("spec-669 ac-18: the search read is scoped to the caller's readable Memex", () => {
  let slug: string;
  let memexId: string;

  beforeAll(async () => {
    const made = await makeTestMemexWithDevAdmin("s669scope");
    slug = made.slug;
    memexId = made.memexId;
    await seedStandard(memexId, "Ours", [{ body: "Quokka handling needs two keepers." }]);
    const other = await makeTestMemex("s669other");
    await seedStandard(other, "Theirs", [{ body: "Quokka handling needs three keepers." }]);
  });

  it("never returns a Standard from another Memex", async () => {
    tagAc(AC(18));
    const meaning = await previewAgentStandards(memexId, "quokka handling keepers", { facetKeys: [], provider: null, reranker: null });
    expect(meaning.standards.map((r) => r.title)).toEqual(["Ours"]);
    const exact = await searchStandards(memexId, "quokka handling", { exact: true });
    expect(all(exact).map((r) => r.title)).toEqual(["Ours"]);
  });

  it("a private Memex answers an anonymous caller 404", async () => {
    tagAc(AC(18));
    const { app } = await import("../app.js");
    const res = await app.request(`/api/${slug}/main/standards/search?q=quokka`);
    expect(res.status).toBe(404);
    const agent = await app.request(`/api/${slug}/main/standards/agent-preview?q=quokka`);
    expect(agent.status).toBe(404);
  });

  it("a public Memex answers an anonymous caller with its own Standards only", async () => {
    tagAc(AC(18));
    tagAc(AC(9));
    await updateMemexVisibility(memexId, "public");
    cleanup.publicMemexes.push(memexId);
    const { app } = await import("../app.js");

    const res = await app.request(
      `/api/${slug}/main/standards/agent-preview?q=${encodeURIComponent("quokka handling keepers")}&facets=`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { standards: AgentPreviewStandard[] };
    expect(body.standards.map((r) => r.title)).toEqual(["Ours"]);

    const exact = await app.request(`/api/${slug}/main/standards/search?q=${encodeURIComponent("two keepers")}&exact=1`);
    expect(exact.status).toBe(200);
    const exactBody = (await exact.json()) as { results: StandardsSearchResult[] };
    expect(all(exactBody).map((r) => r.title)).toEqual(["Ours"]);
    expect(all(exactBody)[0].clause.handle).toBe("cl-1");

    // ac-9: neither request reached the model client.
    expect(getAnthropicClient).not.toHaveBeenCalled();
  });

  it("a search longer than the limit is refused rather than sent to a provider", async () => {
    tagAc(AC(18));
    const { app } = await import("../app.js");
    const res = await app.request(`/api/${slug}/main/standards/search?q=${"x".repeat(501)}`);
    expect(res.status).toBe(400);
    const agent = await app.request(`/api/${slug}/main/standards/agent-preview?q=${"x".repeat(501)}`);
    expect(agent.status).toBe(400);
  });
});
