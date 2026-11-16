// spec-605 t-1 — the Drift Inbox states its true size.
//
//   ac-17  the first page carries `total`: every open item matching the filter,
//          independent of `limit`
//   ac-18  a count-only read returns the same number from the same filter, in one
//          aggregate query, reading no rows
//   ac-2   (scope) the first page states the true number of open items
//
// The count and the list must never disagree, so every case compares the two
// across the filters that change membership (document, kind) and the exclusions
// that remove rows (resolved comments, archived documents).

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { createStandard, flagDrift, proposeStandardChange } from "./standards.js";
import { addClausesToSection } from "./clauses.js";
import { createDocDraft } from "./documents.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { createAc } from "./acs.js";
import { proposeAcSupersession } from "./ac-supersession.js";
import { resolveComment } from "./comments.js";
import { countDriftInbox, listDriftInbox, type DriftInboxKind } from "./drift-inbox.js";
import { makeTestMemex } from "./test-helpers.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const acRef = (n: number) => `${SPEC}/acs/ac-${n}`;

const createdDocIds: string[] = [];

afterAll(async () => {
  if (createdDocIds.length) {
    await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  }
});

async function standardWithSections(memexId: string, title: string, count: number) {
  const std = await createStandard(memexId, {
    title,
    sections: Array.from({ length: count }, (_, i) => ({
      sectionType: `rule-${i}`,
      content: `Rule ${i}.`,
    })),
  });
  createdDocIds.push(std.id);
  return std;
}

async function criterionOn(memexId: string, briefId: string, statement: string) {
  return createAc({ memexId, briefId, kind: "implementation", statement });
}

/**
 * A Memex holding one of every kind of drift item, spread over two Standards and
 * two Specs, including a criterion-rewrite proposal one Spec filed on another's
 * criterion (the case the Spec filter widens to).
 */
interface MixedMemex {
  memexId: string;
  stdA: string;
  stdB: string;
  specS: string;
  specS2: string;
}

async function seedMixedMemex(): Promise<MixedMemex> {
  const memexId = await makeTestMemex("drift-605-mixed");

  const stdA = await standardWithSections(memexId, "Standard A", 2);
  await flagDrift(memexId, stdA.sections[0].id, "A: first divergence");
  await flagDrift(memexId, stdA.sections[0].id, "A: second divergence");
  const [clause] = await addClausesToSection(memexId, stdA.sections[1].id, [
    { body: "Rule 1.", facets: [] },
  ]);
  await proposeStandardChange(
    memexId,
    [{ op: "edit", clauseId: clause.id, after: "Rule 1, tightened." }],
    "the rule is too loose",
  );

  const stdB = await standardWithSections(memexId, "Standard B", 1);
  await flagDrift(memexId, stdB.sections[0].id, "B: divergence");

  const specS = await createDocDraft(memexId, "Spec S", "purpose", "spec");
  createdDocIds.push(specS.id);
  const specS2 = await createDocDraft(memexId, "Spec S2", "purpose", "spec");
  createdDocIds.push(specS2.id);

  const decision = await createDecision(memexId, specS.id, "The exporter moved to line items");
  await resolveDecision(memexId, decision.id, "line items");

  const own = await criterionOn(memexId, specS.id, "The exporter writes one row per invoice.");
  await proposeAcSupersession(
    { memexId, acId: own.id, decisionId: decision.id, proposedStatement: "One row per line item.", rationale: "moved" },
    { channel: "mcp" },
  );
  const foreign = await criterionOn(memexId, specS2.id, "The report totals invoices.");
  await proposeAcSupersession(
    { memexId, acId: foreign.id, decisionId: decision.id, proposedStatement: "The report totals line items.", rationale: "moved" },
    { channel: "mcp" },
  );

  return {
    memexId,
    stdA: stdA.handle!,
    stdB: stdB.handle!,
    specS: specS.handle!,
    specS2: specS2.handle!,
  };
}

let mixed: MixedMemex;

beforeAll(async () => {
  mixed = await seedMixedMemex();
});

describe("Drift Inbox total and count (spec-605 t-1)", () => {
  it("the first page's total is the true count, past one page and whatever the limit", async () => {
    tagAc(acRef(17));
    tagAc(acRef(2));
    const memexId = await makeTestMemex("drift-605-total");
    const std = await standardWithSections(memexId, "Busy standard", 1);
    for (let i = 0; i < 53; i++) {
      await flagDrift(memexId, std.sections[0].id, `divergence ${i}`);
    }

    const first = await listDriftInbox(memexId);
    expect(first.items).toHaveLength(50);
    expect(first.total).toBe(53);

    const small = await listDriftInbox(memexId, { limit: 10 });
    expect(small.items).toHaveLength(10);
    expect(small.total).toBe(53);

    // Later pages do not recount: the total belongs to the first page only.
    const second = await listDriftInbox(memexId, { cursor: first.nextCursor });
    expect(second.items).toHaveLength(3);
    expect(second.total).toBeNull();
  });

  it("the count-only read equals the list's total for every filter that changes membership", async () => {
    tagAc(acRef(18));
    tagAc(acRef(17));
    const cases: Array<{ docHandle?: string; kind?: DriftInboxKind; expected: number }> = [
      { expected: 6 },
      { docHandle: mixed.stdA, expected: 3 },
      { docHandle: mixed.stdB, expected: 1 },
      // A Spec filter widens to the proposals that Spec filed on other Specs' criteria.
      { docHandle: mixed.specS, expected: 2 },
      { docHandle: mixed.specS2, expected: 1 },
      { kind: "drift", expected: 3 },
      { kind: "rule_change", expected: 1 },
      { kind: "criterion_rewrite", expected: 2 },
      { docHandle: mixed.stdA, kind: "drift", expected: 2 },
      { docHandle: "std-999999", expected: 0 },
    ];
    for (const c of cases) {
      const opts = { docHandle: c.docHandle ?? null, kind: c.kind ?? null };
      const page = await listDriftInbox(mixed.memexId, opts);
      const count = await countDriftInbox(mixed.memexId, opts);
      expect({ case: c, total: page.total, count }).toStrictEqual({
        case: c,
        total: c.expected,
        count: c.expected,
      });
      expect(page.items).toHaveLength(c.expected);
      if (c.kind) for (const row of page.items) expect(row.kind).toBe(c.kind);
    }
  });

  it("resolved comments and archived documents are excluded from the total and the count", async () => {
    tagAc(acRef(17));
    tagAc(acRef(18));
    const memexId = await makeTestMemex("drift-605-excl");
    const live = await standardWithSections(memexId, "Live standard", 1);
    await flagDrift(memexId, live.sections[0].id, "still open");
    const resolved = await flagDrift(memexId, live.sections[0].id, "dealt with");
    await resolveComment(memexId, resolved.id);

    const archived = await standardWithSections(memexId, "Archived standard", 1);
    await flagDrift(memexId, archived.sections[0].id, "on an archived standard");
    await db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, archived.id));

    const page = await listDriftInbox(memexId);
    expect(page.total).toBe(1);
    expect(await countDriftInbox(memexId)).toBe(1);
  });

  it("the count-only read is one aggregate query and fetches no rows", async () => {
    tagAc(acRef(18));
    const executeSpy = vi.spyOn(db, "execute");
    const selectSpy = vi.spyOn(db, "select");
    try {
      const count = await countDriftInbox(mixed.memexId);
      expect(count).toBe(6);
      expect(executeSpy).toHaveBeenCalledTimes(1);
      expect(selectSpy).not.toHaveBeenCalled();
    } finally {
      executeSpy.mockRestore();
      selectSpy.mockRestore();
    }
  });
});
