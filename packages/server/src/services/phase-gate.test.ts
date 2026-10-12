// spec-464: the phase gate — ahead-of-phase refusal, in-phase pass-through,
// behind-phase allowance, done-reopen, and the create_ac kind branch.
//
// enforcePhaseGate is pure given (manifest, resolveRef, catalog): it never
// mutates and reads the Spec's phase through ctx.resolveRef. So the whole matrix
// is exercised here with a stub resolveRef and no database — one test per gated
// cell, tagged to its AC. The teaching PROSE it composes is asserted to come
// from PHASE_GATING_CATALOG (scaffold-data.ts), not inline strings (ac-24).

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { PHASE_GATING_CATALOG, type SpecPhase } from "@memex/shared";
import { enforcePhaseGate } from "./phase-gate.js";
import type {
  ToolCtx,
} from "../agent/handlers/tool-contract.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-464/acs/ac-${n}`;

const REF = "mindset-prod/memex-building-itself/specs/spec-1";

// A ctx whose resolveRef reports a Spec sitting in `status`. Only doc.docType +
// doc.status are read by the gate, so the rest is a minimal stub.
function ctxAt(
  status: SpecPhase,
  channel: "mcp" | "in_app_agent" = "mcp",
): ToolCtx {
  return {
    channel,
    userId: "u1",
    resolveRef: async () => ({ doc: { docType: "spec", status } }),
  } as unknown as ToolCtx;
}

// Convenience: run the gate for `tool` on a Spec at `status`.
function gate(
  tool: string,
  status: SpecPhase,
  input: Record<string, unknown> = {},
  channel: "mcp" | "in_app_agent" = "mcp",
): Promise<string | null> {
  return enforcePhaseGate(tool, { ref: REF, ...input }, ctxAt(status, channel));
}

