// spec-511 t-7 (dec-4, ac-12): every RETIRED MCP tool name, declared once, as data,
// beside the manifest it was cut from [per std-16]. A retired name maps to the
// (tool, verb) that replaced it; that tool's manifest entry carries the operation
// identity, so this table plus `toolManifest` is the only name→(resource, verb)
// map. `packages/server/src/mcp/migration-map.ts` is a VIEW over it, never a
// second registry, and a source scan (operation-identity regression test) fails
// on any other object keyed by retired names.
//
// spec-511 t-9 (dec-4, ac-11): the pre-transport intercept (server `app.ts`) no
// longer refuses an alias — it rewrites the call with `resolveRetiredCall` and
// DISPATCHES it to the replacement, which then runs the full normal path. Each
// alias carries its argument translation here, as data. A TOMBSTONE (`tool: null`)
// is a name whose capability no longer exists anywhere: doc-24 removed the
// codebase-intelligence tools, so those names answer with an honest error that
// names no tool rather than pointing at one that does not exist.
//
// `create_standard` is retired on MCP but live as an in-app-only tool
// (`AGENT_ONLY_TOOL_NAMES`). No shadowing: the in-app agent never crosses the
// `app.ts` intercept (dec-4's boundary), and tools-coverage carries the exception.

import { operationsOf, verbArgOf, type ToolName } from './tool-manifest.js';

/**
 * How an alias's arguments become the replacement's. Applied in this order:
 * `derive` (reads `ref`), then `rename`, then `default`, then `set` — `set` wins,
 * because it is what the old name MEANT (e.g. `list_standards` always lists
 * standards).
 */
export interface RetiredArgTranslation {
  /** Arguments the old name implied, injected over whatever the caller sent. */
  set?: Readonly<Record<string, unknown>>;
  /**
   * Arguments the old name defaulted, applied only where the caller sent none
   * (e.g. `publish_spec` without a status meant `specify`).
   */
  default?: Readonly<Record<string, unknown>>;
  /** Old argument name → new argument name. */
  rename?: Readonly<Record<string, string>>;
  /**
   * A translation that reads the caller's `ref`:
   * - `parent-doc-ref`: a decision/task/section ref becomes its parent document's ref.
   * - `decision-search`: a decision ref becomes `{ memex, query: '<dec-N>' }` (ref dropped).
   * - `memex-from-ref`: any ref becomes `{ memex: '<ns>/<memex>' }` (ref dropped).
   */
  derive?: 'parent-doc-ref' | 'decision-search' | 'memex-from-ref';
}

export interface RetiredToolAlias {
  /** The live tool that replaced this name. */
  tool: ToolName;
  /** The verb on `tool` this name now means. */
  verb: string;
  /** Human/LLM-readable migration note describing how to remediate. */
  note: string;
  /** Omitted when the old arguments are already the new ones. */
  args?: RetiredArgTranslation;
}

export interface RetiredToolTombstone {
  /** No live tool replaces this name. */
  tool: null;
  verb: null;
  /** The honest answer a caller of this name receives. Names no tool. */
  note: string;
}

/**
 * A tool that already dispatched on a verb and only changed its name (t-11:
 * `update_skill` → `skill`). The old name meant every verb, so the caller's own
 * verb carries over unchanged — there is no single verb to inject. It has no
 * `verb` field on purpose: a consumer that reads one must handle this shape.
 */
export interface RetiredToolRename {
  tool: ToolName;
  carriesVerb: true;
  note: string;
}

export type RetiredToolDeclaration = RetiredToolAlias | RetiredToolTombstone | RetiredToolRename;

// spec-651: per-Spec roles (editor / reviewer) were removed — everyone in a Memex can
// do everything on every Spec — so the role read and the role write answer this.
const PER_SPEC_ROLES_REMOVED =
  'Memex no longer has per-Spec roles: everyone in a Memex can edit every Spec, so there is no role to read or set. Assignment and checkout live on `spec` (verb assign / unassign / claim / unclaim).';

const CODEBASE_INTELLIGENCE_REMOVED =
  'Memex no longer indexes repositories: doc-24 removed the codebase-intelligence tools, and nothing replaces this one. Read the code in your own checkout instead.';

/**
 * Old tool name → its replacement. Generated mechanically from the doc-14 cut/keep/
 * rename mapping (spec-14 t-2), moved here from the server's migration-map by spec-511 t-7,
 * and given argument translations by t-9.
 */
