// spec-511 t-9 (dec-4): a retired MCP tool name is rewritten to its replacement
// (tool, verb) and DISPATCHED, with a one-line deprecation notice. Supersedes the
// doc-14 t-9 suite, which asserted the old hard-cut error for every name.
//
// Three layers:
//
//   1. Per alias, generated from `retiredToolNames`: an old call shape translates to
//      arguments the replacement's own schema accepts, resolving to the alias's verb.
//   2. End to end through `app.ts`, one test per translation shape: the alias returns
//      exactly what the replacement returns for the translated call, led by the notice.
//   3. The argument-name (b-42) and tombstone answers that still refuse.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { z } from "zod";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { users, mcpTokens, mcpToolCalls, namespaces, memexes } from "../db/schema.js";
import { and, eq, inArray } from "drizzle-orm";
import { randomBytes, createHash } from "node:crypto";
import { resolveOperation, resolveRetiredCall, retiredToolNames } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolSpecs } from "../agent/tool-specs.js";
import { ARG_MIGRATIONS, REMOVED_TOOL_NAMES, argMigrationErrorMessage } from "./migration-map.js";

const AC_ONE_HOP = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-12";
const AC_TELEMETRY = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-13";
// ac-11: a retired name is rewritten before transport and dispatched, with the notice.
// Per alias entry (generated from retiredToolNames): the translation and the
// replacement-schema pass. End to end over HTTP: a sample of each alias shape.
const AC_ALIAS = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-11";

const D = "acme/main/specs/spec-4";
const DEC = `${D}/decisions/dec-3`;
const STD = "acme/main/standards/std-2";
const TASK = `${D}/tasks/t-1`;

