// spec-511 t-13: the extraction observer recognised a candidate by the tool NAME
// create_decision. That name is retired (decision(verb: "create")), so a name-only
// match would log every candidate extraction as skipped, in silence. It now matches
// the live tool, its create verb, and the candidate status.

import { describe, it, expect, vi, afterEach } from "vitest";
import type { Message } from "@anthropic-ai/sdk/resources/messages";
import { logExtractionOutcome } from "./logger.js";

function finalWith(name: string, input: Record<string, unknown>): Message {
  return {
    content: [{ type: "tool_use", id: "toolu_1", name, input }],
  } as unknown as Message;
}

function outcomeOf(final: Message): string {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  logExtractionOutcome("chat", final, { docId: "doc-1" });
  const text = log.mock.calls.map((c) => String(c[0])).join("\n");
  log.mockRestore();
  return text;
}

afterEach(() => vi.restoreAllMocks());

describe("logExtractionOutcome reads the folded decision tool", () => {
  it("a candidate created through decision(verb: create) is logged as fired", () => {
    const out = outcomeOf(
      finalWith("decision", { verb: "create", status: "candidate", title: "Pick a store", options: [{}, {}] }),
    );
    expect(out).toContain("extraction:fired");
    expect(out).toContain('"Pick a store" (2 options)');
  });

  it("another verb, an open create, or the retired name is not a candidate", () => {
    for (const final of [
      finalWith("decision", { verb: "update", status: "candidate", title: "x" }),
      finalWith("decision", { verb: "create", status: "open", title: "x" }),
      finalWith("create_decision", { status: "candidate", title: "x" }),
    ]) {
      expect(outcomeOf(final)).toContain("extraction:skipped");
    }
  });
});
