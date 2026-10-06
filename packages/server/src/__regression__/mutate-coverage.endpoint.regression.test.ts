// Endpoint coverage regression test (doc-16 t-11; bidirectional by spec-156 ac-25).
//
// Enumerates every mutation entry point the platform exposes and asserts each
// has a registered handler. Pairs with `mutate-coverage.service.regression.test.ts` (t-12)
// which proves runtime emission at the service layer — together they catch
// both shapes of failure:
//   - A new mutation entry point that bypasses `mutate()` would be visible here
//     (the catalogue lists the expected tool/route) and would also fail t-12's
//     emission assertion against the underlying service.
//   - A new mutating service that forgets the Mutated<T> brand fails t-12.
//
// spec-156 ac-25 — the catalogue is no longer a hand-maintained, one-directional
// list. The set of MUTATING tools is DERIVED from the @memex/shared tool manifest
// via its `readOnlyHint` annotation (std-16: the manifest is the single source of
// the tool contract), and asserted BIDIRECTIONALLY:
//   (forward) every manifest tool with readOnlyHint=false appears in the coverage
//             catalogue — so adding a mutating tool without a coverage entry fails CI;
//   (reverse) every catalogued tool exists in the manifest AND is non-read-only
//             there — so a stale or mis-classified catalogue entry fails CI.
// The catalogue's (entity, action) pairs remain hand-authored documentation of
// what each tool emits; the NAME SET is what the manifest governs.
//
// Why structural (catalogue-based) rather than full JSON-RPC invocation:
// the MCP SDK transport requires real session/transport setup, and invoking
// every tool through the wire for a coverage gate adds startup cost without
// catching anything t-12 doesn't already catch — every MCP mutation tool
// ultimately calls one of the registered service functions, and t-12 exercises
// the entire mutating service surface.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { createMcpServer } from "../mcp/tools.js";
import { getToolDefinitions, isUiTool } from "../agent/tools.js";
import { toolSpecs } from "../agent/tool-specs.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-156/acs";

const TEST_USER_ID = "00000000-0000-0000-0000-00000000beef";

function listMcpToolNames(): Set<string> {
  const server = createMcpServer(TEST_USER_ID);
  const tools = (server as unknown as { _registeredTools: Record<string, unknown> })
    ._registeredTools;
  return new Set(Object.keys(tools));
}

// ── The manifest-derived mutating set (spec-156 ac-25) ──────────────────────
// readOnlyHint=false in the @memex/shared manifest ⇒ the tool mutates state.
const manifestMutating = new Set(
  toolManifest.filter((e) => !e.readOnlyHint).map((e) => e.name),
);

// A tool whose readOnlyHint is false but which performs NO `mutate()`-wrapped DB
// write — it side-effects OUTSIDE the unified bus and so has no (entity, action)
// to catalogue. Each entry needs a one-line reason. (std-8's bus is for DB-row
// fan-out; external side-effects don't emit ChangeEvents.)
const NON_DB_MUTATORS: Record<string, string> = {
  notify:
    "spec-511 t-11 folded memex__send_slack_message + memex__send_discord_message. Sends a Slack message via the user's connected account, or a Discord message via the org's configured webhook (spec-138) — an external side-effect, not a Memex DB row. No mutate() write, so nothing to fan out on the bus.",
  claim_spec:
    "spec-371 checkout. Its only write is a silent/out-of-band PRESENCE heartbeat (markPresent, spec-122 / std-8 §presence) — deliberately NOT routed through mutate(), so there is no bus ChangeEvent to catalogue. The durable edit ledger is written by the phone-home ENDPOINT, not this tool.",
  unclaim_spec:
    "spec-371 check-in. Its only write is a silent/out-of-band PRESENCE delete (clearPresent, spec-122 / std-8 §presence) — deliberately NOT routed through mutate(), so there is no bus ChangeEvent to catalogue.",
};

