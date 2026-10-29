// spec-610 t-1 / ac-8 — GET /api/docs writes one timing line per read.
//
// Mock-based like documents.spec-529.test.ts: listDocs is stubbed, so what is proved
// here is the route's half — it hands listDocs a recorder, times its own steps (pause
// lookup, tags), and emits exactly one parseable line carrying the include set. The
// listDocs half (grounding / AC-health counters against real rows) is
// services/documents-list-timing.spec-610.integration.test.ts.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { makeTestAppWithTenant, passthroughMiddleware } from "./route-test-helpers.js";

vi.mock("../middleware/session.js", () => ({
  sessionMiddleware: passthroughMiddleware,
  publicSessionMiddleware: passthroughMiddleware,
}));

vi.mock("../services/documents.js", () => ({
  listDocs: vi.fn(),
  getDoc: vi.fn(),
}));

vi.mock("../services/sections.js", () => ({ splitSection: vi.fn() }));
vi.mock("../services/decisions.js", () => ({ listDecisions: vi.fn().mockResolvedValue([]) }));
vi.mock("../services/tasks.js", () => ({ listTasks: vi.fn().mockResolvedValue([]) }));
vi.mock("../services/share-tokens.js", () => ({
  createShareToken: vi.fn(),
  listShareTokensForDoc: vi.fn(),
  revokeShareToken: vi.fn(),
}));
vi.mock("../services/tags.js", () => ({
  parseTagInput: (raw: string) => ({ scope: null, value: raw }),
  listDocTags: vi.fn(),
  listMemexTags: vi.fn(),
  listMemexTagsWithCounts: vi.fn(),
  listDocTagsForDocs: vi.fn().mockResolvedValue(new Map()),
  applyTagStrings: vi.fn(),
  removeTagFromDoc: vi.fn(),
  createTag: vi.fn(),
  renameTag: vi.fn(),
  deleteTag: vi.fn(),
}));

import { docs } from "./documents.js";
import { listDocs } from "../services/documents.js";
import { DOCS_LIST_TIMING_EVENT } from "../observability/docs-list-timing.js";

const AC_8 = "mindset-prod/memex-building-itself/specs/spec-610/acs/ac-8";
const TEST_MEMEX_ID = "00000000-0000-0000-0000-000000000001";
const TEST_USER_ID = "00000000-0000-0000-0000-000000000010";

const app = makeTestAppWithTenant({ memexId: TEST_MEMEX_ID, userId: TEST_USER_ID });
app.route("/api/docs", docs);

let logSpy: ReturnType<typeof vi.spyOn>;

function timingLines(): Record<string, unknown>[] {
  return logSpy.mock.calls
    .map((c: unknown[]) => {
      try {
        return JSON.parse(String(c[0])) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((r: Record<string, unknown> | null): r is Record<string, unknown> => r?.event === DOCS_LIST_TIMING_EVENT);
}

beforeEach(() => {
  vi.clearAllMocks();
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  (listDocs as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    async (_memexId: string, opts: { timing?: { step: <T>(n: string, f: () => Promise<T>) => Promise<T>; add: (n: string, v: number) => void } }) => {
      // Stand-in for the service: report one step and one counter through the recorder
      // it was handed, so the route's line can be checked to carry them.
      await opts.timing?.step("base", async () => undefined);
      opts.timing?.add("groundingQueries", 4);
      return [{ id: "d1", docType: "spec", pausedAt: null }];
    },
  );
});

afterEach(() => logSpy.mockRestore());

describe("GET /api/docs — spec-610 timing line", () => {
  it("emits one line per read with the include set, listDocs' steps and counters, and its own steps", async () => {
    tagAc(AC_8);
    const res = await app.request("/api/docs?type=spec&include=acHealth,assignees,tags");
    expect(res.status).toBe(200);

    const lines = timingLines();
    expect(lines).toHaveLength(1);
    const rec = lines[0] as {
      include: string[];
      docType: string;
      docCount: number;
      totalMs: number;
      steps: Record<string, number>;
      counts: Record<string, number>;
    };
    expect(rec.include).toEqual(["acHealth", "assignees", "tags"]);
    expect(rec.docType).toBe("spec");
    expect(rec.docCount).toBe(1);
    expect(rec.totalMs).toBeTypeOf("number");
    expect(Object.keys(rec.steps).sort()).toEqual(["base", "pauses", "tags"]);
    expect(rec.counts).toEqual({ groundingQueries: 4 });
    expect((rec as unknown as { error: boolean }).error).toBe(false);
  });

  it("logs only known include tokens, never raw client strings (review L1)", async () => {
    await app.request("/api/docs?type=spec&include=acHealth,<script>,tags,acHealth");
    const [rec] = timingLines() as { include: string[] }[];
    expect(rec.include).toEqual(["acHealth", "tags"]);
  });

  it("carries the Cloud trace id so httpRequest.latency can be joined to the line (review M3)", async () => {
    tagAc(AC_8);
    await app.request("/api/docs?type=spec", {
      headers: { "x-cloud-trace-context": "105445aa7843bc8bf206b12000100000/1;o=1" },
    });
    const [rec] = timingLines() as { traceId: string | null; concurrentReads: number }[];
    expect(rec.traceId).toBe("105445aa7843bc8bf206b12000100000");
    expect(rec.concurrentReads).toBeTypeOf("number");
  });

  it("still logs a read that throws, marked error:true (review L2)", async () => {
    tagAc(AC_8);
    (listDocs as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("db down"));
    const res = await app.request("/api/docs?type=spec");
    expect(res.status).toBe(500);
    const lines = timingLines() as { error: boolean; traceId: string | null }[];
    expect(lines).toHaveLength(1);
    expect(lines[0].error).toBe(true);
    expect(lines[0].traceId).toBeNull();
  });

  it("reports no tags step when tags were not asked for", async () => {
    await app.request("/api/docs?type=spec");
    const [rec] = timingLines() as { include: string[]; steps: Record<string, number> }[];
    expect(rec.include).toEqual([]);
    expect(rec.steps.tags).toBeUndefined();
  });
});