const RETIRED_TOOL_DECLARATIONS = {
  // ── doc CRUD: type-specific listers + helpers fold into the generic doc tools ──
  list_standards: {
    tool: 'list_docs',
    verb: 'list',
    note: "Use `list_docs({ memex, docType: 'standard' })` instead.",
    args: { set: { docType: 'standard' } },
  },
  get_standard: {
    tool: 'get_doc',
    verb: 'get',
    note: 'Use `get_doc({ ref })` with a canonical standard ref (e.g. `mindset/main/standards/std-5`).',
  },
  get_doc_url: {
    tool: 'get_doc',
    verb: 'get',
    note: '`get_doc` already returns the public URL in its response.',
  },
  create_standard: {
    tool: 'create_doc',
    verb: 'create',
    note: "Use `create_doc({ memex, title, purpose, docType: 'standard' })` instead.",
    args: { rename: { description: 'purpose' }, set: { docType: 'standard' } },
  },
  update_doc_status: {
    tool: 'spec',
    verb: 'update',
    note: "Use `spec({ verb: 'update', ref, status })` with a canonical doc ref.",
  },
  update_doc_title: {
    tool: 'spec',
    verb: 'update',
    note: "Use `spec({ verb: 'update', ref, title })` with a canonical doc ref.",
  },
  update_standard: {
    tool: 'section',
    verb: 'update',
    note: "Use `section({ verb: 'update', ref, content })` with a canonical section ref to apply prose edits, or `standard({ verb: 'propose-change' })` to record a reviewer-bound revision.",
  },

  // ── decisions ──
  add_draft_decision: {
    tool: 'decision',
    verb: 'create',
    note: "Use `decision({ verb: 'create', ref, title, context })` with the parent doc's canonical ref.",
  },
  propose_decision: {
    tool: 'decision',
    verb: 'create',
    note: "Use `decision({ verb: 'create', ref, title, context, status: 'candidate', options })` with the parent doc's canonical ref.",
    args: { set: { status: 'candidate' } },
  },
  reopen_decision: {
    tool: 'decision',
    verb: 'update',
    note: "Use `decision({ verb: 'update', ref, status: 'open' })` with the decision's canonical ref.",
    args: { set: { status: 'open' } },
  },
  get_decision_impact: {
    tool: 'get_doc',
    verb: 'get',
    note: "Use `get_doc({ ref })` on the decision's parent doc — the doc state lists each decision and the tasks blocked by it.",
    args: { derive: 'parent-doc-ref' },
  },
  affected_by_decision: {
    tool: 'search_memex',
    verb: 'search',
    note: "Use `search_memex({ memex, query: 'dec-N', kind: 'standard' })` to find standards that cite a decision.",
    args: { derive: 'decision-search', set: { kind: 'standard' } },
  },

  // ── search_standards → search_memex (b-34) ──
  search_standards: {
    tool: 'search_memex',
    verb: 'search',
    note: "Use `search_memex({ memex, query, kind: 'standard' })` instead. `search_memex` covers Briefs, Standards, free-form documents, and Decisions in one tool; pass `kind` to restrict scope.",
    args: { set: { kind: 'standard' } },
  },

  // ── tasks ──
  add_draft_task: {
    tool: 'task',
    verb: 'create',
    note: "Use `task({ verb: 'create', ref, title, description, acceptanceCriteria, sectionRef })` with the parent doc's canonical ref.",
  },
  update_task_status: {
    tool: 'task',
    verb: 'update',
    note: "Use `task({ verb: 'update', ref, status: 'not_started' | 'in_progress' | 'complete' })` with the task's canonical ref.",
  },
  add_blocker: {
    tool: 'task',
    verb: 'update',
    note: "Use `task({ verb: 'update', ref, addBlockerRef: '<canonical decision or task ref>' })` instead.",
  },
  remove_blocker: {
    tool: 'task',
    verb: 'update',
    note: "Use `task({ verb: 'update', ref, removeBlockerRef: '<canonical decision or task ref>' })` instead.",
  },
  promote_task: {
    tool: 'create_doc',
    verb: 'create',
    note: "Use `create_doc({ docType: 'spec', title, purpose, promoteFromTaskRef: '<canonical task ref>' })` instead.",
    args: { rename: { ref: 'promoteFromTaskRef' }, set: { docType: 'spec' } },
  },
  get_ready_tasks: {
    // One hop to the tool that replaced it — list(of: tasks) since spec-511 t-15.
    tool: 'list',
    verb: 'tasks',
    note: "Use `list({ of: 'tasks', ref, readyOnly: true })` with the parent doc's canonical ref.",
    args: { set: { readyOnly: true } },
  },
  get_dependents: {
    tool: 'get_doc',
    verb: 'get',
    note: 'Use `get_doc({ ref })` on the parent Spec — the formatted output lists dependent execution plans.',
    args: { derive: 'parent-doc-ref' },
  },

  // ── comments ──
  list_doc_comments: {
    tool: 'list',
    verb: 'comments',
    note: "Use `list({ of: 'comments', ref })` with a canonical doc ref.",
  },
  list_task_notes: {
    tool: 'list',
    verb: 'comments',
    note: "Use `list({ of: 'comments', ref, mode: 'task_notes' })` with a canonical task ref.",
    args: { set: { mode: 'task_notes' } },
  },
  list_open_questions: {
    tool: 'list',
    verb: 'comments',
    note: "Use `list({ of: 'comments', ref, types: ['question'] })` with a canonical doc ref.",
    args: { set: { types: ['question'] } },
  },
  review_doc_comments: {
    tool: 'list',
    verb: 'comments',
    note: "Use `list({ of: 'comments', ref, mode: 'review' })`. Defaults to excluding agent `progress` notes.",
    args: { set: { mode: 'review' } },
  },
  resolve_comment: {
    tool: 'comment',
    verb: 'resolve',
    note: "Use `comment({ verb: 'resolve', ref, resolution })` with the comment's canonical ref.",
  },

  // ── spec lifecycle ──
  assess_phase_transition: {
    tool: 'assess_spec',
    verb: 'assess',
    note: "Use `assess_spec({ ref, mode: 'phase', target: 'specify' | 'build' | 'verify' | 'done' })` instead.",
    args: { set: { mode: 'phase' } },
  },
  assess_narrative_freshness: {
    tool: 'assess_spec',
    verb: 'assess',
    note: "Use `assess_spec({ ref, mode: 'narrative' })` instead.",
    args: { set: { mode: 'narrative' } },
  },
  assess_comments_status: {
    tool: 'assess_spec',
    verb: 'assess',
    note: "Use `assess_spec({ ref, mode: 'comments' })` instead.",
    args: { set: { mode: 'comments' } },
  },
  mark_narrative_consolidated: {
    tool: 'assess_spec',
    verb: 'assess',
    note: "Use `assess_spec({ ref, mode: 'consolidate' })` instead.",
    args: { set: { mode: 'consolidate' } },
  },
  // b-105: legacy `assess_brief` tool name from the pre-Spec era. The new
  // canonical is `assess_spec`.
  assess_brief: {
    tool: 'assess_spec',
    verb: 'assess',
    note: 'Use `assess_spec({ ref, mode, target? })` — same signature, renamed in b-105.',
  },

  // ── execution plans ──
  submit_execution_plan: {
    tool: 'create_doc',
    verb: 'create',
    note: "Use `create_doc({ docType: 'execution_plan', title, purpose })` instead.",
    args: { set: { docType: 'execution_plan' } },
  },
  get_execution_plan: {
    tool: 'list_docs',
    verb: 'list',
    note: "Use `list_docs({ memex, docType: 'execution_plan' })`, or `get_doc({ ref })` on the plan ref directly.",
    args: { derive: 'memex-from-ref', set: { docType: 'execution_plan' } },
  },

  // ── spec-511 t-11: tag folds into a verb tool; the hard delete keeps its own ──
  create_tag: {
    tool: 'tag',
    verb: 'create',
    note: "Use `tag({ verb: 'create', memex, tag })` instead.",
  },
  rename_tag: {
    tool: 'tag',
    verb: 'rename',
    note: "Use `tag({ verb: 'rename', memex, tag, newTag })` instead.",
  },
  delete_tag: {
    tool: 'tag_delete',
    verb: 'delete',
    note: 'Use `tag_delete({ memex, tag })` instead.',
  },

  // ── spec-511 t-11: the two message senders fold into `notify(destination)` ──
  memex__send_slack_message: {
    tool: 'notify',
    verb: 'slack',
    note: "Use `notify({ destination: 'slack', channelOrUser, text, specRef? })` instead.",
  },
  memex__send_discord_message: {
    tool: 'notify',
    verb: 'discord',
    note: "Use `notify({ destination: 'discord', text, specRef? })` instead.",
  },

  // ── spec-511 t-11: the three Standard-evolution verbs fold into `standard` ──
  flag_drift: {
    tool: 'standard',
    verb: 'flag-drift',
    note: "Use `standard({ verb: 'flag-drift', ref, observation, decisionRef? })` instead.",
  },
  propose_standard_change: {
    tool: 'standard',
    verb: 'propose-change',
    note: "Use `standard({ verb: 'propose-change', operations, rationale? })` instead.",
  },
  accept_standard_change: {
    tool: 'standard',
    verb: 'accept-change',
    note: "Use `standard({ verb: 'accept-change', ref })` instead.",
  },

  // ── skills (t-11): renamed only; file removal and overwrite moved to skill_file ──
  update_skill: {
    tool: 'skill',
    carriesVerb: true,
    note: "Use `skill({ verb, ... })` with the same verb. Removing a file, or overwriting one at an existing path, is now `skill_file({ verb: 'delete' | 'replace', ref, ... })`.",
  },

  // ── spec-511 t-12: the five section writes fold into `section` ──
  add_section: {
    tool: 'section',
    verb: 'add',
    note: "Use `section({ verb: 'add', ref, sectionType, content | clauses })` instead.",
  },
  update_section: {
    tool: 'section',
    verb: 'update',
    note: "Use `section({ verb: 'update', ref, content })` instead.",
  },
  edit_section: {
    tool: 'section',
    verb: 'edit',
    note: "Use `section({ verb: 'edit', ref, oldText, newText })` instead.",
  },
  retitle_section: {
    tool: 'section',
    verb: 'retitle',
    note: "Use `section({ verb: 'retitle', ref, title })` instead.",
  },
  delete_section: {
    tool: 'section',
    verb: 'delete',
    note: "Use `section({ verb: 'delete', ref })` instead; `section({ verb: 'restore', ref })` undoes it.",
  },

  // ── spec-511 t-12: the three clause writes fold into `clause` ──
  add_clause: {
    tool: 'clause',
    verb: 'add',
    note: "Use `clause({ verb: 'add', ref, body, facets })` instead, with the standard section's ref.",
  },
  edit_clause: {
    tool: 'clause',
    verb: 'edit',
    note: "Use `clause({ verb: 'edit', ref, body })` instead, with the clause's cl-N ref.",
  },
  delete_clause: {
    tool: 'clause',
    verb: 'delete',
    note: "Use `clause({ verb: 'delete', ref })` instead; `clause({ verb: 'restore', ref })` undoes it.",
  },

  // ── spec-511 t-12 (dec-8): the lifecycle tools fold into `spec` ──
  supersede_spec: {
    tool: 'spec',
    verb: 'supersede',
    note: "Use `spec({ verb: 'supersede', ref, supersededBy, note })` instead; `supersededBy: null` clears it.",
  },
  override_done_gate: {
    tool: 'spec',
    verb: 'override',
    note: "Use `spec({ verb: 'override', ref, reason })` instead.",
  },
  update_doc: {
    tool: 'spec',
    verb: 'update',
    note: "Use `spec({ verb: 'update', ref, status?, title?, tags?, removeTags? })` instead.",
  },
  // publish_spec only ever moved a Spec out of draft, and re-publishing was a no-op.
  // `from: 'draft'` keeps both: a Spec already at the target is left alone, and one
  // in any other phase is refused rather than walked back (dec-9).
  publish_spec: {
    tool: 'spec',
    verb: 'update',
    note: "Use `spec({ verb: 'update', ref, status: 'specify', from: 'draft' })` instead.",
    args: { default: { status: 'specify' }, set: { from: 'draft' } },
  },

  // ── spec-511 t-13: create_task / update_task fold into `task`; the hard delete keeps its own ──
  create_task: {
    tool: 'task',
    verb: 'create',
    note: "Use `task({ verb: 'create', ref, title, description })` with the parent doc's canonical ref.",
  },
  update_task: {
    tool: 'task',
    verb: 'update',
    note: "Use `task({ verb: 'update', ref, status?, title?, servesAcs?, addBlockerRef?, ... })` with the task's canonical ref.",
  },
  delete_task: {
    tool: 'task_delete',
    verb: 'delete',
    note: 'Use `task_delete({ ref })` with the task\'s canonical ref.',
  },

  // ── spec-511 t-13: the six decision writes fold into `decision` (all soft, one tool) ──
  create_decision: {
    tool: 'decision',
    verb: 'create',
    note: "Use `decision({ verb: 'create', ref, title, context?, status?, options?, facetBallot? })` with the parent doc's canonical ref.",
  },
  update_decision: {
    tool: 'decision',
    verb: 'update',
    note: "Use `decision({ verb: 'update', ref, status?, title?, context?, resolution?, chosenOptionIndex?, facetBallot? })` with the decision's canonical ref.",
  },
  delete_decision: {
    tool: 'decision',
    verb: 'delete',
    note: "Use `decision({ verb: 'delete', ref })` with the decision's canonical ref.",
  },
  resolve_decision: {
    tool: 'decision',
    verb: 'resolve',
    note: "Use `decision({ verb: 'resolve', ref, resolution?, chosenOptionIndex? })` with the decision's canonical ref.",
  },
  approve_candidate: {
    tool: 'decision',
    verb: 'approve',
    note: "Use `decision({ verb: 'approve', ref })` with the candidate decision's canonical ref.",
  },
  reject_candidate: {
    tool: 'decision',
    verb: 'reject',
    note: "Use `decision({ verb: 'reject', ref, reason })` with the candidate decision's canonical ref.",
  },

  // ── spec-511 t-13: the AC writes fold into `ac` (specify verbs), `ac_supersession`
  // (home null), and two destructive tools of their own ──
  create_ac: {
    tool: 'ac',
    verb: 'create',
    note: "Use `ac({ verb: 'create', ref, kind, statement, parent_decision_ref? })` with the parent Spec's canonical ref.",
  },
  update_ac: {
    tool: 'ac',
    verb: 'update',
    note: "Use `ac({ verb: 'update', ref, statement })` with the AC's canonical ref.",
  },
  link_ac_to_decision: {
    tool: 'ac',
    verb: 'link',
    note: "Use `ac({ verb: 'link', ref, decision_ref })` with the AC's canonical ref as `ref`.",
    args: { rename: { ac_ref: 'ref' } },
  },
  delete_ac: {
    tool: 'ac_delete',
    verb: 'delete',
    note: "Use `ac_delete({ ref })` with the AC's canonical ref.",
  },
  propose_ac_supersession: {
    tool: 'ac_supersession',
    verb: 'propose',
    note: "Use `ac_supersession({ verb: 'propose', ref, decision_ref, proposed_statement?, rationale? })` with the AC's canonical ref.",
  },
  accept_ac_supersession: {
    tool: 'ac_supersession',
    verb: 'accept',
    note: "Use `ac_supersession({ verb: 'accept', ref })` with the proposal comment's canonical ref (c-N).",
  },
  reject_ac_supersession: {
    tool: 'ac_supersession',
    verb: 'reject',
    note: "Use `ac_supersession({ verb: 'reject', ref })` with the proposal comment's canonical ref (c-N).",
  },
  discontinue_test_events: {
    tool: 'ac_discontinue_events',
    verb: 'discontinue-events',
    note: "Use `ac_discontinue_events({ ref, test_identifier, reason })` with the AC's canonical ref.",
  },

  // ── spec-511 t-12: the four Issue writes fold into `issue` ──
  register_issue: {
    tool: 'issue',
    verb: 'register',
    note: "Use `issue({ verb: 'register', spec_ref, title, body, type })` instead.",
  },
  update_issue: {
    tool: 'issue',
    verb: 'update',
    note: "Use `issue({ verb: 'update', ref, title?, body?, severity? })` instead.",
  },
  resolve_issue: {
    tool: 'issue',
    verb: 'resolve',
    note: "Use `issue({ verb: 'resolve', ref, resolution })` instead.",
  },
  convert_issue_to_task: {
    tool: 'issue',
    verb: 'convert-to-task',
    note: "Use `issue({ verb: 'convert-to-task', ref })` instead.",
  },

  // ── spec-511 t-12: add_comment / update_comment fold into `comment` ──
  add_comment: {
    tool: 'comment',
    verb: 'add',
    note: "Use `comment({ verb: 'add', ref, content, type? })` instead.",
  },
  update_comment: {
    tool: 'comment',
    verb: 'resolve',
    note: "Use `comment({ verb: 'resolve', ref, resolution? })` instead.",
  },

  // ── spec-511 t-11: the role / assignment / checkout tools folded into `role`;
  // spec-651 removed per-Spec roles and the `role` tool, so the assignment and
  // checkout verbs live on `spec` and the role verb has no replacement. ──
  set_spec_role: {
    tool: null,
    verb: null,
    note: PER_SPEC_ROLES_REMOVED,
  },
  assign_spec: {
    tool: 'spec',
    verb: 'assign',
    note: "Use `spec({ verb: 'assign', ref, user? })` instead.",
  },
  unassign_spec: {
    tool: 'spec',
    verb: 'unassign',
    note: "Use `spec({ verb: 'unassign', ref, user })` instead.",
  },
  claim_spec: {
    tool: 'spec',
    verb: 'claim',
    note: "Use `spec({ verb: 'claim', ref })` instead.",
  },
  unclaim_spec: {
    tool: 'spec',
    verb: 'unclaim',
    note: "Use `spec({ verb: 'unclaim', ref })` instead.",
  },
  // spec-651: the `role` tool's assign / unassign / claim / unclaim verbs moved to
  // `spec` unchanged, so the old name carries the caller's verb over. Its `set`
  // verb has no home: `spec` refuses it as an unknown verb.
  role: {
    tool: 'spec',
    carriesVerb: true,
    note: "Use `spec({ verb, ref, user? })` — assign, unassign, claim and unclaim moved to `spec`. Per-Spec roles were removed: everyone in a Memex can edit every Spec, so there is no role to set.",
  },

  // ── codebase intelligence: removed by doc-24, no replacement ──
  get_repo_overview: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },
  set_repo_domain_aliases: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },
  find_symbol: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },
  get_endpoints: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },
  get_dependencies: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },
  get_impact: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },
  get_call_graph: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },
  get_file_content: { tool: null, verb: null, note: CODEBASE_INTELLIGENCE_REMOVED },

  // ── spec-511 t-15 (dec-11): the read tail folds into `get(ref, view)` ──
  get_ac: {
    tool: 'get',
    verb: 'content',
    note: "Use `get({ ref })` with the AC's canonical ref.",
  },
  get_issue: {
    tool: 'get',
    verb: 'content',
    note: "Use `get({ ref })` with the Issue's canonical ref.",
  },
  get_test_matrix: {
    tool: 'get',
    verb: 'tests',
    note: "Use `get({ ref, view: 'tests' })` with the AC's canonical ref.",
  },
  export_doc: {
    tool: 'get',
    verb: 'export',
    note: "Use `get({ ref, view: 'export' })` with the Spec's canonical ref.",
  },
  get_prompt: {
    tool: 'get',
    verb: 'prompt',
    note: "Use `get({ ref, view: 'prompt' })` with the Spec's canonical ref.",
  },
  get_spec_roles: {
    tool: null,
    verb: null,
    note: PER_SPEC_ROLES_REMOVED,
  },

  // ── spec-511 t-15 (dec-12): the list family folds into `list(of)`; list_memexes stays ──
  list_tasks: {
    tool: 'list',
    verb: 'tasks',
    note: "Use `list({ of: 'tasks', ref })` with the parent doc's canonical ref.",
  },
  list_acs: {
    tool: 'list',
    verb: 'acs',
    note: "Use `list({ of: 'acs', ref })` with the Spec's canonical ref.",
  },
  list_issues: {
    tool: 'list',
    verb: 'issues',
    note: "Use `list({ of: 'issues', ref })` with the Spec's canonical ref.",
  },
  list_comments: {
    tool: 'list',
    verb: 'comments',
    note: "Use `list({ of: 'comments', ref })` with a doc, section, decision or task ref.",
  },
  list_skills: {
    tool: 'list',
    verb: 'skills',
    note: "Use `list({ of: 'skills', memex })`, or `all_memexes: true` to search every Memex.",
  },
} as const satisfies Readonly<Record<string, RetiredToolDeclaration>>;