// Catalogue of mutation entry points by MCP tool name → the change-event shape its
// underlying service emits. The NAME SET here is governed by the manifest (the two
// assertions below pin it bidirectionally); the (entity, action) pairs document
// what each tool fires. Composite tools fire multiple events.
interface ToolMutation {
  entity: string;
  action: string;
}

const MUTATING_MCP_TOOLS: Record<string, ToolMutation[]> = {
  // documents.ts
  create_doc: [{ entity: "document", action: "created" }],
  update_doc: [{ entity: "document", action: "updated" }],
  // narrative + spec lifecycle (b-105: publish_brief → publish_spec)
  publish_spec: [{ entity: "document", action: "updated" }],
  // assess_spec: mode='consolidate' stamps narrativeLastConsolidatedAt via
  // markNarrativeConsolidated → document/updated (the other modes are read-only).
  assess_spec: [{ entity: "document", action: "updated" }],
  // spec-409: ground_spec sets grounded_in_code + provenance → document/updated.
  ground_spec: [{ entity: "document", action: "updated" }],
  // spec-535 dec-1/dec-2: set_sensitive writes `sensitive` + the provenance pair
  // on `documents` (or nulls all three when clearing) → document/updated. Through
  // mutate() per std-8, so the byline control and the title banner both pick the
  // change up live off the bus rather than on a refresh.
  set_sensitive: [{ entity: "document", action: "updated" }],
  // spec-521 dec-5: supersede_spec writes the three supersession columns on
  // `documents` (or nulls them when clearing) → document/updated. std-8: it goes
  // through mutate() so the Spec page picks the banner up live off the bus.
  supersede_spec: [{ entity: "document", action: "updated" }],
  // tags (spec-418) — agent/handlers/tags.ts curation tools call the tags service.
  // createTag emits one tag event; rename/delete additionally fan out one
  // document.updated per carrying Spec (dec-4), all inside a single mutate().
  // spec-511 t-11: `tag` carries create + rename, `tag_delete` the hard delete.
  tag: [
    { entity: "tag", action: "created" },
    { entity: "tag", action: "updated" },
    { entity: "document", action: "updated" },
  ],
  tag_delete: [
    { entity: "tag", action: "deleted" },
    { entity: "document", action: "updated" },
  ],
  // sections.ts
  add_section: [{ entity: "section", action: "created" }],
  update_section: [{ entity: "section", action: "updated" }],
  // spec-503 — edit_section applies a literal find/replace then writes through
  // the same updateSection service path, so it emits the same key.
  edit_section: [{ entity: "section", action: "updated" }],
  retitle_section: [{ entity: "section", action: "updated" }],
  delete_section: [{ entity: "section", action: "deleted" }],
  // qa-reports.ts (spec-260) — appendQaReport rides addSection's mutate() path,
  // so each versioned QA report lands as a section.created on the bus.
  write_qa_report: [{ entity: "section", action: "created" }],
  // clauses.ts (spec-161) — every clause write dual-emits the clause key and the
  // owning section's `section.updated` (the section's derived content regenerates).
  add_clause: [
    { entity: "clause", action: "created" },
    { entity: "section", action: "updated" },
  ],
  edit_clause: [
    { entity: "clause", action: "updated" },
    { entity: "section", action: "updated" },
  ],
  delete_clause: [
    { entity: "clause", action: "deleted" },
    { entity: "section", action: "updated" },
  ],
  // decisions.ts
  create_decision: [{ entity: "decision", action: "created" }],
  update_decision: [{ entity: "decision", action: "updated" }],
  delete_decision: [{ entity: "decision", action: "updated" }], // soft-delete → status update
  // spec-297 dec-2: resolve also emits a DISTINCT 'resolved' funnel event.
  resolve_decision: [
    { entity: "decision", action: "updated" },
    { entity: "decision", action: "resolved" },
  ],
  approve_candidate: [{ entity: "decision", action: "updated" }],
  reject_candidate: [{ entity: "decision", action: "updated" }],
  // tasks.ts
  create_task: [{ entity: "task", action: "created" }],
  update_task: [{ entity: "task", action: "updated" }],
  delete_task: [{ entity: "task", action: "deleted" }],
  // acs.ts
  create_ac: [{ entity: "ac", action: "created" }],
  // spec-234: provision_ac_emission mints an emission key → memex_emission_key.created
  // on the bus (the same mutate() path mintEmissionKey uses for the Settings-UI mint).
  provision_ac_emission: [{ entity: "memex_emission_key", action: "created" }],
  update_ac: [{ entity: "ac", action: "updated" }],
  delete_ac: [{ entity: "ac", action: "deleted" }],
  link_ac_to_decision: [{ entity: "ac", action: "updated" }],
  // spec-127 / spec-358: hard-delete retirement of orphaned test-events emits ac:updated.
  discontinue_test_events: [{ entity: "ac", action: "updated" }],
  // spec-566 t-2 — AC supersession. Propose touches nothing about the criterion
  // (ac-7), but the coverage surfaces must still re-read to show the pending
  // proposal, hence `ac updated` and not silence. Accept emits `ac updated` for the
  // retirement, `ac created` for the successor the proposal carried, and `comment
  // updated` so the open Drift Inbox row clears — all from ONE mutate() around one
  // transaction, mirroring standard(verb: "accept-change") below.
  propose_ac_supersession: [
    { entity: "ac", action: "updated" },
    { entity: "comment", action: "created" },
  ],
  accept_ac_supersession: [
    { entity: "ac", action: "updated" },
    { entity: "ac", action: "created" },
    { entity: "comment", action: "updated" },
  ],
  reject_ac_supersession: [{ entity: "comment", action: "updated" }],
  // spec-566 t-7 (dec-7 / dec-10): the override writes the journal row inside
  // the mutate() callback and emits on the owning Spec, so the board and any
  // open Spec page see the override count move in real time [std-8].
  override_done_gate: [{ entity: "document", action: "updated" }],
  // issues.ts
  register_issue: [{ entity: "issue", action: "created" }],
  update_issue: [{ entity: "issue", action: "updated" }],
  resolve_issue: [{ entity: "issue", action: "updated" }],
  convert_issue_to_task: [
    { entity: "task", action: "created" },
    { entity: "ac", action: "created" },
    { entity: "issue", action: "updated" },
  ],
  kick_task_to_issue: [
    { entity: "task", action: "deleted" },
    { entity: "issue", action: "updated" },
  ],
  // roles + assignment (doc-members.ts / doc-assignees.ts)
  set_spec_role: [
    { entity: "doc_member", action: "created" }, // promote
    { entity: "doc_member", action: "deleted" }, // demote
  ],
  assign_spec: [{ entity: "doc_assignee", action: "created" }],
  unassign_spec: [{ entity: "doc_assignee", action: "deleted" }],
  // skills-service.ts (spec-300) — the verb-dispatched skill (update_skill until
  // spec-511 t-11) fans out per verb: create mints a docType='skill' document (+
  // stamps its columns, + a skill_file row per auxiliary file); edit updates the doc
  // (+ its body section when the SKILL.md changed) and adds files at new paths only;
  // delete soft-archives the doc (document/updated).
  skill: [
    { entity: "document", action: "created" },
    { entity: "document", action: "updated" },
    { entity: "section", action: "updated" },
    { entity: "skill_file", action: "created" },
  ],
  // skill_file (spec-511 dec-3): delete drops manifest rows; replace overwrites a
  // file at an existing path (skill_file/updated).
  skill_file: [
    { entity: "skill_file", action: "deleted" },
    { entity: "skill_file", action: "updated" },
  ],
  // comments.ts
  add_comment: [{ entity: "comment", action: "created" }],
  update_comment: [{ entity: "comment", action: "updated" }],
  // standards.ts — spec-511 t-11: `standard` carries the three verbs below, so its
  // list is their union. flag-drift / propose-change dual-emit: an inner
  // comment.created (from addComment) plus the standard_drift aggregate event for the
  // StandardList drift-count subscriber (spec-143 dec-2; spec-156 FINDING 3 threads
  // channel attribution into the latter).
  // accept-change (spec-530 t-4, dec-4) applies a SET of clause operations and resolves
  // the proposal in ONE transaction, so it emits a composite — one event per clause
  // touched (the action depends on the operation kind, so all three appear here), the
  // `section` updated for the regenerated rule text, and the `comment` +
  // `standard_drift` pair that clears the Inbox row and the drift-count chip. A silent
  // accept is the same defect as the one this Spec fixes: the work happened and the
  // surface still says it did not (ac-12).
  standard: [
    { entity: "comment", action: "created" },
    { entity: "standard_drift", action: "created" },
    { entity: "clause", action: "created" },
    { entity: "clause", action: "updated" },
    { entity: "clause", action: "deleted" },
    { entity: "section", action: "updated" },
    { entity: "comment", action: "updated" },
    { entity: "standard_drift", action: "updated" },
  ],
};