// One representative call per alias, in the argument names its note documents —
// which are the REPLACEMENT's names (b-36 canonical refs). These names were cut
// before b-36, so their genuinely pre-b-36 shapes (`docId`, `taskId`, …) are
// refused by the arg hint, tested below; an argument name the replacement does
// not know passes the loose schema and is ignored by its handler, as on any
// direct call.
const OLD_CALLS: Record<string, Record<string, unknown>> = {
  list_standards: { memex: "acme/main" },
  get_standard: { ref: "acme/main/standards/std-5" },
  get_doc_url: { ref: D },
  create_standard: { memex: "acme/main", title: "Retries", description: "Why retries are bounded" },
  update_doc_status: { ref: D, status: "build" },
  update_doc_title: { ref: D, title: "Renamed" },
  update_standard: { ref: "acme/main/standards/std-5/sections/s-1", content: "Rule text." },
  add_draft_decision: { ref: D, title: "Which store?", context: "Two candidates." },
  propose_decision: { ref: D, title: "Which store?", context: "Two candidates." },
  reopen_decision: { ref: DEC },
  get_decision_impact: { ref: DEC },
  affected_by_decision: { ref: DEC },
  search_standards: { memex: "acme/main", query: "retries" },
  add_draft_task: { ref: D, title: "Ship it", description: "Do the work." },
  update_task_status: { ref: TASK, status: "complete" },
  add_blocker: { ref: TASK, addBlockerRef: DEC },
  remove_blocker: { ref: TASK, removeBlockerRef: DEC },
  promote_task: { ref: TASK, title: "Child spec" },
  get_ready_tasks: { ref: D },
  get_dependents: { ref: D },
  list_doc_comments: { ref: D },
  list_task_notes: { ref: TASK },
  list_open_questions: { ref: D },
  review_doc_comments: { ref: D },
  resolve_comment: { ref: `${D}/comments/c-2`, resolution: "Answered in s-3." },
  assess_phase_transition: { ref: D, target: "build" },
  assess_narrative_freshness: { ref: D },
  assess_comments_status: { ref: D },
  mark_narrative_consolidated: { ref: D },
  assess_brief: { ref: D, mode: "phase", target: "build" },
  submit_execution_plan: { memex: "acme/main", title: "Plan for t-1" },
  get_execution_plan: { ref: TASK },
  create_tag: { memex: "acme/main", tag: "priority::high" },
  rename_tag: { memex: "acme/main", tag: "bug", newTag: "kind::bug" },
  delete_tag: { memex: "acme/main", tag: "kind::bug" },
  memex__send_slack_message: { memex: "acme/main", channelOrUser: "#general", text: "Done.", specRef: D },
  memex__send_discord_message: { memex: "acme/main", text: "Done.", specRef: D },
  flag_drift: { ref: "acme/main/standards/std-5/sections/s-1", observation: "The code retries forever." },
  propose_standard_change: { operations: [{ op: "edit", ref: "acme/main/standards/std-5/clauses/cl-2", body: "New rule." }], rationale: "Bounded retries." },
  accept_standard_change: { ref: "acme/main/standards/std-5/comments/c-3" },
  update_skill: { verb: "edit", ref: "acme/main/skills/skill-2", skill_md: "---\nname: pdf\ndescription: Use when: reading PDFs.\n---\nSteps." },
  register_issue: { spec_ref: D, title: "Retries never stop", body: "Repro: kill the DB.", type: "bug" },
  update_issue: { ref: `${D}/issues/issue-1`, severity: "high" },
  resolve_issue: { ref: `${D}/issues/issue-1`, resolution: "wont_fix" },
  convert_issue_to_task: { ref: `${D}/issues/issue-1` },
  add_comment: { ref: `${D}/sections/s-1`, content: "Why retry forever?", type: "question" },
  update_comment: { ref: `${D}/comments/c-2`, status: "resolved", resolution: "Answered in s-3." },
  assign_spec: { ref: D },
  unassign_spec: { ref: D, user: "dev@acme.com" },
  claim_spec: { ref: D },
  unclaim_spec: { ref: D },
  // spec-651: the removed `role` tool renames to `spec`, carrying the caller's verb.
  role: { verb: "claim", ref: D },
  add_section: { ref: D, sectionType: "risks", content: "What can go wrong." },
  update_section: { ref: `${D}/sections/s-2`, content: "Rewritten." },
  edit_section: { ref: `${D}/sections/s-2`, oldText: "Alpha", newText: "Omega" },
  retitle_section: { ref: `${D}/sections/s-2`, title: "Risks" },
  delete_section: { ref: `${D}/sections/s-2` },
  add_clause: { ref: `${STD}/sections/s-1`, body: "Promote only once smoke is green.", facets: [] },
  edit_clause: { ref: `${STD}/clauses/cl-2`, body: "Smoke runs after every deploy." },
  delete_clause: { ref: `${STD}/clauses/cl-2` },
  supersede_spec: { ref: D, supersededBy: "acme/main/specs/spec-9", note: "Absorbed by spec-9." },
  override_done_gate: { ref: D, reason: "The rewrite was agreed out of band." },
  update_doc: { ref: D, status: "build", title: "Renamed", tags: ["bug"] },
  // No status: the old name defaulted to specify, and only ever moved a draft.
  publish_spec: { ref: D },
  create_task: { ref: D, title: "Ship it", description: "Do the work.", servesAcs: [`${D}/acs/ac-1`] },
  update_task: { ref: TASK, status: "in_progress", addBlockerRef: DEC },
  delete_task: { ref: TASK },
  create_decision: {
    ref: D,
    title: "Which store?",
    context: "Two candidates.",
    status: "candidate",
    options: [{ label: "Postgres", trade_offs: "One more table." }],
  },
  update_decision: { ref: DEC, title: "Which store, really?" },
  delete_decision: { ref: DEC },
  resolve_decision: { ref: DEC, resolution: "Postgres.", chosenOptionIndex: 0 },
  approve_candidate: { ref: DEC },
  reject_candidate: { ref: DEC, reason: "Not a real fork." },
  create_ac: { ref: D, kind: "implementation", statement: "Rows are cached.", parent_decision_ref: DEC },
  update_ac: { ref: `${D}/acs/ac-2`, statement: "Rows are cached for an hour." },
  link_ac_to_decision: { ac_ref: `${D}/acs/ac-2`, decision_ref: DEC },
  delete_ac: { ref: `${D}/acs/ac-2` },
  propose_ac_supersession: { ref: `${D}/acs/ac-2`, decision_ref: DEC, proposed_statement: "Rows are not cached." },
  accept_ac_supersession: { ref: `${D}/comments/c-4` },
  reject_ac_supersession: { ref: `${D}/comments/c-4` },
  discontinue_test_events: { ref: `${D}/acs/ac-2`, test_identifier: "cache.test.ts::hits", reason: "Renamed." },
  // spec-511 t-15: the read tail folds into get(ref, view)
  get_ac: { ref: `${D}/acs/ac-2` },
  get_issue: { ref: `${D}/issues/issue-1` },
  get_test_matrix: { ref: `${D}/acs/ac-2` },
  export_doc: { ref: D },
  get_prompt: { ref: D },
  // spec-511 t-15 (dec-12): the list family folds into list(of)
  list_tasks: { ref: D, readyOnly: true },
  list_acs: { ref: D, kind: "scope", status: "active" },
  list_issues: { ref: D, type: "bug", status: "open" },
  list_comments: { ref: TASK, mode: "task_notes" },
  list_skills: { all_memexes: true },
};

