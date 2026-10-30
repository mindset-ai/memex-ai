// spec-610 t-2 — the board's grounded-staleness check, batched.
//
// listDocs used to call isGroundingStale once per grounded Spec (two COUNTs each, through
// Promise.all on a 4-connection pool — ~307 queries per board read on the largest Memex).
// The batch must answer EXACTLY what the per-Spec check answers, so every branch of
// isGroundingStale gets a fixture and the two are compared Spec by Spec (ac-4: the board
// shows the same thing after the fix). DB-backed because the claim is about SQL.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, acs, decisions } from "../db/schema.js";
import { createDocDraft, isGroundingStale, listDocs, staleGroundedDocIds } from "./documents.js";
import { createAc } from "./acs.js";
import { makeTestMemex } from "./test-helpers.js";
import { startListTiming } from "../observability/docs-list-timing.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-610/acs/ac-${n}`;

const HOUR = 60 * 60 * 1000;
const createdDocIds: string[] = [];
let memexId: string;
let otherMemexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s610b");
  otherMemexId = await makeTestMemex("s610o");
});

afterAll(async () => {
  for (const id of createdDocIds) {
    await db.delete(decisions).where(eq(decisions.docId, id)).catch(() => {});
    await db.delete(acs).where(eq(acs.briefId, id)).catch(() => {});
    await db.delete(documents).where(eq(documents.id, id)).catch(() => {});
  }
});

interface Case {
  id: string;
  groundedInCode: boolean;
  groundedAt: Date | null;
}

async function spec(mx: string, title: string, grounded: boolean, groundedAt: Date | null): Promise<Case> {
  const doc = await createDocDraft(mx, title, "purpose", "spec");
  createdDocIds.push(doc.id);
  await db.update(documents).set({ groundedInCode: grounded, groundedAt }).where(eq(documents.id, doc.id));
  return { id: doc.id, groundedInCode: grounded, groundedAt };
}

async function decision(mx: string, docId: string, seq: number, at: { createdAt: Date; resolvedAt?: Date }) {
  await db.insert(decisions).values({
    memexId: mx,
    docId,
    seq,
    title: `d${seq}`,
    createdAt: at.createdAt,
    resolvedAt: at.resolvedAt ?? null,
    status: at.resolvedAt ? "resolved" : "open",
  } as typeof decisions.$inferInsert);
}

describe("staleGroundedDocIds — parity with isGroundingStale (spec-610 t-2)", () => {
  let cases: Record<string, Case>;

  beforeAll(async () => {
    const groundedAt = new Date(Date.now() - 2 * HOUR);
    const before = new Date(groundedAt.getTime() - HOUR);
    const after = new Date(groundedAt.getTime() + HOUR);

    cases = {
      decisionCreatedAfter: await spec(memexId, "decision created after", true, groundedAt),
      decisionResolvedAfter: await spec(memexId, "decision resolved after", true, groundedAt),
      acUpdatedAfter: await spec(memexId, "ac updated after", true, groundedAt),
      allBefore: await spec(memexId, "everything before grounding", true, groundedAt),
      nothing: await spec(memexId, "grounded, no decisions or acs", true, groundedAt),
      groundedNoTimestamp: await spec(memexId, "grounded flag, null groundedAt", true, null),
      notGrounded: await spec(memexId, "not grounded, has later decision", false, groundedAt),
    };
    await decision(memexId, cases.decisionCreatedAfter.id, 1, { createdAt: after });
    await decision(memexId, cases.decisionResolvedAfter.id, 1, { createdAt: before, resolvedAt: after });
    await decision(memexId, cases.allBefore.id, 1, { createdAt: before, resolvedAt: before });
    await decision(memexId, cases.notGrounded.id, 1, { createdAt: after });

    const later = await createAc({ memexId, briefId: cases.acUpdatedAfter.id, kind: "scope", statement: "later" });
    await db.update(acs).set({ updatedAt: after }).where(eq(acs.id, later.id));
    const earlier = await createAc({ memexId, briefId: cases.allBefore.id, kind: "scope", statement: "earlier" });
    await db.update(acs).set({ updatedAt: before }).where(eq(acs.id, earlier.id));
  });

  it("agrees with isGroundingStale on every branch", async () => {
    tagAc(AC(4));
    const all = Object.values(cases);
    const stale = await staleGroundedDocIds(memexId, all.map((c) => c.id));
    for (const [name, c] of Object.entries(cases)) {
      const expected = await isGroundingStale(c.id, c.groundedInCode, c.groundedAt);
      expect(stale.has(c.id), name).toBe(expected);
    }
    // The fixtures exercise both answers, so agreement is not vacuous.
    expect([...stale].sort()).toEqual(
      [cases.decisionCreatedAfter.id, cases.decisionResolvedAfter.id, cases.acUpdatedAfter.id].sort(),
    );
  });

  it("answers nothing for another Memex's ids", async () => {
    const stale = await staleGroundedDocIds(otherMemexId, [cases.decisionCreatedAfter.id]);
    expect(stale.size).toBe(0);
  });

  it("returns an empty set for no ids without querying", async () => {
    const timing = startListTiming();
    expect((await staleGroundedDocIds(memexId, [], timing)).size).toBe(0);
    expect(timing.snapshot().counts.groundingQueries ?? 0).toBe(0);
  });

  it("counts the query it runs, at the call — a per-Spec loop would report N", async () => {
    const timing = startListTiming();
    const ids = Object.values(cases).map((c) => c.id);
    await staleGroundedDocIds(memexId, ids, timing);
    await staleGroundedDocIds(memexId, ids.slice(0, 1), timing);
    expect(timing.snapshot().counts.groundingQueries).toBe(2);
  });

  it("listDocs marks the same Specs stale with ONE grounding query, whatever the grounded count", async () => {
    tagAc(AC(2));
    const timing = startListTiming();
    const rows = await listDocs(memexId, { docType: "spec", timing });
    const snap = timing.snapshot();
    expect(snap.counts.groundingSpecs).toBe(6);
    expect(snap.counts.groundingQueries).toBe(1);
    for (const [name, c] of Object.entries(cases)) {
      const row = rows.find((r) => r.id === c.id)!;
      const expected = c.groundedInCode ? await isGroundingStale(c.id, true, c.groundedAt) : undefined;
      expect(row.groundedStale, name).toBe(expected);
    }
  });

  it("listDocs still runs ONE grounding query at a different grounded count", async () => {
    tagAc(AC(2));
    // 6 grounded above; 12 here. A count that tracked the Specs would differ.
    const mx = await makeTestMemex("s610c");
    const groundedAt = new Date(Date.now() - HOUR);
    for (let i = 0; i < 12; i++) await spec(mx, `grounded ${i}`, true, groundedAt);
    const timing = startListTiming();
    await listDocs(mx, { docType: "spec", timing });
    const snap = timing.snapshot();
    expect(snap.counts.groundingSpecs).toBe(12);
    expect(snap.counts.groundingQueries).toBe(1);
  });
});
