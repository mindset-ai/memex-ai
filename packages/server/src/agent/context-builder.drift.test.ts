// spec-143 t-4 (dec-6): unit tests for buildDriftContext — the drift agent's
// context builder. It summarizes the OPEN drift across a Memex's Standards,
// grouped by Standard, by reusing listDriftInbox. We mock listDriftInbox so the
// summary shape is asserted without touching the DB.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../services/drift-inbox.js", () => ({
  listDriftInbox: vi.fn(),
}));

// buildDriftContext now looks up the memex slugs to build a canonical Standard
// ref per group; mock the helper so the test stays DB-free.
vi.mock("../mcp/refs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mcp/refs.js")>();
  return {
    ...actual,
    memexSlugsById: vi
      .fn()
      .mockResolvedValue({ namespace: "mindset-prod", memex: "memex-building-itself" }),
  };
});

import { buildDriftContext } from "./context-builder.js";
import { listDriftInbox } from "../services/drift-inbox.js";
import type { DriftInboxRow, DriftInboxPage } from "../services/drift-inbox.js";

// spec-143 t-4 (dec-6): the in-UI drift agent runs in a drift mode with
// drift-specific context + tools.
const AC_DRIFT_MODE =
  "mindset-prod/memex-building-itself/specs/spec-143/acs/ac-12";

function row(overrides: Partial<DriftInboxRow> = {}): DriftInboxRow {
  return {
    reason: "The code has drifted from this rule.",
    // spec-566 t-9: null on every row that is not an AC supersession proposal,
    // which is every row this file builds.
    ac: null,
    // spec-583 t-13: no proposal cause on these rows.
    cause: null,
    awaitingOtherSpec: false,
    assignee: null,
    commentId: "c-1",
    commentHandle: "c-1",
    commentType: "drift",
    kind: "drift",
    source: "agent",
    authorName: "Agent",
    content: "Repo no longer does X.",
    proposedContent: null,
    // spec-530 t-7: the structured operations the Inbox row renders. The AGENT's context
    // reads `proposedContent`, not this — so a drift row's null is the honest default here.
    proposal: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    decision: null,
    section: { id: "s-1", sectionType: "do", title: null, content: "Always X." },
    doc: {
      id: "d-1",
      handle: "std-1",
      title: "Naming",
      docType: "standard",
      status: "build",
    },
    ...overrides,
  };
}

