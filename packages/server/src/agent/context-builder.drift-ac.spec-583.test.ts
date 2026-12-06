// spec-583 t-15 (issue-6, ac-35) — the drift agent can read an AC supersession
// proposal it is asked to resolve.
//
// Reported from prod: asked to resolve an AC proposal, the in-app drift agent hit four
// tool errors (get_doc refused an AC or a comment ref until spec-625; list(of:'acs') is not in drift
// mode) before decoding the raw JSON payload. Its context grouped every item "by
// Standard" and ignored the criterion entirely, so the facts spec-583 put on the
// Drift Inbox ROW for the person accepting — the tagged tests (t-5), the cross-Spec
// cause (t-13) — never reached the conversation where the accept actually happens
// (the inbox has no action controls, spec-143 dec-3).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

// Partial: only the read is replaced. The module's vocabulary (DRIFT_INBOX_KINDS)
// stays real, because the tool surface imports it at load.
vi.mock("../services/drift-inbox.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/drift-inbox.js")>()),
  listDriftInbox: vi.fn(),
}));
vi.mock("../mcp/refs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mcp/refs.js")>();
  return {
    ...actual,
    memexSlugsById: vi.fn().mockResolvedValue({ namespace: "mindset-prod", memex: "mindset-four" }),
  };
});

import { buildDriftContext } from "./context-builder.js";
import { isOperationAllowedInMode } from "./tools.js";
import { listDriftInbox } from "../services/drift-inbox.js";
import type { DriftInboxRow } from "../services/drift-inbox.js";

const AC_35 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-35";
const BEFORE = "Every change is a POST naming one member in its body, never in the URL.";
const AFTER = "Removing a member is a DELETE, and changing their role a PATCH, naming one member by id.";