// What each OLD_CALLS entry must become, written by hand — not derived from the
// declaration, so dropping or changing a translation goes red here.
const EXPECTED: Record<string, { tool: string; arguments: Record<string, unknown> }> = {
  list_standards: { tool: "list_docs", arguments: { memex: "acme/main", docType: "standard" } },
  get_standard: { tool: "get_doc", arguments: { ref: "acme/main/standards/std-5" } },
  get_doc_url: { tool: "get_doc", arguments: { ref: D } },
  create_standard: {
    tool: "create_doc",
    arguments: { memex: "acme/main", title: "Retries", purpose: "Why retries are bounded", docType: "standard" },
  },
  update_doc_status: { tool: "spec", arguments: { ref: D, status: "build", verb: "update" } },
  update_doc_title: { tool: "spec", arguments: { ref: D, title: "Renamed", verb: "update" } },
  update_standard: { tool: "section", arguments: { ref: "acme/main/standards/std-5/sections/s-1", content: "Rule text.", verb: "update" } },
  add_draft_decision: { tool: "decision", arguments: { ref: D, title: "Which store?", context: "Two candidates.", verb: "create" } },
  propose_decision: {
    tool: "decision",
    arguments: { ref: D, title: "Which store?", context: "Two candidates.", status: "candidate", verb: "create" },
  },
  reopen_decision: { tool: "decision", arguments: { ref: DEC, status: "open", verb: "update" } },
  get_decision_impact: { tool: "get_doc", arguments: { ref: D } },
  affected_by_decision: { tool: "search_memex", arguments: { memex: "acme/main", query: "dec-3", kind: "standard" } },
  search_standards: { tool: "search_memex", arguments: { memex: "acme/main", query: "retries", kind: "standard" } },
  add_draft_task: { tool: "task", arguments: { ref: D, title: "Ship it", description: "Do the work.", verb: "create" } },
  update_task_status: { tool: "task", arguments: { ref: TASK, status: "complete", verb: "update" } },
  add_blocker: { tool: "task", arguments: { ref: TASK, addBlockerRef: DEC, verb: "update" } },
  remove_blocker: { tool: "task", arguments: { ref: TASK, removeBlockerRef: DEC, verb: "update" } },
  promote_task: { tool: "create_doc", arguments: { promoteFromTaskRef: TASK, title: "Child spec", docType: "spec" } },
  get_ready_tasks: { tool: "list", arguments: { ref: D, readyOnly: true, of: "tasks" } },
  get_dependents: { tool: "get_doc", arguments: { ref: D } },
  list_doc_comments: { tool: "list", arguments: { ref: D, of: "comments" } },
  list_task_notes: { tool: "list", arguments: { ref: TASK, mode: "task_notes", of: "comments" } },
  list_open_questions: { tool: "list", arguments: { ref: D, types: ["question"], of: "comments" } },
  review_doc_comments: { tool: "list", arguments: { ref: D, mode: "review", of: "comments" } },
  resolve_comment: {
    tool: "comment",
    arguments: { ref: `${D}/comments/c-2`, resolution: "Answered in s-3.", verb: "resolve" },
  },
  assess_phase_transition: { tool: "assess_spec", arguments: { ref: D, target: "build", mode: "phase" } },
  assess_narrative_freshness: { tool: "assess_spec", arguments: { ref: D, mode: "narrative" } },
  assess_comments_status: { tool: "assess_spec", arguments: { ref: D, mode: "comments" } },
  mark_narrative_consolidated: { tool: "assess_spec", arguments: { ref: D, mode: "consolidate" } },
  assess_brief: { tool: "assess_spec", arguments: { ref: D, mode: "phase", target: "build" } },
  submit_execution_plan: {
    tool: "create_doc",
    arguments: { memex: "acme/main", title: "Plan for t-1", docType: "execution_plan" },
  },
  get_execution_plan: { tool: "list_docs", arguments: { memex: "acme/main", docType: "execution_plan" } },
  create_tag: { tool: "tag", arguments: { memex: "acme/main", tag: "priority::high", verb: "create" } },
  rename_tag: { tool: "tag", arguments: { memex: "acme/main", tag: "bug", newTag: "kind::bug", verb: "rename" } },
  delete_tag: { tool: "tag_delete", arguments: { memex: "acme/main", tag: "kind::bug" } },
  // notify dispatches on `destination` (its manifest verbArg), not `verb`.
  memex__send_slack_message: {
    tool: "notify",
    arguments: { memex: "acme/main", channelOrUser: "#general", text: "Done.", specRef: D, destination: "slack" },
  },
  memex__send_discord_message: {
    tool: "notify",
    arguments: { memex: "acme/main", text: "Done.", specRef: D, destination: "discord" },
  },
  flag_drift: {
    tool: "standard",
    arguments: { ref: "acme/main/standards/std-5/sections/s-1", observation: "The code retries forever.", verb: "flag-drift" },
  },
  propose_standard_change: {
    tool: "standard",
    arguments: { operations: [{ op: "edit", ref: "acme/main/standards/std-5/clauses/cl-2", body: "New rule." }], rationale: "Bounded retries.", verb: "propose-change" },
  },
  accept_standard_change: { tool: "standard", arguments: { ref: "acme/main/standards/std-5/comments/c-3", verb: "accept-change" } },
  update_skill: { tool: "skill", arguments: { verb: "edit", ref: "acme/main/skills/skill-2", skill_md: "---\nname: pdf\ndescription: Use when: reading PDFs.\n---\nSteps." } },
  register_issue: { tool: "issue", arguments: { spec_ref: D, title: "Retries never stop", body: "Repro: kill the DB.", type: "bug", verb: "register" } },
  update_issue: { tool: "issue", arguments: { ref: `${D}/issues/issue-1`, severity: "high", verb: "update" } },
  resolve_issue: { tool: "issue", arguments: { ref: `${D}/issues/issue-1`, resolution: "wont_fix", verb: "resolve" } },
  convert_issue_to_task: { tool: "issue", arguments: { ref: `${D}/issues/issue-1`, verb: "convert-to-task" } },
  add_comment: { tool: "comment", arguments: { ref: `${D}/sections/s-1`, content: "Why retry forever?", type: "question", verb: "add" } },
  update_comment: { tool: "comment", arguments: { ref: `${D}/comments/c-2`, status: "resolved", resolution: "Answered in s-3.", verb: "resolve" } },
  assign_spec: { tool: "spec", arguments: { ref: D, verb: "assign" } },
  unassign_spec: { tool: "spec", arguments: { ref: D, user: "dev@acme.com", verb: "unassign" } },
  claim_spec: { tool: "spec", arguments: { ref: D, verb: "claim" } },
  unclaim_spec: { tool: "spec", arguments: { ref: D, verb: "unclaim" } },
  role: { tool: "spec", arguments: { verb: "claim", ref: D } },
  add_section: { tool: "section", arguments: { ref: D, sectionType: "risks", content: "What can go wrong.", verb: "add" } },
  update_section: { tool: "section", arguments: { ref: `${D}/sections/s-2`, content: "Rewritten.", verb: "update" } },
  edit_section: { tool: "section", arguments: { ref: `${D}/sections/s-2`, oldText: "Alpha", newText: "Omega", verb: "edit" } },
  retitle_section: { tool: "section", arguments: { ref: `${D}/sections/s-2`, title: "Risks", verb: "retitle" } },
  delete_section: { tool: "section", arguments: { ref: `${D}/sections/s-2`, verb: "delete" } },
  add_clause: { tool: "clause", arguments: { ref: `${STD}/sections/s-1`, body: "Promote only once smoke is green.", facets: [], verb: "add" } },
  edit_clause: { tool: "clause", arguments: { ref: `${STD}/clauses/cl-2`, body: "Smoke runs after every deploy.", verb: "edit" } },
  delete_clause: { tool: "clause", arguments: { ref: `${STD}/clauses/cl-2`, verb: "delete" } },
  supersede_spec: { tool: "spec", arguments: { ref: D, supersededBy: "acme/main/specs/spec-9", note: "Absorbed by spec-9.", verb: "supersede" } },
  override_done_gate: { tool: "spec", arguments: { ref: D, reason: "The rewrite was agreed out of band.", verb: "override" } },
  update_doc: { tool: "spec", arguments: { ref: D, status: "build", title: "Renamed", tags: ["bug"], verb: "update" } },
  publish_spec: { tool: "spec", arguments: { ref: D, status: "specify", from: "draft", verb: "update" } },
  create_task: {
    tool: "task",
    arguments: { ref: D, title: "Ship it", description: "Do the work.", servesAcs: [`${D}/acs/ac-1`], verb: "create" },
  },
  update_task: { tool: "task", arguments: { ref: TASK, status: "in_progress", addBlockerRef: DEC, verb: "update" } },
  delete_task: { tool: "task_delete", arguments: { ref: TASK } },
  create_decision: {
    tool: "decision",
    arguments: {
      ref: D,
      title: "Which store?",
      context: "Two candidates.",
      status: "candidate",
      options: [{ label: "Postgres", trade_offs: "One more table." }],
      verb: "create",
    },
  },
  update_decision: { tool: "decision", arguments: { ref: DEC, title: "Which store, really?", verb: "update" } },
  delete_decision: { tool: "decision", arguments: { ref: DEC, verb: "delete" } },
  resolve_decision: { tool: "decision", arguments: { ref: DEC, resolution: "Postgres.", chosenOptionIndex: 0, verb: "resolve" } },
  approve_candidate: { tool: "decision", arguments: { ref: DEC, verb: "approve" } },
  reject_candidate: { tool: "decision", arguments: { ref: DEC, reason: "Not a real fork.", verb: "reject" } },
  create_ac: {
    tool: "ac",
    arguments: { ref: D, kind: "implementation", statement: "Rows are cached.", parent_decision_ref: DEC, verb: "create" },
  },
  update_ac: { tool: "ac", arguments: { ref: `${D}/acs/ac-2`, statement: "Rows are cached for an hour.", verb: "update" } },
  // The AC rides `ref` now: the alias renames ac_ref.
  link_ac_to_decision: { tool: "ac", arguments: { ref: `${D}/acs/ac-2`, decision_ref: DEC, verb: "link" } },
  delete_ac: { tool: "ac_delete", arguments: { ref: `${D}/acs/ac-2` } },
  propose_ac_supersession: {
    tool: "ac_supersession",
    arguments: { ref: `${D}/acs/ac-2`, decision_ref: DEC, proposed_statement: "Rows are not cached.", verb: "propose" },
  },
  accept_ac_supersession: { tool: "ac_supersession", arguments: { ref: `${D}/comments/c-4`, verb: "accept" } },
  reject_ac_supersession: { tool: "ac_supersession", arguments: { ref: `${D}/comments/c-4`, verb: "reject" } },
  discontinue_test_events: {
    tool: "ac_discontinue_events",
    arguments: { ref: `${D}/acs/ac-2`, test_identifier: "cache.test.ts::hits", reason: "Renamed." },
  },
  get_ac: { tool: "get", arguments: { ref: `${D}/acs/ac-2`, view: "content" } },
  get_issue: { tool: "get", arguments: { ref: `${D}/issues/issue-1`, view: "content" } },
  get_test_matrix: { tool: "get", arguments: { ref: `${D}/acs/ac-2`, view: "tests" } },
  export_doc: { tool: "get", arguments: { ref: D, view: "export" } },
  get_prompt: { tool: "get", arguments: { ref: D, view: "prompt" } },
  list_tasks: { tool: "list", arguments: { ref: D, readyOnly: true, of: "tasks" } },
  list_acs: { tool: "list", arguments: { ref: D, kind: "scope", status: "active", of: "acs" } },
  list_issues: { tool: "list", arguments: { ref: D, type: "bug", status: "open", of: "issues" } },
  list_comments: { tool: "list", arguments: { ref: TASK, mode: "task_notes", of: "comments" } },
  list_skills: { tool: "list", arguments: { all_memexes: true, of: "skills" } },
};

