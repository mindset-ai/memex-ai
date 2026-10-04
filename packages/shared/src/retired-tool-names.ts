// spec-511 t-7 (dec-4, ac-12): every RETIRED MCP tool name, declared once, as data,
// beside the manifest it was cut from [per std-16]. A retired name maps to the
// (tool, verb) that replaced it; that tool's manifest entry carries the operation
// identity, so this table plus `toolManifest` is the only name→(resource, verb)
// map. `packages/server/src/mcp/migration-map.ts` is a VIEW over it, never a
// second registry, and a source scan (operation-identity regression test) fails
// on any other object keyed by retired names.
//
// Today the pre-transport intercept (server `app.ts`) answers a retired name with
// a structured error built from `note`. t-9 turns it into a dispatch, and adds
// what that needs here:
//   - an argument translation per entry. Some are not a pure inject-or-rename:
//     `affected_by_decision` builds a search query from the decision ref, and
//     `get_ready_tasks` / `get_dependents` / `get_decision_impact` answer from a
//     differently shaped response.
//   - typing `tool` as `ToolName`. It cannot be yet: the eight codebase-
//     intelligence entries point at tools doc-24 removed (`verb: null`). Re-point
//     or retire them with an honest message there, not here.
//   - `create_standard` is retired on MCP but live as an in-app-only tool
//     (`AGENT_ONLY_TOOL_NAMES`); the alias must not shadow it.

export interface RetiredToolDeclaration {
  /** The tool that replaced this name. */
  tool: string;
  /** The verb on `tool` this name now means; null while `tool` no longer exists. */
  verb: string | null;
  /** Human/LLM-readable migration note describing how to remediate. */
  note: string;
}

/**
 * Old tool name → its replacement. Generated mechanically from the doc-14 cut/keep/
 * rename mapping (spec-14 t-2), moved here from the server's migration-map by spec-511 t-7.
 */
