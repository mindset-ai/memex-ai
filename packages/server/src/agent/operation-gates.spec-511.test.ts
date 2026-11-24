// spec-511 t-8 (dec-6): every in-app allow-list decides per (tool, verb).
//
// The phase gate, the checkout gate, MODE_TOOLS (std-38) and the reviewer
// write allow-list all used to key on the tool NAME. Once t-11…t-15 fold several
// operations into one tool, a name-keyed check grants every verb of a tool the
// moment one is allowed — the issues agent would reach `convert-to-task`'s
// neighbours, a reviewer allowed `register` would reach `resolve`.
//
// ac-16 is proven in two halves: the per-mode table below pins which verbs each
// scoped mode refuses on a tool it otherwise allows, and journey-96 drives one such
// refusal through /llm/tools/execute to the copyable handoff. t-13 adds partial
// allowances (drift keeps `ac`'s accept/reject-supersession but not create).
import { operationsOf, SHARED_HANDOFF_GUIDANCE, toolManifest, verbArgOf } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";
import { describe, expect, it } from "vitest";
import { anyOperationAllowed, operationAllowed, operationSet } from "./handlers/tool-contract.js";
import {
  type AgentMode,
  getCreationToolDefinitions,
  getToolDefinitions,
  isOperationAllowedInMode,
  isToolAllowedForReviewer,
  isToolAllowedInMode,
} from "./tools.js";
import { buildSystemBlocks } from "./system-prompt.js";
import { toolSpecs } from "./tool-specs.js";

const AC_MODE_VERB_GATE = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-16";

// spec-585 t-3 added the `creation` mode; it is pinned by the manifest-derived creation
// surface (tools.creation-surface.spec-590 / creation-pause.spec-589), not a MODE_TOOLS row.
// spec-643's `onboarding` mode never ran on the legacy engine, so it has no legacy system
// prompt; its verb gate is pinned in routes/agent-tools.onboarding.spec-643.integration.test.ts.
type LegacyScopedMode = Exclude<AgentMode, "spec" | "creation" | "onboarding">;
const SCOPED_MODES: readonly LegacyScopedMode[] = [
  "drift",
  "scaffold",
  "standards",
  "issues",
  "skills",
];

describe("an operation allow-list admits a call per (tool, verb)", () => {
  // A partial allowance, as t-13 will create: one verb of a verb-dispatched tool.
  const editOnly = operationSet(["skill:edit", "get_doc:get"]);

  it("admits the allowed verb and refuses another verb on the same tool", () => {
    expect(operationAllowed(editOnly, "skill", { verb: "edit" })).toBe(true);
    expect(operationAllowed(editOnly, "skill", { verb: "restore" })).toBe(false);
    expect(operationAllowed(editOnly, "skill", { verb: "delete" })).toBe(false);
  });

  it("fails closed on a missing or undeclared verb when the tool is only partly allowed", () => {
    expect(operationAllowed(editOnly, "skill", {})).toBe(false);
    expect(operationAllowed(editOnly, "skill", { verb: "purge" })).toBe(false);
  });

  it("lets an undeclared verb through when every verb is allowed, so the handler's schema rejects it as before", () => {
    const all = operationSet(["skill:create", "skill:edit", "skill:delete", "skill:restore"]);
    expect(operationAllowed(all, "skill", { verb: "purge" })).toBe(true);
  });

  it("resolves a single-verb tool to its one verb whatever the input says", () => {
    expect(operationAllowed(editOnly, "get_doc", {})).toBe(true);
    expect(operationAllowed(editOnly, "get_doc", { verb: "delete" })).toBe(true);
    expect(operationAllowed(editOnly, "task", { verb: "create" })).toBe(false);
  });

  it("shows a tool to a surface when any one of its verbs is allowed", () => {
    expect(anyOperationAllowed(editOnly, "skill")).toBe(true);
    expect(anyOperationAllowed(editOnly, "task")).toBe(false);
  });

  it("looks an in-app-only tool up by its bare name", () => {
    const standards = operationSet(["create_standard"]);
    expect(operationAllowed(standards, "create_standard", { title: "x" })).toBe(true);
    expect(operationAllowed(standards, "propose_scaffold_change", {})).toBe(false);
  });
});

