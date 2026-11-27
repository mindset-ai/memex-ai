// Parity gate enforcing dec-4 of doc-14: the React UI agent and the MCP server
// expose the same tool catalogue. Every non-UI agent tool is also a registered
// MCP tool, and every MCP tool (except a small justified MCP_ONLY whitelist) is
// also wired into the agent.
//
// History: this test was originally written for doc-5 t-8 with a much larger
// MCP_ONLY whitelist because the React UI agent received full doc context via
// the system prompt and didn't need read-side tools (list_*, get_*). Per
// doc-14 dec-4 (lockstep parity), the rationale was revisited:
//
//   - `list_memexes` stays MCP-only by design — the React UI agent is already
//     memex-scoped via the user's session, so it has no reason to enumerate.
//
//   - `list_docs` and `get_doc` stay MCP-only (`list_tasks` / `list_comments` did
//     too, until spec-511 t-15 folded them into `list`, on both surfaces)
//     because the React UI agent receives the full doc state via system-prompt
//     injection (see agent/context-builder.ts). Adding them to the agent would
//     duplicate context and bloat the prompt.
//
// All other tools live on both surfaces. Cut tools (per doc-14) live on
// neither surface: the MCP request handler dispatches each to its replacement
// as an alias (spec-511 t-9), or answers a tombstone — see migration-map.ts.
// This test asserts every cut name is absent on both surfaces.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { createMcpServer } from "../mcp/tools.js";
import { getToolDefinitions, isUiTool } from "../agent/tools.js";
import { manifestVsSpecsDiff } from "../agent/tool-specs.js";
import { REMOVED_TOOL_NAMES } from "../mcp/migration-map.js";

const SPEC_143 = "mindset-prod/memex-building-itself/specs/spec-143";

const TEST_USER_ID = "00000000-0000-0000-0000-00000000beef";

function listMcpToolNames(): Set<string> {
  const server = createMcpServer(TEST_USER_ID);
  const tools = (server as unknown as { _registeredTools: Record<string, unknown> })
    ._registeredTools;
  return new Set(Object.keys(tools));
}

function listAgentToolNames(): { all: Set<string>; nonUi: Set<string> } {
  const all = new Set<string>();
  const nonUi = new Set<string>();
  for (const t of getToolDefinitions()) {
    all.add(t.name);
    if (!isUiTool(t.name)) nonUi.add(t.name);
  }
  return { all, nonUi };
}

// Tools that legitimately live on only one surface — keep this list short
// and explicit so additions are intentional.
const MCP_ONLY = new Set<string>([
  // Memex enumeration: the React UI agent is already memex-scoped via session.
  "list_memexes",
  // Read-only doc/task/comment introspection: the React UI agent has the full
  // document state injected via the system prompt (see agent/context-builder.ts),
  // so adding these would duplicate context and bloat the prompt.
  "list_docs",
  "get_doc",
  // spec-590 dec-7 / ac-20: no in-app agent surface for milestones. spec-603 t-1
  // keeps `milestone` off every in-app definition (agent/tools.ts IN_APP_EXCLUDED_TOOLS).
  "milestone",
]);

const AGENT_ONLY_NON_UI = new Set<string>([
  // spec-360: the scaffold assistant's propose-then-confirm authoring tool. It
  // only makes sense inside the in-app `scaffold` agent mode (it needs the
  // composed scaffold grounding context), so it is never registered on MCP —
  // the same one-surface justification as list_memexes being MCP-only.
  "propose_scaffold_change",
  // spec-416: the standards agent's dedicated standard-creation verb. Agent-only
  // by design (the in-app `standards` mode) — never on MCP, where coding agents
  // already mint standards via create_doc({docType:'standard'}). Its missing
  // docType param is what keeps the spec-389 scope wall structural. Same
  // one-surface justification as propose_scaffold_change above.
  "create_standard",
]); // every other non-UI agent tool is also on MCP

