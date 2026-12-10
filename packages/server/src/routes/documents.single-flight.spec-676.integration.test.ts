// spec-676 t-3 (dec-4) — overlapping identical board reads cost one read.
//
// On 2026-12-10 open tabs re-sent one tenant's Specs board read every few seconds, so
// several identical reads ran at once on one instance and each held its own copy of the
// AC-health rows. Driven here over HTTP through the real route, the real `listDocs` and a
// real Postgres; the AC-health read is the real `aggregateAcHealthForBriefs` behind a spy
// that counts calls and can hold one open, so "overlapping" is a fact of the test and not
// a race. (Counting the aggregator's calls, not SQL statements: how many statements one
// call issues is another task's to change.)
//
// The session middleware is replaced by a stand-in that reads the caller from test
// headers. That is what makes arrival deterministic: with it, a member's request reaches
// the shared read without awaiting any I/O, so one turn of the event loop after sending
// it, it has either joined the read in flight or started its own.
//
// Fixture-isolated per std-37: a unique org and two Memexes per file run.

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../middleware/session.js", async () => {
  const { createMiddleware } = await import("hono/factory");
  const { runWithMemexId } = await import("../db/connection.js");
  const passthrough = createMiddleware(async (_c, next) => next());
  // `x-test-access: write | read` → a member at that level; `public` → an anonymous
  // reader who reaches the Memex by its path, as publicSessionMiddleware leaves one.
  const fromHeaders = createMiddleware(async (c, next) => {
    const memexId = c.req.header("x-test-memex") ?? "";
    const access = c.req.header("x-test-access") ?? "write";
    if (access === "public") {
      c.set("memex", { id: memexId });
      c.set("currentUserId", null);
      c.set("currentMemexId", null);
      c.set("currentRole", null);
      c.set("currentAccessLevel", null);
    } else {
      c.set("currentUserId", c.req.header("x-test-user") ?? null);
      c.set("currentMemexId", memexId);
      c.set("currentRole", "user");
      c.set("currentAccessLevel", access);
    }
    return runWithMemexId(memexId, next);
  });
  return { sessionMiddleware: passthrough, publicSessionMiddleware: fromHeaders };
});

vi.mock("../services/acs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/acs.js")>();
  return { ...actual, aggregateAcHealthForBriefs: vi.fn(actual.aggregateAcHealthForBriefs) };
});

import { db } from "../db/connection.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { aggregateAcHealthForBriefs } from "../services/acs.js";
import { DOCS_LIST_TIMING_EVENT } from "../observability/docs-list-timing.js";
import { docs } from "./documents.js";

const AC_7 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-7";
const AC_20 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-20";

const BOARD = "type=spec&include=acHealth,assignees,lastActivity,openDecisions,qaReport";
const MEMEX_A_TITLES = ["Board spec one", "Board spec two"];

const app = new Hono();
app.onError(errorHandler);
app.route("/api/docs", docs);

const acHealth = aggregateAcHealthForBriefs as unknown as ReturnType<typeof vi.fn>;
let realAcHealth: typeof aggregateAcHealthForBriefs;

let userId: string;
let namespaceId: string;
let memexA: string;
let memexB: string;
let logSpy: ReturnType<typeof vi.spyOn>;

interface Caller {
  memex?: () => string;
  access?: "write" | "read" | "public";
}

function get(query: string, caller: Caller = {}): Promise<Response> {
  return Promise.resolve(
    app.request(`/api/docs?${query}`, {
      headers: {
        "x-test-memex": caller.memex?.() ?? memexA,
        "x-test-access": caller.access ?? "write",
        "x-test-user": userId,
      },
    }),
  );
}

const titlesOf = async (res: Response) =>
  ((await res.json()) as Array<{ title: string }>).map((d) => d.title).sort();

/** One turn of the event loop: long enough for a member's request to reach the shared read. */
const arrive = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Hold every AC-health read open until `release()`; `fail` makes the FIRST one throw. */
function holdAcHealth(opts: { fail?: Error } = {}) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  acHealth.mockImplementation(async (...args: Parameters<typeof aggregateAcHealthForBriefs>) => {
    const isFirst = first;
    first = false;
    await gate;
    if (isFirst && opts.fail) throw opts.fail;
    return realAcHealth(...args);
  });
  return { release };
}