describe("every scoped in-app mode decides per (tool, verb) (spec-511 t-8)", () => {
  for (const mode of SCOPED_MODES) {
    it(`${mode}: each verb of a visible tool is admitted exactly when the mode lists it`, () => {
      const visible = toolSpecs.filter((spec) => isToolAllowedInMode(mode, spec.name));
      expect(visible.length, `${mode} sees no tool`).toBeGreaterThan(0);
      for (const spec of visible) {
        const verbs = operationsOf(spec.name).map((key) => key.slice(spec.name.length + 1));
        if (verbs.length === 0) {
          expect(isOperationAllowedInMode(mode, spec.name, {}), spec.name).toBe(true);
          continue;
        }
        const admitted = verbs.filter((verb) => isOperationAllowedInMode(mode, spec.name, { [verbArgOf(spec.name)]: verb }));
        expect(admitted.length, `${mode}: ${spec.name} is visible but admits no verb`).toBeGreaterThan(0);
      }
    });

    it(`${mode}: a tool outside the mode is refused for every verb`, () => {
      const hidden = toolManifest.filter((entry) => !isToolAllowedInMode(mode, entry.name));
      expect(hidden.length, `${mode} hides nothing`).toBeGreaterThan(0);
      for (const entry of hidden) {
        for (const verb of Object.keys(entry.verbs)) {
          expect(isOperationAllowedInMode(mode, entry.name, { [verbArgOf(entry.name)]: verb }), `${mode}: ${entry.name}:${verb}`).toBe(false);
        }
      }
    });
  }

  it("drift: comment resolves a drift or proposal comment but never posts one (spec-511 t-12)", () => {
    // Before the fold drift had update_comment and no add_comment at all. One tool
    // now carries both verbs, so only the per-verb check keeps add out of drift.
    expect(isToolAllowedInMode("drift", "comment")).toBe(true);
    expect(isOperationAllowedInMode("drift", "comment", { verb: "resolve", ref: "r" })).toBe(true);
    expect(isOperationAllowedInMode("drift", "comment", { verb: "add", ref: "r" })).toBe(false);
    expect(isOperationAllowedInMode("drift", "comment", { ref: "r" })).toBe(false);
  });

  // ac-16, per mode: every tool a mode admits only in part, with the verbs it keeps
  // and the verbs it refuses. A mode absent from a row admits every verb of every
  // tool it sees. Changing a mode's reach means changing this table on purpose.
  const PARTIAL_ALLOWANCES: Record<
    LegacyScopedMode,
    Record<string, { admitted: string[]; refused: string[] }>
  > = {
    drift: {
      section: { admitted: ["update"], refused: ["add", "edit", "retitle", "delete", "restore"] },
      clause: { admitted: ["add", "edit", "delete"], refused: ["restore"] },
      // spec-605 dec-5: the drift agent assigns an item to the member who will solve it.
      comment: { admitted: ["resolve", "assign", "unassign"], refused: ["add"] },
      // spec-511 t-13: accept/reject were drift operations before the fold; propose never was.
      ac_supersession: { admitted: ["accept", "reject"], refused: ["propose"] },
      // spec-511 t-15 (dec-12): list_comments folded into list; drift lists comments only.
      // spec-590 t-12: list(of: milestones) is new, and no scoped mode reads milestones.
      // spec-605 t-2: the drift agent reads the whole inbox, paged.
      list: { admitted: ["comments", "drift"], refused: ["tasks", "acs", "issues", "skills", "milestones"] },
      // spec-583 t-15 (issue-6): reads an AC proposal's criterion by ref; read-only.
      // spec-592 t-6: nor a milestone's burn-up.
      get: { admitted: ["content", "tests"], refused: ["export", "prompt", "roles", "history", "burnup"] },
    },
    scaffold: {},
    standards: {
      section: { admitted: ["add", "update", "retitle"], refused: ["edit", "delete", "restore"] },
      clause: { admitted: ["add", "edit", "delete"], refused: ["restore"] },
      list: { admitted: ["comments"], refused: ["tasks", "acs", "issues", "skills", "milestones", "drift"] },
    },
    // spec-511 t-15: get_issue folded into get; the issues agent reads by
    // content, never the test matrix, an export, the prompt or the roles.
    issues: {
      // spec-590 t-12: nor a milestone's history; spec-592 t-6: nor its burn-up.
      get: { admitted: ["content"], refused: ["tests", "export", "prompt", "roles", "history", "burnup"] },
      // spec-511 t-15 (dec-12): list_issues folded into list.
      list: { admitted: ["issues"], refused: ["tasks", "acs", "comments", "skills", "milestones", "drift"] },
    },
    // spec-511 t-15 (dec-12): list_skills folded into list.
    skills: { list: { admitted: ["skills"], refused: ["tasks", "acs", "issues", "comments", "milestones", "drift"] } },
  };

  for (const mode of SCOPED_MODES) {
    it(`${mode}: a verb outside the mode is refused even where another verb of the same tool is allowed`, () => {
      tagAc(AC_MODE_VERB_GATE);
      const partial: Record<string, { admitted: string[]; refused: string[] }> = {};
      for (const spec of toolSpecs.filter((s) => isToolAllowedInMode(mode, s.name))) {
        const verbs = operationsOf(spec.name).map((key) => key.slice(spec.name.length + 1));
        const admitted = verbs.filter((verb) => isOperationAllowedInMode(mode, spec.name, { [verbArgOf(spec.name)]: verb }));
        const refused = verbs.filter((verb) => !admitted.includes(verb));
        if (refused.length > 0) partial[spec.name] = { admitted, refused };
      }
      expect(partial).toEqual(PARTIAL_ALLOWANCES[mode]);
    });
  }

  // ac-16's other half, per mode: what turns a refusal into a handoff in production is
  // the prompt, not the gate. Every scoped agent is offered render_handoff and told,
  // by the shared handoff map, to use it for anything outside its function.
  for (const mode of SCOPED_MODES) {
    it(`${mode}: the agent is offered render_handoff and its prompt carries the shared handoff map`, () => {
      tagAc(AC_MODE_VERB_GATE);
      expect(getToolDefinitions({ mode }).map((tool) => tool.name)).toContain("render_handoff");
      const [instructions] = buildSystemBlocks(
        "ctx",
        "specify",
        false,
        false,
        mode === "drift",
        undefined,
        mode === "scaffold",
        mode === "drift" || mode === "scaffold" ? undefined : mode,
      );
      expect((instructions as { text: string }).text).toContain(SHARED_HANDOFF_GUIDANCE.text);
    });
  }

  it("spec mode (and no mode) stays unrestricted", () => {
    expect(isOperationAllowedInMode("spec", "task_delete", {})).toBe(true);
    expect(isOperationAllowedInMode(undefined, "task_delete", {})).toBe(true);
  });
});