describe("doc-16 t-11 / spec-156 ac-25: endpoint coverage — every mutation entry point is registered", () => {
  it("every catalogued mutating MCP tool is registered with the server", () => {
    const registered = listMcpToolNames();
    const missing: string[] = [];
    for (const name of Object.keys(MUTATING_MCP_TOOLS)) {
      if (!registered.has(name)) missing.push(name);
    }
    expect(
      missing,
      missing.length === 0
        ? ""
        : `Catalogued mutating MCP tools are not registered. Add the server.tool() ` +
          `registration in packages/server/src/mcp/tools.ts or remove the entry from ` +
          `the catalogue in this file.\n  - ${missing.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("every catalogued tool has at least one expected (entity, action) declaration", () => {
    const empty: string[] = [];
    for (const [name, expected] of Object.entries(MUTATING_MCP_TOOLS)) {
      if (expected.length === 0) empty.push(name);
    }
    expect(
      empty,
      empty.length === 0
        ? ""
        : `These catalogued tools have no expected (entity, action) pairs. Either ` +
          `declare what they emit or remove them from the catalogue:\n  - ${empty.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("UI tools (render_*) are NOT in the mutation catalogue (they pause the agent loop, not mutate state)", () => {
    const uiCatalogued: string[] = [];
    for (const name of Object.keys(MUTATING_MCP_TOOLS)) {
      if (isUiTool(name)) uiCatalogued.push(name);
    }
    expect(uiCatalogued).toEqual([]);
  });

  it("every catalogued mutating tool is also wired into the agent (or explicitly MCP-only)", () => {
    const agentNames = new Set(getToolDefinitions().map((t) => t.name));
    const missingFromAgent: string[] = [];
    for (const name of Object.keys(MUTATING_MCP_TOOLS)) {
      if (!agentNames.has(name)) missingFromAgent.push(name);
    }
    expect(
      missingFromAgent,
      missingFromAgent.length === 0
        ? ""
        : `These mutation tools exist on MCP but not in the agent registry — every ` +
          `mutating tool should be reachable from both surfaces per doc-14 dec-4:\n  - ${missingFromAgent.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("the mutation catalogue is non-empty (sanity)", () => {
    expect(Object.keys(MUTATING_MCP_TOOLS).length).toBeGreaterThan(10);
  });

  // ── spec-156 ac-25: bidirectional derivation from the @memex/shared manifest ──

  it("ac-25: FORWARD — every mutating manifest tool (readOnlyHint=false) is covered", () => {
    tagAc(`${AC}/ac-25`);
    tagAc(`${AC}/ac-3`); // scope ac-3: enforcement-suite-fails-on-bypass guarantee
    const catalogued = new Set(Object.keys(MUTATING_MCP_TOOLS));
    const uncovered: string[] = [];
    for (const name of manifestMutating) {
      if (NON_DB_MUTATORS[name]) continue; // external side-effect, no bus event
      if (!catalogued.has(name)) uncovered.push(name);
    }
    expect(
      uncovered.sort(),
      uncovered.length === 0
        ? ""
        : `These tools are marked readOnlyHint=false in the @memex/shared manifest but ` +
          `are MISSING from the mutate-coverage catalogue. Adding a mutating tool without ` +
          `coverage fails CI (spec-156 ac-25). Add an (entity, action) entry to ` +
          `MUTATING_MCP_TOOLS in this file (or, if it has no DB write, to NON_DB_MUTATORS ` +
          `with a one-line reason):\n  - ${uncovered.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("ac-25: REVERSE — every catalogued tool exists in the manifest and is non-read-only there", () => {
    tagAc(`${AC}/ac-25`);
    tagAc(`${AC}/ac-3`); // scope ac-3: enforcement-suite-fails-on-bypass guarantee
    const manifestByName = new Map(toolManifest.map((e) => [e.name, e]));
    const problems: string[] = [];
    for (const name of Object.keys(MUTATING_MCP_TOOLS)) {
      const entry = manifestByName.get(name);
      if (!entry) {
        problems.push(`${name}: catalogued but ABSENT from the @memex/shared manifest`);
      } else if (entry.readOnlyHint) {
        problems.push(
          `${name}: catalogued as mutating but the manifest marks it readOnlyHint=true`,
        );
      }
    }
    expect(
      problems,
      problems.length === 0
        ? ""
        : `Catalogue ↔ manifest mismatch (spec-156 ac-25):\n  - ${problems.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("ac-25: the manifest readOnlyHint matches the live server tool-spec annotations (no drift)", () => {
    tagAc(`${AC}/ac-25`);
    // The manifest is the single source, but the server catalogue (tool-specs.ts)
    // also carries annotations.readOnlyHint for the MCP wire. They must agree, or
    // the manifest-derived mutating set would diverge from what the server exposes.
    const specByName = new Map<string, (typeof toolSpecs)[number]>(toolSpecs.map((s) => [s.name, s]));
    const mismatches: string[] = [];
    for (const entry of toolManifest) {
      const spec = specByName.get(entry.name);
      if (!spec) continue; // list_memexes is inline-only (not in toolSpecs) — name parity is the b-67 test's job.
      if (spec.annotations.readOnlyHint !== entry.readOnlyHint) {
        mismatches.push(
          `${entry.name}: manifest=${entry.readOnlyHint} vs tool-specs annotation=${spec.annotations.readOnlyHint}`,
        );
      }
    }
    expect(
      mismatches,
      mismatches.length === 0
        ? ""
        : `readOnlyHint drift between @memex/shared manifest and tool-specs.ts annotations ` +
          `(update one to match the other; the manifest is canonical):\n  - ${mismatches.join("\n  - ")}`,
    ).toEqual([]);
  });

  it("ac-25: NON_DB_MUTATORS only excuses genuinely non-read-only manifest tools", () => {
    tagAc(`${AC}/ac-25`);
    // Guard the escape hatch: every NON_DB_MUTATORS key must be a real manifest
    // tool that is readOnlyHint=false (otherwise it's exempting nothing, or
    // hiding a read tool's misclassification).
    const bad: string[] = [];
    for (const name of Object.keys(NON_DB_MUTATORS)) {
      if (!manifestMutating.has(name)) {
        bad.push(`${name}: not a readOnlyHint=false manifest tool — drop it from NON_DB_MUTATORS`);
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });
});

// Export so the service coverage test can cross-reference the catalogue.
export { MUTATING_MCP_TOOLS };