const acHealthReads = () => acHealth.mock.calls.length;
const untilAcHealthReads = (n: number) =>
  vi.waitFor(() => expect(acHealthReads()).toBe(n), { timeout: 10_000 });

interface TimingLine {
  shared?: boolean;
  error: boolean;
  docCount: number | null;
  steps: Record<string, number>;
  counts: Record<string, number>;
}

function timingLines(): TimingLine[] {
  return logSpy.mock.calls
    .map((call: unknown[]) => {
      try {
        return JSON.parse(String(call[0])) as TimingLine & { event?: string };
      } catch {
        return null;
      }
    })
    .filter((r: (TimingLine & { event?: string }) | null): r is TimingLine => r?.event === DOCS_LIST_TIMING_EVENT);
}

beforeAll(async () => {
  realAcHealth = (await vi.importActual<typeof import("../services/acs.js")>("../services/acs.js"))
    .aggregateAcHealthForBriefs;
  const [user] = await db
    .insert(users)
    .values({
      email: `s676-flight-${crypto.randomUUID()}@example.com`,
      name: "Flight Tester",
      emailVerifiedAt: new Date(),
    } as typeof users.$inferInsert)
    .returning();
  userId = user.id;
  await ensureUserNamespace(userId);
  const created = await createOrgForUser({ slug: `s676fl-${userId.slice(0, 8)}`, name: "Flight Co", userId });
  namespaceId = created.namespace.id;
  // Memex A is public, so the same board can be read by a member and by an anonymous reader.
  const [a] = await db
    .insert(memexes)
    .values({ namespaceId, slug: "main", name: "Main", visibility: "public" })
    .returning();
  const [b] = await db.insert(memexes).values({ namespaceId, slug: "other", name: "Other" }).returning();
  memexA = a.id;
  memexB = b.id;
  await createDocDraft(memexA, MEMEX_A_TITLES[0], "purpose", "spec");
  await createDocDraft(memexA, MEMEX_A_TITLES[1], "purpose", "spec");
  await createDocDraft(memexB, "Other board spec", "purpose", "spec");
});

afterAll(async () => {
  // Cascades to org / memex / membership / docs.
  if (namespaceId) await db.delete(namespaces).where(inArray(namespaces.id, [namespaceId])).catch(() => {});
  if (userId) await db.delete(users).where(inArray(users.id, [userId])).catch(() => {});
});

beforeEach(() => {
  acHealth.mockReset();
  acHealth.mockImplementation(realAcHealth);
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
});