/** Every retired MCP tool name, as a closed literal union. */
export type RetiredToolName = keyof typeof RETIRED_TOOL_DECLARATIONS;

export const retiredToolNames: Readonly<Record<RetiredToolName, RetiredToolDeclaration>> =
  RETIRED_TOOL_DECLARATIONS;

/** What the pre-transport intercept does with a `tools/call` naming a retired tool. */
export type RetiredCall =
  | {
      kind: 'dispatch';
      tool: ToolName;
      /** The operation the call means; null when a renamed tool's caller sent no verb. */
      verb: string | null;
      arguments: Record<string, unknown>;
      /** The one line the response leads with. Never worded as an error. */
      notice: string;
    }
  | { kind: 'removed'; message: string };

const isRetired = (name: string): name is RetiredToolName =>
  Object.hasOwn(RETIRED_TOOL_DECLARATIONS, name);

/**
 * Resolve a call to a retired name: the (tool, verb) and translated arguments to
 * dispatch, or the honest error for a tombstone. Null when `name` is not retired —
 * the call proceeds untouched (and an unknown name keeps the SDK's own error).
 */
export function resolveRetiredCall(
  name: string,
  args: Readonly<Record<string, unknown>>,
): RetiredCall | null {
  if (!isRetired(name)) return null;
  const entry: RetiredToolDeclaration = RETIRED_TOOL_DECLARATIONS[name];
  if (entry.tool === null) {
    return { kind: 'removed', message: `\`${name}\` was removed. ${entry.note}` };
  }
  if ('carriesVerb' in entry) {
    const verb = args[verbArgOf(entry.tool)];
    return {
      kind: 'dispatch',
      tool: entry.tool,
      verb: typeof verb === 'string' ? verb : null,
      arguments: { ...args },
      notice: `${name} is now ${entry.tool}, with the same verb — this name keeps working for now.`,
    };
  }
  return {
    kind: 'dispatch',
    tool: entry.tool,
    verb: entry.verb,
    arguments: withVerb(entry, translateArgs(entry.args, args)),
    notice: deprecationNotice(name, entry),
  };
}

