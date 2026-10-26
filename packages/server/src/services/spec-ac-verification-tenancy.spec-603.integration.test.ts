// spec-603 t-2 (spec-591 issue-9): the covering-Spec verification rollup reads
// test_event_latest under an explicit memex_id predicate, not by ref-string prefix
// alone. Without it the read had no usable index ((memex_id, subject_ref) needs the
// memex) and scanned every tenant's rows on each milestone page read, and tenancy
// rested on ref uniqueness — the spec-396 posture acs.ts already avoids.
//
// Pinned by behaviour: a latest-row stamped with ANOTHER Memex but carrying this
// Spec's ref is not this Spec's evidence.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { acs, documents, memexes, namespaces, testEventLatest } from "../db/schema.js";
import { specAcVerification, specAcVerificationForBriefs } from "./analytics.js";
import { makeTestMemex } from "./test-helpers.js";

const AC_2 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-2";

let memexId: string;
let otherMemexId: string;
let specId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s603ten");
  otherMemexId = await makeTestMemex("s603teno");
  const [slugs] = await db
    .select({ ns: namespaces.slug, mx: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  const prefix = `${slugs!.ns}/${slugs!.mx}/specs/spec-t1/acs/`;
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle: "spec-t1", title: "tenancy", docType: "spec", status: "build", boardKey: boardSeedKey(1) })
    .returning({ id: documents.id });
  specId = doc!.id;
  await db.insert(acs).values([
    { memexId, briefId: specId, seq: 1, kind: "implementation", statement: "one", status: "active" },
    { memexId, briefId: specId, seq: 2, kind: "implementation", statement: "two", status: "active" },
  ]);
  const at = new Date();
  await db.insert(testEventLatest).values([
    // This Memex's own evidence: ac-1 passes.
    { memexId, subjectRef: `${prefix}ac-1`, testIdentifier: "t", latestStatus: "pass", latestRunAt: at, runCount: 1 },
    // Another Memex's row under this Spec's ref: must not count (ac-2 stays untested).
    { memexId: otherMemexId, subjectRef: `${prefix}ac-2`, testIdentifier: "t", latestStatus: "fail", latestRunAt: at, runCount: 1 },
  ]);
});

afterAll(async () => {
  await db.delete(testEventLatest).where(inArray(testEventLatest.memexId, [memexId, otherMemexId])).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, [memexId, otherMemexId])).catch(() => {});
});

describe("covering-Spec verification reads only its own Memex's evidence (spec-603 t-2)", () => {
  it("the batched rollup ignores another Memex's row under the same ref", async () => {
    tagAc(AC_2);
    const res = await runWithMemexId(memexId, () => specAcVerificationForBriefs(memexId, [specId]));
    expect(res.get(specId)).toEqual({ total: 2, verified: 1, failing: 0, untested: 1, failingAcs: [] });
  });

  it("the per-Spec donut agrees", async () => {
    tagAc(AC_2);
    const one = await runWithMemexId(memexId, () => specAcVerification(memexId, specId));
    expect(one).toEqual({ total: 2, verified: 1, failing: 0, untested: 1 });
  });
});