describe("regression: agent ↔ MCP tool coverage parity (doc-14 dec-4)", () => {
  it("every non-UI agent tool is also exposed via MCP", () => {
    const mcp = listMcpToolNames();
    const { nonUi } = listAgentToolNames();

    const missingFromMcp: string[] = [];
    for (const name of nonUi) {
      if (AGENT_ONLY_NON_UI.has(name)) continue;
      if (!mcp.has(name)) missingFromMcp.push(name);
    }

    expect(missingFromMcp, missingFromMcp.length === 0
      ? ""
      : `These tools are wired into the agent but not exposed via /mcp. ` +
        `Either add the matching server.tool(...) registration in packages/server/src/mcp/tools.ts, ` +
        `or add the name to AGENT_ONLY_NON_UI here with a justification.\n  - ${missingFromMcp.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("every MCP tool (except MCP_ONLY) is also wired into the agent", () => {
    const mcp = listMcpToolNames();
    const { nonUi } = listAgentToolNames();

    const missingFromAgent: string[] = [];
    for (const name of mcp) {
      if (MCP_ONLY.has(name)) continue;
      if (!nonUi.has(name)) missingFromAgent.push(name);
    }

    expect(missingFromAgent, missingFromAgent.length === 0
      ? ""
      : `These tools are exposed via /mcp but not wired into the agent server-tool registry. ` +
        `Either add the matching definition in packages/server/src/agent/tools.ts, ` +
        `or add the name to MCP_ONLY here with a justification.\n  - ${missingFromAgent.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("list_memexes is MCP-only (the in-app agent doesn't need to enumerate memexes)", () => {
    const mcp = listMcpToolNames();
    const { all: agentAll } = listAgentToolNames();
    expect(mcp.has("list_memexes")).toBe(true);
    expect(agentAll.has("list_memexes")).toBe(false);
  });

  it("UI tools are agent-only (they pause the loop and require user input)", () => {
    const mcp = listMcpToolNames();
    const { all: agentAll } = listAgentToolNames();
    const uiNames = [
      "render_action_buttons",
      "render_choices",
      "render_confirmation",
      "render_progress",
      "render_callout",
      "render_steps",
      // spec-360: the scaffold assistant's display-only UI tools.
      "render_navigate",
      "render_quote",
    ];
    for (const name of uiNames) {
      expect(agentAll.has(name), `agent should expose ${name}`).toBe(true);
      expect(mcp.has(name), `MCP must NOT expose ${name}`).toBe(false);
    }
  });

  it("doc-14 cuts: every removed tool name is absent from both surfaces", () => {
    // spec-511 ac-11: retired names are absent from both registries (MCP + agent).
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-11");
    const mcp = listMcpToolNames();
    const { all: agentAll } = listAgentToolNames();

    // spec-416: `create_standard` was a removed MCP tool name (folded into
    // create_doc({docType:'standard'}) by doc-14) — and it STAYS removed on the
    // MCP surface, so a stale MCP caller still gets the migration note. spec-416
    // reintroduces the SAME name as a NEW, AGENT-ONLY tool for the in-app
    // standards mode (no docType param → scope wall by construction). The
    // migration entry remains for the MCP boundary; the name is deliberately
    // live again on the agent surface, so it is exempt from the agent-side
    // absence assertion below.
    const REINTRODUCED_AGENT_ONLY = new Set<string>(["create_standard"]);

    const stillOnMcp: string[] = [];
    const stillOnAgent: string[] = [];
    for (const oldName of REMOVED_TOOL_NAMES) {
      if (mcp.has(oldName)) stillOnMcp.push(oldName);
      if (agentAll.has(oldName) && !REINTRODUCED_AGENT_ONLY.has(oldName)) {
        stillOnAgent.push(oldName);
      }
    }

    expect(stillOnMcp, stillOnMcp.length === 0
      ? ""
      : `Removed tools still in the MCP registry — they should be cut and surface a migration error via migration-map.ts:\n  - ${stillOnMcp.join("\n  - ")}`,
    ).toEqual([]);
    expect(stillOnAgent, stillOnAgent.length === 0
      ? ""
      : `Removed tools still in the agent registry:\n  - ${stillOnAgent.join("\n  - ")}`,
    ).toEqual([]);
  });

  // spec-511 dec-5: the doc-14 two-sided count range (28-32) that lived here was
  // it.skip-ed after a REDUCTION tripped its floor, and the surface grew 21 → 75
  // under it. Replaced by the one-sided ceiling in
  // packages/shared/src/tool-ceiling.spec-511.test.ts — no floor, offline.
});

// ──────────────────────────────────────────────────────────────────────────
// Per-field description parity (doc-2 t-2)
//
// The canonical spec lives in `agent/tool-specs.ts`. Each zod field carries a
// `.describe(...)` so the Anthropic tool definition produced by `getToolDefinitions()`
// surfaces the same per-field text the MCP `server.tool(...)` registration does
// (the MCP SDK converts the same zod shape internally — both paths read from
// one source). The assertion below pins this: if a future spec edit drops a
// `.describe()` from a field, the test fails.
//
// We assert on the agent's converted JSON Schema (the surface most likely to
// drift, since the converter sits between zod and Anthropic). Because both
// surfaces walk the same zod shape, this implicitly proves parity — a missing
// description on the agent side means the MCP side lacks it too.
// ──────────────────────────────────────────────────────────────────────────

describe("regression: per-field description coverage (doc-2 t-2)", () => {
  it("every server-tool input_schema property carries a non-empty description", () => {
    // UI tools (render_*) define their own JSON Schema by hand and aren't part
    // of the spec catalogue — exclude them from the parity guarantee. The
    // server-side spec tools are the catalogue dec-4 mandates.
    const missing: string[] = [];
    for (const tool of getToolDefinitions()) {
      if (isUiTool(tool.name)) continue;
      const props = tool.input_schema.properties as Record<string, { description?: string }>;
      for (const [fieldName, schema] of Object.entries(props)) {
        const desc = schema?.description;
        if (!desc || desc.trim().length === 0) {
          missing.push(`${tool.name}.${fieldName}`);
        }
      }
    }
    expect(missing, missing.length === 0
      ? ""
      : `These spec fields lack a .describe() — Anthropic and MCP both lose context. ` +
        `Add .describe('…') to each in packages/server/src/agent/tool-specs.ts:\n  - ${missing.join("\n  - ")}`,
    ).toEqual([]);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Manifest ↔ MCP catalogue parity (b-67 t-4)
//
// The single-source tool manifest in `@memex/shared/tool-manifest.ts` is the
// canonical, plain-data description of the coding-agent MCP tool surface. It
// feeds the React UI Init Prompt's MEMEX_MCP_TOOLS_REFERENCE block. The live
// MCP catalogue is the set of tools the server actually registers
// (`toolSpecs` + the inline `list_memexes`). These two MUST stay in lockstep:
// the agent-only `render_*` UI tools are not on MCP so they never appear in
// the manifest, and `list_memexes` appears in both.
//
// If a tool is added / removed / renamed in tool-specs.ts (or mcp/tools.ts),
// this test fails until `packages/shared/src/tool-manifest.ts` is updated to
// match — that's the whole point of the manifest being single-source.
// ──────────────────────────────────────────────────────────────────────────

describe("regression: tool manifest ↔ MCP catalogue parity (b-67 t-4)", () => {
  it("the manifest tool-set exactly equals the registered MCP surface", () => {
    const manifestNames = new Set(toolManifest.map((e) => e.name));
    const mcpNames = listMcpToolNames();

    const inManifestNotMcp = [...manifestNames].filter((n) => !mcpNames.has(n)).sort();
    const inMcpNotManifest = [...mcpNames].filter((n) => !manifestNames.has(n)).sort();

    const drifted = inManifestNotMcp.length > 0 || inMcpNotManifest.length > 0;
    expect(drifted, drifted
      ? `The single-source tool manifest has drifted from the live MCP catalogue. ` +
        `Update packages/shared/src/tool-manifest.ts so its entries match the registered MCP tools ` +
        `(every toolSpecs entry + the inline list_memexes; render_* UI tools are agent-only and must NOT appear).` +
        (inManifestNotMcp.length > 0
          ? `\n  In the manifest but NOT registered on MCP (remove or fix name):\n    - ${inManifestNotMcp.join("\n    - ")}`
          : "") +
        (inMcpNotManifest.length > 0
          ? `\n  Registered on MCP but MISSING from the manifest (add an entry):\n    - ${inMcpNotManifest.join("\n    - ")}`
          : "")
      : "",
    ).toBe(false);

    // Equivalent assertion phrased as set equality — pins the exact name set.
    expect(manifestNames).toEqual(mcpNames);
  });

  // spec-143 dec-1 (ac-6 / ac-1): the two standards-drift verbs are restored —
  // uncommented in tool-specs.ts so they register on the MCP surface AND added
  // to the @memex/shared manifest (std-16 single source). They reach both the
  // in-UI drift agent and MCP coding agents.
  it("flag_drift and propose_standard_change are restored on both the manifest and the MCP surface (spec-143 dec-1)", () => {
    tagAc(`${SPEC_143}/acs/ac-6`);
    tagAc(`${SPEC_143}/acs/ac-1`);
    const manifestNames = new Set(toolManifest.map((e) => e.name));
    const mcpNames = listMcpToolNames();
    const { all: agentAll } = listAgentToolNames();

    // spec-511 t-11: both verbs now live on `standard` (flag-drift / propose-change).
    for (const name of ["standard"]) {
      expect(manifestNames.has(name), `${name} missing from @memex/shared manifest`).toBe(true);
      expect(mcpNames.has(name), `${name} not registered on the MCP surface`).toBe(true);
      // Reaches the in-UI agent surface too (the drift agent's allow-list source).
      expect(agentAll.has(name), `${name} not wired into the agent tool registry`).toBe(true);
    }
  });

  it("the manifest matches toolSpecs (minus the inline list_memexes)", () => {
    // Secondary guard: the manifest's non-list_memexes names should equal the
    // toolSpecs names exactly. manifestVsSpecsDiff() lives next to the spec
    // array so the failure points at the canonical source.
    const { inSpecsNotManifest, inManifestNotSpecs } = manifestVsSpecsDiff();
    expect({ inSpecsNotManifest, inManifestNotSpecs }).toEqual({
      inSpecsNotManifest: [],
      inManifestNotSpecs: [],
    });
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Traffic-class classification (spec-189 dec-4 / ac-9)
//
// Every manifest entry carries `trafficClass` (required — omitting it on a
// new tool is a type error). The transition + auto-assignment services derive
// their behaviour EXCLUSIVELY from this classification; there is no standalone
// tool-name map anywhere else. The exact class membership is pinned below so
// reclassifying a tool is a deliberate, reviewed edit — not drift.
// ──────────────────────────────────────────────────────────────────────────

describe("regression: manifest homePhase classification (spec-464 dec-24 / Table 2)", () => {
  const SPEC_464 = "mindset-prod/memex-building-itself/specs/spec-464";
  // Auto-assignment (spec-189 dec-6) is a separate, still-live behaviour that
  // spec-464 did not touch — its exemption test below still emits to spec-189.
  const SPEC_189 = "mindset-prod/memex-building-itself/specs/spec-189";

  it("every entry carries a valid homePhase and read-only tools are never gated", () => {
    tagAc(`${SPEC_464}/acs/ac-9`);
    const valid = new Set(["specify", "build", "verify", null]);
    // spec-511 t-12: the home phase lives on each verb (a tool may mix them).
    for (const e of toolManifest) {
      for (const [verb, v] of Object.entries(e.verbs)) {
        expect(valid.has(v.homePhase), `${e.name}:${verb} has invalid homePhase ${String(v.homePhase)}`).toBe(true);
        if (v.readOnly) {
          // A read-only verb is never phase-gated — a non-null home would put it
          // in the ahead-refuse path, which contradicts "reads run in any phase".
          expect(v.homePhase, `${e.name}:${verb} is read-only but has homePhase '${String(v.homePhase)}'`).toBeNull();
        }
      }
      if (e.readOnlyHint) {
        expect(e.autoAssignExempt, `${e.name} is read-only — autoAssignExempt is meaningless on it`).toBeUndefined();
      }
    }
  });

  it("the specify-home and build-home memberships match Table 2 exactly", () => {
    // Tasks/impl-AC/qa home to build (ac-9, ac-16); issue lifecycle is
    // gate-neutral (ac-19); decisions + scope ACs home to specify.
    tagAc(`${SPEC_464}/acs/ac-9`);
    tagAc(`${SPEC_464}/acs/ac-16`);
    tagAc(`${SPEC_464}/acs/ac-19`);
    // Per operation (`tool:verb`): spec-511 t-12's `issue` mixes homes, so the
    // classification is pinned at the grain the phase gate reads.
    const byHome = (phase: string) =>
      toolManifest
        .flatMap((e) => Object.entries(e.verbs).map(([verb, v]) => ({ key: `${e.name}:${verb}`, home: v.homePhase })))
        .filter((op) => op.home === phase)
        .map((op) => op.key)
        .sort();

    // dec-4/dec-6: decision authoring/resolution + scope-AC authoring = specify.
    // (ac:create is 'specify' here — the gate elevates it to build only for
    // kind:'implementation'; the manifest value is the scope-AC home.)
    expect(byHome("specify")).toEqual([
      "ac:create",
      "ac:link",
      "ac:update",
      "ac_delete:delete",
      "decision:approve",
      "decision:create",
      "decision:delete",
      "decision:reject",
      "decision:resolve",
      "decision:update",
    ]);

    // dec-7/8/9 + dec-14..17: the task/bridge operations, task create, and
    // write_qa_report home to build. spec-464 dec-19 moved the issue update /
    // resolve OUT (gate-neutral, null) — an Issue's whole lifecycle is the
    // parking lot; only the TASK-minting bridges (convert/kick) stay build-home.
    expect(byHome("build")).toEqual([
      "issue:convert-to-task",
      "kick_task_to_issue:kick-from-task",
      "task:create",
      "task:update",
      "task_delete:delete",
      "write_qa_report:write-qa-report",
    ]);

    // dec-19: the issue register / update / resolve verbs are gate-neutral (null home).
    const issue = toolManifest.find((e) => e.name === "issue")!;
    for (const verb of ["register", "update", "resolve"] as const) {
      expect(issue.verbs[verb].homePhase, `issue:${verb} must be gate-neutral (null home) per spec-464 dec-19`).toBeNull();
    }

    // No MCP tool homes to verify today: AC verification arrives via
    // POST /api/test-events, which the server wires server-side.
    expect(byHome("verify")).toEqual([]);
  });

  it("auto-assignment exemptions are exactly the assignment/role managers + notify-only tools", () => {
    tagAc(`${SPEC_189}/acs/ac-9`);
    const exempt = toolManifest
      .filter((e) => e.autoAssignExempt === true)
      .map((e) => e.name)
      .sort();
    // Tools whose JOB is managing the assignment/role axis must not be fought
    // by auto-assignment (unassigning yourself would instantly undo itself);
    // the messaging tools mutate nothing on the Spec. The checkout verbs
    // (claim / unclaim) manage transient PRESENCE — a distinct axis from
    // assignment — so auto-assigning their caller would conflate the two (a
    // claim is not "take ownership"). spec-511 t-11 folded all five into `role`;
    // spec-651 removed `role` and moved assign / unassign / claim / unclaim onto
    // `spec`, exempt per verb.
    expect(exempt).toEqual([
      "notify",
    ]);
    const perVerb = toolManifest
      .filter((e) => (e.autoAssignExemptVerbs ?? []).length > 0)
      .map((e) => [e.name, [...(e.autoAssignExemptVerbs ?? [])].sort()]);
    expect(perVerb).toEqual([["spec", ["assign", "claim", "unassign", "unclaim"]]]);
    for (const e of toolManifest) {
      if (e.autoAssignExempt) {
        expect(e.readOnlyHint, `${e.name}: exemption only applies to mutating tools`).toBe(false);
      }
    }
  });
});