function translateArgs(
  translation: RetiredArgTranslation | undefined,
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  let out: Record<string, unknown> = { ...args };
  if (translation?.derive) out = derive(translation.derive, out);
  for (const [from, to] of Object.entries(translation?.rename ?? {})) {
    if (!Object.hasOwn(out, from)) continue;
    const { [from]: value, ...rest } = out;
    out = { ...rest, [to]: value };
  }
  for (const [key, value] of Object.entries(translation?.default ?? {})) {
    if (out[key] === undefined) out = { ...out, [key]: value };
  }
  return { ...out, ...(translation?.set ?? {}) };
}

// A verb tool dispatches on its verb argument (`verb`, or the entry's `verbArg` —
// `destination` for notify), so an alias to one always carries the verb it means —
// over anything the caller sent, as `set` does.
function withVerb(entry: RetiredToolAlias, args: Record<string, unknown>): Record<string, unknown> {
  return multiVerb(entry.tool) ? { ...args, [verbArgOf(entry.tool)]: entry.verb } : args;
}

// A canonical ref is `<ns>/<memex>/<kind>/<handle>[/<child-kind>/<child-handle>]`
// (std-10). A ref that does not have that shape is left for the replacement to
// reject with its own message — the translation never invents one.
function derive(
  how: NonNullable<RetiredArgTranslation['derive']>,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const { ref, ...rest } = args;
  if (typeof ref !== 'string') return args;
  const parts = ref.split('/');
  if (parts.length < 4) return args;
  switch (how) {
    case 'parent-doc-ref':
      return { ...rest, ref: parts.slice(0, 4).join('/') };
    case 'decision-search':
      return { ...rest, memex: `${parts[0]}/${parts[1]}`, query: parts[parts.length - 1] };
    case 'memex-from-ref':
      return { ...rest, memex: `${parts[0]}/${parts[1]}` };
  }
}

const multiVerb = (tool: ToolName): boolean => operationsOf(tool).length > 1;

// `<old> is now <tool>(verb: "<verb>", <implied args>)`. The verb is printed only
// for a tool that has more than one — on a single-verb tool it would name an
// argument its schema does not have (the t-8 403 text follows the same rule).
function deprecationNotice(oldName: string, entry: RetiredToolAlias): string {
  const implied = [
    ...(multiVerb(entry.tool) ? [`${verbArgOf(entry.tool)}: ${JSON.stringify(entry.verb)}`] : []),
    ...Object.entries(entry.args?.set ?? {}).map(([k, v]) => `${k}: ${JSON.stringify(v)}`),
    ...Object.entries(entry.args?.default ?? {}).map(
      ([k, v]) => `${k}: ${JSON.stringify(v)} unless given`,
    ),
  ];
  const call = implied.length > 0 ? `${entry.tool}(${implied.join(', ')})` : entry.tool;
  return `${oldName} is now ${call} — this name keeps working for now.`;
}