const ALIASES = Object.entries(retiredToolNames)
  .filter(([, entry]) => entry.tool !== null)
  .map(([name]) => name);

describe("every alias translates to a call its replacement accepts (spec-511 t-9)", () => {
  it("every alias has an old call shape and its expected translation here, and nothing else does", () => {
    expect(Object.keys(OLD_CALLS).sort()).toEqual([...ALIASES].sort());
    expect(Object.keys(EXPECTED).sort()).toEqual([...ALIASES].sort());
  });

  it.each(ALIASES)("%s: translates to exactly the expected call", (name) => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // old names dispatch to their replacement (scope)
    tagAc(AC_ONE_HOP);
    tagAc(AC_ALIAS);
    const call = resolveRetiredCall(name, OLD_CALLS[name]);
    if (call?.kind !== "dispatch") throw new Error(`${name} did not dispatch`);
    expect({ tool: call.tool, arguments: call.arguments }).toEqual(EXPECTED[name]);
  });

  it.each(ALIASES)("%s: the translated call passes the replacement's schema and means its verb", (name) => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // old names dispatch to their replacement (scope)
    tagAc(AC_ONE_HOP);
    tagAc(AC_ALIAS);
    const call = resolveRetiredCall(name, OLD_CALLS[name]);
    if (call?.kind !== "dispatch") throw new Error(`${name} did not dispatch`);
    const spec = toolSpecs.find((s) => s.name === call.tool);
    expect(spec, `${name} → ${call.tool} has no server spec`).toBeDefined();
    const parsed = z.looseObject(spec!.schema as z.ZodRawShape).safeParse(call.arguments);
    expect(parsed.success, `${name} → ${call.tool}: ${parsed.error?.message}`).toBe(true);
    // What the phase and checkout gates will see (t-8) is the alias's declared verb —
    // or, for a renamed verb tool, the verb the caller sent.
    const declared = retiredToolNames[name as keyof typeof retiredToolNames];
    const meant = "carriesVerb" in declared ? OLD_CALLS[name].verb : declared.verb;
    expect(resolveOperation(call.tool, call.arguments)?.verb).toBe(meant);
    expect(call.verb).toBe(meant);
    expect(call.notice).toMatch(new RegExp(`^${name} is now ${call.tool}\\b.* — this name keeps working for now\\.$`));
  });
});

