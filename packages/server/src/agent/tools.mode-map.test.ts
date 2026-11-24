// spec-389 t-3 (dec-2): the per-mode tool gate, generalised from the
// drift/scaffold-specific booleans into ONE server-owned `MODE_TOOLS` map.
// These tests pin:
//   - getToolDefinitions({mode}) exposes EXACTLY each scoped mode's subset plus
//     the render_* UI tools (ac-9);
//   - isToolAllowedInMode — the predicate /tools/execute uses to 403 anything
//     outside the active mode's subset — permits exactly the subset and fails
//     closed on everything else (ac-10);
//   - `spec` (and an absent mode) is the UNRESTRICTED surface, broader than any
//     scoped mode (the spec agent is governed by phase/reviewer gates, not a
//     mode subset).

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  getToolDefinitions,
  isToolAllowedInMode,
  isUiTool,
  type AgentMode,
} from "./tools.js";

// ac-9 (implementation, dec-2): MODE_TOOLS defines each mode's subset; the
// definition filter exposes exactly that per mode.
const AC_MODE_MAP =
  "mindset-prod/memex-building-itself/specs/spec-389/acs/ac-9";
// ac-10 (implementation, dec-2): /tools/execute rejects (403) any tool not in
// the active mode's set — isToolAllowedInMode is that gate predicate.
const AC_GATE =
  "mindset-prod/memex-building-itself/specs/spec-389/acs/ac-10";

// spec-416 ac-5 (implementation, dec-1): the dedicated `create_standard` tool is
// in the standards mode's subset, and the standards agent still CANNOT reach
// create_doc / create_task / resolve_decision / issue — so it can
// create standards but is structurally unable to mint Specs/docs/issues/tasks.
const AC_CREATE_STANDARD =
  "mindset-prod/memex-building-itself/specs/spec-416/acs/ac-5";
// spec-416 ac-3 (scope): the scope boundary holds — granting standard-creation
// does NOT let the standards agent create Specs/documents/execution-plans/Issues/
// tasks. The mode-map inclusion/exclusion assertion IS that outcome.
const AC_SCOPE_BOUNDARY =
  "mindset-prod/memex-building-itself/specs/spec-416/acs/ac-3";
// spec-300 t-15 (dec-23): ac-50 — the skills agent is registered with a scoped
// allowlist of EXACTLY {list(of: skills), get_skill, skill, search_memex,
// get_doc}; a skills-mode call cannot reach any tool outside that set (std-38).
const AC_SKILLS_MODE =
  "mindset-prod/memex-building-itself/specs/spec-300/acs/ac-50";
// spec-300 t-15 (dec-23): ac-47 — the skills agent performs create/edit/archive/
// restore through the ONE validated write path (skill) and its authority is
// limited to skills, nothing else. The mode-map inclusion/exclusion IS that boundary.
const AC_SKILLS_AUTHORITY =
  "mindset-prod/memex-building-itself/specs/spec-300/acs/ac-47";

// The read/grounding base every scoped mode shares.
const READ_BASE = ["search_memex", "get_doc"];