function acProposal(overrides: Partial<DriftInboxRow> = {}): DriftInboxRow {
  return {
    commentId: "uuid-c3",
    commentHandle: "c-3",
    reason: "A change to this criterion is proposed.",
    commentType: "plan_revision",
    kind: "criterion_rewrite",
    source: "agent",
    authorName: "Agent",
    content: `**Proposed supersession**\n\nPR merged.\n\n~~~proposed-statement\n{"v":1,"before":"x","after":"y","decisionId":"d"}\n~~~`,
    proposedContent: null,
    proposal: { kind: "ac-supersession", before: BEFORE, after: AFTER, current: BEFORE },
    createdAt: new Date("2026-10-22T00:00:00Z"),
    decision: null,
    section: null,
    doc: { id: "d-727", handle: "spec-727", title: "Platform API keys", docType: "spec", status: "build" },
    ac: {
      handle: "ac-3",
      kind: "implementation",
      statement: BEFORE,
      tests: [
        { testIdentifier: "members.test.ts › refuses a member in the query string", latestStatus: "fail", latestRunAt: new Date("2026-10-21T10:00:00Z") },
        { testIdentifier: "members.test.ts › invites by body", latestStatus: "pass", latestRunAt: new Date("2026-10-21T10:00:00Z") },
      ],
    },
    cause: { specHandle: "spec-727", decisionHandle: "dec-29", crossSpec: false },
    awaitingOtherSpec: false,
    assignee: null,
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("spec-583 t-15 — the drift context renders an AC proposal as a criterion (ac-35)", () => {
  it("names the Spec, the criterion, its live statement, the replacement, the cause and the tagged tests", async () => {
    tagAc(AC_35);
    vi.mocked(listDriftInbox).mockResolvedValueOnce({ items: [acProposal()], nextCursor: null, total: 1, rowCursors: [] });

    const { context } = await buildDriftContext("mx");

    // A Spec, not a Standard.
    expect(context).toContain("Spec ref: mindset-prod/mindset-four/specs/spec-727");
    expect(context).not.toContain("Standard ref: mindset-prod/mindset-four/specs/spec-727");
    // The header names only what is there: no "0 Standards".
    expect(context).toMatch(/across 1 Spec\./);
    expect(context).not.toContain("0 Standards");
    // The criterion and the exact refs to act on.
    expect(context).toContain("mindset-prod/mindset-four/specs/spec-727/acs/ac-3");
    expect(context).toContain("mindset-prod/mindset-four/specs/spec-727/comments/c-3");
    expect(context).toContain(`Live statement: ${BEFORE}`);
    expect(context).toContain(`Proposed statement: ${AFTER}`);
    // Where the change comes from.
    expect(context).toContain("same-Spec decision dec-29");
    // The tagged tests, with their latest status — failures first.
    expect(context).toMatch(/fail · members\.test\.ts › refuses a member in the query string[\s\S]*pass · members\.test\.ts › invites by body/);
    // How to decide it: the supersession verbs, not comment(resolve).
    expect(context).toContain("ac_supersession({ verb: 'accept', ref: 'mindset-prod/mindset-four/specs/spec-727/comments/c-3' })");
  });

  it("flags a cross-Spec cause, a closed criterion Spec, and a retire-only proposal", async () => {
    tagAc(AC_35);
    vi.mocked(listDriftInbox).mockResolvedValueOnce({
      items: [
        acProposal({
          proposal: { kind: "ac-supersession", before: BEFORE, after: null, current: BEFORE },
          doc: { id: "d-727", handle: "spec-727", title: "Platform API keys", docType: "spec", status: "done" },
          cause: { specHandle: "spec-726", decisionHandle: "dec-4", crossSpec: true },
          ac: { handle: "ac-3", kind: "implementation", statement: BEFORE, tests: [] },
        }),
      ],
      nextCursor: null,
      total: 1,
      rowCursors: [],
    });

    const { context } = await buildDriftContext("mx");

    expect(context).toContain("cross-Spec decision spec-726/dec-4");
    expect(context).toContain("closed");
    expect(context).toContain("retire");
    expect(context).toContain("No test is tagged to it yet");
  });

  it("lets the drift agent read an AC by ref", () => {
    tagAc(AC_35);
    expect(
      isOperationAllowedInMode("drift", "get", { ref: "mindset-prod/mindset-four/specs/spec-727/acs/ac-3", view: "content" }),
    ).toBe(true);
  });

  it("caps the tagged tests at 10, keeps the failing ones, and points at the full list", async () => {
    tagAc(AC_35);
    const tests = [
      { testIdentifier: "a › fails", latestStatus: "fail" as const, latestRunAt: new Date() },
      { testIdentifier: "b › errors", latestStatus: "error" as const, latestRunAt: new Date() },
      ...Array.from({ length: 13 }, (_, i) => ({ testIdentifier: `p${String(i).padStart(2, "0")} › passes`, latestStatus: "pass" as const, latestRunAt: new Date() })),
    ];
    vi.mocked(listDriftInbox).mockResolvedValueOnce({
      items: [acProposal({ ac: { handle: "ac-3", kind: "implementation", statement: BEFORE, tests } })],
      nextCursor: null,
      total: 1,
      rowCursors: [],
    });

    const { context } = await buildDriftContext("mx");

    expect(context).toContain("fail · a › fails");
    expect(context).toContain("error · b › errors");
    expect(context).toContain("+5 more");
    expect(context).toContain("view: 'tests'");
    expect(context).not.toContain("p12 › passes");
  });

  it("admits only the content and tests views of get in drift mode", () => {
    tagAc(AC_35);
    const ref = "mindset-prod/mindset-four/specs/spec-727/acs/ac-3";
    expect(isOperationAllowedInMode("drift", "get", { ref, view: "tests" })).toBe(true);
    for (const view of ["export", "prompt", "roles"]) {
      expect(isOperationAllowedInMode("drift", "get", { ref, view }), view).toBe(false);
    }
  });
});
