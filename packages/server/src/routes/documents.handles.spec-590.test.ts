// spec-590 t-5 — the docs list route's `?handles=` grammar (HANDLE_FILTER_GRAMMAR)
// accepts milestone handles, `ms-N`, under the same strict rules as spec/doc/std:
// type prefix mandatory, case-strict, positive integer with no leading zeros.
//
// Mock-based (no DB), mirroring documents.spec-529.test.ts. UNTAGGED: this is one of
// the doc-type registration sites ac-36 lists, and t-4 owns ac-36's evidence as a
// whole; one site passing does not prove it.

import { describe, it, expect, vi, beforeEach } from "vitest";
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

const TEST_MEMEX_ID = "00000000-0000-0000-0000-000000000001";
const TEST_USER_ID = "00000000-0000-0000-0000-000000000010";

const app = makeTestAppWithTenant({ memexId: TEST_MEMEX_ID, userId: TEST_USER_ID });
app.route("/api/docs", docs);

function optsFromLastCall() {
  return (listDocs as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
}

beforeEach(() => {
  vi.clearAllMocks();
  (listDocs as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([]);
});

describe("GET /api/docs?handles= — spec-590 milestone handles", () => {
  it("keeps well-formed ms-N handles alongside the other doc types", async () => {
    const res = await app.request("/api/docs?handles=ms-1,spec-335,ms-12,doc-4,std-9");
    expect(res.status).toBe(200);
    expect(optsFromLastCall().handles).toEqual(["ms-1", "spec-335", "ms-12", "doc-4", "std-9"]);
  });

  it("drops malformed ms handles exactly as it drops malformed spec handles", async () => {
    const res = await app.request("/api/docs?handles=ms-3,MS-3,Ms-4,ms-0,ms-07,ms-,ms-2a,mis-5");
    expect(res.status).toBe(200);
    expect(optsFromLastCall().handles).toEqual(["ms-3"]);
  });
});