// The expected server-tool subsets per scoped mode (the render_* UI tools ride
// along on top and are asserted separately).
// spec-585 t-3: `creation` is pinned by the manifest-derived creation surface (asserted in
// agent-tools.spec-585.integration.test.ts), not by a hand-listed MODE_TOOLS subset.
const EXPECTED: Record<Exclude<AgentMode, "spec" | "creation">, string[]> = {
  drift: [
    // spec-530 t-4 (ac-13): the apply verb lives in BOTH Standards-handling modes.
    // spec-511 t-11: flag-drift / propose-change / accept-change are verbs of `standard`.
    "standard",
    // spec-566 t-2 (dec-1 option C): AC supersessions share the Drift Inbox queue,
    // so the drift agent owns their accept/reject too.
    // spec-511 t-13: verbs of ac_supersession; the gate admits accept and reject only.
    "ac_supersession",
    "search_memex",
    "get_doc",
    // spec-583 t-15 (issue-6): get(view: content) reads an AC by ref.
    "get",
    // spec-511 t-15 (dec-12): list(of: comments) only — see operation-gates for the of.
    "list",
    // spec-511 t-12: only section:update — the gate decides per (tool, verb).
    "section",
    "comment",
    // spec-511 t-12: clause:add / clause:edit / clause:delete.
    "clause",
  ],
  scaffold: ["propose_scaffold_change", "search_memex", "get_doc"],
  standards: [
    "search_memex",
    "get_doc",
    // spec-511 t-15 (dec-12): list(of: comments) only.
    "list",
    // spec-416 dec-1: the dedicated standard-creation verb (no docType param) —
    // lets the standards agent author a brand-new standard from scratch while
    // remaining structurally unable to mint any other doc type.
    "create_standard",
    // spec-511 t-12: section:add / section:retitle / section:update.
    "section",
    // spec-511 t-12: clause:add / clause:edit / clause:delete.
    "clause",
    // spec-530 t-4 (ac-13): both agents that handle Standards own the apply verb —
    // spec-511 t-11: with flag-drift and propose-change, a verb of `standard`.
    "standard",
  ],
  issues: [
    "search_memex",
    "get_doc",
    "issue",
    // spec-511 t-15 (dec-12): list(of: issues) only.
    "list",
    // spec-511 t-15: get_issue is get(view: content) — see operation-gates for the verb.
    "get",
    "search_issues",
  ],
  // spec-300 t-15 (dec-23, ac-50): the SKILLS agent's subset — the read/grounding
  // base plus the three skill verbs (the ONE verbed skill covers create /
  // edit / delete / restore). This map is EXHAUSTIVE over AgentMode, so a missing
  // 'skills' entry fails the typecheck — the registration is forced, not optional.
  // spec-511 t-15 (dec-12): list_skills is list(of: skills), the only `of` this mode reaches.
  skills: ["list", "get_skill", "skill", "search_memex", "get_doc"],
  // spec-643 (ac-11): the onboarding agent reads, and answers a decision behind
  // render_confirmation (decision:resolve only — see operation-gates). Its onboarding_state
  // read and action-panel tools are host-page tools, never server tools.
  onboarding: ["search_memex", "get_doc", "decision"],
};

const SCOPED_MODES = Object.keys(EXPECTED) as Exclude<AgentMode, "spec" | "creation">[];