describe("the reviewer write allow-list decides per (tool, verb) (spec-511 t-8)", () => {
  it("admits the sanctioned writes and refuses the rest of the issue lifecycle", () => {
    expect(isToolAllowedForReviewer("issue", { verb: "register", memex: "ns/mx", title: "t" })).toBe(true);
    expect(isToolAllowedForReviewer("comment", { verb: "add", ref: "r" })).toBe(true);
    expect(isToolAllowedForReviewer("comment", { verb: "resolve", ref: "r" })).toBe(true);
    expect(isToolAllowedForReviewer("issue", { verb: "convert-to-task", ref: "r" })).toBe(false);
    expect(isToolAllowedForReviewer("issue", { verb: "resolve", ref: "r" })).toBe(false);
  });

  it("keeps reads and UI tools open and unknown tools closed", () => {
    expect(isToolAllowedForReviewer("get_doc", { ref: "r" })).toBe(true);
    expect(isToolAllowedForReviewer("render_handoff", {})).toBe(true);
    expect(isToolAllowedForReviewer("not_a_tool", {})).toBe(false);
  });
});

describe("the creation surface exposes exactly these operations (spec-511 t-8, #778 review M2)", () => {
  // The in-app creation path runs with no mode and no bound doc, so NOTHING else
  // gates what it can execute: the tools it is handed are its whole authority.
  // A fold widens a tool's verbs, and a tool admitted for one verb would carry
  // the rest in with it — so the surface is pinned per operation. When a fold
  // changes this list, decide on purpose whether the creation agent should gain
  // (or lose) each verb, then update it.
  it("matches the pinned operation list", () => {
    // spec-589 t-3: a tool on this surface may offer only SOME of its verbs (the
    // verb enum in its definition is narrowed), so the operations are read from
    // what the definition offers, not from every verb the tool declares.
    const operations = getCreationToolDefinitions()
      .filter((tool) => !tool.name.startsWith("render_"))
      .flatMap((tool) => {
        const offered = (tool.input_schema.properties as Record<string, { enum?: string[] }> | undefined)?.[
          verbArgOf(tool.name)
        ]?.enum;
        const declared = operationsOf(tool.name);
        return offered && declared.length > 1
          ? declared.filter((op) => offered.includes(op.split(":")[1]!))
          : declared;
      })
      .sort();
    expect(operations).toEqual([
      // spec-511 t-13: create_ac / update_ac / link_ac_to_decision became ac(verb: …) and
      // delete_ac became ac_delete. All four were on this surface (every verb specify);
      // the supersession verbs (home null) stay off it, in ac_supersession.
      "ac:create",
      "ac:link",
      "ac:update",
      "ac_delete:delete",
      "assess_spec:assess",
      "clause:add",
      "clause:delete",
      "clause:edit",
      "clause:restore",
      "create_doc:create",
      // spec-511 t-13: the six decision tools became decision(verb: …). All six were on
      // this surface (group 'planning'), so all six verbs are.
      "decision:approve",
      "decision:create",
      "decision:delete",
      "decision:reject",
      "decision:resolve",
      "decision:update",
      "get_doc:get",
      "ground_spec:ground",
      "search_memex:search",
      "section:add",
      "section:delete",
      "section:edit",
      "section:restore",
      "section:retitle",
      "section:update",
      "set_sensitive:set-sensitive",
      // spec-511 t-12 (dec-8): supersede_spec became spec(verb: supersede), and the
      // fold brings override in with it (override_done_gate was a 'build' tool, so
      // outside this surface). Admitted on purpose, knowing its reach: with no bound
      // doc, override can name ANY blocked Spec in the Memex, not just the one being
      // created, and overrideDoneGate checks no role (supersede already had that same
      // reach). It is accepted because the spec-mode in-app agent already held
      // override_done_gate, the same user can override from the board, and the tool
      // tells the agent to confirm with the user first (render_confirmation in-app).
      "spec:override",
      // spec-455 t-5: place is a fourth verb on the same tool, so it rides in with it.
      // Admitted on purpose: it only re-orders the board of the creation agent's own
      // Memex, relative to another Spec, writes no content and deletes nothing, and the
      // same user can make the identical change by dragging a card.
      // spec-589 t-3: pause / unpause / proceed are verbs on the same tool but are
      // deliberately NOT here (CREATION_EXCLUDED_OPERATIONS in tools.ts): the creation
      // agent authors one new Spec and has no business pausing an existing one or
      // carrying on past someone else's pause. They are neither offered nor runnable.
      "spec:place",
      "spec:supersede",
      // spec-511 t-12 (dec-8, dec-9): update_doc and publish_spec became
      // spec(verb: update). Both were on this surface, so the one verb is too.
      "spec:update",
      // spec-599 t-3 (dec-6): archive and restore are verbs on the same tag tool, so they
      // ride in with it. Neither deletes anything (the tag stays on every Spec), a
      // milestone's tag is refused on its own, and the same user can do either on Manage Tags.
      "tag:archive",
      "tag:create",
      "tag:rename",
      "tag:restore",
      "tag_delete:delete",
    ]);
  });
});
