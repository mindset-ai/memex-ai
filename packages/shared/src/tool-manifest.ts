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
//   - formerly the React UI Init Prompt (packages/ui/src/utils/specInitPrompt.ts (deleted)
//     in spec-697) — the `MEMEX_MCP_TOOLS_REFERENCE` block pasted into coding agents.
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
  //   'specify' — decision authoring/resolution + scope-AC authoring. Never a
  //               hard refuse: specify is the first phase (spec-664 retired draft).
  //   'build'   — task/bridge tools, implementation-AC creation, write_qa_report
  //               (in-phase from build onward). Refused ahead (specify).
  //   'verify'  — reserved; no tool homes here today (verify-class arrives via
  //               POST /api/test-events, wired server-side).
  //   null      — NEVER gated: all read-only tools, plus mutators that manage
  //               the lifecycle (spec / assess_spec /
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
  // (ac-13). e.g. the retired publish_spec is (spec, update): dec-7 folds publish into update.
  resource: string;
  verbs: Readonly<Record<string, VerbSpec>>;
  // spec-189 dec-6/dec-5 corollary: mutating tools whose JOB is managing the
  // assignment/role axis (or that only notify humans) are exempt from
  // auto-assignment — otherwise spec(verb: unassign) on yourself would instantly undo
  // itself. Absent = false: every other mutating tool auto-assigns its caller.
  autoAssignExempt?: boolean;
  // spec-651: the same exemption for SOME verbs of a tool — `spec`'s assign / unassign
  // (managing the assignment axis) and claim / unclaim (the checkout, a presence axis),
  // which moved there when the `role` tool was removed. The tool's other verbs still
  // auto-assign their caller.
  autoAssignExemptVerbs?: readonly string[];
  // spec-511 t-11: the argument a verb-dispatched tool reads its verb from. Absent
  // = `verb`. `notify` picks its operation by `destination` (slack | discord) —
  // spec-511 c-1 kept `channel` out because it already names the agent surface.
  verbArg?: string;
  // spec-511 t-15: the verb a dispatched call performs when its verb argument is
  // omitted (`get` reads `content`). Absent = the verb argument is required.
  defaultVerb?: string;
  // spec-598 dec-7: the get_information topic that explains this tool's resource.
  // Setting it opts the entry into the offline guidance-reference check
  // (scripts/ci/check-guidance-refs.mjs): every call that guidance names must exist
  // in this manifest, and every topic it points to must exist. Absent = not checked.
  guidanceTopic?: string;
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
  // spec-464 dec-24's home phase lives on each VERB only. spec-511 t-8 moved the
  // phase gate, the creation surface and every allow-list to (tool, verb) grain, and
  // t-12's `issue` is the first tool whose verbs live in different phases (register /
  // update / resolve any phase, convert-to-task build), so a tool-level rollup would
  // have to pick one verb's phase and lie about the rest. It was dropped instead.
}

