// b-67 t-1: single source of truth for the coding-agent tool reference.
// [per std-19] The coding-agent tool contract has one source: THIS manifest.
//
// This is the canonical, plain-data description of the coding-agent MCP tool
// surface — one entry per tool the MCP server registers. That is the server's
// `toolSpecs` array (packages/server/src/agent/tool-specs.ts) PLUS
// `list_memexes` (registered inline in mcp/tools.ts, not in toolSpecs). The
// agent-only `render_*` UI tools are NOT on MCP, so they are excluded here.
// Both surfaces consume THIS list:
//   - the server tool catalogue (tool-specs.ts) — the live MCP/agent specs.
//   - the React UI Init Prompt (packages/ui/src/utils/specInitPrompt.ts)
//     — the `MEMEX_MCP_TOOLS_REFERENCE` block pasted into coding agents.
//
// Keeping the reference here means the two surfaces can't drift apart: a
// regression test (b-67) asserts the manifest matches the live catalogue, so
// adding/removing/renaming a tool in tool-specs.ts forces a matching edit here.
//
// House style: plain data, dependency-free. No zod, no imports from the
// server package — just the names, summaries, argument signatures, and the
// phase grouping the Init Prompt renders under.
//
// `args` mirrors the Zod schema field order, with `?` on optional/defaulted
// fields. `group` mirrors the headings in the Init Prompt's
// MEMEX_MCP_TOOLS_REFERENCE: Read (any phase) → 'read', Planning phase →
// 'planning', Build phase → 'build', Comments → 'comments'.

import type { HomePhase } from './spec-readiness.js';

/** spec-511 t-7 (dec-4): one operation a tool performs. A tool is a resource plus
 *  the verbs it dispatches; when this was written every tool except `update_skill`
 *  (now `skill`) had exactly one (`facets` dispatches on a verb too, but implements only `list`). The three fields mirror the per-tool MCP annotations and the
 *  phase gate, and they are declared PER VERB because folding (t-11…t-15) puts
 *  several operations behind one tool — std-54 cl-2/cl-3 then forbid a tool whose
 *  verbs disagree on `readOnly` or `destructive`. */
export interface VerbSpec {
  // spec-464 dec-24: the phase in which this operation is IN-PHASE — its "home".
  // The phase gate at the tool seam (runToolWithSpecTraffic) refuses an
  // ahead-of-phase agent call (homePhase strictly later than the Spec's current
  // phase). Values per spec-464's Design Table 2:
  //   'specify' — decision authoring/resolution + scope-AC authoring. Allowed
  //               (with a publish nudge) one step early in draft; never a hard
  //               refuse — draft and specify share the planning toolset.
  //   'build'   — task/bridge tools, implementation-AC creation, write_qa_report
  //               (in-phase from build onward). Refused ahead (draft/specify).
  //   'verify'  — reserved; no tool homes here today (verify-class arrives via
  //               POST /api/test-events, wired server-side).
  //   null      — NEVER gated: all read-only tools, plus mutators that manage
  //               the lifecycle (update_doc / publish_spec / assess_spec /
  //               ground_spec), shape narrative (sections), park issues
  //               (register/update/resolve_issue — dec-19 gate-neutral), the
  //               emission tools (provision_ac_emission / discontinue_test_events
  //               — dec-10/11 ungated), or target non-Spec entities (clauses).
  // Both create_ac kinds are 'specify'-home (dec-10/11, resolved Option A):
  // scope AND implementation ACs are authored in specify — the specify→build
  // readiness gate requires an implementation AC per resolved decision BEFORE
  // build, so refusing them ahead of build would make that gate unsatisfiable.
  // They are never ahead-refused; only tasks + write_qa_report are build-home.
  homePhase: HomePhase;
  // The operation only reads. Rolls up to the tool's MCP `readOnlyHint`.
  readOnly: boolean;
  // The operation can irreversibly remove user data (a hard delete — the row is
  // gone and no tool brings it back). Rolls up to the tool's MCP
  // `destructiveHint`. dec-3: soft deletes with a restore path are NOT destructive.
  destructive: boolean;
}

/** What an entry declares. The tool-level annotations are NOT declared: they are
 *  derived from `verbs` below, so the manifest holds each fact once [per std-16]. */
export interface ToolManifestDeclaration {
  name: string;
  summary: string;
  args: string;
  group: 'read' | 'planning' | 'build' | 'comments';
  // spec-511 t-7 (dec-4): the operation identity. `resource` is the noun the
  // tool acts on and each key of `verbs` an operation on it — named for the
  // TARGET surface (spec-472 s-10), so an aliased call and its verb-tool
  // equivalent resolve to the same (resource, verb) once t-11…t-15 fold them
  // (ac-13). e.g. publish_spec is (spec, update): dec-7 folds publish into update.
  resource: string;
  verbs: Readonly<Record<string, VerbSpec>>;
  // spec-189 dec-6/dec-5 corollary: mutating tools whose JOB is managing the
  // assignment/role axis (or that only notify humans) are exempt from
  // auto-assignment — otherwise unassign_spec(self) would instantly undo
  // itself. Absent = false: every other mutating tool auto-assigns its caller.
  autoAssignExempt?: boolean;
  // spec-511 t-11: the argument a verb-dispatched tool reads its verb from. Absent
  // = `verb`. `notify` picks its operation by `destination` (slack | discord) —
  // spec-511 c-1 kept `channel` out because it already names the agent surface.
  verbArg?: string;
}

