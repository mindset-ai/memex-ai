// Handhold onboarding demo — search exclusion (spec-178 t-11, ac-20).
//
//   ac-20 (search EXCLUSION): searchMemex() must NOT return a demo spec.
//     spec-178 t-11 / dec-11 reverses the earlier "searchable" posture — a demo
//     spec is invisible AND inert to ⌘K and to the MCP `search_memex` tool. These
//     two cases prove the exclusion on the two arms a demo spec could otherwise
//     surface through: the FTS content arm and the exact-handle short-circuit.
//     (spec-646 removed Pulse's activity read, and with it the ac-21 timeline cases.)
//
// Cleanup deletes activity_log + documents for our memexes, then the namespaces
// (cascading to org/memex/memberships).

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { inArray, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { activityLog, documents, memexes, namespaces } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { createDocDraft } from "./documents.js";
import { addSection } from "./sections.js";
import { embedAndStoreDoc } from "./memex-embeddings.js";
import { searchMemex } from "./memex-search.js";
import type { EmbeddingProvider } from "./embedding-provider.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-178/acs/ac-${n}`;

const createdMemexIds: string[] = [];
let memexId: string;

// Deterministic provider so the vector arm never calls a real embedding API.
// Content matters only for FTS here; the vector is a stable hash ramp.
function makeFakeProvider(name = "fake-demo-1536"): EmbeddingProvider {
  return {
    name,
    dim: 1536,
    maxBatchSize: 16,
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((t) => {
        const seed = Array.from(t).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
        return Array.from({ length: 1536 }, (_, i) => ((seed + i) % 100) / 100);
      });
    },
  };
}

beforeAll(async () => {
  memexId = await makeTestMemex("demoexcl");
  createdMemexIds.push(memexId);
});

afterAll(async () => {
  await db
    .delete(activityLog)
    .where(inArray(activityLog.memexId, createdMemexIds))
    .catch(() => {});
  await db
    .delete(documents)
    .where(inArray(documents.memexId, createdMemexIds))
    .catch(() => {});
  const memexRows = await db
    .select({ namespaceId: memexes.namespaceId })
    .from(memexes)
    .where(inArray(memexes.id, createdMemexIds))
    .catch(() => [] as { namespaceId: string }[]);
  await db.delete(memexes).where(inArray(memexes.id, createdMemexIds)).catch(() => {});
  const namespaceIds = memexRows.map((r) => r.namespaceId);
  if (namespaceIds.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, namespaceIds)).catch(() => {});
  }
});

// Clean activity_log between cases so row-count assertions are exact.
beforeEach(async () => {
  await db.delete(activityLog).where(inArray(activityLog.memexId, createdMemexIds));
});

describe("searchMemex — demo specs are excluded (ac-20)", () => {
  it("does NOT return an is_demo spec from full-text search", async () => {
    tagAc(AC(20));

    const provider = makeFakeProvider();
    // Unique FTS token so, were the doc NOT a demo, the content arm would
    // deterministically surface it — the exclusion is what keeps it out.
    const token = "handholddemoxyzsearchable";
    const spec = await createDocDraft(
      memexId,
      "Handhold demo searchable spec",
      `This demo overview mentions ${token} so FTS can find it.`,
      "spec",
    );
    await addSection(memexId, spec.id, "scope", `In scope: ${token} coverage.`);
    await db
      .update(documents)
      .set({ isDemo: true })
      .where(eq(documents.id, spec.id));
    await embedAndStoreDoc(spec.id, { provider });

    // FTS-only (vector disabled) so the assertion does not depend on embedding
    // geometry — the content token would resolve the doc if it weren't is_demo.
    const ftsHits = await searchMemex(memexId, token, {
      provider,
      disableVector: true,
    });
    expect(ftsHits.find((h) => h.id === spec.id)).toBeUndefined();
  });

  it("does NOT return an is_demo spec via the handle short-circuit", async () => {
    tagAc(AC(20));

    const provider = makeFakeProvider();
    const spec = await createDocDraft(
      memexId,
      "Handhold demo by handle",
      "Overview.",
      "spec",
    );
    await db
      .update(documents)
      .set({ isDemo: true })
      .where(eq(documents.id, spec.id));
    await embedAndStoreDoc(spec.id, { provider });

    // Even an exact handle lookup must miss a demo spec — the handle
    // short-circuit now carries the same `is_demo IS NOT TRUE` predicate.
    const hits = await searchMemex(memexId, spec.handle, { provider });
    expect(hits.find((h) => h.id === spec.id)).toBeUndefined();
  });
});