const RETIRED_TOOL_DECLARATIONS = {
  // ── doc CRUD: type-specific listers + helpers fold into the generic doc tools ──
  list_standards: {
    tool: "list_docs",
    verb: "list",
    note: "Use `list_docs({ memex, docType: 'standard' })` instead.",
  },
  get_standard: {
    tool: "get_doc",
    verb: "get",
    note: "Use `get_doc({ ref })` with a canonical standard ref (e.g. `mindset/main/standards/std-5`).",
  },
  get_doc_url: {
    tool: "get_doc",
    verb: "get",
    note: "`get_doc` already returns the public URL in its response.",
  },
  create_standard: {
    tool: "create_doc",
    verb: "create",
    note: "Use `create_doc({ title, sections, docType: 'standard', description? })` instead.",
  },
  update_doc_status: {
    tool: "update_doc",
    verb: "update",
    note: "Use `update_doc({ ref, status })` with a canonical doc ref.",
  },
  update_doc_title: {
    tool: "update_doc",
    verb: "update",
    note: "Use `update_doc({ ref, title })` with a canonical doc ref.",
  },
  update_standard: {
    tool: "update_section",
    verb: "update",
    note: "Use `update_section({ ref })` to apply prose edits, or `propose_standard_change` to record a reviewer-bound revision.",
  },

  // ── decisions ──
  add_draft_decision: {
    tool: "create_decision",
    verb: "create",
    note: "Use `create_decision({ ref, title, context })` with the parent doc's canonical ref.",
  },
  propose_decision: {
    tool: "create_decision",
    verb: "create",
    note: "Use `create_decision({ ref, title, context, status: 'candidate', options })` with the parent doc's canonical ref.",
  },
  reopen_decision: {
    tool: "update_decision",
    verb: "update",
    note: "Use `update_decision({ ref, status: 'open' })` with the decision's canonical ref.",
  },
  get_decision_impact: {
    tool: "get_doc",
    verb: "get",
    note: "Use `get_doc({ ref })` — the doc state already lists each decision and the tasks blocked by it.",
  },
  affected_by_decision: {
    tool: "search_memex",
    verb: "search",
    note: "Use `search_memex({ memex, query: 'dec-N', kind: 'standard' })` to find standards that cite a decision.",
  },

  // ── search_standards → search_memex (b-34) ──
  search_standards: {
    tool: "search_memex",
    verb: "search",
    note: "Use `search_memex({ memex, query, kind: 'standard' })` instead. `search_memex` covers Briefs, Standards, free-form documents, and Decisions in one tool; pass `kind` to restrict scope.",
  },

  // ── tasks ──
  add_draft_task: {
    tool: "create_task",
    verb: "create",
    note: "Use `create_task({ ref, title, description, acceptanceCriteria, sectionRef })` with the parent doc's canonical ref.",
  },
  update_task_status: {
    tool: "update_task",
    verb: "update",
    note: "Use `update_task({ ref, status: 'not_started' | 'in_progress' | 'complete' })` with the task's canonical ref.",
  },
  add_blocker: {
    tool: "update_task",
    verb: "update",
    note: "Use `update_task({ ref, addBlockerRef: '<canonical decision or task ref>' })` instead.",
  },
  remove_blocker: {
    tool: "update_task",
    verb: "update",
    note: "Use `update_task({ ref, removeBlockerRef: '<canonical decision or task ref>' })` instead.",
  },
  promote_task: {
    tool: "create_doc",
    verb: "create",
    note: "Use `create_doc({ docType: 'spec', title, purpose, promoteFromTaskRef: '<canonical task ref>' })` instead.",
  },
  get_ready_tasks: {
    tool: "get_doc",
    verb: "get",
    note: "Use `get_doc({ ref })` — the doc state lists every task with its blockers (an empty blocker list = ready).",
  },
  get_dependents: {
    tool: "get_doc",
    verb: "get",
    note: "Use `get_doc({ ref })` on the parent Spec — the formatted output lists dependent execution plans.",
  },

  // ── comments ──
  list_doc_comments: {
    tool: "list_comments",
    verb: "list",
    note: "Use `list_comments({ ref })` with a canonical doc ref.",
  },
  list_task_notes: {
    tool: "list_comments",
    verb: "list",
    note: "Use `list_comments({ ref, mode: 'task_notes' })` with a canonical task ref.",
  },
  list_open_questions: {
    tool: "list_comments",
    verb: "list",
    note: "Use `list_comments({ ref, types: ['question'] })` with a canonical doc ref.",
  },
  review_doc_comments: {
    tool: "list_comments",
    verb: "list",
    note: "Use `list_comments({ ref, mode: 'review' })`. Defaults to excluding agent `progress` notes.",
  },
  resolve_comment: {
    tool: "update_comment",
    verb: "resolve",
    note: "Use `update_comment({ ref, status: 'resolved', resolution })` with the comment's canonical ref.",
  },

  // ── spec lifecycle ──
  assess_phase_transition: {
    tool: "assess_spec",
    verb: "assess",
    note: "Use `assess_spec({ ref, mode: 'phase', target: 'specify' | 'build' | 'verify' | 'done' })` instead.",
  },
  assess_narrative_freshness: {
    tool: "assess_spec",
    verb: "assess",
    note: "Use `assess_spec({ ref, mode: 'narrative' })` instead.",
  },
  assess_comments_status: {
    tool: "assess_spec",
    verb: "assess",
    note: "Use `assess_spec({ ref, mode: 'comments' })` instead.",
  },
  mark_narrative_consolidated: {
    tool: "assess_spec",
    verb: "assess",
    note: "Use `assess_spec({ ref, mode: 'consolidate' })` instead.",
  },
  // b-105: legacy `assess_brief` tool name from the pre-Spec era. The new
  // canonical is `assess_spec`.
  assess_brief: {
    tool: "assess_spec",
    verb: "assess",
    note: "Use `assess_spec({ ref, mode, target? })` — same signature, renamed in b-105.",
  },

  // ── execution plans ──
  submit_execution_plan: {
    tool: "create_doc",
    verb: "create",
    note: "Use `create_doc({ docType: 'execution_plan', linkedTaskRef, title?, sections?, readinessAssessment? })` instead.",
  },
  get_execution_plan: {
    tool: "list_docs",
    verb: "list",
    note: "Use `list_docs({ docType: 'execution_plan' })`, or `get_doc({ ref })` on the plan ref directly.",
  },

  // ── codebase intelligence ──
  get_repo_overview: {
    tool: "get_repo",
    verb: null,
    note: "Use `get_repo({ repoRef })` — the response carries counts, tech stack, domains, and structural conventions.",
  },
  set_repo_domain_aliases: {
    tool: "update_repo",
    verb: null,
    note: "Use `update_repo({ repoRef, domainAliases: { domainName, aliases, description? } })` instead.",
  },
  find_symbol: {
    tool: "list_symbols",
    verb: null,
    note: "Use `list_symbols({ repoRef, query, kind?, exportedOnly?, domain? })` instead.",
  },
  get_endpoints: {
    tool: "list_symbols",
    verb: null,
    note: "Use `list_symbols({ repoRef, kind: 'endpoint', domain?, framework? })` instead.",
  },
  get_dependencies: {
    tool: "get_symbol",
    verb: null,
    note: "Use `get_symbol({ repoRef, fileId | path, include: ['dependencies'], direction? })` instead.",
  },
  get_impact: {
    tool: "get_symbol",
    verb: null,
    note: "Use `get_symbol({ repoRef, fileId | path, include: ['impact'], depth? })` instead.",
  },
  get_call_graph: {
    tool: "get_symbol",
    verb: null,
    note: "Use `get_symbol({ repoRef, symbolId, include: ['calls'], direction?, includeNoise?, limit? })` instead.",
  },
  get_file_content: {
    tool: "get_file",
    verb: null,
    note: "Use `get_file({ repoRef, fileId | path })` instead.",
  },
} as const satisfies Readonly<Record<string, RetiredToolDeclaration>>;

/** Every retired MCP tool name, as a closed literal union. */
export type RetiredToolName = keyof typeof RETIRED_TOOL_DECLARATIONS;

export const retiredToolNames: Readonly<Record<RetiredToolName, RetiredToolDeclaration>> =
  RETIRED_TOOL_DECLARATIONS;
