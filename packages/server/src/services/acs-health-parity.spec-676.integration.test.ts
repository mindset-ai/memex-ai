// spec-676 t-2 (ac-3) — the board aggregator still agrees with the AC tab, rule by rule.
//
// spec-676 changes WHAT the board aggregator reads: one summary row per criterion (test
// count, failing count, newest failing run, newest passing run) in place of one row per
// test. Each case below is a rule that reduction could get wrong. For every one, the
// board's answer (`aggregateAcHealthForBriefs`) must equal the AC tab's
// (`listAcsForBriefWithVerification`, which still reads per-test rows), and both must
// equal the state named in the table.
//
// These cases pass before the change as well as after it: they are parity, not a red
// test. The red tests are acs-health-bounded-read.spec-676 and acs-health-small-heap.spec-676.
// The older parity suites (ac-health-parity.spec-520, acs-health-parity, the spec-583
// matrix and revised count) are untouched and must stay green alongside this one.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, acs, testEvents, testEventLatest, memexes, namespaces } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import {
  createAc,
  aggregateAcHealthForBriefs,
  listAcsForBriefWithVerification,
  STALE_THRESHOLD_DAYS,
  type VerificationState,
} from "./acs.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";

const AC_PARITY = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-3";
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

let memexId: string;
let refPrefix: string;
const createdDocIds: string[] = [];
const createdRefs: string[] = [];

