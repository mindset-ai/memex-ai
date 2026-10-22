// spec-583 t-15 (issue-6, ac-35) — the drift agent can read an AC supersession
// proposal it is asked to resolve.
//
// Reported from prod: asked to resolve an AC proposal, the in-app drift agent hit four
// tool errors (get_doc refuses an AC or a comment ref; list(of:'acs') is not in drift
// mode) before decoding the raw JSON payload. Its context grouped every item "by
// Standard" and ignored the criterion entirely, so the facts spec-583 put on the
// Drift Inbox ROW for the person accepting — the tagged tests (t-5), the cross-Spec
// cause (t-13) — never reached the conversation where the accept actually happens
// (the inbox has no action controls, spec-143 dec-3).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../services/drift-inbox.js", () => ({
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
    commentType: "plan_revision",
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
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("spec-583 t-15 — the drift context renders an AC proposal as a criterion (ac-35)", () => {
  it("names the Spec, the criterion, its live statement, the replacement, the cause and the tagged tests", async () => {
    tagAc(AC_35);
    vi.mocked(listDriftInbox).mockResolvedValueOnce({ items: [acProposal()], nextCursor: null });

    const { context } = await buildDriftContext("mx");

    // A Spec, not a Standard.
    expect(context).toContain("Spec ref: mindset-prod/mindset-four/specs/spec-727");
    expect(context).not.toContain("Standard ref: mindset-prod/mindset-four/specs/spec-727");
    expect(context).toMatch(/across 0 Standards and 1 Spec\b/);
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
});