// b-42 t-4 — argument-name migration. Pre-fix, a stale client passing
// {docId: "..."} (or taskId / sectionId / etc.) got a raw Zod error like
// "expected string, received undefined" on the `ref` field with no migration
// path. Now we detect known-old field names and return a structured hint
// pointing at the b-36 canonical-ref form.
describe("migration-map.ts — pure argMigrationErrorMessage() (b-42 t-4)", () => {
  it("returns null for args with no old field names", () => {
    expect(argMigrationErrorMessage({})).toBeNull();
    expect(argMigrationErrorMessage({ ref: "foo/bar/specs/spec-1" })).toBeNull();
    expect(argMigrationErrorMessage({ title: "Hello" })).toBeNull();
  });

  it("returns a hint when an old field name appears", () => {
    const msg = argMigrationErrorMessage({ docId: "uuid" });
    expect(msg).toBeTruthy();
    expect(msg).toContain("docId");
    expect(msg).toContain("ref");
    expect(msg).toMatch(/b-36|canonical/);
  });

  it("lists every old field name when multiple appear", () => {
    const msg = argMigrationErrorMessage({ docId: "x", taskId: "y" });
    expect(msg).toBeTruthy();
    expect(msg).toContain("docId");
    expect(msg).toContain("taskId");
  });

  it("fires even when both old and new args are passed (caller mixing shapes)", () => {
    const msg = argMigrationErrorMessage({ ref: "a/b/c", docId: "uuid" });
    expect(msg).toBeTruthy();
    expect(msg).toContain("docId");
  });

  it("every ARG_MIGRATIONS entry has a non-empty note", () => {
    for (const [name, note] of Object.entries(ARG_MIGRATIONS)) {
      expect(note).toBeTruthy();
      expect(note.length).toBeGreaterThan(0);
      // Each note should at minimum point at `ref` as the replacement field.
      expect(note).toContain("ref");
    }
  });
});