// Capture the thrown ValidationError message (or null if it didn't throw).
async function refusalMessage(
  tool: string,
  status: SpecPhase,
  input: Record<string, unknown> = {},
  channel: "mcp" | "in_app_agent" = "mcp",
): Promise<string | null> {
  try {
    await gate(tool, status, input, channel);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// The task/bridge operations, as (tool, input). spec-511 t-12: convert-to-task is
// a verb of `issue`, whose other verbs are gate-neutral — so it is named by verb.
const TASK_OPS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["task", { verb: "create" }],
  ["task", { verb: "update" }],
  ["task_delete", {}],
  ["issue", { verb: "convert-to-task" }],
  ["kick_task_to_issue", {}],
];

describe("spec-464 phase gate — ahead-of-phase refusal (ac-2, ac-7, ac-8)", () => {
  it("an ahead-of-phase mcp call is refused with the teaching string and no write; the gate is the seam's decision (ac-2)", async () => {
    tagAc(AC(2));
    // task create is home 'build'; on a specify Spec that is ahead → refused.
    await expect(gate("task", "specify", { verb: "create" })).rejects.toThrow();
    // in_app_agent is refused identically (dec-23); rest_ui never routes through
    // this seam (channel is typed mcp|in_app_agent), so it is structurally exempt.
    await expect(gate("task", "specify", { verb: "create" }, "in_app_agent")).rejects.toThrow();
  });

  it("task/bridge tools on a DRAFT Spec are refused with the draft task message (ac-7)", async () => {
    tagAc(AC(7));
    for (const [tool, input] of TASK_OPS) {
      expect(await refusalMessage(tool, "draft", input)).toBe(
        PHASE_GATING_CATALOG.refusals["task:draft"],
      );
    }
  });

  it("task/bridge tools on a SPECIFY Spec are refused with the 'reframe as a decision' message (ac-8)", async () => {
    tagAc(AC(8));
    for (const [tool, input] of TASK_OPS) {
      expect(await refusalMessage(tool, "specify", input)).toBe(
        PHASE_GATING_CATALOG.refusals["task:specify"],
      );
    }
  });
});

describe("spec-464 phase gate — in-phase & behind pass-through (ac-4, ac-6, ac-9, ac-21)", () => {
  it("decision tools on a SPECIFY Spec run with no out-of-phase guidance (ac-4)", async () => {
    tagAc(AC(4));
    for (const verb of ["create", "update", "resolve", "delete", "approve", "reject"]) {
      expect(await gate("decision", "specify", { verb })).toBeNull();
    }
  });

  it("scope-AC tools on a SPECIFY Spec run with no out-of-phase guidance (ac-6)", async () => {
    tagAc(AC(6));
    expect(await gate("ac", "specify", { verb: "create", kind: "scope" })).toBeNull();
    for (const verb of ["update", "link"]) {
      expect(await gate("ac", "specify", { verb })).toBeNull();
    }
    expect(await gate("ac_delete", "specify")).toBeNull();
  });

  it("task/bridge tools on a BUILD Spec run with no out-of-phase guidance (ac-9)", async () => {
    tagAc(AC(9));
    for (const [tool, input] of TASK_OPS) {
      expect(await gate(tool, "build", input)).toBeNull();
    }
  });

  it("a behind-phase call succeeds with at most an advisory line, never a refusal, no phase change (ac-21)", async () => {
    tagAc(AC(21));
    // decision(verb: resolve) (home specify) on a build Spec is behind-phase.
    const note = await gate("decision", "build", { verb: "resolve" });
    expect(note).toBe(PHASE_GATING_CATALOG.behindAdvisory.build);
    // It is a note, not a refusal — the call did not throw.
    expect(note).not.toContain("⛔");
  });
});

describe("spec-464 phase gate — implementation-AC creation & emission tools (ac-10, ac-11, ac-12, ac-13)", () => {
  it("create_ac(kind:implementation) on DRAFT is allowed with the publish nudge, not refused; emission tools ungated (ac-10)", async () => {
    tagAc(AC(10));
    // dec-10 (revised, Option A): impl ACs are authored in specify like decisions
    // — the specify→build readiness gate requires them before build, so they are
    // never hard-refused ahead of build. On a draft they carry the publish nudge.
    expect(await gate("ac", "draft", { verb: "create", kind: "implementation" })).toBe(
      PHASE_GATING_CATALOG.draftPlanningNudge,
    );
    expect(await gate("provision_ac_emission", "draft")).toBeNull();
    expect(await gate("ac_discontinue_events", "draft")).toBeNull();
  });

  it("create_ac(kind:implementation) on SPECIFY is in-phase (allowed, no guidance); emission tools ungated (ac-11)", async () => {
    tagAc(AC(11));
    expect(await gate("ac", "specify", { verb: "create", kind: "implementation" })).toBeNull();
    expect(await gate("provision_ac_emission", "specify")).toBeNull();
    expect(await gate("ac_discontinue_events", "specify")).toBeNull();
  });

  it("create_ac(kind:implementation) + emission tools run on a BUILD Spec (ac-12)", async () => {
    tagAc(AC(12));
    expect(await gate("ac", "build", { verb: "create", kind: "implementation" })).toBeNull();
    expect(await gate("provision_ac_emission", "build")).toBeNull();
  });

  it("create_ac(kind:implementation) + emission tools run on a VERIFY Spec with no guidance (ac-13)", async () => {
    tagAc(AC(13));
    expect(await gate("ac", "verify", { verb: "create", kind: "implementation" })).toBeNull();
    expect(await gate("provision_ac_emission", "verify")).toBeNull();
  });
});

describe("spec-464 phase gate — write_qa_report (ac-14, ac-15, ac-16, ac-17)", () => {
  it("write_qa_report refused on DRAFT (ac-14)", async () => {
    tagAc(AC(14));
    expect(await refusalMessage("write_qa_report", "draft")).toBe(
      PHASE_GATING_CATALOG.refusals["qa_report:draft"],
    );
  });

  it("write_qa_report refused on SPECIFY (ac-15)", async () => {
    tagAc(AC(15));
    expect(await refusalMessage("write_qa_report", "specify")).toBe(
      PHASE_GATING_CATALOG.refusals["qa_report:specify"],
    );
  });

  it("write_qa_report runs on a BUILD Spec (ac-16)", async () => {
    tagAc(AC(16));
    expect(await gate("write_qa_report", "build")).toBeNull();
  });

  it("write_qa_report runs on a VERIFY Spec with NO out-of-phase guidance (ac-17)", async () => {
    tagAc(AC(17));
    expect(await gate("write_qa_report", "verify")).toBeNull();
  });
});

describe("spec-464 phase gate — never-gated tool families (ac-3, ac-5, ac-18, ac-19, ac-20)", () => {
  it("decision(verb: create) on a DRAFT Spec succeeds (no throw) and returns the publish nudge (ac-3)", async () => {
    tagAc(AC(3));
    expect(await gate("decision", "draft", { verb: "create" })).toBe(
      PHASE_GATING_CATALOG.draftPlanningNudge,
    );
  });

  it("create_ac(kind:scope) on a DRAFT Spec succeeds and returns the publish nudge (ac-5)", async () => {
    tagAc(AC(5));
    expect(await gate("ac", "draft", { verb: "create", kind: "scope" })).toBe(
      PHASE_GATING_CATALOG.draftPlanningNudge,
    );
  });

  it("section tools are never refused in any working phase (ac-18)", async () => {
    tagAc(AC(18));
    for (const phase of ["draft", "specify", "build", "verify"] as SpecPhase[]) {
      // spec-511 t-12: the section verbs of one `section` tool, gated per verb.
      for (const verb of ["add", "update", "edit", "retitle", "delete", "restore"]) {
        expect(await gate("section", phase, { verb })).toBeNull();
      }
    }
  });

  it("issue lifecycle runs in every phase with no phase change; convert/kick follow task rules (ac-19)", async () => {
    tagAc(AC(19));
    // spec-511 t-12: one `issue` tool, gated per verb — its gate-neutral verbs run
    // in every phase while convert-to-task, on the SAME tool, follows task rules.
    for (const phase of ["draft", "specify", "build", "verify"] as SpecPhase[]) {
      for (const verb of ["register", "update", "resolve"]) {
        expect(await gate("issue", phase, { verb }), `issue:${verb} in ${phase}`).toBeNull();
      }
    }
    // convert-to-task / kick_task_to_issue mint or destroy a TASK → task rules.
    await expect(gate("issue", "specify", { verb: "convert-to-task" })).rejects.toThrow();
    await expect(gate("issue", "draft", { verb: "convert-to-task" })).rejects.toThrow();
    expect(await gate("issue", "build", { verb: "convert-to-task" })).toBeNull();
    await expect(gate("kick_task_to_issue", "specify")).rejects.toThrow();
  });

  it("phase-control + cross-cutting tools run in every phase with no refusal (ac-20)", async () => {
    tagAc(AC(20));
    for (const phase of ["draft", "specify", "build", "verify"] as SpecPhase[]) {
      for (const tool of ["update_doc", "publish_spec", "assess_spec", "comment", "role"]) {
        expect(await gate(tool, phase)).toBeNull();
      }
    }
    // Read-only tools are never gated either.
    expect(await gate("get_doc", "draft")).toBeNull();
    expect(await gate("list_docs", "build")).toBeNull();
  });
});

describe("spec-464 phase gate — done-Spec reopen-first (ac-22)", () => {
  it("a spec-primitive mutation on a DONE Spec is refused reopen-first; issues + comments still run (ac-22)", async () => {
    tagAc(AC(22));
    // Primitives (decision, scope AC, task, section, qa report) → reopen-first.
    for (const [tool, input] of [
      ["decision", { verb: "create" }],
      ["ac", { verb: "create", kind: "scope" }],
      ["ac", { verb: "create", kind: "implementation" }],
      ["task", { verb: "update" }],
      ["section", { verb: "update" }],
      ["write_qa_report", {}],
    ] as Array<[string, Record<string, unknown>]>) {
      expect(await refusalMessage(tool, "done", input)).toBe(
        PHASE_GATING_CATALOG.doneReopen,
      );
    }
    // Issue + comment tools remain allowed on a done Spec.
    expect(await gate("issue", "done", { verb: "register" })).toBeNull();
    expect(await gate("issue", "done", { verb: "resolve" })).toBeNull();
    expect(await gate("comment", "done", { verb: "add" })).toBeNull();
    expect(await gate("comment", "done", { verb: "resolve" })).toBeNull();
  });
});

describe("spec-464 phase gate — ac(verb: link) is gated like the other specify-home primitives (ac-6, ac-22)", () => {
  // Regression for the gap caught in review: link_ac_to_decision took
  // `ac_ref`/`decision_ref`, NOT `ref`, so the gate's ref lookup had to resolve one
  // of those or the tool slipped the gate entirely (no done-reopen, no draft nudge).
  // spec-511 t-13: ac(verb: link) takes the AC as `ref`; the decision_ref fallback
  // is still exercised WITHOUT a `ref`.
  it("resolves via ref or decision_ref and is gated like the other specify-home primitives", async () => {
    tagAc(AC(6));
    tagAc(AC(22));
    // in-phase in specify — resolved via ref alone, and via decision_ref alone.
    expect(await enforcePhaseGate("ac", { verb: "link", ref: REF }, ctxAt("specify"))).toBeNull();
    expect(await enforcePhaseGate("ac", { verb: "link", decision_ref: REF }, ctxAt("specify"))).toBeNull();
    // draft → publish nudge (it's a planning tool), not a silent no-op.
    expect(await enforcePhaseGate("ac", { verb: "link", ref: REF }, ctxAt("draft"))).toBe(
      PHASE_GATING_CATALOG.draftPlanningNudge,
    );
    // done → reopen-first: it IS a spec primitive (home 'specify'), so it must be
    // refused just like create_decision/create_ac/update_ac (the gap in ac-22).
    let msg: string | null = null;
    try {
      await enforcePhaseGate("ac", { verb: "link", ref: REF }, ctxAt("done"));
    } catch (err) {
      msg = err instanceof Error ? err.message : String(err);
    }
    expect(msg).toBe(PHASE_GATING_CATALOG.doneReopen);
  });
});

describe("spec-464 phase gate — both agent channels refused identically (ac-23)", () => {
  it("an ahead-of-phase in_app_agent call is refused identically to mcp; behind/cross-cutting in_app_agent calls succeed (ac-23)", async () => {
    tagAc(AC(23));
    const mcpMsg = await refusalMessage("task", "specify", { verb: "create" }, "mcp");
    const inAppMsg = await refusalMessage("task", "specify", { verb: "create" }, "in_app_agent");
    expect(inAppMsg).toBe(mcpMsg);
    expect(inAppMsg).toBe(PHASE_GATING_CATALOG.refusals["task:specify"]);
    // Behind + cross-cutting in_app_agent calls are not refused.
    expect(await gate("decision", "build", { verb: "resolve" }, "in_app_agent")).toBe(
      PHASE_GATING_CATALOG.behindAdvisory.build,
    );
    expect(await gate("comment", "specify", { verb: "add" }, "in_app_agent")).toBeNull();
  });
});

describe("spec-464 phase gate — teaching prose is sourced from the scaffold catalog (ac-24)", () => {
  it("the refusal the gate throws is composed from PHASE_GATING_CATALOG, not an inline string (ac-24)", async () => {
    tagAc(AC(24));
    // Byte-for-byte identity proves the gate reads the scaffold catalog as its
    // single teaching-prose source (dec-24): change the catalog string and the
    // refusal changes with no gate edit.
    expect(await refusalMessage("task", "specify", { verb: "create" })).toBe(
      PHASE_GATING_CATALOG.refusals["task:specify"],
    );
    expect(await refusalMessage("write_qa_report", "draft")).toBe(
      PHASE_GATING_CATALOG.refusals["qa_report:draft"],
    );
    expect(await refusalMessage("section", "done", { verb: "update" })).toBe(
      PHASE_GATING_CATALOG.doneReopen,
    );
    // spec-511 t-12: edit (spec-503's edit_section, absent from the narrative set until
    // the fold) and the new restore reopen a done Spec exactly as update does.
    for (const verb of ["edit", "restore"]) {
      expect(await refusalMessage("section", "done", { verb }), verb).toBe(PHASE_GATING_CATALOG.doneReopen);
    }
  });
});