beforeAll(async () => {
  memexId = await makeTestMemex("s676p");
  const [row] = await db
    .select({ memex: memexes.slug, namespace: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  refPrefix = `${row.namespace}/${row.memex}`;
});

afterAll(async () => {
  if (createdRefs.length) {
    await db.delete(testEvents).where(inArray(testEvents.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, createdRefs)).catch(() => {});
  }
  for (const id of createdDocIds) {
    await db.delete(acs).where(eq(acs.briefId, id)).catch(() => {});
    await db.delete(documents).where(eq(documents.id, id)).catch(() => {});
  }
});

interface Evidence {
  /** `null` is the empty test name: stored as '' and read back as null. */
  name: string | null;
  status: "pass" | "fail" | "error";
  ranDaysAgo: number;
}

interface Case {
  name: string;
  /** Days since the statement was revised in place; omitted when it never was. */
  statementChangedDaysAgo?: number;
  accepted?: boolean;
  tests: Evidence[];
  expected: VerificationState;
  /** Counted in the board's `revised` tally (revised, and untested or failing). */
  revised: boolean;
}

const CASES: Case[] = [
  {
    name: "an old pass (before the statement change) alongside a newer pass",
    statementChangedDaysAgo: 2,
    tests: [
      { name: "a.test.ts::old", status: "pass", ranDaysAgo: 4 },
      { name: "a.test.ts::new", status: "pass", ranDaysAgo: 1 },
    ],
    expected: "verified",
    revised: false,
  },
  {
    name: "only an old pass: untested, and counted as revised",
    statementChangedDaysAgo: 2,
    tests: [{ name: "a.test.ts::old", status: "pass", ranDaysAgo: 4 }],
    expected: "untested",
    revised: true,
  },
  {
    name: "several old passes and nothing since: still untested",
    statementChangedDaysAgo: 2,
    tests: [
      { name: "a.test.ts::one", status: "pass", ranDaysAgo: 3 },
      { name: "a.test.ts::two", status: "pass", ranDaysAgo: 5 },
      { name: null, status: "pass", ranDaysAgo: 4 },
    ],
    expected: "untested",
    revised: true,
  },
  {
    name: "a failing test older than the statement change: still failing",
    statementChangedDaysAgo: 2,
    tests: [{ name: "a.test.ts::red", status: "fail", ranDaysAgo: 4 }],
    expected: "failing",
    revised: true,
  },
  {
    name: "an erroring test counts as failing",
    tests: [
      { name: "a.test.ts::boom", status: "error", ranDaysAgo: 1 },
      { name: "a.test.ts::fine", status: "pass", ranDaysAgo: 0 },
    ],
    expected: "failing",
    revised: false,
  },
  {
    name: "an erroring test older than the statement change, with a pass after it: failing",
    statementChangedDaysAgo: 2,
    tests: [
      { name: "a.test.ts::boom", status: "error", ranDaysAgo: 5 },
      { name: "a.test.ts::fine", status: "pass", ranDaysAgo: 1 },
    ],
    expected: "failing",
    revised: true,
  },
  {
    name: "manual acceptance with no tests",
    accepted: true,
    tests: [],
    expected: "accepted",
    revised: false,
  },
  {
    name: "manual acceptance with passing tests",
    accepted: true,
    tests: [{ name: "a.test.ts::green", status: "pass", ranDaysAgo: 1 }],
    expected: "accepted",
    revised: false,
  },
  {
    name: "manual acceptance with a failing test: the failure wins",
    accepted: true,
    tests: [
      { name: "a.test.ts::green", status: "pass", ranDaysAgo: 0 },
      { name: "a.test.ts::red", status: "fail", ranDaysAgo: 3 },
    ],
    expected: "failing",
    revised: false,
  },
  {
    name: "manual acceptance over a stale pass",
    accepted: true,
    tests: [{ name: "a.test.ts::green", status: "pass", ranDaysAgo: STALE_THRESHOLD_DAYS + 3 }],
    expected: "accepted",
    revised: false,
  },
  {
    name: "manual acceptance of a revised criterion whose only pass is old",
    accepted: true,
    statementChangedDaysAgo: 2,
    tests: [{ name: "a.test.ts::old", status: "pass", ranDaysAgo: 4 }],
    expected: "accepted",
    revised: false,
  },
  {
    name: "a stale newest run",
    tests: [
      { name: "a.test.ts::one", status: "pass", ranDaysAgo: STALE_THRESHOLD_DAYS + 3 },
      { name: "a.test.ts::two", status: "pass", ranDaysAgo: STALE_THRESHOLD_DAYS + 9 },
    ],
    expected: "stale",
    revised: false,
  },
  {
    name: "one stale pass and one fresh pass: the newest run decides, so verified",
    tests: [
      { name: "a.test.ts::one", status: "pass", ranDaysAgo: STALE_THRESHOLD_DAYS + 3 },
      { name: "a.test.ts::two", status: "pass", ranDaysAgo: 0 },
    ],
    expected: "verified",
    revised: false,
  },
  {
    name: "a pass after the statement change that has itself gone stale",
    statementChangedDaysAgo: STALE_THRESHOLD_DAYS + 13,
    tests: [
      { name: "a.test.ts::old", status: "pass", ranDaysAgo: STALE_THRESHOLD_DAYS + 20 },
      { name: "a.test.ts::new", status: "pass", ranDaysAgo: STALE_THRESHOLD_DAYS + 3 },
    ],
    expected: "stale",
    revised: false,
  },
  {
    name: "the empty test name sharing a criterion with named tests, all passing",
    tests: [
      { name: null, status: "pass", ranDaysAgo: 1 },
      { name: "a.test.ts::named", status: "pass", ranDaysAgo: 2 },
    ],
    expected: "verified",
    revised: false,
  },
  {
    name: "the empty test name failing beside a named pass",
    tests: [
      { name: null, status: "fail", ranDaysAgo: 2 },
      { name: "a.test.ts::named", status: "pass", ranDaysAgo: 0 },
    ],
    expected: "failing",
    revised: false,
  },
  {
    name: "the empty test name holding the only pass after a statement change",
    statementChangedDaysAgo: 2,
    tests: [
      { name: null, status: "pass", ranDaysAgo: 1 },
      { name: "a.test.ts::named", status: "pass", ranDaysAgo: 6 },
    ],
    expected: "verified",
    revised: false,
  },
  {
    name: "several tests: the newest run overall is a pass older than the statement change, but a fail exists",
    statementChangedDaysAgo: 1,
    tests: [
      { name: "a.test.ts::newest", status: "pass", ranDaysAgo: 2 },
      { name: "a.test.ts::middle", status: "pass", ranDaysAgo: 3 },
      { name: "a.test.ts::red", status: "fail", ranDaysAgo: 6 },
      { name: "a.test.ts::oldest", status: "pass", ranDaysAgo: 9 },
    ],
    expected: "failing",
    revised: true,
  },
  {
    name: "no tests at all on a revised criterion",
    statementChangedDaysAgo: 2,
    tests: [],
    expected: "untested",
    revised: true,
  },
];

/** A one-criterion Spec, so the board's per-Spec counts read as that criterion's verdict. */
async function seedCase(c: Case) {
  const doc = await createDocDraft(memexId, "spec-676 parity fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId, briefId: doc.id, kind: "scope", statement: c.name });
  const ref = `${refPrefix}/specs/${doc.handle}/acs/ac-${ac.seq}`;
  createdRefs.push(ref);
  for (const t of c.tests) {
    await seedTestEvent({
      subjectRef: ref,
      status: t.status,
      createdAt: daysAgo(t.ranDaysAgo),
      ...(t.name === null ? {} : { testIdentifier: t.name }),
    });
  }
  // Fixture shortcut: the read under test consumes only these two timestamps, and going
  // through the supersession and acceptance flows would stamp them at "now", which cannot
  // express "the statement changed two days ago".
  if (c.statementChangedDaysAgo !== undefined || c.accepted) {
    await db
      .update(acs)
      .set({
        ...(c.statementChangedDaysAgo !== undefined
          ? { statementChangedAt: daysAgo(c.statementChangedDaysAgo) }
          : {}),
        ...(c.accepted ? { acceptedAt: new Date() } : {}),
      })
      .where(eq(acs.id, ac.id));
  }
  return { briefId: doc.id, acId: ac.id };
}

const count = (state: VerificationState, expected: VerificationState) => (state === expected ? 1 : 0);

describe("spec-676: board AC health agrees with the AC tab for every rule the per-criterion read could get wrong (ac-3)", () => {
  const seeded: Array<{ c: Case; briefId: string; acId: string }> = [];

  beforeAll(async () => {
    for (const c of CASES) seeded.push({ c, ...(await seedCase(c)) });
  }, 120_000);

  it.each(CASES.map((c, i) => [c.name, i] as const))("%s", async (_name, i) => {
    tagAc(AC_PARITY);
    const { c, briefId, acId } = seeded[i]!;

    const tab = (await listAcsForBriefWithVerification(memexId, briefId)).find((r) => r.ac.id === acId)!;
    const board = (await aggregateAcHealthForBriefs(memexId, [briefId])).get(briefId)!;

    // The fixture stored what the case describes (the empty name included).
    expect(tab.tests).toHaveLength(c.tests.length);
    expect(tab.tests.filter((t) => t.testIdentifier === null)).toHaveLength(
      c.tests.filter((t) => t.name === null).length,
    );

    // The tab says what the table says...
    expect(tab.verificationState).toBe(c.expected);
    // ...and the board says exactly what the tab says, count for count.
    expect(board).toEqual({
      totalActive: 1,
      covered: tab.tests.length > 0 ? 1 : 0,
      verified: count(tab.verificationState, "verified"),
      failing: count(tab.verificationState, "failing"),
      stale: count(tab.verificationState, "stale"),
      untested: count(tab.verificationState, "untested"),
      accepted: count(tab.verificationState, "accepted"),
      superseded: 0,
      overrides: 0,
      reopens: 0,
      revised: c.revised ? 1 : 0,
    });
  });

  it("gives the same answers when every case is on one board page", async () => {
    tagAc(AC_PARITY);
    const briefIds = seeded.map((s) => s.briefId);
    const page = await aggregateAcHealthForBriefs(memexId, briefIds);
    for (const { c, briefId } of seeded) {
      const one = (await aggregateAcHealthForBriefs(memexId, [briefId])).get(briefId)!;
      expect(page.get(briefId), c.name).toEqual(one);
    }
    // Totals, so a case silently dropped from the page cannot pass.
    const total = (key: "failing" | "verified" | "stale" | "untested" | "accepted" | "revised" | "covered") =>
      briefIds.reduce((n, id) => n + page.get(id)![key], 0);
    const expectedCount = (state: VerificationState) => CASES.filter((c) => c.expected === state).length;
    expect({
      failing: total("failing"),
      verified: total("verified"),
      stale: total("stale"),
      untested: total("untested"),
      accepted: total("accepted"),
      revised: total("revised"),
      covered: total("covered"),
    }).toEqual({
      failing: expectedCount("failing"),
      verified: expectedCount("verified"),
      stale: expectedCount("stale"),
      untested: expectedCount("untested"),
      accepted: expectedCount("accepted"),
      revised: CASES.filter((c) => c.revised).length,
      covered: CASES.filter((c) => c.tests.length > 0).length,
    });
  });
});
