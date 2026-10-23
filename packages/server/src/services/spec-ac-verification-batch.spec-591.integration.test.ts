// spec-591 t-6 (dec-2) — specAcVerificationForBriefs, the one definition of a Spec's AC
// verification: the per-Spec donut (specAcVerification) is the batched read for one Spec,
// so a milestone AC's covering Specs show exactly what each Spec's own page shows. Pinned:
// the batched counts equal the per-Spec counts Spec by Spec (superseded criteria excluded,
// a revised criterion's stale pass not counted), the failing names come from the same
// rows, and the statement count does not grow with the number of Specs (std-39).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey } from "@memex/shared";
import { db, runWithMemexId, sqlClient } from "../db/connection.js";
import { acs, documents, memexes, namespaces, testEventLatest } from "../db/schema.js";
import { specAcVerification, specAcVerificationForBriefs } from "./analytics.js";
import { makeTestMemex } from "./test-helpers.js";

const AC10 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-10";

let memexId: string;
let prefixOf: (handle: string) => string;
const specIds: string[] = [];
let seq = 0;

async function seedSpecWithAcs(kind: "mixed" | "clean"): Promise<string> {
  seq += 1;
  const handle = `spec-v${seq}`;
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle, title: `verification ${handle}`, docType: "spec", status: "build", boardKey: boardSeedKey(seq) })
    .returning({ id: documents.id });
  const at = new Date();
  const before = new Date(at.getTime() - 60_000);
  const ref = (n: number) => `${prefixOf(handle)}ac-${n}`;
  if (kind === "clean") {
    await db.insert(acs).values({ memexId, briefId: doc!.id, seq: 1, kind: "implementation", statement: "one", status: "active" });
    await db.insert(testEventLatest).values({ memexId, subjectRef: ref(1), testIdentifier: "t", latestStatus: "pass", latestRunAt: at, runCount: 1 });
    return doc!.id;
  }
  // ac-1 verified, ac-2 failing, ac-3 untested, ac-4 superseded with a red test (excluded),
  // ac-5 revised after its only pass (not counted as verified).
  await db.insert(acs).values([
    { memexId, briefId: doc!.id, seq: 1, kind: "implementation", statement: "one", status: "active" },
    { memexId, briefId: doc!.id, seq: 2, kind: "implementation", statement: "two", status: "active" },
    { memexId, briefId: doc!.id, seq: 3, kind: "implementation", statement: "three", status: "active" },
    { memexId, briefId: doc!.id, seq: 4, kind: "implementation", statement: "four", status: "superseded" },
    { memexId, briefId: doc!.id, seq: 5, kind: "implementation", statement: "five", status: "active", statementChangedAt: at },
  ]);
  await db.insert(testEventLatest).values([
    { memexId, subjectRef: ref(1), testIdentifier: "t", latestStatus: "pass", latestRunAt: at, runCount: 1 },
    { memexId, subjectRef: ref(2), testIdentifier: "t", latestStatus: "fail", latestRunAt: at, runCount: 1 },
    { memexId, subjectRef: ref(4), testIdentifier: "t", latestStatus: "fail", latestRunAt: at, runCount: 1 },
    { memexId, subjectRef: ref(5), testIdentifier: "t", latestStatus: "pass", latestRunAt: before, runCount: 1 },
  ]);
  return doc!.id;
}