/** Roll a declaration's per-verb facts up to the per-tool annotations. */
function withToolHints(entry: ToolManifestDeclaration): ToolManifestEntry {
  const verbs = Object.values(entry.verbs);
  return {
    ...entry,
    readOnlyHint: verbs.every((v) => v.readOnly),
    destructiveHint: verbs.some((v) => v.destructive),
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
      "Reference documentation on Memex concepts (phases, ACs, milestones…). Call with no args for the topic index; call with topic='<slug>' for one topic's full body (session-init prompt is intentionally tiny).",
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
      "List Specs with decision/task counts and lineage. Defaults to EVERY phase - specify, build, verify, done - with archived the only exclusion, and superseded Specs included. Narrow with statusIn/docType/tags.",
    args: 'list_docs(memex?, docType?, statusIn?, tags?)',
    group: 'read',
    resource: 'doc',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    name: 'get_doc',
    // spec-625 dec-1: an AC, Issue, comment or milestone-AC ref is answered as `get`
    // answers it, so an agent holding any ref reads it on the first call.
    summary:
      'Get a document with all sections, decisions, tasks, comments, blockers, plus its public URL; a section, decision, task, AC, Issue, comment or milestone-AC ref returns just that item.',
    args: 'get_doc(ref)',
    group: 'read',
    resource: 'doc',
    verbs: { get: { homePhase: null, readOnly: true, destructive: false } },
  },
  {
    // spec-511 t-15 (dec-11): one read for every ref, folded from get_ac, get_issue,
    // get_test_matrix, export_doc and get_prompt (retired aliases). spec-651: get_spec_roles
    // and the `roles` view are gone with per-Spec roles.
    // The operation is chosen by `view` (verbArg), `content` when omitted; the
    // (view, ref kind) pairs a call may make are the server's GET_VIEWS table.
    // get_doc, list_docs and search_memex stay named (s-1's hybrid).
    name: 'get',
    // spec-590 (S14): `history` pages a milestone's history — a view on the existing
    // read, not a tool [per std-54]. spec-592 t-6 (dec-4): `burnup` reads a started
    // milestone's burn-up the same way, paged like `history`. spec-692 t-4 (dec-2):
    // `measures` reads an Outcome's measured numbers, members only; a view, not a tool.
    summary:
      "Read by canonical ref. view: content (default), tests (AC digest), export (markdown), prompt (handoff, after orienting on a Spec or a phase transition; a milestone's plan prompt), history, burnup, measures (milestones).",
    args: 'get(ref, view?, page?)',
    group: 'read',
    resource: 'ref',
    verbArg: 'view',
    defaultVerb: 'content',
    verbs: {
      content: { homePhase: null, readOnly: true, destructive: false },
      tests: { homePhase: null, readOnly: true, destructive: false },
      export: { homePhase: null, readOnly: true, destructive: false },
      prompt: { homePhase: null, readOnly: true, destructive: false },
      history: { homePhase: null, readOnly: true, destructive: false },
      burnup: { homePhase: null, readOnly: true, destructive: false },
      measures: { homePhase: null, readOnly: true, destructive: false },
    },
  },
  {
    // spec-511 t-15 (dec-12): one list for the rows a Spec or a Memex holds, folded
    // from list_tasks, list_acs, list_issues, list_comments and list_skills (retired
    // aliases). The operation is chosen by `of` (verbArg). list_docs, list_memexes
    // and search_memex stay named orient tools (s-1's hybrid, dec-12).
    name: 'list',
    // spec-590 (S14): `milestones` lists a Memex's milestones in rank order —
    // Memex-scoped like skills, a new `of` rather than a tool [per std-54].
    // spec-591 (dec-10): `stage` filters milestones by stage; with none, Done is left
    // out and counted. An argument on the existing tool, no new verb [per std-54].
    // spec-605 (dec-1): `drift` lists a Memex's open Drift Inbox, paged, with a true
    // total, Memex-scoped like skills and milestones: a new `of` [per std-54].
    // spec-599 (dec-6): `archived: true` lists only the archived milestones; without it they
    // are left out. An argument on the existing tool [per std-54].
    summary:
      "List by `of`: a Spec's tasks/acs/issues (sub-refs list the parent doc), comments, skills (all_memexes: every Memex; ask if names collide), milestones (not Done; stage, archived), or drift (open Drift Inbox, paged).",
    args: 'list(of, ref?, readyOnly?, kind?, status?, type?, types?, mode?, memex?, all_memexes?, stage?, archived?, doc?, assignee?, cursor?, limit?)',
    group: 'read',
    resource: 'list',
    verbArg: 'of',
    verbs: {
      tasks: { homePhase: null, readOnly: true, destructive: false },
      acs: { homePhase: null, readOnly: true, destructive: false },
      issues: { homePhase: null, readOnly: true, destructive: false },
      comments: { homePhase: null, readOnly: true, destructive: false },
      skills: { homePhase: null, readOnly: true, destructive: false },
      milestones: { homePhase: null, readOnly: true, destructive: false },
      drift: { homePhase: null, readOnly: true, destructive: false },
    },
  },
  {
    name: 'search_memex',
    summary:
      'Semantic + full-text search across Specs, Standards, docs, and Decisions in the active Memex; also finds a Spec by part of its title.',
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

  // ── Planning phase (specify) ──────────────────────
  {
    name: 'create_doc',
    summary:
      'Create a new Spec (or other docType); optional decisions seed, promoteFromTaskRef / promoteFromIssueRef preserves lineage.',
    args: 'create_doc(memex?, title, purpose?, docType?, decisions?, promoteFromTaskRef?, promoteFromIssueRef?)',
    group: 'planning',
    resource: 'spec',
    verbs: { create: { homePhase: null, readOnly: false, destructive: false } },
  },
  // spec-418 t-4: tag-catalogue curation. These manage the Memex's tag VOCABULARY
  // itself (create / rename / delete a `scope::value`/flat tag), distinct from
  // spec(verb: update)'s tags/removeTags which attach an existing tag to one Spec. Thin
  // wrappers over the same tags-service functions REST calls. trafficClass null —
  // curating the shared vocabulary never drives a Spec's phase.
  // spec-511 t-11: folded from create_tag / rename_tag / delete_tag (now retired
  // aliases). The hard delete keeps its own tool [per std-54 cl-3].
  {
    name: 'tag',
    summary:
      "Tag vocabulary (`scope::value` or flat). create: coin a tag; refuses a case-insensitive duplicate. rename (+ newTag): lands on every carrying Spec, or nothing changes. archive / restore: out of pickers; Specs keep it.",
    args: 'tag(verb, memex?, tag, newTag?)',
    group: 'planning',
    resource: 'tag',
    // spec-599 (dec-6): archive and restore are verbs on this tool, not tools (std-54 cl-1).
    // Neither is destructive: archiving keeps the tag on every Spec and its name reserved,
    // and restore undoes it in one act (cl-3). TOOL_CEILING unchanged.
    verbs: {
      create: { homePhase: null, readOnly: false, destructive: false },
      rename: { homePhase: null, readOnly: false, destructive: false },
      archive: { homePhase: null, readOnly: false, destructive: false },
      restore: { homePhase: null, readOnly: false, destructive: false },
    },
  },
  {
    name: 'tag_delete',
    summary:
      'Delete a tag no Spec carries (a typo) from the vocabulary. Irreversible, one tag per call. Refused for a tag any Spec carries (tag verb archive instead: its Specs keep it) and for a tag bound to a milestone.',
    args: 'tag_delete(memex?, tag)',
    group: 'planning',
    resource: 'tag',
    verbs: { delete: { homePhase: null, readOnly: false, destructive: true } },
  },
  // spec-511 t-12: add_section / update_section / edit_section / retitle_section /
  // delete_section fold into `section`, plus restore (dec-3, c-15). Every verb runs in
  // any phase; delete is a soft delete, so it shares the tool with the additive verbs.
  {
    name: 'section',
    summary:
      "A document's sections by verb. add (doc ref; standards: clauses[]+clauseFacets[]). update replaces the ENTIRE body; prefer edit: one oldText/newText pair, no body re-emission (replaceAll). retitle, soft delete, restore.",
    args: 'section(verb, ref, sectionType?, content?, clauses?, clauseFacets?, title?, description?, oldText?, newText?, replaceAll?)',
    group: 'planning',
    resource: 'section',
    verbs: {
      add: { homePhase: null, readOnly: false, destructive: false },
      update: { homePhase: null, readOnly: false, destructive: false },
      edit: { homePhase: null, readOnly: false, destructive: false },
      retitle: { homePhase: null, readOnly: false, destructive: false },
      delete: { homePhase: null, readOnly: false, destructive: false },
      restore: { homePhase: null, readOnly: false, destructive: false },
    },
  },
  // spec-511 t-12: folded from add_clause / edit_clause / delete_clause (now retired
  // aliases), plus restore (dec-3, c-15). Soft delete, so it shares the tool [per std-54].
  {
    name: 'clause',
    summary:
      "A STANDARD's clauses by verb. add (section ref, body, facets; position? inserts): gets a cl-N. edit (cl-N): the body. delete: soft; the cl-N is never reused. restore: back in its old place.",
    args: 'clause(verb, ref, body?, position?, facets?, testability?)',
    group: 'planning',
    resource: 'clause',
    verbs: {
      add: { homePhase: null, readOnly: false, destructive: false },
      edit: { homePhase: null, readOnly: false, destructive: false },
      delete: { homePhase: null, readOnly: false, destructive: false },
      restore: { homePhase: null, readOnly: false, destructive: false },
    },
  },
  {
    // spec-511 t-13: folded from create_decision, update_decision, delete_decision,
    // resolve_decision, approve_candidate and reject_candidate (retired aliases). Every
    // verb is a soft transition (delete is a status, restorable through update), so none
    // carries a destructiveHint and they share one tool [per std-54]. approve/reject stay
    // named verbs (spec-472 dec-7).
    name: 'decision',
    summary:
      "A decision by verb. create (doc ref, title): status='candidate' for an agent-extracted one. update: edit in place, reopen, or restore. resolve: record the choice. approve/reject: a candidate. delete: soft.",
    args: 'decision(verb, ref, title?, context?, status?, options?, resolution?, chosenOptionIndex?, reason?, facetBallot?)',
    group: 'planning',
    resource: 'decision',
    verbs: {
      create: { homePhase: 'specify', readOnly: false, destructive: false },
      update: { homePhase: 'specify', readOnly: false, destructive: false },
      delete: { homePhase: 'specify', readOnly: false, destructive: false },
      resolve: { homePhase: 'specify', readOnly: false, destructive: false },
      approve: { homePhase: 'specify', readOnly: false, destructive: false },
      reject: { homePhase: 'specify', readOnly: false, destructive: false },
    },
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
    // spec-511 t-12 (dec-8): folded from supersede_spec and override_done_gate, then
    // from update_doc and publish_spec (all retired aliases). supersede and override
    // carry lifecycle intent, so each stays a named verb [per std-54]; publish is a
    // status write, so it folds into `update` (spec-472 dec-7), and `from` keeps its
    // idempotent meaning (dec-9). homePhase: null on every verb: phase
    // moves manage the lifecycle, supersession is not phase-bound (spec-521 dec-5),
    // and override clears the done-gate whenever it blocks.
    // spec-455 t-5: place is a fourth verb, not a tool [per std-54] — a board placement
    // is relative to another Spec (after / before / top) and never takes a position or
    // key. homePhase: null — a Spec has a board place in every phase.
    // spec-589 t-3: pause / unpause / proceed are three more verbs, not a tool [per
    // std-54] — a pause sits beside the phase, so homePhase: null, and each is a write
    // (readOnly: false), which is what spec-596's write gate refuses a read-only caller
    // on. `reason` already existed, so the signature is unchanged.
    // spec-651: the `role` tool is gone with per-Spec roles. Its four surviving verbs —
    // assign / unassign (who is working on the Spec) and claim / unclaim (the checkout)
    // — move here unchanged [per std-54: verbs, not tools], and TOOL_CEILING drops
    // 37 → 36. They are exempt from auto-assignment per verb (autoAssignExemptVerbs),
    // so unassigning yourself is not undone by the call itself.
    // spec-664 dec-1: draft / ready are two more verbs, not a tool [per std-54]. Draft
    // is a flag beside the phase, like a pause, so homePhase: null; each is a write.
    // dec-3: a label only, so neither gates anything. publish_spec now retires to `ready`.
    name: 'spec',
    summary:
      "Lifecycle. update: status, title, tags (`from`). supersede (null clears). override (reason). place (after|before|top). pause|unpause|proceed (reason): stop and ask. draft|ready. (un)assign. (un)claim. attach|detach.",
    args: 'spec(verb, ref, status?, from?, title?, purpose?, section?, url?, text?, contentType?, upload?, tags?, removeTags?, supersededBy?, note?, reason?, refs?, after?, before?, top?, user?)',
    group: 'planning',
    resource: 'spec',
    verbs: {
      update: { homePhase: null, readOnly: false, destructive: false },
      supersede: { homePhase: null, readOnly: false, destructive: false },
      override: { homePhase: null, readOnly: false, destructive: false },
      place: { homePhase: null, readOnly: false, destructive: false },
      pause: { homePhase: null, readOnly: false, destructive: false },
      unpause: { homePhase: null, readOnly: false, destructive: false },
      proceed: { homePhase: null, readOnly: false, destructive: false },
      draft: { homePhase: null, readOnly: false, destructive: false },
      ready: { homePhase: null, readOnly: false, destructive: false },
      assign: { homePhase: null, readOnly: false, destructive: false },
      unassign: { homePhase: null, readOnly: false, destructive: false },
      claim: { homePhase: null, readOnly: false, destructive: false },
      unclaim: { homePhase: null, readOnly: false, destructive: false },
      // spec-660 (dec-1): assets. attach adds (or restores) and detach is a soft remove,
      // so neither is destructive and neither forces a tool of its own (std-54 cl-1,
      // cl-3): TOOL_CEILING stays. homePhase null: an asset belongs to every phase.
      attach: { homePhase: null, readOnly: false, destructive: false },
      detach: { homePhase: null, readOnly: false, destructive: false },
    },
    autoAssignExemptVerbs: ['assign', 'unassign', 'claim', 'unclaim'],
  },
  {
    // spec-590 (S14): a milestone's writes, on ONE new tool. TOOL_CEILING rose 36 → 37
    // for it: rank and order have no natural home on an existing tool, and a write
    // cannot share a read tool (std-54 cl-2, cl-5). Every verb is additive — archive
    // stamps archived_at and keeps the row — so none is destructive. homePhase null: a
    // milestone has no phase. Starting, signing off, accepting an AC and marking done
    // are people-only and have no verb. Reads ride list(of: 'milestones') and get.
    // spec-591 (dec-7): `ac` gains `covers` (replaces an AC's covering Specs) and
    // `evidence` (appends a note); still six verbs. Signing off, going back, accepting or
    // withdrawing, removing evidence, Mark done and reopen stay people-only: no verb or
    // argument does them, so TOOL_CEILING stays 37. One withdrawal rides an edit
    // (dec-14): `ac` with new words on an accepted AC withdraws its acceptance, recorded
    // with channel mcp; accepting it again still needs a person on the page.
    // spec-592 (dec-5): `pause` and `unpause` (reason; specs?) join as verbs, so
    // TOOL_CEILING stays 37 (std-54 cl-1). A pause is reversible in one act, so neither
    // is destructive (destructiveHint is per tool, cl-3); homePhase null as the rest.
    // The summary sits at the 220-character cap: it was shortened to make room.
    // spec-593 (dec-5): `reason` (spec, reason) answers the one change still needing a
    // reason for that Spec on a started milestone, through the page's own write, stamped
    // reason_added_channel mcp. A verb, not a tool: TOOL_CEILING stays 37 (std-54).
    // spec-608 (dec-1, dec-4): `remove-ac` (an AC ref; reason?) removes a milestone AC in
    // Plan; after Start the service refuses an agent and hands the step to a person on the
    // page. A soft removal (the row and its record are kept), so not destructive (cl-3).
    // `reason` also takes `section` (a need section's ref or s-N) for a need edit, in place
    // of `spec`. One more verb and one more argument: TOOL_CEILING stays 37.
    // spec-599 (dec-5, dec-6): `archive` needs a reason now, and `restore` (ref, reason) brings
    // an archived milestone back with its tag, at the bottom of the ranking. Not destructive
    // (archive keeps everything; restore undoes it). A verb: TOOL_CEILING stays 37.
    // spec-692 t-4 (dec-2; ac-1): `measure` (an AC ref, measure, reason?) gives a behaviour
    // its measure (event key, target, window) or changes its target or window with a reason,
    // through services/.ee/outcomes/measure.ts. It overwrites the measure columns, keeping
    // who, when and why, so it is not destructive (cl-3). A verb, not a tool (std-54); the
    // summary made room by shortening `references` to `refs` and pause/unpause to (un)pause.
    name: 'milestone',
    summary:
      "Milestone writes: create (title, owner, tag); update (title, owner, assignees, target, refs); ac (edits withdraw acceptance; covers, evidence); remove-ac (Plan); measure; order; rank; archive/restore; (un)pause; reason.",
    args: 'milestone(verb, memex?, ref?, title?, owner?, assignees?, target?, tag?, references?, expectedRevision?, statement?, covers?, evidence?, measure?, specs?, spec?, section?, top?, before?, after?, reason?, stage?)',
    // 'planning': milestone management is planning work, and the Init Prompt's
    // MEMEX_MCP_TOOLS_REFERENCE heading says so. Every 'planning' tool would ride
    // onto the in-app creation agent, so agent/tools.ts IN_APP_EXCLUDED_TOOLS
    // keeps this one off it, and off every other in-app surface (spec-603 t-1):
    // this Spec adds no in-app agent surface for milestones (dec-7, ac-20).
    group: 'planning',
    resource: 'milestone',
    // spec-598 dec-7: the milestones topic explains this tool; the reference check covers it.
    guidanceTopic: 'milestones',
    verbs: {
      create: { homePhase: null, readOnly: false, destructive: false },
      update: { homePhase: null, readOnly: false, destructive: false },
      ac: { homePhase: null, readOnly: false, destructive: false },
      'remove-ac': { homePhase: null, readOnly: false, destructive: false },
      measure: { homePhase: null, readOnly: false, destructive: false },
      restore: { homePhase: null, readOnly: false, destructive: false },
      order: { homePhase: null, readOnly: false, destructive: false },
      rank: { homePhase: null, readOnly: false, destructive: false },
      archive: { homePhase: null, readOnly: false, destructive: false },
      pause: { homePhase: null, readOnly: false, destructive: false },
      unpause: { homePhase: null, readOnly: false, destructive: false },
      reason: { homePhase: null, readOnly: false, destructive: false },
    },
  },

  // ── Build phase (build) ───────────────────────────────────
  {
    // spec-511 t-13: folded from create_task and update_task (retired aliases). The
    // hard delete keeps a tool of its own, task_delete, because its destructiveHint
    // must not ride on the additive verbs [per std-54].
    // spec-464 dec-7/dec-8/dec-9: tasks are home to BUILD. Refused ahead of build
    // (specify) by the phase gate — which subsumes the spec-327 createTask
    // service guard (that guard is removed; the seam covers it now).
    name: 'task',
    summary:
      "A build-phase task by verb; resolve open decisions first. create (doc ref, title, description): name the ACs it serves (servesAcs), add a checklist. update (task ref): status, fields, servesAcs (replaces), blockers.",
    args: 'task(verb, ref, title?, description?, status?, acceptanceCriteria?, sectionRef?, servesAcs?, addBlockerRef?, removeBlockerRef?, facetBallot?)',
    group: 'build',
    resource: 'task',
    verbs: {
      create: { homePhase: 'build', readOnly: false, destructive: false },
      update: { homePhase: 'build', readOnly: false, destructive: false },
    },
  },
  {
    // spec-511 t-13: was delete_task (a retired alias).
    name: 'task_delete',
    summary: 'Delete a task; also removes its blockers and dependencies.',
    args: 'task_delete(ref)',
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
    // Refused only ahead of build (specify) — nothing has been built yet.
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
      "Evolve a Standard. flag-drift: rule right, code drifted. propose-change: rule wrong; clause edits become a `plan_revision` comment. accept-change: apply a proposal. describe: set its short name and plain sentence.",
    args: 'standard(verb, ref?, observation?, decisionRef?, operations?, rationale?, reason?, shortName?, plainSummary?)',
    group: 'build',
    resource: 'standard',
    verbs: {
      'flag-drift': { homePhase: null, readOnly: false, destructive: false },
      'propose-change': { homePhase: null, readOnly: false, destructive: false },
      'accept-change': { homePhase: null, readOnly: false, destructive: false },
      // spec-669 dec-1: an additive write on a Standard — a verb, not a tool (std-54).
      describe: { homePhase: null, readOnly: false, destructive: false },
    },
  },
  {
    name: 'facets',
    summary:
      "Check which parts of your Standards apply to a piece of work: lists the topics they are tagged by. Cast them as the facetBallot on task create / decision(verb: 'create'); Memex surfaces the governing standard sections.",
    args: 'facets(verb, memex?)',
    group: 'read',
    resource: 'facet',
    verbs: { list: { homePhase: null, readOnly: true, destructive: false } },
  },

  // ── Issues (any phase) ────────────────────────────────────

  // spec-511 t-12: folded from register_issue / update_issue / resolve_issue /
  // convert_issue_to_task (now retired aliases). The reads stay their own tools
  // [per std-54 cl-2]; kick_task_to_issue stays its own tool (it hard-deletes a Task).
  // spec-295 dec-2 + spec-464 dec-19: the Issue lifecycle is GATE-NEUTRAL — register,
  // update and resolve run in any phase and move nothing. convert-to-task mints a TASK,
  // so it follows the task rule and is build-phase; the phase gate decides per verb.
  {
    name: 'issue',
    summary:
      "A Spec's Issues (bugs/todos) by verb. register (spec_ref, title, body, type): without spec_ref it persists nothing — no silent default home. update: title/body/severity. resolve. convert-to-task (build).",
    args: 'issue(verb, ref?, memex?, spec_ref?, title?, body?, type?, severity?, promote_to_spec?, resolution?)',
    group: 'build',
    resource: 'issue',
    verbs: {
      register: { homePhase: null, readOnly: false, destructive: false },
      update: { homePhase: null, readOnly: false, destructive: false },
      resolve: { homePhase: null, readOnly: false, destructive: false },
      'convert-to-task': { homePhase: 'build', readOnly: false, destructive: false },
    },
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

  // ── Acceptance Criteria (specify + build) ─────────────────
  {
    // spec-511 t-13: folded from create_ac, update_ac and link_ac_to_decision (retired
    // aliases). All three verbs are home to specify, so the in-app creation surface
    // keeps the tool (creationServerToolNames admits a tool only when EVERY verb is a
    // specify verb). spec-464 dec-5/dec-6 + dec-10/11 (revised): BOTH AC kinds are
    // authored in specify. Scope ACs pin what "done" means; implementation ACs pin what
    // proves each resolved decision — and the specify→build readiness gate (assess_spec
    // + spec-391 + the create coverage footer) REQUIRES an implementation AC per
    // resolved decision BEFORE the build move, so gating impl-AC creation ahead of build
    // would make that gate unsatisfiable. No per-kind elevation.
    name: 'ac',
    summary:
      "An acceptance criterion by verb. create (Spec ref, kind, statement): scope, or implementation with parent_decision_ref. update (AC ref): the statement, refused once verified. link: add a parent decision.",
    args: 'ac(verb, ref, kind?, statement?, parent_decision_ref?, decision_ref?)',
    group: 'build',
    resource: 'ac',
    verbs: {
      create: { homePhase: 'specify', readOnly: false, destructive: false },
      update: { homePhase: 'specify', readOnly: false, destructive: false },
      link: { homePhase: 'specify', readOnly: false, destructive: false },
    },
  },

  {
    // spec-511 t-13: was delete_ac (a retired alias). A hard delete keeps a tool of its
    // own, so its destructiveHint never rides on the additive verbs [per std-54].
    name: 'ac_delete',
    summary:
      "Hard-delete an AC by ref; FKs cascade its parent links and task links. For accidents or duplicates — retire a considered criterion with ac_supersession(verb: 'propose') instead.",
    args: 'ac_delete(ref)',
    group: 'build',
    resource: 'ac',
    verbs: { delete: { homePhase: 'specify', readOnly: false, destructive: true } },
  },

  {
    // spec-511 t-13: folded from propose_ac_supersession, accept_ac_supersession and
    // reject_ac_supersession (retired aliases). A tool of its own, not verbs of `ac`:
    // their home is null, and one off-phase verb on `ac` would drop the whole tool from
    // the in-app creation surface.
    name: 'ac_supersession',
    summary:
      "Reverse a criterion on the record, by verb. propose (AC ref, decision_ref): changes nothing yet. accept (comment ref): rewrites in place, same handle; no replacement retires it. reject: closes it. apply: both, same Spec.",
    args: 'ac_supersession(verb, ref, decision_ref?, proposed_statement?, rationale?, reason?)',
    group: 'build',
    resource: 'ac',
    verbs: {
      propose: { homePhase: null, readOnly: false, destructive: false },
      accept: { homePhase: null, readOnly: false, destructive: false },
      reject: { homePhase: null, readOnly: false, destructive: false },
      // spec-657 dec-1: a same-Spec rewording, proposed and accepted in one transaction.
      apply: { homePhase: null, readOnly: false, destructive: false },
    },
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
    // spec-511 t-13: was discontinue_test_events (a retired alias), renamed into the
    // ac_ family. Destructive, so a tool of its own [per std-54].
    name: 'ac_discontinue_events',
    summary:
      "Hard-delete an orphaned test_identifier on an AC - a renamed test whose stale fail pins the AC red. Removes its emissions and summary, keeping a receipt of who, when, why and the commit. Reason required. Irreversible.",
    args: 'ac_discontinue_events(ref, test_identifier, reason)',
    group: 'build',
    resource: 'ac',
    verbs: { 'discontinue-events': { homePhase: null, readOnly: false, destructive: true } },
  },

  // ── Skills (spec-300) ─────────────────────────────────────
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
  // spec-511 t-12: folded from add_comment / update_comment (now retired aliases).
  {
    name: 'comment',
    summary:
      "Comment by verb. add: on a section, decision or task; type=question asks the user, anchorOffset anchors it in a section. resolve: close one by ref. assign (user: a member) / unassign: set or clear its one owner.",
    args: 'comment(verb, ref, authorName?, content?, type?, referenceRef?, anchorOffset?, status?, resolution?, user?)',
    group: 'comments',
    resource: 'comment',
    verbs: {
      add: { homePhase: null, readOnly: false, destructive: false },
      resolve: { homePhase: null, readOnly: false, destructive: false },
      assign: { homePhase: null, readOnly: false, destructive: false },
      unassign: { homePhase: null, readOnly: false, destructive: false },
    },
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
  const verb = verbs.length === 1 ? verbs[0] : (input[verbArgOf(toolName)] ?? entry.defaultVerb);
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

/** spec-651: is this call exempt from traffic-driven auto-assignment? A tool may be
 *  exempt whole (`autoAssignExempt`, e.g. `notify`) or for some verbs only
 *  (`autoAssignExemptVerbs`, e.g. `spec`'s assign / unassign / claim / unclaim). */
export function isAutoAssignExempt(toolName: string, input: Readonly<Record<string, unknown>>): boolean {
  const entry = manifestByName.get(toolName);
  if (!entry) return false;
  if (entry.autoAssignExempt === true) return true;
  const verb = resolveOperation(toolName, input)?.verb;
  return verb !== undefined && (entry.autoAssignExemptVerbs ?? []).includes(verb);
}