describe("getToolDefinitions — each scoped mode exposes exactly its subset (ac-9)", () => {
  for (const mode of SCOPED_MODES) {
    it(`${mode} mode → exactly its MODE_TOOLS server subset + render_* UI tools`, () => {
      tagAc(AC_MODE_MAP);
      const names = getToolDefinitions({ mode }).map((t) => t.name);

      // The common read/grounding base is present in every scoped mode.
      for (const base of READ_BASE) expect(names).toContain(base);

      // Exactly the expected server tools — no more, no less.
      const serverNames = names.filter((n) => !isUiTool(n)).sort();
      expect(serverNames).toEqual([...EXPECTED[mode]].sort());

      // render_confirmation (the universal mutation gate) and the UI tools ride
      // along in every mode.
      expect(names).toContain("render_confirmation");

      // The last tool carries the cache_control breakpoint (parity with full).
      const tools = getToolDefinitions({ mode });
      const last = tools[tools.length - 1] as {
        cache_control?: { type: string };
      };
      expect(last.cache_control).toEqual({ type: "ephemeral" });
    });
  }

  it("the standards agent can author but cannot reach Spec/task/decision verbs", () => {
    tagAc(AC_MODE_MAP);
    const names = getToolDefinitions({ mode: "standards" }).map((t) => t.name);
    expect(names).toContain("section");
    expect(names).toContain("standard");
    expect(names).not.toContain("task");
    expect(names).not.toContain("decision");
    expect(names).not.toContain("issue");
  });

  it("spec-416 ac-5: standards mode INCLUDES create_standard but still EXCLUDES create_doc/create_task/decision/register_issue", () => {
    tagAc(AC_CREATE_STANDARD);
    // The same inclusion/exclusion IS the scope-boundary outcome (ac-3): the
    // agent gains standard-creation and nothing else new.
    tagAc(AC_SCOPE_BOUNDARY);
    const names = getToolDefinitions({ mode: "standards" }).map((t) => t.name);
    // The dedicated creation verb is present — the agent can author a new
    // standard from scratch.
    expect(names).toContain("create_standard");
    // The free-string-docType create verb stays OUT — the spec-389 scope wall
    // holds by construction: no docType param means no Spec/document/execution-plan.
    expect(names).not.toContain("create_doc");
    // And it gains none of the other broad mutation surfaces.
    expect(names).not.toContain("task");
    expect(names).not.toContain("decision");
    expect(names).not.toContain("issue");
    // The /tools/execute gate agrees: create_standard permitted, create_doc not.
    expect(isToolAllowedInMode("standards", "create_standard")).toBe(true);
    expect(isToolAllowedInMode("standards", "create_doc")).toBe(false);
  });

  it("spec-300 ac-50: skills mode → exactly {list(of: skills),get_skill,skill,search_memex,get_doc}, nothing else", () => {
    tagAc(AC_SKILLS_MODE);
    // The same inclusion/exclusion IS the ac-47 authority boundary: the agent's
    // one write verb is the validated skill; it can reach nothing else.
    tagAc(AC_SKILLS_AUTHORITY);
    const names = getToolDefinitions({ mode: "skills" }).map((t) => t.name);
    // Exactly the five-tool skills subset — no broader mutation surface leaks in.
    const serverNames = names.filter((n) => !isUiTool(n)).sort();
    expect(serverNames).toEqual(
      ["get_doc", "get_skill", "list", "search_memex", "skill"].sort(),
    );
    // The one verbed write path is permitted; the broad doc / task / standard /
    // issue verbs are refused at the gate (std-38 narrow authority).
    expect(isToolAllowedInMode("skills", "skill")).toBe(true);
    expect(isToolAllowedInMode("skills", "create_doc")).toBe(false);
    expect(isToolAllowedInMode("skills", "task")).toBe(false);
    expect(isToolAllowedInMode("skills", "standard")).toBe(false);
    expect(isToolAllowedInMode("skills", "issue")).toBe(false);
    // And a sibling scoped mode cannot reach the skill write path.
    expect(isToolAllowedInMode("standards", "skill")).toBe(false);
  });

  it("the issues agent can manage Issues but cannot author Standards or Spec body", () => {
    tagAc(AC_MODE_MAP);
    const names = getToolDefinitions({ mode: "issues" }).map((t) => t.name);
    expect(names).toContain("issue");
    expect(names).not.toContain("standard");
    expect(names).not.toContain("section");
    expect(names).not.toContain("decision");
  });

  it("spec (and absent) mode is unrestricted — broader than any scoped mode", () => {
    tagAc(AC_MODE_MAP);
    const full = getToolDefinitions().map((t) => t.name);
    const spec = getToolDefinitions({ mode: "spec" }).map((t) => t.name);
    // 'spec' behaves identically to passing no mode (unrestricted surface).
    expect(spec.sort()).toEqual(full.sort());
    // It carries the broad mutation verbs the scoped modes omit.
    expect(full).toContain("task");
    for (const mode of SCOPED_MODES) {
      const scoped = getToolDefinitions({ mode }).map((t) => t.name);
      expect(full.length).toBeGreaterThan(scoped.length);
    }
  });
});

describe("isToolAllowedInMode — the /tools/execute per-mode gate (ac-10)", () => {
  for (const mode of SCOPED_MODES) {
    it(`${mode} mode permits exactly its subset and fails closed otherwise`, () => {
      tagAc(AC_GATE);
      // Every tool in the subset is permitted.
      for (const name of EXPECTED[mode]) {
        expect(isToolAllowedInMode(mode, name)).toBe(true);
      }
      // A tool from a sibling mode that isn't in this subset is rejected.
      expect(isToolAllowedInMode(mode, "create_doc")).toBe(false);
      expect(isToolAllowedInMode(mode, "task")).toBe(false);
      // Unknown tools fail closed.
      expect(isToolAllowedInMode(mode, "nonexistent_tool")).toBe(false);
    });
  }

  it("scoped modes do NOT permit each other's exclusive write verbs", () => {
    tagAc(AC_GATE);
    // issues-only verb is rejected in standards mode, and vice-versa.
    expect(isToolAllowedInMode("standards", "issue")).toBe(false);
    expect(isToolAllowedInMode("issues", "standard")).toBe(false);
    // scaffold's authoring verb is rejected in drift mode.
    expect(isToolAllowedInMode("drift", "propose_scaffold_change")).toBe(false);
  });

  it("spec mode (and an absent mode) is unrestricted at the gate", () => {
    tagAc(AC_GATE);
    expect(isToolAllowedInMode("spec", "task")).toBe(true);
    expect(isToolAllowedInMode(undefined, "task")).toBe(true);
    expect(isToolAllowedInMode("spec", "anything_at_all")).toBe(true);
  });
});