async function countStatements<T>(fn: () => Promise<T>) {
  let statements = 0;
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements++;
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements++;
    return originalUnsafe(...args);
  }) as never);
  try {
    return { result: await fn(), statements };
  } finally {
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

beforeAll(async () => {
  memexId = await makeTestMemex("s591verif");
  const [slugs] = await db
    .select({ ns: namespaces.slug, mx: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  prefixOf = (h) => `${slugs!.ns}/${slugs!.mx}/specs/${h}/acs/`;
  for (const kind of ["mixed", "clean", "mixed", "clean", "mixed", "clean"] as const) {
    specIds.push(await seedSpecWithAcs(kind));
  }
});

afterAll(async () => {
  await db.delete(memexes).where(inArray(memexes.id, [memexId])).catch(() => {});
});

describe("specAcVerificationForBriefs — one definition for the per-Spec donut and the covering Specs (dec-2)", () => {
  it("gives every Spec the per-Spec counts, with the failing criteria named from the same rows (ac-10)", async () => {
    tagAc(AC10);
    const batched = await runWithMemexId(memexId, () => specAcVerificationForBriefs(memexId, specIds));
    for (const id of specIds) {
      const one = await runWithMemexId(memexId, () => specAcVerification(memexId, id));
      const { failingAcs, ...counts } = batched.get(id)!;
      expect(counts).toEqual(one);
      expect(failingAcs).toHaveLength(one.failing);
    }
    expect(batched.get(specIds[0]!)).toEqual({ total: 4, verified: 1, failing: 1, untested: 2, failingAcs: ["ac-2"] });
    expect(batched.get(specIds[1]!)).toEqual({ total: 1, verified: 1, failing: 0, untested: 0, failingAcs: [] });
  });

  it("keeps the per-Spec response's shape (no failing names on the donut)", async () => {
    tagAc(AC10);
    const one = await runWithMemexId(memexId, () => specAcVerification(memexId, specIds[0]!));
    expect(Object.keys(one).sort()).toEqual(["failing", "total", "untested", "verified"]);
  });

  it("runs a fixed number of statements whatever the number of Specs (std-39)", async () => {
    tagAc(AC10);
    const two = await countStatements(() => runWithMemexId(memexId, () => specAcVerificationForBriefs(memexId, specIds.slice(0, 2))));
    const six = await countStatements(() => runWithMemexId(memexId, () => specAcVerificationForBriefs(memexId, specIds)));
    expect(six.result.size).toBe(6);
    expect(six.statements).toBe(two.statements);
    expect(six.statements).toBe(4);
  });

  it("never names a criterion that is not active, while its red event still counts as before (ac-10)", async () => {
    tagAc(AC10);
    seq += 1;
    const handle = `spec-r${seq}`;
    const [doc] = await db
      .insert(documents)
      .values({ memexId, handle, title: "rejected criterion", docType: "spec", status: "build", boardKey: boardSeedKey(seq) })
      .returning({ id: documents.id });
    await db.insert(acs).values([
      { memexId, briefId: doc!.id, seq: 1, kind: "implementation", statement: "kept", status: "active" },
      { memexId, briefId: doc!.id, seq: 2, kind: "implementation", statement: "dropped", status: "rejected" },
    ]);
    const at = new Date();
    await db.insert(testEventLatest).values([
      { memexId, subjectRef: `${prefixOf(handle)}ac-1`, testIdentifier: "t", latestStatus: "pass", latestRunAt: at, runCount: 1 },
      { memexId, subjectRef: `${prefixOf(handle)}ac-2`, testIdentifier: "t", latestStatus: "fail", latestRunAt: at, runCount: 1 },
    ]);
    const batched = (await runWithMemexId(memexId, () => specAcVerificationForBriefs(memexId, [doc!.id]))).get(doc!.id);
    const one = await runWithMemexId(memexId, () => specAcVerification(memexId, doc!.id));
    expect(batched).toEqual({ total: 1, verified: 1, failing: 1, untested: 0, failingAcs: [] });
    expect(one).toEqual({ total: 1, verified: 1, failing: 1, untested: 0 });
  });

  it("keeps spec-v1 and spec-v10 apart: neither's events reach the other's counts or names (ac-10)", async () => {
    tagAc(AC10);
    // spec-v1 is the first "mixed" Spec seeded above. spec-v10 shares its handle as a
    // string prefix; the ref prefix ends in "/acs/", so no event of one is the other's.
    const [v10] = await db
      .insert(documents)
      .values({ memexId, handle: "spec-v10", title: "spec v10", docType: "spec", status: "build", boardKey: boardSeedKey(900) })
      .returning({ id: documents.id });
    await db.insert(acs).values([
      { memexId, briefId: v10!.id, seq: 1, kind: "implementation", statement: "one", status: "active" },
      { memexId, briefId: v10!.id, seq: 2, kind: "implementation", statement: "two", status: "active" },
    ]);
    const at = new Date();
    await db.insert(testEventLatest).values([
      { memexId, subjectRef: `${prefixOf("spec-v10")}ac-1`, testIdentifier: "t", latestStatus: "fail", latestRunAt: at, runCount: 1 },
      { memexId, subjectRef: `${prefixOf("spec-v10")}ac-2`, testIdentifier: "t", latestStatus: "pass", latestRunAt: at, runCount: 1 },
    ]);
    const [v1] = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.memexId, memexId), eq(documents.handle, "spec-v1")));
    expect(v1!.id).toBe(specIds[0]);
    const both = await runWithMemexId(memexId, () => specAcVerificationForBriefs(memexId, [v1!.id, v10!.id]));
    expect(both.get(v1!.id)).toEqual({ total: 4, verified: 1, failing: 1, untested: 2, failingAcs: ["ac-2"] });
    expect(both.get(v10!.id)).toEqual({ total: 2, verified: 1, failing: 1, untested: 0, failingAcs: ["ac-1"] });
    for (const id of [v1!.id, v10!.id]) {
      const { failingAcs: _names, ...counts } = both.get(id)!;
      expect(await runWithMemexId(memexId, () => specAcVerification(memexId, id))).toEqual(counts);
    }
  });

  it("reads a Spec of another Memex, or none at all, as no ACs", async () => {
    tagAc(AC10);
    const other = await makeTestMemex("s591verifo");
    const res = await runWithMemexId(other, () => specAcVerificationForBriefs(other, [specIds[0]!]));
    expect(res.get(specIds[0]!)).toEqual({ total: 0, verified: 0, failing: 0, untested: 0, failingAcs: [] });
    expect((await specAcVerificationForBriefs(memexId, [])).size).toBe(0);
    await db.delete(memexes).where(eq(memexes.id, other)).catch(() => {});
  });
});