// ── HTTP-level path through app.ts ─────────────────────────────────────

const created = { tokens: [] as string[], users: [] as string[], namespaces: [] as string[] };

async function mintTestUser(): Promise<{ raw: string; memex: string; userId: string }> {
  const sub = `mig-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  const [ns] = await db
    .insert(namespaces)
    .values({ slug: sub, kind: "user", ownerUserId: u.id } as never)
    .returning();
  created.namespaces.push(ns.id);
  await db.insert(memexes).values({ name: "Personal", slug: "personal", namespaceId: ns.id } as never);
  const raw = `mxt_${randomBytes(24).toString("hex")}`;
  const tokenHash = createHash("sha256").update(raw).digest("hex");
  const [tok] = await db
    .insert(mcpTokens)
    .values({ userId: u.id, label: "migration-errors-test", tokenHash, prefix: raw.slice(0, 12) } as never)
    .returning();
  created.tokens.push(tok.id);
  return { raw, memex: `${sub}/personal`, userId: u.id };
}

afterAll(async () => {
  for (const id of created.tokens) await db.delete(mcpTokens).where(eq(mcpTokens.id, id)).catch(() => {});
  if (created.namespaces.length)
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  for (const id of created.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

type RpcBody = {
  result?: { isError?: boolean; content?: Array<{ text: string }>; tools?: Array<{ name: string }> };
  error?: { code?: number; message?: string };
};

// The intercept answers in plain JSON; the transport answers in SSE.
async function rpc(token: string, method: string, params: unknown, sessionId?: string): Promise<RpcBody> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice(6) : text) as RpcBody;
}

async function call(token: string, name: string, args: Record<string, unknown>, sessionId?: string) {
  const body = await rpc(token, "tools/call", { name, arguments: args }, sessionId);
  // spec-663: SDK v2 answers an unknown tool with a JSON-RPC protocol error (the
  // 2025-11-25 spec's own example) where v1 returned an isError result. Either
  // way the caller sees an error naming the tool; surface both forms as one.
  if (body.error) return { isError: true, text: body.error.message ?? "" };
  return { isError: !!body.result?.isError, text: body.result?.content?.[0]?.text ?? "" };
}

// A response carries relative times ("3s ago"); two calls a second apart differ there.
const steady = (text: string) => text.replace(/\b\d+[smhd] ago\b/g, "<ago>");

function noticeOf(name: string, args: Record<string, unknown>): string {
  const retired = resolveRetiredCall(name, args);
  if (retired?.kind !== "dispatch") throw new Error(`${name} is not an alias`);
  return retired.notice;
}

describe("MCP HTTP endpoint — a retired name dispatches to its replacement (spec-511 t-9)", () => {
  let token: string;
  let memex: string;
  let userId: string;
  let spec: string;
  let decision: string;

  beforeAll(async () => {
    ({ raw: token, memex, userId } = await mintTestUser());
    const doc = await call(token, "create_doc", { memex, title: "Alias fixture", purpose: "Exercise retired names." });
    expect(doc.isError, doc.text).toBe(false);
    spec = doc.text.match(new RegExp(`${memex}/specs/spec-\\d+`))![0];
    const dec = await call(token, "decision", { verb: "create", ref: spec, title: "Which store?", context: "Two candidates." });
    expect(dec.isError, dec.text).toBe(false);
    decision = dec.text.match(new RegExp(`${spec}/decisions/dec-\\d+`))![0];
  });

  async function expectSameAs(oldName: string, oldArgs: Record<string, unknown>, tool: string, args: Record<string, unknown>) {
    const direct = await call(token, tool, args);
    const aliased = await call(token, oldName, oldArgs);
    expect(aliased.isError).toBe(direct.isError);
    expect(steady(aliased.text)).toBe(steady(`${noticeOf(oldName, oldArgs)}\n\n${direct.text}`));
  }

  it("a pure rename returns the replacement's response, led by the notice", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-24"); // old names dispatch to their replacement (scope)
    tagAc(AC_ALIAS);
    await expectSameAs("get_doc_url", { ref: spec }, "get_doc", { ref: spec });
  });

  it("an implied argument is injected: list_standards lists standards", async () => {
    tagAc(AC_ALIAS);
    await expectSameAs("list_standards", { memex }, "list_docs", { memex, docType: "standard" });
  });

  it("a derived argument: get_decision_impact reads the decision's parent Spec", async () => {
    tagAc(AC_ALIAS);
    await expectSameAs("get_decision_impact", { ref: decision }, "get_doc", { ref: spec });
  });

  // spec-511 t-10 (ac-13): an aliased call and its direct equivalent are the same
  // operation in mcp_tool_calls — same tool, resource and verb — and only the
  // alias row says which retired name it arrived through.
  it("an aliased call and its direct equivalent log the same operation; only the alias names its retired name", async () => {
    tagAc(AC_TELEMETRY);
    // Its own session: a previous test's row can land late (the write is not
    // awaited by the response), so time alone does not isolate these two calls.
    const session = `t10-${randomBytes(6).toString("hex")}`;
    await call(token, "get_doc", { ref: spec }, session);
    await call(token, "get_doc_url", { ref: spec }, session);
    // logToolCall runs in the wrap's `finally`, after the response is built.
    let rows: Array<typeof mcpToolCalls.$inferSelect> = [];
    for (let i = 0; i < 50 && rows.length < 2; i++) {
      rows = await db
        .select()
        .from(mcpToolCalls)
        .where(
          and(
            eq(mcpToolCalls.userId, userId),
            eq(mcpToolCalls.sessionId, session),
          ),
        );
      if (rows.length < 2) await new Promise((r) => setTimeout(r, 50));
    }
    const shape = (r: (typeof rows)[number]) => ({
      tool: r.toolName,
      resource: r.resource,
      verb: r.verb,
      retiredName: r.retiredName,
    });
    expect(rows.map(shape).sort((a, b) => String(a.retiredName).localeCompare(String(b.retiredName)))).toEqual([
      { tool: "get_doc", resource: "doc", verb: "get", retiredName: "get_doc_url" },
      { tool: "get_doc", resource: "doc", verb: "get", retiredName: null },
    ]);
  });

  it("a multi-verb tool logs the verb the call declared, through the wrap", async () => {
    tagAc(AC_TELEMETRY);
    const session = `t10-${randomBytes(6).toString("hex")}`;
    // The skill does not exist, so the handler fails — and a failed call is
    // logged like any other. What matters is the (resource, verb) on its row.
    await call(token, "skill", { verb: "restore", ref: `${memex}/skills/sk-999999` }, session);
    let rows: Array<typeof mcpToolCalls.$inferSelect> = [];
    for (let i = 0; i < 50 && rows.length < 1; i++) {
      rows = await db
        .select()
        .from(mcpToolCalls)
        .where(and(eq(mcpToolCalls.userId, userId), eq(mcpToolCalls.sessionId, session)));
      if (rows.length < 1) await new Promise((r) => setTimeout(r, 50));
    }
    expect(rows.map((r) => ({ tool: r.toolName, resource: r.resource, verb: r.verb }))).toEqual([
      { tool: "skill", resource: "skill", verb: "restore" },
    ]);
  });

  it("a write through an alias runs the normal mutation path", async () => {
    tagAc(AC_ALIAS);
    const renamed = await call(token, "update_doc_title", { ref: spec, title: "Renamed through an alias" });
    expect(renamed.isError, renamed.text).toBe(false);
    expect(renamed.text.split("\n")[0]).toBe(noticeOf("update_doc_title", { ref: spec }));
    const after = await call(token, "get_doc", { ref: spec });
    expect(after.text).toContain("Renamed through an alias");
  });

  it("a failing aliased call still leads with the notice, which is not worded as an error", async () => {
    tagAc(AC_ALIAS);
    const missing = `${memex}/specs/spec-999999`;
    const res = await call(token, "get_doc_url", { ref: missing });
    expect(res.isError).toBe(true);
    const [first] = res.text.split("\n");
    expect(first).toBe(noticeOf("get_doc_url", { ref: missing }));
    expect(first).not.toMatch(/error|fail|removed|invalid/i);
  });

  it("retired names are not on tools/list", async () => {
    tagAc(AC_ALIAS);
    const body = await rpc(token, "tools/list", {});
    const listed = new Set((body.result?.tools ?? []).map((t) => t.name));
    expect(listed.size).toBeGreaterThan(0);
    expect(REMOVED_TOOL_NAMES.filter((name) => listed.has(name))).toEqual([]);
  });

  it("a tombstone answers honestly and names no replacement", async () => {
    const res = await call(token, "find_symbol", { repoRef: "x", query: "y" });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/^`find_symbol` was removed\. /);
    expect(res.text).not.toMatch(/list_symbols|get_symbol/);
  });

  it("an unknown name keeps the transport's unknown-tool error", async () => {
    const res = await call(token, "totally_made_up", {});
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/totally_made_up/);
    expect(res.text).not.toMatch(/is now|was removed/);
  });

  it("an aliased call that fails the replacement's schema still leads with the notice", async () => {
    const res = await call(token, "get_doc_url", {});
    expect(res.isError).toBe(true);
    const [first, ...rest] = res.text.split("\n");
    expect(first).toBe(noticeOf("get_doc_url", {}));
    expect(rest.join("\n")).toMatch(/Invalid arguments for tool get_doc/);
  });

  it("an alias called with a pre-b-36 argument name gets the argument hint, led by the notice", async () => {
    const args = { taskId: "x", status: "complete" };
    const res = await call(token, "update_task_status", args);
    expect(res.isError).toBe(true);
    expect(res.text.split("\n")[0]).toBe(noticeOf("update_task_status", args));
    expect(res.text).toContain("taskId");
    expect(res.text).toMatch(/b-36|canonical/);
  });

  // b-42 t-4 — argument-name migration intercept at the HTTP endpoint.
  it("calling a current tool with an old arg name returns the structured arg migration hint", async () => {
    const req = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 43,
        method: "tools/call",
        // get_doc is a current tool; docId is the b-36-removed arg name.
        params: { name: "get_doc", arguments: { docId: "some-uuid" } },
      }),
    });
    const res = await app.fetch(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      jsonrpc: string;
      id: number;
      result: { isError: boolean; content: Array<{ type: string; text: string }> };
    };
    expect(body.id).toBe(43);
    expect(body.result.isError).toBe(true);
    const text = body.result.content[0].text;
    expect(text).toContain("docId");
    expect(text).toContain("ref");
    expect(text).toMatch(/b-36|canonical/);
  });
});