export interface ToolManifestEntry extends ToolManifestDeclaration {
  // std-16 / spec-156 ac-25: the MCP `readOnlyHint` annotation — true when every
  // verb reads. The server catalogue (tool-specs.ts `annotations.readOnlyHint`)
  // is asserted equal to this in the b-67 cross-check; the mutate-coverage
  // endpoint gate derives the mutating tool set from `!readOnlyHint`.
  readOnlyHint: boolean;
  // spec-511 t-7 (ac-8): the MCP `destructiveHint` annotation — true when any
  // verb is destructive. The handler annotation is asserted equal to this.
  destructiveHint: boolean;
  // spec-464 dec-24: the tool's home phase — its verbs' shared homePhase. NO gate
  // reads this any more: spec-511 t-8 moved the phase gate, the creation surface
  // and every allow-list to (tool, verb) grain (`resolveOperation` below). It
  // survives as a projection for the Init Prompt and tests, and a guard keeps a
  // tool's verbs on one homePhase so it stays truthful — a fold that mixes
  // phases (t-13's `ac`) must drop this field, not pick one.
  homePhase: HomePhase;
}

/** Roll a declaration's per-verb facts up to the per-tool annotations. */
function withToolHints(entry: ToolManifestDeclaration): ToolManifestEntry {
  const verbs = Object.values(entry.verbs);
  return {
    ...entry,
    readOnlyHint: verbs.every((v) => v.readOnly),
    destructiveHint: verbs.some((v) => v.destructive),
    homePhase: verbs[0].homePhase,
  };
}