function page(items: DriftInboxRow[]): DriftInboxPage {
  return { items, nextCursor: null, total: items.length, rowCursors: [] };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buildDriftContext", () => {
  it("summarizes open drift grouped by standard, counting observations vs proposals", async () => {
    tagAc(AC_DRIFT_MODE);
    vi.mocked(listDriftInbox).mockResolvedValueOnce(
      page([
        // std-1: 1 observation + 1 proposal
        row({
          commentId: "a",
          commentHandle: "c-2",
          commentType: "drift",
          content: "The auth module no longer enforces the X invariant.",
        }),
        row({
          commentId: "b",
          commentHandle: "c-3",
          commentType: "plan_revision",
          content: "Reword the rule to allow Y.",
          proposedContent: "Always Y, never X.",
        }),
        // std-9: 1 observation, different standard + title
        row({
          commentId: "c",
          commentType: "drift",
          content: "Infra topology drifted from the documented one.",
          doc: {
            id: "d-2",
            handle: "std-9",
            title: "Infrastructure",
            docType: "standard",
            status: "build",
          },
        }),
      ]),
    );

    const result = await buildDriftContext("mx-uuid");

    expect(result.phase).toBe("specify");
    // Headline count: 3 items across 2 Standards (spec-583 t-15 names only what is there).
    expect(result.context).toContain("Open drift: 3 items across 2 Standards.");
    // Per-standard group headers (handle + title + counts).
    expect(result.context).toContain('## std-1 "Naming" — 1 observation, 1 proposal');
    expect(result.context).toContain('## std-9 "Infrastructure" — 1 observation');
    // A canonical Standard ref is offered per group so the agent can act.
    expect(result.context).toContain(
      "Standard ref: mindset-prod/memex-building-itself/standards/std-1",
    );
    // The ACTUAL observation / proposal BODY text is present (not just counts),
    // each line led by the item's c-N ref (spec-143 i-2) so the agent can act
    // on it directly — no list_comments recovery round-trip.
    expect(result.context).toContain(
      "OBSERVATION c-2 by Agent: The auth module no longer enforces the X invariant.",
    );
    expect(result.context).toContain(
      "PROPOSAL c-3 by Agent: Reword the rule to allow Y.",
    );
    // The proposed replacement ("after") for the proposal is included.
    expect(result.context).toContain("Proposed new rule: Always Y, never X.");
    // The section's CURRENT rule ("before") is shown once per standard.
    expect(result.context).toContain("Current rule");
    expect(result.context).toContain("Always X.");
    // The closing note tells the agent the c-N refs are inline and how to act.
    expect(result.context).toContain("comment(verb: 'resolve')");
    expect(result.context).toContain("section(verb: 'update')");
    // listDriftInbox is read with the service hard-cap limit.
    expect(listDriftInbox).toHaveBeenCalledWith("mx-uuid", { limit: 200 });
  });

  it("pluralizes correctly for a single item on a single standard", async () => {
    tagAc(AC_DRIFT_MODE);
    vi.mocked(listDriftInbox).mockResolvedValueOnce(
      page([
        row({
          commentId: "a",
          commentType: "plan_revision",
          content: "Tighten the wording.",
          proposedContent: "x",
        }),
      ]),
    );

    const result = await buildDriftContext("mx-uuid");
    expect(result.context).toContain("Open drift: 1 item across 1 Standard.");
    expect(result.context).toContain('## std-1 "Naming" — 1 proposal');
    expect(result.context).toContain("PROPOSAL c-1 by Agent: Tighten the wording.");
    expect(result.context).toContain("Proposed new rule: x");
  });

  it("truncates a long observation body to keep the context bounded", async () => {
    tagAc(AC_DRIFT_MODE);
    const longBody = "Z".repeat(800);
    vi.mocked(listDriftInbox).mockResolvedValueOnce(
      page([row({ commentId: "a", commentType: "drift", content: longBody })]),
    );

    const result = await buildDriftContext("mx-uuid");
    // Ellipsis present, and the full 800-char body is NOT echoed verbatim.
    expect(result.context).toContain("…");
    expect(result.context).not.toContain(longBody);
  });

  it("returns an explicit 'no open drift' context when the inbox is empty", async () => {
    tagAc(AC_DRIFT_MODE);
    vi.mocked(listDriftInbox).mockResolvedValueOnce(page([]));

    const result = await buildDriftContext("mx-uuid");
    expect(result.phase).toBe("specify");
    expect(result.context).toContain("Open drift: none.");
    // Must not claim a phantom count.
    expect(result.context).not.toContain("across");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// spec-530 t-6 (ac-22) — the proposed replacement text reaches the agent WHOLE.
//
// DRIFT_BODY_MAX is sound for text the agent reads ABOUT the work: it exists so a
// Memex with many open items cannot blow the context window. It is not sound for
// the payload the agent must reproduce verbatim — truncating that does not degrade
// a summary, it makes the operation impossible, and silently, because a cut string
// looks like a whole one. This is the defect a user hit: the agent watched the
// proposal stop mid-clause after a URL and refused to apply what it could not read.
// ─────────────────────────────────────────────────────────────────────────
const AC_UNTRUNCATED = "mindset-prod/memex-building-itself/specs/spec-530/acs/ac-22";

// Comfortably past the 500-char cap, with a marker at the very end.
const LONG_PROPOSAL = `${"The corrected rule text. ".repeat(40)}FINAL-CLAUSE-MARKER`;

describe("spec-530 ac-22: the agent reads a proposal whole", () => {
  it("does not truncate proposedContent, however long it is", async () => {
    tagAc(AC_UNTRUNCATED);
    vi.mocked(listDriftInbox).mockResolvedValueOnce(
      page([
        row({
          commentType: "plan_revision",
          content: "Proposing a correction.",
          proposedContent: LONG_PROPOSAL,
        }),
      ]),
    );

    const result = await buildDriftContext("memex-1");

    // The whole payload, including its last characters — the part a cap eats first.
    expect(result.context).toContain(LONG_PROPOSAL);
    expect(result.context).toContain("FINAL-CLAUSE-MARKER");
    // And no ellipsis on the proposal line: the tell that something was cut.
    const proposalLine = result.context
      .split("\n")
      .find((l) => l.includes("Proposed new rule:"));
    expect(proposalLine).toBeDefined();
    expect(proposalLine).not.toContain("…");
  });

  it("still truncates observation bodies — the cap keeps its real job", async () => {
    tagAc(AC_UNTRUNCATED);
    const longObservation = `${"The code diverged in this way. ".repeat(40)}TAIL-MARKER`;
    vi.mocked(listDriftInbox).mockResolvedValueOnce(
      page([row({ commentType: "drift", content: longObservation })]),
    );

    const result = await buildDriftContext("memex-1");

    // Context stays bounded for the text the agent only reads about.
    expect(result.context).not.toContain("TAIL-MARKER");
    expect(result.context).toContain("…");
  });
});
