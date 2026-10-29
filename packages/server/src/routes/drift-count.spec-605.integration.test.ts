// spec-605 t-5: the Drift nav badge reads a count-only route.
//
//   GET /api/drift/count   { count }: every open item matching `?doc` / `?kind`, from
//                          `countDriftInbox` alone. It never runs the page query.
//   GET /api/drift         the first page carries `total` (ac-17) next to `nextCursor`.
//
// The count and the list's total must never disagree, so every narrowing case reads
// both routes and compares them. Seeding goes through the real services; the session
// middleware is stubbed so the route runs against one fixed Memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../middleware/session.js", async () => {
  const { createMiddleware } = await import("hono/factory");
  return {
    sessionMiddleware: createMiddleware(async (_c: unknown, next: () => Promise<void>) => next()),
  };
});

// Wrap the real service functions so a test can tell which of them a route called.
vi.mock("../services/drift-inbox.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/drift-inbox.js")>();
  return {
    ...actual,
    listDriftInbox: vi.fn(actual.listDriftInbox),
    countDriftInbox: vi.fn(actual.countDriftInbox),
  };
});

import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { createStandard, flagDrift, proposeStandardChange } from "../services/standards.js";
import { addClausesToSection } from "../services/clauses.js";
import { countDriftInbox, listDriftInbox } from "../services/drift-inbox.js";
import { makeTestMemex } from "../services/test-helpers.js";
import driftRouter from "./drift.js";
import { makeTestAppWithTenant } from "./route-test-helpers.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const acRef = (n: number) => `${SPEC}/acs/ac-${n}`;

const listSpy = vi.mocked(listDriftInbox);
const countSpy = vi.mocked(countDriftInbox);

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

interface Seeded {
  memexId: string;
  busy: string;
  quiet: string;
}

/**
 * One Memex with 56 open items: 53 drift observations and one rule-change proposal
 * on a busy Standard, and two drift observations on a quiet one. A second Memex holds
 * items of its own, which must never be counted for the first.
 */
async function seed(): Promise<Seeded> {
  const memexId = await makeTestMemex("drift-605-route");
  const busy = await standardWithSections(memexId, "Busy standard", 2);
  for (let i = 0; i < 53; i++) {
    await flagDrift(memexId, busy.sections[0].id, `divergence ${i}`);
  }
  const [clause] = await addClausesToSection(memexId, busy.sections[1].id, [
    { body: "Rule 1.", facets: [] },
  ]);
  await proposeStandardChange(
    memexId,
    [{ op: "edit", clauseId: clause.id, after: "Rule 1, tightened." }],
    "the rule is too loose",
  );
  const quiet = await standardWithSections(memexId, "Quiet standard", 1);
  await flagDrift(memexId, quiet.sections[0].id, "quiet divergence one");
  await flagDrift(memexId, quiet.sections[0].id, "quiet divergence two");

  const otherMemexId = await makeTestMemex("drift-605-other");
  const other = await standardWithSections(otherMemexId, "Other Memex standard", 1);
  for (let i = 0; i < 4; i++) {
    await flagDrift(otherMemexId, other.sections[0].id, `elsewhere ${i}`);
  }

  return { memexId, busy: busy.handle!, quiet: quiet.handle! };
}

let seeded: Seeded;

beforeAll(async () => {
  seeded = await seed();
});

function app(memexId: string) {
  const a = makeTestAppWithTenant({ memexId });
  a.route("/api/drift", driftRouter);
  return a;
}

async function getJson(memexId: string, path: string) {
  const res = await app(memexId).request(path);
  const text = await res.text();
  // An unrouted path answers plain text; keep it visible in the failure, not a parse error.
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { unparsed: text };
  }
  return { status: res.status, body };
}

describe("GET /drift/count (spec-605 t-5)", () => {
  it("returns the true open count, above 50, equal to the first page's total, for this Memex only", async () => {
    tagAc(acRef(8));
    tagAc(acRef(17));

    const count = await getJson(seeded.memexId, "/api/drift/count");
    expect(count).toStrictEqual({ status: 200, body: { count: 56 } });

    const page = await getJson(seeded.memexId, "/api/drift");
    expect(page.status).toBe(200);
    // The page is capped; its total is not.
    expect(page.body.items).toHaveLength(50);
    expect(page.body.total).toBe(56);
    expect(typeof page.body.nextCursor).toBe("string");

    // A later page carries no total: it is a first-page fact.
    const next = await getJson(
      seeded.memexId,
      `/api/drift?cursor=${encodeURIComponent(page.body.nextCursor as string)}`,
    );
    expect(next.body.items).toHaveLength(6);
    expect(next.body.total).toBeNull();
    expect(next.body.nextCursor).toBeNull();
  });

  it("computes the count without running the inbox page query", async () => {
    tagAc(acRef(8));
    listSpy.mockClear();
    countSpy.mockClear();

    const res = await getJson(seeded.memexId, "/api/drift/count?kind=drift");
    expect(res).toStrictEqual({ status: 200, body: { count: 55 } });

    expect(countSpy).toHaveBeenCalledTimes(1);
    expect(countSpy).toHaveBeenCalledWith(seeded.memexId, { docHandle: null, kind: "drift" });
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("narrows by doc and kind exactly as the list does", async () => {
    tagAc(acRef(8));
    tagAc(acRef(17));
    const cases: Array<{ qs: string; expected: number }> = [
      { qs: "", expected: 56 },
      { qs: `doc=${seeded.busy}`, expected: 54 },
      { qs: `doc=${seeded.quiet}`, expected: 2 },
      { qs: "kind=drift", expected: 55 },
      { qs: "kind=rule_change", expected: 1 },
      { qs: "kind=criterion_rewrite", expected: 0 },
      { qs: `doc=${seeded.busy}&kind=rule_change`, expected: 1 },
      { qs: `doc=${seeded.quiet}&kind=drift`, expected: 2 },
      // An unknown handle matches nothing: an empty count, never an error [per std-7].
      { qs: "doc=std-999999", expected: 0 },
    ];
    for (const c of cases) {
      const count = await getJson(seeded.memexId, `/api/drift/count?${c.qs}`);
      const page = await getJson(seeded.memexId, `/api/drift?${c.qs}&limit=200`);
      expect({ qs: c.qs, count: count.body.count, total: page.body.total }).toStrictEqual({
        qs: c.qs,
        count: c.expected,
        total: c.expected,
      });
      expect(page.body.items).toHaveLength(c.expected);
    }
  });

  it("refuses an unknown kind on both routes, naming the kinds it accepts", async () => {
    for (const path of ["/api/drift/count?kind=everything", "/api/drift?kind=everything"]) {
      const res = await getJson(seeded.memexId, path);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(
        "Unknown drift kind 'everything'. Pass one of: drift, rule_change, criterion_rewrite.",
      );
      expect(res.body.code).toBe("invalid_drift_kind");
    }
  });
});