// spec-511 t-1 (ac-17): the entries are declared `as const` so their names stay
// literal — `ToolName` below is derived from them. `satisfies` still checks every
// entry against ToolManifestDeclaration, so the shape guard is unchanged.
const TOOL_MANIFEST_ENTRIES = [
  // ── On-demand operating guidance ──────────────────────────
  {
    name: 'get_information',
    summary:
      "Fetch on-demand operating guidance. Call with no args for the topic index; call with topic='<slug>' for depth. Most operating guidance lives here (session-init prompt is intentionally tiny).",
    args: 'get_information(topic?)',
    group: 'read',
    resource: 'information',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  // ── Read (any phase) ──────────────────────────────────────
  {
    name: 'list_memexes',
    summary:
      'List the Memexes you have access to, grouped by namespace; call first when working across more than one.',
    args: 'list_memexes()',
    group: 'read',
    resource: 'memex',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'list_docs',
    // spec-521 dec-3 (ac-13): std-16 requires the summary to STATE the default in
    // words. The old summary said "active Specs" without saying that draft and done
    // were being dropped, which is how a silently narrowed answer passed for a
    // complete one.
    summary:
      "List Specs with decision/task counts and lineage. Defaults to EVERY phase - draft, specify, build, verify, done - with archived the only exclusion, and superseded Specs included. Narrow with statusIn/docType/tags.",
    args: 'list_docs(memex?, docType?, statusIn?, tags?)',
    group: 'read',
    resource: 'doc',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'get_doc',
    summary:
      'Get a document with all sections, decisions, tasks, comments, blockers, plus its public URL.',
    args: 'get_doc(ref)',
    group: 'read',
    resource: 'doc',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    // spec-263 dec-3/dec-4: the when-to-call lives in the summary, not just the
    // what — the tool meets the agent at the handoff moments (orienting on a
    // Spec, landing in a new phase).
    name: 'get_prompt',
    summary:
      "Get the handoff prompt for a Spec's current phase — the exact text the web UI's copy-prompt button produces (specify/build/verify; draft/done carry none). Call after orienting on a Spec or right after a phase transition.",
    args: 'get_prompt(ref)',
    group: 'read',
    resource: 'prompt',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'export_doc',
    summary:
      'Export a spec as lossless markdown with every comment thread expanded inline at its anchor (for paste into an external LLM/editor).',
    args: 'export_doc(ref)',
    group: 'read',
    resource: 'doc',
    verbs: { export: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'list_tasks',
    summary:
      'List tasks on a document; readyOnly returns only unblocked, not-started tasks (replaces get_ready_tasks).',
    args: 'list_tasks(ref, readyOnly?)',
    group: 'read',
    resource: 'task',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'list_comments',
    summary:
      'List comments by target, by document, or by type; mode=review/task_notes shape the output.',
    args: 'list_comments(ref, types?, mode?)',
    group: 'read',
    resource: 'comment',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'search_memex',
    summary:
      'Semantic + full-text search across Specs, Standards, docs, and Decisions in the active Memex.',
    args: 'search_memex(memex?, query, kind?, includeArchived?, includeCurrentDoc?, limit?)',
    group: 'read',
    resource: 'memex',
    verbs: { search: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'search_issues',
    summary:
      'Search Issues across the Memex (scoped to kind:issue) — cross-spec discovery of a bug/todo registered on any Spec.',
    args: 'search_issues(memex?, query, includeArchived?, limit?)',
    group: 'read',
    resource: 'issue',
    verbs: { search: { homePhase: null, readOnly: true, destructive: false } },
  },

  // ── Planning phase (draft / specify) ──────────────────────
  {
    name: 'create_doc',
    summary:
      'Create a new Spec (or other docType); optional decisions seed, promoteFromTaskRef / promoteFromIssueRef preserves lineage.',
    args: 'create_doc(memex?, title, purpose?, docType?, decisions?, promoteFromTaskRef?, promoteFromIssueRef?)',
    group: 'planning',
    resource: 'spec',
    verbs: { create: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'update_doc',
    summary:
      "Update a document's status, title, and/or tags; transitions a Spec through draft→specify→build→verify→done.",
    args: 'update_doc(ref, status?, reason?, title?, tags?, removeTags?)',
    group: 'planning',
    resource: 'spec',
    verbs: { update: { homePhase: null, readOnly: false, destructive: false } },
  },
  // spec-418 t-4: tag-catalogue curation. These manage the Memex's tag VOCABULARY
  // itself (create / rename / delete a `scope::value`/flat tag), distinct from
  // update_doc's tags/removeTags which attach an existing tag to one Spec. Thin
  // wrappers over the same tags-service functions REST calls. trafficClass null —
  // curating the shared vocabulary never drives a Spec's phase.
  // spec-511 t-11: folded from create_tag / rename_tag / delete_tag (now retired
  // aliases). The hard delete keeps its own tool [per std-54 cl-3].
  {
    name: 'tag',
    summary:
      "Tag vocabulary (`scope::value` or flat). verb create: coin a tag; refuses a case-insensitive duplicate. verb rename (+ newTag): the new name lands on every carrying Spec, or nothing changes and the reason is stated.",
    args: 'tag(verb, memex?, tag, newTag?)',
    group: 'planning',
    resource: 'tag',
    verbs: {
      create: { homePhase: null, readOnly: false, destructive: false },
      rename: { homePhase: null, readOnly: false, destructive: false },
    },
  },
  {
    name: 'tag_delete',
    summary:
      'Delete a tag from the vocabulary; it is removed from every Spec that carried it, leaving those Specs otherwise untouched. Irreversible, never blocked, one tag per call (no bulk form).',
    args: 'tag_delete(memex?, tag)',
    group: 'planning',
    resource: 'tag',
    verbs: { delete: { homePhase: null, readOnly: false, destructive: true } },
  },
  {
    name: 'add_section',
    summary:
      "Add a section; (doc, sectionType) is unique. STANDARDS pass clauses[] (one aspect each) plus a parallel clauseFacets[] verdict where a vocabulary exists; other doc types pass content. The wrong field is rejected.",
    args: 'add_section(ref, sectionType, content?, clauses?, clauseFacets?, title?, description?)',
    group: 'planning',
    resource: 'section',
    verbs: { add: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'update_section',
    summary:
      "Replace the ENTIRE markdown body of a NON-standard section (+ optional sectionType/description); for a targeted change prefer edit_section. Blocked on standards, which edit at clause grain. A collision fails readably.",
    args: 'update_section(ref, content, sectionType?, description?)',
    group: 'planning',
    resource: 'section',
    verbs: { update: { homePhase: null, readOnly: false, destructive: false } },
  },
  // spec-503: the surgical sibling of update_section. A targeted change costs
  // one oldText/newText pair, never a re-emission of the whole section body.
  {
    name: 'edit_section',
    summary:
      "Surgical find/replace inside a NON-standard section: ONE literal oldText/newText pair, so a targeted change costs no body re-emission. Zero or ambiguous matches fail naming the remedy; replaceAll replaces every hit.",
    args: 'edit_section(ref, oldText, newText, replaceAll?)',
    group: 'planning',
    resource: 'section',
    verbs: { edit: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'add_clause',
    summary:
      'Append (or insert at a position) a clause to a STANDARD section — one self-contained aspect. Standards only; the new clause gets an addressable cl-N handle.',
    args: 'add_clause(ref, body, position?, facets?, testability?)',
    group: 'planning',
    resource: 'clause',
    verbs: { add: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'edit_clause',
    summary:
      "Edit a STANDARD clause's body by its cl-N ref; the section content (the join of its clauses) regenerates. Standards only.",
    args: 'edit_clause(ref, body, facets?, testability?)',
    group: 'planning',
    resource: 'clause',
    verbs: { edit: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'delete_clause',
    summary:
      'Soft-delete a STANDARD clause by its cl-N ref; the cl-N is frozen (never reused) and siblings are not resequenced. Standards only.',
    args: 'delete_clause(ref)',
    group: 'planning',
    resource: 'clause',
    verbs: { delete: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'retitle_section',
    summary:
      "Change a section's heading (and optionally its machine key); content is untouched. A sectionType collision fails with a readable error.",
    args: 'retitle_section(ref, title, sectionType?)',
    group: 'planning',
    resource: 'section',
    verbs: { retitle: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'delete_section',
    summary:
      'Soft-delete a section (→ status=deleted); hidden from get_doc / lists / search but restorable. Remaining sections resequence to stay contiguous.',
    args: 'delete_section(ref)',
    group: 'planning',
    resource: 'section',
    verbs: { delete: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'create_decision',
    summary:
      "Create a decision on a document; status='candidate' records an agent-extracted candidate awaiting review.",
    args: 'create_decision(ref, title, context?, status?, options?, facetBallot?)',
    group: 'planning',
    resource: 'decision',
    verbs: { create: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'update_decision',
    summary:
      "Two modes: edit-in-place (title/context/resolution/chosenOptionIndex/facetBallot on any status) OR reopen (status='open' on a resolved decision). One per call; resolve_decision is the named verb for new resolutions.",
    args: 'update_decision(ref, status?, title?, context?, resolution?, chosenOptionIndex?, facetBallot?)',
    group: 'planning',
    resource: 'decision',
    verbs: { update: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'delete_decision',
    summary:
      "Soft-delete a decision (status=deleted): hidden from get_doc, default lists and UI tabs, still queryable with ?include=deleted. No hard delete - update_decision restores it. For a decision created in error (b-97).",
    args: 'delete_decision(ref)',
    group: 'planning',
    resource: 'decision',
    verbs: { delete: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'resolve_decision',
    summary:
      'Resolve a decision; may unblock waiting tasks. chosenOptionIndex marks a structured option — resolution is then optional (defaults to its label). Re-resolving updates the choice in place.',
    args: 'resolve_decision(ref, resolution?, chosenOptionIndex?, facetBallot?)',
    group: 'planning',
    resource: 'decision',
    verbs: { resolve: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'approve_candidate',
    summary:
      'Approve a candidate decision, transitioning it from status=candidate to status=open.',
    args: 'approve_candidate(ref)',
    group: 'planning',
    resource: 'decision',
    verbs: { approve: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'reject_candidate',
    summary:
      'Reject a candidate decision (→ status=rejected); the reason is preserved as the resolution.',
    args: 'reject_candidate(ref, reason)',
    group: 'planning',
    resource: 'decision',
    verbs: { reject: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'assess_spec',
    summary:
      'Run a deterministic Spec assessment: phase rubric, narrative freshness, comments survey, or consolidate.',
    args: 'assess_spec(ref, mode, target?, codeGrounding?)',
    group: 'planning',
    resource: 'spec',
    verbs: { assess: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'publish_spec',
    summary:
      "Transition a Spec out of draft (defaults to 'specify'); re-publishing is a no-op, other phase moves use update_doc.",
    args: 'publish_spec(ref, status?)',
    group: 'planning',
    resource: 'spec',
    verbs: { update: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'ground_spec',
    summary:
      'Mark a Spec code-grounded (decisions verified against current source); MCP-only, requires codebase_present. Stamps who/when as a verification badge.',
    args: 'ground_spec(ref, codebase_present)',
    group: 'planning',
    resource: 'spec',
    verbs: { ground: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    // spec-535 dec-6. homePhase: null — a Spec can become delicate at any point in
    // its life, so the flag is not phase-bound. Also deliberately absent from
    // GATED_SPEC_TOOLS (see the note at the exclusion site in checkout-gate.ts).
    name: 'set_sensitive',
    summary:
      'Flag a Spec as sensitive (contact someone before changing it) or clear the flag. Advisory only — blocks nothing; whoever sets it becomes the contact, and there is no reason field.',
    args: 'set_sensitive(ref, sensitive)',
    group: 'planning',
    resource: 'spec',
    verbs: { 'set-sensitive': { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    // spec-521 dec-5. homePhase: null — supersession is not phase-bound; a Spec can
    // be superseded at any point in its life, including after it is done.
    name: 'supersede_spec',
    summary:
      "Record that one Spec supersedes another. Non-destructive: content is still served, but reads of the superseded Spec lead with a pointer to its successor. supersededBy: null clears it; cycles refused.",
    args: 'supersede_spec(ref, supersededBy, note?)',
    group: 'planning',
    resource: 'spec',
    verbs: { supersede: { homePhase: null, readOnly: false, destructive: false } },
  },

  // ── Build phase (build) ───────────────────────────────────
  {
    name: 'create_task',
    summary:
      "Create a task (build-phase only); resolve open decisions first. Name the Spec's ACs it serves (servesAcs) and give it a checklist (acceptanceCriteria).",
    args: 'create_task(ref, title, description, acceptanceCriteria?, sectionRef?, servesAcs?, facetBallot?)',
    group: 'build',
    // spec-464 dec-7/dec-8/dec-9: tasks are home to BUILD. Refused ahead of
    // build (draft/specify) by the phase gate — which subsumes the spec-327
    // createTask service guard (that guard is removed; the seam covers it now).
    resource: 'task',
    verbs: { create: { homePhase: 'build', readOnly: false, destructive: false } },
  },
  {
    name: 'update_task',
    summary:
      'Update a task: status, title, description, acceptanceCriteria, sectionRef, servesAcs (replaces the served ACs), facetBallot (re-cast facets), add/removeBlockerRef.',
    args: 'update_task(ref, status?, title?, description?, acceptanceCriteria?, sectionRef?, servesAcs?, addBlockerRef?, removeBlockerRef?, facetBallot?)',
    group: 'build',
    resource: 'task',
    verbs: { update: { homePhase: 'build', readOnly: false, destructive: false } },
  },
  {
    name: 'delete_task',
    summary: 'Delete a task; also removes its blockers and dependencies.',
    args: 'delete_task(ref)',
    group: 'build',
    resource: 'task',
    verbs: { delete: { homePhase: 'build', readOnly: false, destructive: true } },
  },
  {
    name: 'write_qa_report',
    summary:
      "Persist a QA Report on a Spec at the build-to-verify hand-off - a reviewer-facing record of what this session changed: front-end, back-end, testing, gaps, deviations. Appends a dated version; never overwrites.",
    args: 'write_qa_report(ref, content, title?)',
    group: 'build',
    // spec-464 dec-14/15/16/17: the QA report is the build→verify hand-off and is
    // in-phase from BUILD onward (home 'build'; verify is behind-home, allowed).
    // Refused only ahead of build (draft/specify) — nothing has been built yet.
    resource: 'spec',
    verbs: { 'write-qa-report': { homePhase: 'build', readOnly: false, destructive: false } },
  },

  // ── Standards protocol (build) ────────────────────────────
  // Restored by spec-143 dec-1 (the half of spec-63 dec-6 that was blocked on
  // the standards tooling returning). Both verbs reach the in-UI drift agent
  // and MCP coding agents; the write path enforces the standards-only invariant.
  {
    // spec-511 t-11: folded from flag_drift / propose_standard_change /
    // accept_standard_change (now retired aliases).
    name: 'standard',
    summary:
      "Evolve a Standard by verb. flag-drift: the rule is right, the code drifted. propose-change: the rule is wrong — clause edits land as a `plan_revision` comment. accept-change: apply an open proposal by its ref.",
    args: 'standard(verb, ref?, observation?, decisionRef?, operations?, rationale?)',
    group: 'build',
    resource: 'standard',
    verbs: {
      'flag-drift': { homePhase: null, readOnly: false, destructive: false },
      'propose-change': { homePhase: null, readOnly: false, destructive: false },
      'accept-change': { homePhase: null, readOnly: false, destructive: false },
    },
  },
  {
    name: 'facets',
    summary:
      "Check which parts of your Standards apply to a piece of work: lists the topics they are tagged by. Cast these as the facetBallot on create_task / create_decision and Memex surfaces the governing standard sections.",
    args: 'facets(verb, memex?)',
    group: 'read',
    resource: 'facet',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },

  // ── Issues (any phase) ────────────────────────────────────
  {
    name: 'register_issue',
    summary:
      'Register a bug/todo Issue against a Spec (any phase). With NO spec_ref, persists nothing and returns a two-option assist (promote-to-Spec or a ranked list of active Specs) — no silent default home.',
    args: 'register_issue(memex?, spec_ref?, title, body, type, severity?, promote_to_spec?)',
    group: 'build',
    // spec-295 dec-2: NON-ADVANCING. An Issue is the gate-neutral parking lot —
    // raising one (a parked todo or a bug) must never auto-advance the Spec's
    // phase, on any surface. Previously 'build', which shoved a specify Spec to
    // build on capture, contradicting the "gate-neutral" framing. Issues are
    // raiseable in any phase and move nothing.
    resource: 'issue',
    verbs: { register: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'list_issues',
    summary: 'List Issues on a Spec, optionally filtered by type (bug|todo) or status.',
    args: 'list_issues(ref, type?, status?)',
    group: 'build',
    resource: 'issue',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'get_issue',
    summary: 'Get a single Issue by canonical ref (returns type, status, severity, title, body).',
    args: 'get_issue(ref)',
    group: 'build',
    resource: 'issue',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'update_issue',
    summary: "Update an Issue's title/body/severity. Status transitions go through resolve_issue.",
    args: 'update_issue(ref, title?, body?, severity?)',
    group: 'build',
    // spec-464 dec-19: GATE-NEUTRAL. An Issue is the parking lot (spec-295) —
    // its whole lifecycle (register/update/resolve) runs in any phase and moves
    // nothing. Corrects the surviving inconsistency where update/resolve_issue
    // were still 'build'-class. (convert_issue_to_task / kick_task_to_issue mint
    // or destroy a TASK, so they follow the task rules and stay 'build'.)
    resource: 'issue',
    verbs: { update: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'resolve_issue',
    summary: "Close out an Issue by setting its status to 'resolved' or 'wont_fix'.",
    args: 'resolve_issue(ref, resolution)',
    group: 'build',
    // spec-464 dec-19: GATE-NEUTRAL (see update_issue).
    resource: 'issue',
    verbs: { resolve: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'convert_issue_to_task',
    summary:
      'Down-bridge: atomically pull an open Issue into an agent Task, mint a verifying implementation AC + task_satisfies_ac link, and set the Issue → converted. Auto-resolves when the Task completes and the AC goes green.',
    args: 'convert_issue_to_task(ref)',
    group: 'build',
    resource: 'issue',
    verbs: { 'convert-to-task': { homePhase: 'build', readOnly: false, destructive: false } },
  },
  {
    name: 'kick_task_to_issue',
    summary:
      'Up-bridge (4th escalation): push an agent-impossible Task back into a human todo Issue and delete the Task. If the Task came from an issue→task conversion, reverts the origin Issue to open instead of duplicating.',
    args: 'kick_task_to_issue(ref, reason)',
    group: 'build',
    resource: 'issue',
    verbs: { 'kick-from-task': { homePhase: 'build', readOnly: false, destructive: true } },
  },

  // ── Roles + assignment (any phase) ────────────────────────
  {
    name: 'set_spec_role',
    summary:
      "Set a user's role on a Spec: editor (promote) or reviewer (demote). Independent of assignment; no last-editor lock (a Spec may hold zero editors). Defaults to editor. Identify the user by email or id.",
    args: 'set_spec_role(ref, user, role?)',
    group: 'build',
    resource: 'role',
    verbs: { set: { homePhase: null, readOnly: false, destructive: false } },
    autoAssignExempt: true,
  },
  {
    name: 'get_spec_roles',
    summary:
      "List a Spec's editors (reviewers are implicit and not enumerated) and report the caller's own resolved role. Read-only.",
    args: 'get_spec_roles(ref)',
    group: 'read',
    resource: 'role',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'assign_spec',
    summary:
      'Assign a user to a Spec (ticket-style responsibility). Idempotent; independent of role (a reviewer can be assigned). Omit user to self-assign. Identify the user by email or id.',
    args: 'assign_spec(ref, user?)',
    group: 'build',
    resource: 'role',
    verbs: { assign: { homePhase: null, readOnly: false, destructive: false } },
    autoAssignExempt: true,
  },
  {
    name: 'unassign_spec',
    summary:
      "Remove a user's assignment from a Spec. Idempotent; leaves the user's role untouched. Identify the user by email or id.",
    args: 'unassign_spec(ref, user)',
    group: 'build',
    resource: 'role',
    verbs: { unassign: { homePhase: null, readOnly: false, destructive: false } },
    autoAssignExempt: true,
  },
  {
    name: 'claim_spec',
    summary:
      "Check out a Spec for the thread you are working in, binding this coding session to it. Writes a soft presence marker - a courtesy lock, never a hard block - and returns who else holds it. Idempotent.",
    args: 'claim_spec(ref)',
    group: 'build',
    resource: 'role',
    verbs: { claim: { homePhase: null, readOnly: false, destructive: false } },
    autoAssignExempt: true,
  },
  {
    name: 'unclaim_spec',
    summary:
      "Release your checkout on a Spec — the explicit check-in. Clears your presence marker and returns the thread to the silent default. No-op if you weren't holding it.",
    args: 'unclaim_spec(ref)',
    group: 'build',
    resource: 'role',
    verbs: { unclaim: { homePhase: null, readOnly: false, destructive: false } },
    autoAssignExempt: true,
  },

  // ── Acceptance Criteria (specify + build) ─────────────────
  {
    name: 'create_ac',
    summary:
      "Create an Acceptance Criterion under a Spec. kind='scope' (manager-authored, plain-English; parent=spec) or 'implementation' (agent-spawned from a resolved Decision; technical; pass parent_decision_ref).",
    args: "create_ac(ref, kind, statement, status?, parent_decision_ref?)",
    group: 'build',
    // spec-464 dec-5/dec-6 + dec-10/11 (revised): BOTH AC kinds are authored in
    // specify. Scope ACs pin what "done" means; implementation ACs pin what
    // proves each resolved decision — and the specify→build readiness gate
    // (assess_spec + spec-391 + the create_ac coverage footer) REQUIRES an
    // implementation AC per resolved decision BEFORE the build move, so gating
    // impl-AC creation ahead of build would make that gate unsatisfiable. Home is
    // 'specify' for both kinds; no per-kind elevation.
    resource: 'ac',
    verbs: { create: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'list_acs',
    summary: 'List ACs on a Spec, optionally filtered by kind or status.',
    args: 'list_acs(ref, kind?, status?)',
    group: 'build',
    resource: 'ac',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    // spec-234: agent-facing AC-emission onboarding. Mints an ephemeral, spec-scoped
    // key AND returns the wire-it-up guidance in one call. homePhase null — it sets
    // up emission, it does not itself drive a Spec phase transition.
    name: 'provision_ac_emission',
    summary:
      "Provision AC emission for this Spec in one call: mints an ephemeral, spec-scoped key (session-only, never persist) and returns wiring guidance for the repo's test runners. No Settings detour; CI keys stay human-minted.",
    args: 'provision_ac_emission(ref)',
    group: 'build',
    resource: 'ac',
    verbs: { 'provision-emission': { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'get_ac',
    summary: 'Get a single AC by canonical ref (returns kind, status, statement).',
    args: 'get_ac(ref)',
    group: 'build',
    resource: 'ac',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'get_test_matrix',
    summary:
      "Read an AC's per-test_identifier test-event digest by ref: latest status, emission count, and PINNING/retired flags. Use to find which identifier holds an AC red before retiring an orphan.",
    args: 'get_test_matrix(ref)',
    group: 'build',
    resource: 'test-matrix',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'discontinue_test_events',
    summary:
      "Hard-delete an orphaned test_identifier on an AC - a renamed test whose stale fail pins the AC red. Removes its emissions and summary, keeping a receipt of who, when, why and the commit. Reason required. Irreversible.",
    args: 'discontinue_test_events(ref, test_identifier, reason)',
    group: 'build',
    resource: 'ac',
    verbs: { 'discontinue-events': { homePhase: null, readOnly: false, destructive: true } },
  },
  {
    name: 'update_ac',
    summary:
      "Update an AC statement by ref. Statement only - kind is fixed at creation, status moves via accept_ac / reject_ac. Refuses a criterion that already reads as satisfied; use propose_ac_supersession instead.",
    args: 'update_ac(ref, statement)',
    group: 'build',
    resource: 'ac',
    verbs: { update: { homePhase: 'specify', readOnly: false, destructive: false } },
  },
  {
    name: 'delete_ac',
    summary:
      'Hard-delete an AC by ref. FKs cascade parent links and task_satisfies_ac. Prefer reject_ac for considered-and-dismissed ACs.',
    args: 'delete_ac(ref)',
    group: 'build',
    resource: 'ac',
    verbs: { delete: { homePhase: 'specify', readOnly: false, destructive: true } },
  },
  {
    name: 'propose_ac_supersession',
    summary:
      "Propose that an acceptance criterion be superseded - for when later work REVERSES it rather than rewriting it. Nothing changes until a human accepts in the Drift Inbox. Names the superseding decision.",
    args: 'propose_ac_supersession(ref, decision_ref, proposed_statement?, rationale?)',
    group: 'build',
    resource: 'ac',
    verbs: { 'propose-supersession': { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'accept_ac_supersession',
    summary:
      "Accept an open supersession proposal: the criterion retires with its statement PRESERVED verbatim, and any replacement starts under the superseding decision with no evidence, so tests must earn its verdict anew.",
    args: 'accept_ac_supersession(ref)',
    group: 'build',
    resource: 'ac',
    verbs: { 'accept-supersession': { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'reject_ac_supersession',
    summary:
      "Decline an open supersession proposal. The criterion is untouched; only the proposal closes, resolved 'rejected'.",
    args: 'reject_ac_supersession(ref)',
    group: 'build',
    resource: 'ac',
    verbs: { 'reject-supersession': { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'override_done_gate',
    summary:
      "Close a Spec over an unaccepted supersession proposal, on the record: who, when and why, counted beside its coverage. Deciding the proposal is the ordinary path; this is the sanctioned way past the gate.",
    args: 'override_done_gate(ref, reason)',
    group: 'build',
    resource: 'ac',
    verbs: { 'override-done-gate': { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'link_ac_to_decision',
    summary:
      "Attach a parent-Decision link to an existing AC (for cross-cutting Implementation ACs spawned from multiple Decisions). Typical Decision-spawned ACs use create_ac's parent_decision_ref instead.",
    args: 'link_ac_to_decision(ac_ref, decision_ref)',
    group: 'build',
    resource: 'ac',
    verbs: { link: { homePhase: 'specify', readOnly: false, destructive: false } },
  },

  // ── Skills (spec-300) ─────────────────────────────────────
  {
    name: 'list_skills',
    summary:
      "List active Skills alphabetically: name, description, capability flags, ref - never the SKILL.md body. Pass all_memexes:true to find one across your Memexes; if it is in more than one Memex, ALWAYS ask which to use.",
    args: 'list_skills(memex?, all_memexes?)',
    group: 'read',
    resource: 'skill',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'get_skill',
    summary:
      "Read one Skill: the verbatim SKILL.md body + a table-of-contents of its auxiliary files (no inline contents). Pass path to fetch one file (binary → signed URL, text → inline); working_spec_ref meters usage.",
    args: 'get_skill(ref, working_spec_ref?, path?)',
    group: 'read',
    resource: 'skill',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'skill',
    summary:
      'Create, edit, delete, or restore a Skill: import SKILL.md files into a Memex. create: memex + skill_md (+ capabilities/files); edit: ref + skill_md/capabilities/files (new paths only); delete/restore: ref.',
    args: 'skill(verb, memex?, ref?, skill_md?, capabilities?, files?, remove_files?)',
    group: 'build',
    resource: 'skill',
    verbs: {
      create: { homePhase: null, readOnly: false, destructive: false },
      edit: { homePhase: null, readOnly: false, destructive: false },
      delete: { homePhase: null, readOnly: false, destructive: false },
      restore: { homePhase: null, readOnly: false, destructive: false },
    },
  },
  // spec-511 dec-3 (c-15, option 2): the two operations that destroy an auxiliary
  // file's bytes — removing it, or overwriting it at the same path — live apart from
  // the additive `skill` verbs, so each tool's destructiveHint tells the truth.
  {
    name: 'skill_file',
    summary:
      "Remove or overwrite a Skill's auxiliary files. Irreversible: the old bytes are gone. delete: ref + paths; replace: ref + files whose paths already exist. Add a new path with skill(verb: \"edit\").",
    args: 'skill_file(verb, ref, paths?, files?)',
    group: 'build',
    resource: 'skill-file',
    verbs: {
      delete: { homePhase: null, readOnly: false, destructive: true },
      replace: { homePhase: null, readOnly: false, destructive: true },
    },
  },

  // ── Comments (any phase) ──────────────────────────────────
  {
    name: 'add_comment',
    summary:
      'Add a comment to a section, decision, or task; type=question surfaces a knowledge gap to the user. anchorOffset anchors a geo-comment to a point in a section.',
    args: 'add_comment(ref, authorName, content, type?, referenceRef?, anchorOffset?)',
    group: 'comments',
    resource: 'comment',
    verbs: { add: { homePhase: null, readOnly: false, destructive: false } },
  },
  {
    name: 'update_comment',
    summary:
      "Update a comment; today status='resolved' resolves it with an optional resolution note.",
    args: 'update_comment(ref, status, resolution?)',
    group: 'comments',
    resource: 'comment',
    verbs: { resolve: { homePhase: null, readOnly: false, destructive: false } },
  },
  // spec-511 t-11: folded from memex__send_slack_message / memex__send_discord_message
  // (now retired aliases). The operation is chosen by `destination` (verbArg).
  {
    name: 'notify',
    summary:
      "Message a human for an AI→human handoff. destination slack: as the current user via their connected Slack (channelOrUser required). destination discord: to the org's Discord webhook channel.",
    args: 'notify(destination, memex?, channelOrUser?, text, specRef?)',
    group: 'comments',
    resource: 'notify',
    verbs: {
      slack: { homePhase: null, readOnly: false, destructive: false },
      discord: { homePhase: null, readOnly: false, destructive: false },
    },
    verbArg: 'destination',
    autoAssignExempt: true,
  },
] as const satisfies readonly ToolManifestDeclaration[];

/** spec-511 t-1 (ac-17): every tool name the MCP surface declares, as a closed
 *  literal union. Type every set, map or constant that quotes a tool name with
 *  it, so a rename or a typo fails `tsc` instead of silently narrowing a gate or
 *  dropping a tool from an allow-list. Derived — never hand-maintained [per std-16]. */
export type ToolName = (typeof TOOL_MANIFEST_ENTRIES)[number]['name'];

export const toolManifest: ToolManifestEntry[] = TOOL_MANIFEST_ENTRIES.map(withToolHints);

type ManifestLiteral = (typeof TOOL_MANIFEST_ENTRIES)[number];

/** spec-511 t-8 (dec-6, ac-16): one operation on the MCP surface, as
 *  `"<tool>:<verb>"` — the grain every gate and allow-list decides at. Derived
 *  from the manifest, so naming an operation that does not exist fails `tsc`. */
export type ToolOperation = ManifestLiteral extends infer E
  ? E extends { name: infer N extends string; verbs: infer V }
    ? `${N}:${Extract<keyof V, string>}`
    : never
  : never;

export interface ResolvedOperation {
  /** `"<tool>:<verb>"`. */
  key: ToolOperation;
  resource: string;
  verb: string;
  spec: VerbSpec;
}

const manifestByName: ReadonlyMap<string, ToolManifestEntry> = new Map(
  toolManifest.map((entry) => [entry.name, entry]),
);

/** spec-511 t-8: the operation a call performs. A single-verb tool always
 *  performs its one verb, whatever the input says; a verb-dispatched tool
 *  performs the value of its verb argument (`verb`, or the entry's `verbArg`). Null for a tool not on the manifest, or a dispatched
 *  call whose verb the tool does not declare — the caller decides how to fail. */
export function resolveOperation(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
): ResolvedOperation | null {
  const entry = manifestByName.get(toolName);
  if (!entry) return null;
  const verbs = Object.keys(entry.verbs);
  const verb = verbs.length === 1 ? verbs[0] : input[verbArgOf(toolName)];
  if (typeof verb !== 'string' || !Object.hasOwn(entry.verbs, verb)) return null;
  return {
    key: `${toolName}:${verb}` as ToolOperation,
    resource: entry.resource,
    verb,
    spec: entry.verbs[verb],
  };
}

/** spec-511 t-11: the argument `toolName` reads its verb from — `verb` unless the
 *  manifest entry names another (`notify` → `destination`). */
export function verbArgOf(toolName: string): string {
  return manifestByName.get(toolName)?.verbArg ?? 'verb';
}

/** spec-511 t-8: every operation a tool declares, as `"<tool>:<verb>"` keys. */
export function operationsOf(toolName: string): ToolOperation[] {
  const entry = manifestByName.get(toolName);
  if (!entry) return [];
  return Object.keys(entry.verbs).map((verb) => `${toolName}:${verb}` as ToolOperation);
}
