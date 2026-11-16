// spec-143 t-4 (dec-6): the drift agent sees a FOCUSED tool surface — just the
// verbs needed to understand and report drift (search/read + flag/propose),
// plus the render_* UI tools (so render_confirmation can gate mutations). These
// tests pin the drift subset of getToolDefinitions and the isDriftModeTool gate
// the /tools/execute route uses to permit the subset to run with docId null.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { getToolDefinitions, isDriftModeTool, isUiTool } from "./tools.js";

const AC_DRIFT_MODE =
  "mindset-prod/memex-building-itself/specs/spec-143/acs/ac-12";
// ac-5 (scope, linked to dec-6): the drift agent's tools are scoped to drift
// management plus search_memex across ALL Spec kinds — these subset tests are
// the verification that the scoping claim holds.
const AC_SCOPED_TOOLS =
  "mindset-prod/memex-building-itself/specs/spec-143/acs/ac-5";
// ac-13 (implementation, dec-6): the drift-mode mechanism itself — posture
// overlay + server-side definition narrowing + fail-closed execute gate.
const AC_DRIFT_MECHANISM =
  "mindset-prod/memex-building-itself/specs/spec-143/acs/ac-13";

const EXPECTED_DRIFT_SERVER_TOOLS = [
  // spec-511 t-11: flag-drift / propose-change / accept-change are verbs of `standard`.
  // spec-530 t-4 (dec-4): applying an accepted proposal is ONE server verb, not a
  // sequence the agent performs. The Drift Inbox has no action controls (spec-143
  // dec-3), so this conversation is the only path a user can accept from.
  "standard",
  // spec-566 t-2 (dec-1 option C): AC supersessions land in the SAME queue, so the
  // drift agent is the surface a user accepts one from too.
  // spec-511 t-13: verbs of ac_supersession; the gate admits accept and reject only.
  "ac_supersession",
  "search_memex",
  "get_doc",
  // spec-583 t-15 (issue-6): get(view: content) reads an AC by ref.
  "get",
  // spec-143: the drift agent can now HANDLE drift, not just report it —
  // list(of: comments) (fetch the c-N ref), section (apply a rule change — the update verb
  // only; spec-511 t-12), comment (resolve a drift / proposal comment — the resolve
  // verb only; spec-511 t-12).
  "list",
  "section",
  "comment",
  // spec-175: Standards are clause-backed (spec-150 / spec-161), so
  // section(verb: "update") hard-rejects on a Standard. The clause verbs are how the
  // drift agent actually edits rule text; the cl-N refs they need are surfaced
  // inline by get_doc.
  // spec-511 t-12: clause:add / clause:edit / clause:delete.
  "clause",
];

describe("getToolDefinitions — drift mode subset", () => {
  it("returns ONLY the focused drift server tools plus the render_* UI tools", () => {
    tagAc(AC_DRIFT_MODE);
    tagAc(AC_SCOPED_TOOLS);
    tagAc(AC_DRIFT_MECHANISM);
    const names = getToolDefinitions({ mode: "drift" }).map((t) => t.name);

    // Every expected drift server tool is present.
    for (const name of EXPECTED_DRIFT_SERVER_TOOLS) {
      expect(names).toContain(name);
    }

    // render_confirmation (the mutation gate) and the other UI tools ride along.
    expect(names).toContain("render_confirmation");

    // No non-drift server tool leaks in (e.g. doc/decision/task/phase verbs).
    const serverNames = names.filter((n) => !isUiTool(n));
    expect(serverNames.sort()).toEqual([...EXPECTED_DRIFT_SERVER_TOOLS].sort());

    // spec-143: section (its update verb) IS now exposed (the drift agent applies rule
    // changes), but the broad doc / decision / task / phase verbs are still out.
    expect(names).toContain("section");
    expect(names).not.toContain("create_doc");
    expect(names).not.toContain("task");
    expect(names).not.toContain("decision");
    // spec-511 t-12: phase moves ride spec(verb: "update"), so `spec` is the phase verb.
    expect(names).not.toContain("spec");
  });

  it("the default (no mode) tool surface is broader than the drift subset", () => {
    tagAc(AC_DRIFT_MODE);
    const full = getToolDefinitions().map((t) => t.name);
    const drift = getToolDefinitions({ mode: "drift" }).map((t) => t.name);
    expect(full.length).toBeGreaterThan(drift.length);
    // The full surface includes mutation verbs the drift subset omits.
    expect(full).toContain("task");
    expect(drift).not.toContain("task");
  });

  it("search_memex rides into drift mode UN-NARROWED — every Spec kind stays searchable", () => {
    // ac-5's explicit requirement: the drift agent searches the WHOLE Spec
    // corpus while reasoning about a drift item, not just Standards. The drift
    // subset reuses the one shared search_memex spec, so the kind enum (and the
    // omit-to-search-everything default) must survive the mode filter intact.
    tagAc(AC_SCOPED_TOOLS);
    const search = getToolDefinitions({ mode: "drift" }).find(
      (t) => t.name === "search_memex",
    );
    expect(search).toBeDefined();
    const kind = (
      search!.input_schema as {
        properties?: Record<string, { enum?: string[] }>;
        required?: string[];
      }
    ).properties?.kind;
    // spec-590 added `milestone` to the one shared enum; drift mode keeps it too.
    expect(kind?.enum).toEqual(["spec", "standard", "document", "decision", "milestone"]);
    // kind is optional — omitting it searches every kind.
    expect(
      (search!.input_schema as { required?: string[] }).required ?? [],
    ).not.toContain("kind");
  });

  it("the last tool carries a cache_control breakpoint (parity with the full surface)", () => {
    tagAc(AC_DRIFT_MODE);
    const tools = getToolDefinitions({ mode: "drift" });
    const last = tools[tools.length - 1] as { cache_control?: { type: string } };
    expect(last.cache_control).toEqual({ type: "ephemeral" });
  });
});

describe("isDriftModeTool — the /tools/execute drift gate", () => {
  it("permits exactly the focused drift server tools", () => {
    tagAc(AC_DRIFT_MODE);
    tagAc(AC_SCOPED_TOOLS);
    for (const name of EXPECTED_DRIFT_SERVER_TOOLS) {
      expect(isDriftModeTool(name)).toBe(true);
    }
  });

  it("rejects non-drift tools (fail closed)", () => {
    tagAc(AC_DRIFT_MODE);
    tagAc(AC_DRIFT_MECHANISM);
    expect(isDriftModeTool("create_doc")).toBe(false);
    expect(isDriftModeTool("task")).toBe(false);
    expect(isDriftModeTool("decision")).toBe(false);
    // UI tools never execute server-side, so they aren't in the gate.
    expect(isDriftModeTool("render_confirmation")).toBe(false);
    expect(isDriftModeTool("nonexistent_tool")).toBe(false);
  });
});