describe("GET /docs — overlapping identical board reads (spec-676 ac-7)", () => {
  it("run the AC-health read once, and every caller gets the same board", async () => {
    tagAc(AC_7);
    const held = holdAcHealth();
    const first = get(BOARD);
    await untilAcHealthReads(1);
    // Two more tabs ask for the same board while the first read is still running. The
    // third spells its query in another order: still the same read.
    const second = get(BOARD);
    const third = get("include=qaReport,openDecisions,lastActivity,assignees,acHealth&type=spec");
    await arrive();
    held.release();

    const responses = await Promise.all([first, second, third]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(responses.map((r) => r.headers.get("content-type"))).toEqual(Array(3).fill("application/json"));
    const texts = await Promise.all(responses.map((r) => r.text()));
    expect(texts[1]).toBe(texts[0]);
    expect(texts[2]).toBe(texts[0]);
    const titles = (JSON.parse(texts[0]) as Array<{ title: string }>).map((d) => d.title).sort();
    expect(titles).toEqual(MEMEX_A_TITLES);

    expect(acHealthReads()).toBe(1);
  });

  it("the timing line says which request read and which one waited, and counts the work once", async () => {
    tagAc(AC_7);
    const held = holdAcHealth();
    const first = get(BOARD);
    await untilAcHealthReads(1);
    const second = get(BOARD);
    await arrive();
    held.release();
    await Promise.all([first, second]);

    const lines = timingLines();
    expect(lines).toHaveLength(2);
    const reader = lines.filter((l) => l.shared === false);
    const waiter = lines.filter((l) => l.shared === true);
    expect(reader).toHaveLength(1);
    expect(waiter).toHaveLength(1);
    // The request that ran the read reports its steps and how many requests shared it.
    expect(reader[0].steps).toHaveProperty("base");
    expect(reader[0].steps).toHaveProperty("acHealth");
    expect(reader[0].counts.sharedWaiters).toBe(1);
    // The one that waited reports the wait and nothing it did not do.
    expect(Object.keys(waiter[0].steps)).toEqual(["sharedWait"]);
    expect(waiter[0].counts).toEqual({});
    expect(waiter[0].docCount).toBe(2);
    expect(waiter[0].error).toBe(false);
  });
});

describe("GET /docs — what does not share (spec-676 ac-20)", () => {
  const cases: Array<[string, string, Caller, () => string[]]> = [
    ["another Memex", BOARD, { memex: () => memexB }, () => ["Other board spec"]],
    ["another include set", `${BOARD},tags`, {}, () => MEMEX_A_TITLES],
    ["archived Specs included", `${BOARD}&includeArchived=true`, {}, () => MEMEX_A_TITLES],
    ["a read-only member", BOARD, { access: "read" }, () => MEMEX_A_TITLES],
    ["an anonymous reader of the public Memex", BOARD, { access: "public" }, () => MEMEX_A_TITLES],
  ];

  it.each(cases)("%s, overlapping a member's board read, runs its own read", async (_name, query, caller, expected) => {
    tagAc(AC_20);
    const held = holdAcHealth();
    const first = get(BOARD);
    await untilAcHealthReads(1);
    const other = get(query, caller);
    await untilAcHealthReads(2);
    held.release();
    const [a, b] = await Promise.all([first, other]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await titlesOf(a)).toEqual(MEMEX_A_TITLES);
    expect(await titlesOf(b)).toEqual(expected());
    expect(timingLines().map((l) => l.shared)).toEqual([false, false]);
  });

  it("a tag filter overlapping the unfiltered board is not handed the unfiltered board", async () => {
    tagAc(AC_20);
    const held = holdAcHealth();
    const first = get(BOARD);
    await untilAcHealthReads(1);
    // No Spec carries this tag, so the filtered read lists nothing (and so has no AC
    // health to read): it finishes while the unfiltered read is still held open.
    const filtered = await get(`${BOARD}&tags=s676-no-such-tag`);
    expect(await filtered.json()).toEqual([]);
    held.release();
    expect(await titlesOf(await first)).toEqual(MEMEX_A_TITLES);
    expect(acHealthReads()).toBe(1);
  });

  it("a failing shared read fails every waiter, and the next request reads afresh", async () => {
    tagAc(AC_20);
    const held = holdAcHealth({ fail: new Error("ac health read failed") });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const first = get(BOARD);
      await untilAcHealthReads(1);
      const second = get(BOARD);
      await arrive();
      held.release();
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, b.status]).toEqual([500, 500]);
      expect(acHealthReads()).toBe(1);
      expect(timingLines().map((l) => l.error)).toEqual([true, true]);

      // The failure is not remembered: the next board read runs, and succeeds.
      const next = await get(BOARD);
      expect(next.status).toBe(200);
      expect(await titlesOf(next)).toEqual(MEMEX_A_TITLES);
      expect(acHealthReads()).toBe(2);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("nothing is cached: a board read after one has finished reads again and sees the change", async () => {
    tagAc(AC_20);
    const first = await get(BOARD);
    expect(await titlesOf(first)).toEqual(MEMEX_A_TITLES);
    expect(acHealthReads()).toBe(1);

    await createDocDraft(memexA, "Board spec three", "purpose", "spec");
    try {
      const second = await get(BOARD);
      expect(await titlesOf(second)).toEqual(["Board spec one", "Board spec three", "Board spec two"]);
      expect(acHealthReads()).toBe(2);
      expect(timingLines().map((l) => l.shared)).toEqual([false, false]);
    } finally {
      await db.delete(documents).where(and(eq(documents.memexId, memexA), eq(documents.title, "Board spec three")));
    }
  });
});
