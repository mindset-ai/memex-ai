import type { SpecPhase } from "@memex/shared";
import { BASE_SCAFFOLD, toScaffoldGrounding } from "@memex/shared";
import { getDoc } from "../services/documents.js";
import { listDecisions } from "../services/decisions.js";
import { listTasks } from "../services/tasks.js";
import { reviewDocComments } from "../services/comments.js";
import { listDriftInbox, type DriftInboxRow } from "../services/drift-inbox.js";
import { listStandards } from "../services/standards.js";
import { listSkills } from "../services/skills/skills-service.js";
import { listMemexIssues } from "../services/issues-list.js";
import { buildChildRef, buildDocRef, memexSlugsById } from "../mcp/refs.js";
import { phaseFromStatus } from "../formatting/formatters.js";
import {
  filterOrgBlocksForMemex,
  listScaffoldAdditions,
  resolveScaffoldOwner,
} from "../services/scaffold-additions.js";
import { NotFoundError } from "../types/errors.js";

export type DocumentContext = {
  context: string;
  phase: SpecPhase;
  // spec-482 dec-10: the doc's canonical ref (`namespace/memex/specs/spec-N`). The
  // landing route turns it into the Spec's public URL (`${APP_BASE_URL}/${docRef}`)
  // to inject as the copyable Spec URL in the disconnected connect-handoff card, so
  // the agent copies a REAL URL, never one it invented. Optional: only the real
  // per-doc context (buildDocumentContext) sets it; the doc-less contexts (drift,
  // scaffold, standards, issues, skills) omit it.
  docRef?: string;
};

/**
 * Map a raw doc status (legacy + canonical Spec phases) onto the
 * five-element SpecPhase enum. sol-4 (spec-368): the derivation is now the
 * shared `phaseFromStatus` in `../formatting/formatters.ts` — the duplicate
 * switch that used to live here is gone. The one difference this wrapper keeps
 * is the non-Spec fallback: where the shared helper returns `null` for an
 * unrecognised status, the agent context defaults to `'specify'` (a generic
 * prompt shape), so the behaviour is byte-identical to before.
 */
function statusToPhase(status: string): SpecPhase {
  return phaseFromStatus(status) ?? "specify";
}

/**
 * Fetches full document state and serializes it into structured text
 * for inclusion in the agent's system prompt. Also returns the Spec phase
 * derived from the doc's `status` so the caller can pick the right
 * per-phase prompt (b-33: phases/ refactor).
 *
 * Refs over UUIDs: the agent-facing context leads with canonical refs
 * (e.g. `mindset-prod/memex/briefs/b-68/sections/s-1`) and intentionally
 * omits row UUIDs. The MCP tool boundary rejects UUIDs and the agent's
 * mutation-protocol skill already tells it the same — showing UUIDs here
 * contradicts both and pushes the agent into trial-and-error ref construction.
 */
export async function buildDocumentContext(
  memexId: string,
  docId: string,
): Promise<DocumentContext> {
  const [doc, allDecisions, allTasks, openComments, slugs] = await Promise.all([
    getDoc(memexId, docId),
    listDecisions(memexId, docId),
    listTasks(memexId, docId),
    reviewDocComments(memexId, docId),
    memexSlugsById(memexId),
  ]);

  if (!slugs) {
    // Defensive — memexId came from authorized middleware, so this can only
    // fire if the memex row vanished mid-request. Surface a clear error
    // rather than emitting a half-formed ref the agent will mis-use.
    throw new NotFoundError(`Memex ${memexId} not found`);
  }

  const docRef = buildDocRef(slugs, doc);
  const sectionsSorted = [...doc.sections].sort((a, b) => a.seq - b.seq);

  const lines: string[] = [];

  // Document header — lead with the canonical ref. Handle/Type/Status stay
  // as human-readable cues; UUID drops out (see fn-level comment).
  lines.push(`# Document: ${doc.title}`);
  lines.push(`Ref: ${docRef}`);
  lines.push(`Handle: ${doc.handle} | Type: ${doc.docType} | Status: ${doc.status}`);
  lines.push("");

  // ## Refs — a copy-pasteable enumeration of every mutable canonical ref
  // the agent might need. Eliminates the "concatenate the path yourself"
  // step that was the proximate cause of the b-68 ref loop.
  lines.push("## Refs");
  lines.push(`Doc: ${docRef}`);
  if (sectionsSorted.length > 0) {
    lines.push("Sections:");
    for (const s of sectionsSorted) {
      const ref = buildChildRef(slugs, doc, { type: "sections", seq: s.seq });
      lines.push(`- ${ref} — ${s.title ?? s.sectionType}`);
    }
  }
  if (allDecisions.length > 0) {
    lines.push("Decisions:");
    for (const d of allDecisions) {
      const ref = buildChildRef(slugs, doc, { type: "decisions", seq: d.seq });
      lines.push(`- ${ref} — ${d.title}`);
    }
  }
  if (allTasks.length > 0) {
    lines.push("Tasks:");
    for (const t of allTasks) {
      const ref = buildChildRef(slugs, doc, { type: "tasks", seq: t.seq });
      lines.push(`- ${ref} — ${t.title}`);
    }
  }
  lines.push("");

  // Sections — heading uses the s-N handle (matches dec-/t- convention).
  lines.push("## Sections");
  for (const s of sectionsSorted) {
    lines.push(`### s-${s.seq}: ${s.title ?? s.sectionType}`);
    lines.push(s.content);
    lines.push("");
  }

  // Decisions
  if (allDecisions.length > 0) {
    lines.push("## Decisions");
    for (const d of allDecisions) {
      lines.push(`- **dec-${d.seq}**: ${d.title}`);
      lines.push(`  Status: ${d.status}`);
      if (d.context) lines.push(`  Context: ${d.context}`);
      if (d.resolution) lines.push(`  Resolution: ${d.resolution}`);
    }
    lines.push("");
  }

  // Tasks
  if (allTasks.length > 0) {
    lines.push("## Tasks");
    for (const t of allTasks) {
      lines.push(`- **t-${t.seq}**: ${t.title}`);
      lines.push(`  Status: ${t.status} | Blocked: ${t.blocked}`);
      if (t.description) lines.push(`  Description: ${t.description}`);
      if (t.blockedByDecisions.length > 0) {
        const blockers = t.blockedByDecisions.map((d) => `dec-${d.seq}`).join(", ");
        lines.push(`  Blocked by decisions: ${blockers}`);
      }
      if (t.blockedByTasks.length > 0) {
        const blockers = t.blockedByTasks.map((bt) => `t-${bt.seq}`).join(", ");
        lines.push(`  Blocked by tasks: ${blockers}`);
      }
    }
    lines.push("");
  }

  // Open comments — referenced by c-N handle (matches mutation-protocol).
  // spec-605 t-9: the criterion group is part of the same read. An open proposal on
  // one of this Spec's criteria is a comment on this Spec, so the agent is told of it.
  const acComments = openComments.acs ?? [];
  const hasOpenComments =
    openComments.sections.length > 0 ||
    openComments.decisions.length > 0 ||
    openComments.tasks.length > 0 ||
    acComments.length > 0;

  if (hasOpenComments) {
    lines.push("## Open Comments");
    for (const entry of openComments.sections) {
      lines.push(`### On s-${entry.section.seq}: ${entry.section.title ?? entry.section.sectionType}`);
      for (const c of entry.comments) {
        lines.push(`- [${c.authorName}] c-${c.seq}: ${c.content}`);
      }
    }
    for (const entry of openComments.decisions) {
      lines.push(`### On dec-${entry.decision.seq}: ${entry.decision.title}`);
      for (const c of entry.comments) {
        lines.push(`- [${c.authorName}] c-${c.seq}: ${c.content}`);
      }
    }
    for (const entry of openComments.tasks) {
      lines.push(`### On t-${entry.task.seq}: ${entry.task.title}`);
      for (const c of entry.comments) {
        lines.push(`- [${c.authorName}] c-${c.seq}: ${c.content}`);
      }
    }
    for (const entry of acComments) {
      lines.push(`### On ac-${entry.ac.seq}: ${entry.ac.statement}`);
      for (const c of entry.comments) {
        lines.push(`- [${c.authorName}] c-${c.seq}: ${c.content}`);
      }
    }
    lines.push("");
  }

  return {
    context: lines.join("\n"),
    phase: statusToPhase(doc.status),
    docRef,
  };
}

/** spec-143: bodies in the drift context are truncated so a Memex with many
 *  open items can't blow the context window. ~500 chars keeps each observation /
 *  proposal / current-rule legible while bounding total size; the agent pulls the
 *  full text with `get_doc` / `list(of: 'comments')` when it needs to act on an item. */
const DRIFT_BODY_MAX = 500;

/** spec-583 t-15: tagged tests listed per AC proposal before "+N more". */
const DRIFT_TESTS_PER_AC = 10;

function truncateBody(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= DRIFT_BODY_MAX) return trimmed;
  return `${trimmed.slice(0, DRIFT_BODY_MAX).trimEnd()}…`;
}

/**
 * spec-583 t-15 (issue-6): an AC supersession proposal, rendered as the criterion it
 * changes. Everything the person deciding needs is in the row already (spec-583 t-5,
 * t-13): the live statement, the replacement, where the change comes from, and the
 * tests that will go on reporting to the handle. Without it the agent had only the
 * comment's raw payload, and no tool in drift mode could read an AC to fill the gap.
 */
function renderAcProposal(item: DriftInboxRow, specRef: string): string[] {
  const ac = item.ac!;
  const proposalRef = `${specRef}/comments/${item.commentHandle}`;
  const acRef = `${specRef}/acs/${ac.handle}`;
  const proposal = item.proposal?.kind === "ac-supersession" ? item.proposal : null;
  const out = [
    `- AC SUPERSESSION PROPOSAL ${item.commentHandle} by ${item.authorName} — proposal ref: ${proposalRef}`,
    `  Criterion: ${ac.handle} (${ac.kind}) — ref: ${acRef}${item.doc.status === "done" ? ` — its Spec ${item.doc.handle} is closed` : ""}`,
    `  Live statement: ${ac.statement}`,
    proposal?.after
      ? `  Proposed statement: ${proposal.after}`
      : "  Proposed: retire the criterion with no replacement (it becomes superseded; the statement is kept).",
  ];
  if (item.cause) {
    out.push(
      item.cause.crossSpec
        ? `  Cause: cross-Spec decision ${item.cause.specHandle}/${item.cause.decisionHandle} — anyone in the Memex can accept it while that decision is resolved.`
        : `  Cause: same-Spec decision ${item.cause.decisionHandle}.`,
    );
  }
  if (ac.tests.length === 0) {
    out.push("  Tagged tests: No test is tagged to it yet.");
  } else {
    // Capped so one widely-tagged criterion cannot crowd out the other items. The
    // inbox orders failures first (t-5), so the cap keeps the red tests — the ones
    // most likely to assert the old statement.
    out.push("  Tagged tests (latest result; these keep reporting to the same handle after an accept):");
    for (const t of ac.tests.slice(0, DRIFT_TESTS_PER_AC)) {
      out.push(`    ${t.latestStatus} · ${t.testIdentifier ?? "(unnamed test)"}`);
    }
    const more = ac.tests.length - DRIFT_TESTS_PER_AC;
    if (more > 0) out.push(`    … +${more} more — get({ ref: '${acRef}', view: 'tests' }) lists them all`);
  }
  out.push(`  Decide it: ac_supersession({ verb: 'accept', ref: '${proposalRef}' }) or verb 'reject'.`);
  if (item.content) out.push(`  Rationale: ${truncateBody(item.content.split("~~~proposed-statement")[0] ?? "")}`);
  return out;
}

/**
 * spec-143: builds the agent context for DRIFT mode — the OPEN drift across this
 * Memex's Standards, grouped by Standard, with the ACTUAL observation / proposal
 * text the agent needs to reason about and handle each item (not just counts).
 * Reuses `listDriftInbox` (the same read the Drift Inbox UI uses) so the agent's
 * picture and the user's picture are the same set of items.
 *
 * Per Standard: the handle, title, a canonical Standard ref the agent can pass to
 * tools, the section's CURRENT rule text (the "before"), then each open item —
 * an OBSERVATION (the `drift` comment body) or a PROPOSAL (the `plan_revision`
 * body plus its proposed replacement text, the "after"). Bodies are truncated
 * (DRIFT_BODY_MAX) so the context stays bounded; the closing note tells the agent
 * how to fetch exact refs (`list(of: 'comments')` for the c-N comment ref, `get_doc` for
 * the s-N section ref) before it mutates.
 *
 * Returns `phase: 'specify'` — drift mode is not a Spec phase, but buildSystemBlocks
 * still needs a base phase to project the general orientation; the drift overlay
 * is what gives the agent its actual job. Empty when there is no open drift.
 */
export async function buildDriftContext(
  memexId: string,
): Promise<DocumentContext> {
  // 200 is the service hard cap — enough to summarize a Memex's open drift in
  // one read. The agent fetches per-item detail with its tools when it needs it.
  // The slug lookup (one query) lets us build a canonical Standard ref per group.
  const [page, slugs] = await Promise.all([
    listDriftInbox(memexId, { limit: 200 }),
    memexSlugsById(memexId),
  ]);
  const items = page.items;

  if (items.length === 0) {
    return {
      context:
        "Open drift: none. There are no open drift observations or proposed Standard changes in this Memex right now. Let the user know the Standards are clear of open drift, and offer to help if they want to flag a new drift finding or review a Standard.",
      phase: "specify",
    };
  }

  // Group by Standard (doc handle), preserving first-seen order (the service
  // returns newest-first). Carry the items themselves so we can render each
  // observation / proposal body, plus a count split for the per-standard header.
  type Group = {
    handle: string;
    title: string;
    docType: string;
    /** First section content seen for this Standard — the CURRENT rule ("before"). */
    currentRule: string | null;
    observations: number;
    proposals: number;
    items: DriftInboxRow[];
  };
  const byHandle = new Map<string, Group>();
  for (const item of items) {
    let g = byHandle.get(item.doc.handle);
    if (!g) {
      g = {
        handle: item.doc.handle,
        title: item.doc.title,
        docType: item.doc.docType,
        currentRule: null,
        observations: 0,
        proposals: 0,
        items: [],
      };
      byHandle.set(item.doc.handle, g);
    }
    if (g.currentRule === null && item.section?.content) {
      g.currentRule = item.section.content;
    }
    if (item.commentType === "plan_revision") g.proposals += 1;
    else g.observations += 1;
    g.items.push(item);
  }

  const groups = [...byHandle.values()];
  const lines: string[] = [];
  // spec-583 t-15: the queue also carries AC supersession proposals on Specs
  // (spec-566), so the count names both kinds of document honestly.
  const specGroups = groups.filter((g) => g.docType === "spec").length;
  const standardGroups = groups.length - specGroups;
  const counted = [
    standardGroups > 0 ? `${standardGroups} Standard${standardGroups === 1 ? "" : "s"}` : null,
    specGroups > 0 ? `${specGroups} Spec${specGroups === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" and ");
  lines.push(
    `Open drift: ${items.length} item${items.length === 1 ? "" : "s"} across ${counted}. The actual observation / proposal text for each item is below, grouped by document.`,
  );
  lines.push("");

  for (const g of groups) {
    const parts: string[] = [];
    if (g.observations > 0) {
      parts.push(`${g.observations} observation${g.observations === 1 ? "" : "s"}`);
    }
    if (g.proposals > 0) {
      parts.push(`${g.proposals} proposal${g.proposals === 1 ? "" : "s"}`);
    }
    // A canonical Standard ref the agent can pass straight to its tools. Falls
    // back to the bare handle if the memex row vanished mid-request (defensive —
    // memexId came from authorized middleware, so slugs are normally present).
    const standardRef = slugs
      ? buildDocRef(slugs, { docType: g.docType, handle: g.handle })
      : g.handle;
    lines.push(`## ${g.handle} "${g.title}" — ${parts.join(", ")}`);
    lines.push(`${g.docType === "spec" ? "Spec" : "Standard"} ref: ${standardRef}`);
    if (g.currentRule) {
      lines.push("Current rule (the section text drift is measured against):");
      lines.push(truncateBody(g.currentRule));
    }
    lines.push("");
    for (const item of g.items) {
      if (item.ac) {
        lines.push(...renderAcProposal(item, standardRef));
        continue;
      }
      // spec-143 i-2: each line leads with the item's c-N handle — the same ref
      // the inbox rows display — so the agent and the user name the same item
      // and the agent can act on it without a list(of: 'comments') recovery trip.
      if (item.commentType === "plan_revision") {
        lines.push(
          `- PROPOSAL ${item.commentHandle} by ${item.authorName}: ${truncateBody(item.content)}`,
        );
        if (item.proposedContent) {
          // spec-530 t-6 (ac-22): NOT truncated, unlike everything else here.
          // The cap exists so a Memex with many open items cannot blow the context
          // window, and that reasoning holds for text the agent reads ABOUT the
          // work. It does not hold for the payload the agent must reproduce
          // verbatim: cutting this does not degrade a summary, it makes the
          // operation impossible — and silently, because a cut string looks like a
          // whole one. A user watched exactly that happen: the proposal stopped
          // mid-clause after a URL and the agent refused to apply what it could not
          // read. The clause grain (dec-1) is what keeps this affordable — a
          // proposal is one aspect's worth of text now, not a 50-clause section.
          lines.push(`  Proposed new rule: ${item.proposedContent.trim()}`);
        }
      } else {
        lines.push(
          `- OBSERVATION ${item.commentHandle} by ${item.authorName}: ${truncateBody(item.content)}`,
        );
      }
    }
    lines.push("");
  }

  lines.push(
    "Each item above carries its comment ref (c-N). The Drift Inbox shows the user the same " +
      'item as "Drift #N" / "Proposed change #N" — "#N" IS c-N, so when the user (or a ' +
      "[Focus: …] prefix) says \"#2\", act on c-2 and call it \"#2\" back to them. To ACT on " +
      "an item: resolve its comment with `comment(verb: 'resolve')` using the c-N ref directly; to apply " +
      "a rule change first call `get_doc` on the Standard to read the section ref (s-N), then " +
      "`section(verb: 'update')`; record a new proposal with `standard(verb: \"propose-change\")` — each gated by " +
      "`render_confirmation` first.",
  );

  return {
    context: lines.join("\n"),
    phase: "specify",
  };
}

/**
 * spec-360 t-2 (dec-5/dec-10): build the SCAFFOLD assistant's grounding context.
 *
 * The scaffold mode is grounded DETERMINISTICALLY (not via RAG): the system
 * prompt's context block is composed from the real scaffold — the structure
 * (phases/gates/tools/buttons + the target grammar + the base-first composition
 * and two-agent-parity rules), the org's LIVE additions WITH their ids (so
 * edit/disable/delete can name a block), and the actual composed prose drawn
 * from the same projections the runtime emits (`toScaffoldGrounding`, ac-5).
 *
 * The org additions are read FRESH (uncached) here — the scaffold assistant is
 * interactive and low-frequency (not the assess_brief hot path the cache exists
 * for), and it must reflect an addition the admin saved a moment ago: the cache's
 * bus invalidation is detached/async (it awaits an orgIdForMemex lookup), so a
 * cached read can race a just-committed save and miss it. A direct read always
 * sees the committed row. The whole result rides the context block, which
 * `buildSystemBlocks` marks `cache_control: ephemeral` — paid for once per
 * session, not re-sent every turn (dec-10).
 *
 * Returns `phase: 'specify'` — scaffold mode is not a Spec phase, but
 * buildSystemBlocks still needs a base phase to project the general orientation;
 * the scaffold overlay (SCAFFOLD_AGENT_GUIDANCE) is what gives the assistant its
 * actual job.
 */
export async function buildScaffoldContext(
  memexId: string,
): Promise<DocumentContext> {
  // spec-360 follow-up: owner-aware. An org memex resolves {kind:'org'}; a
  // personal memex resolves {kind:'personal'} so the assistant sees the personal
  // owner's additions too. Additions are account-wide + this memex's scope,
  // including disabled rows so the assistant can explain (and re-enable) what is
  // currently off. Falls back to an empty set in the pathological no-owner state.
  const owner = await resolveScaffoldOwner(memexId);
  const orgBlocks = owner
    ? filterOrgBlocksForMemex(await listScaffoldAdditions(owner), memexId)
    : [];

  return {
    context: toScaffoldGrounding(BASE_SCAFFOLD, orgBlocks),
    phase: "specify",
  };
}

/**
 * spec-389 t-5 (dec-2/ac-2/ac-4): build the STANDARDS agent's grounding context.
 *
 * The standards agent's world is this Memex's Standards corpus. The context lists
 * every Standard — handle, title, section count, open-drift count, and a canonical
 * ref the agent can pass straight to `get_doc` — so it grounds answers in what
 * actually exists before claiming a fact (ac-2). It authors Standards only; the
 * surface restriction is the server-side MODE_TOOLS gate (spec-389 t-3), the
 * behaviour is STANDARDS_AGENT_GUIDANCE. Returns `phase: 'specify'` — like drift
 * and scaffold, the standards mode is not a Spec phase but buildSystemBlocks needs
 * a base phase to project the general orientation.
 */
export async function buildStandardsContext(
  memexId: string,
): Promise<DocumentContext> {
  const [standards, slugs] = await Promise.all([
    listStandards(memexId),
    memexSlugsById(memexId),
  ]);

  if (standards.length === 0) {
    return {
      context:
        "Standards: none yet. This Memex has no Standards. You author Standards, so offer to help the user start one from a rule they describe. For a from-scratch corpus (a multi-perspective review of the codebase), that needs the coding agent — hand off rather than attempt it yourself.",
      phase: "specify",
    };
  }

  const lines: string[] = [];
  lines.push(
    `Standards in this Memex: ${standards.length}. Each is listed with its handle, title, section count, and any open drift. Call \`get_doc\` on a Standard's ref to read its clauses, and \`search_memex\` (kind 'standard') to find rules by topic before authoring a new one.`,
  );
  lines.push("");
  for (const s of standards) {
    const ref = slugs
      ? buildDocRef(slugs, { docType: "standard", handle: s.handle })
      : s.handle;
    const drift =
      s.driftCount > 0
        ? ` — ${s.driftCount} open drift item${s.driftCount === 1 ? "" : "s"}`
        : "";
    // Keep this a SINGLE-line template literal: a `- `-leading literal that spans
    // ≥2 source newlines (e.g. via a broken interpolation) trips the std-15
    // prose-location drift-guard. Hoist the count suffix so the literal is one line.
    const sections = `${s.sectionCount} section${s.sectionCount === 1 ? "" : "s"}`;
    lines.push(`- ${s.handle} "${s.title}" (${sections})${drift} · ref: ${ref}`);
  }
  lines.push("");
  lines.push(
    "To author: add structure with `section(verb: 'add')` / `section(verb: 'retitle')`, edit rule text at clause grain with `clause(verb: 'add' | 'edit' | 'delete')` (Standards are clause-backed), and record a proposed rewording with `standard(verb: \"propose-change\")` — each gated by `render_confirmation` first. Navigate the reader to a clause with `render_navigate` (surface 'standard'); quote exact rule text with `render_quote`, never inline quotation marks.",
  );

  return { context: lines.join("\n"), phase: "specify" };
}

/**
 * spec-389 t-5 (dec-2/ac-2/ac-4): build the ISSUES agent's grounding context.
 *
 * The issues agent's world is this Memex's open Issues parking lot. The context
 * summarises the open issues across the whole Memex (scope 'all'), grouped by
 * their parent Spec, each with its type and a "#N" handle — so the agent and the
 * user name the same item (ac-2). It manages Issues only; the surface restriction
 * is the server-side MODE_TOOLS gate (spec-389 t-3). Returns `phase: 'specify'`.
 */
export async function buildIssuesContext(
  memexId: string,
): Promise<DocumentContext> {
  // The issues agent works across the WHOLE Memex's open issues, not just the
  // requester's assigned set — scope 'all'.
  const rows = await listMemexIssues(memexId, { scope: "all" });

  if (rows.length === 0) {
    return {
      context:
        "Open Issues: none. The parking lot is empty — there are no open Issues in this Memex right now. Offer to help the user register a new todo, or triage Issues once there are some. You manage Issues only; when something needs a Spec, hand off to the New Spec flow.",
      phase: "specify",
    };
  }

  // Group by parent Spec, preserving first-seen (freshest-first) order.
  type Group = { handle: string; title: string; rows: typeof rows };
  const bySpec = new Map<string, Group>();
  for (const r of rows) {
    let g = bySpec.get(r.spec.handle);
    if (!g) {
      g = { handle: r.spec.handle, title: r.spec.title, rows: [] };
      bySpec.set(r.spec.handle, g);
    }
    g.rows.push(r);
  }

  const groups = [...bySpec.values()];
  const lines: string[] = [];
  lines.push(
    `Open Issues: ${rows.length} item${rows.length === 1 ? "" : "s"} across ${
      groups.length
    } Spec${groups.length === 1 ? "" : "s"}, grouped by Spec below. Each issue leads with its #N handle (issue-N on its Spec) and type.`,
  );
  lines.push("");
  for (const g of groups) {
    lines.push(`## ${g.handle} "${g.title}"`);
    for (const r of g.rows) {
      lines.push(`- #${r.seq} (${r.type}): ${truncateBody(r.title)}`);
    }
    lines.push("");
  }
  lines.push(
    "To act: triage with `issue(verb: 'update')`, close with `issue(verb: 'resolve')`, or promote a todo straight to a Task with `issue(verb: 'convert-to-task')` — use `get({ ref })` / `search_issues` for an issue's exact ref first, and gate every change with `render_confirmation`. When a request actually needs a Spec, do NOT create one — hand off to the New Spec flow with `render_handoff`.",
  );

  return { context: lines.join("\n"), phase: "specify" };
}

/**
 * spec-300 t-15 (dec-23, ac-51): build the SKILLS agent's grounding context.
 *
 * The skills agent's world is this Memex's Skills catalogue. The context lists
 * every active Skill — handle, name, capability flags, a canonical ref the agent
 * can pass straight to `get_skill`, and the one-line description it dispatches on —
 * so it grounds answers in what actually exists before curating or drafting. It
 * authors / curates Skills only; the surface restriction is the server-side
 * MODE_TOOLS gate (SKILLS_SERVER_TOOLS), the behaviour is SKILLS_AGENT_MODE_GUIDANCE.
 * Returns `phase: 'specify'` — like drift / standards / issues, the skills mode is
 * not a Spec phase but buildSystemBlocks needs a base phase to project the general
 * orientation. Mirrors buildStandardsContext.
 */
export async function buildSkillsContext(
  memexId: string,
): Promise<DocumentContext> {
  const skills = await listSkills(memexId);

  if (skills.length === 0) {
    return {
      context:
        "Skills: none yet. This Memex has no Skills. You author Skills, so offer to help the user create their first one — ask them to describe it in plain language, then draft a spec-compliant SKILL.md for their review and create it with `skill(verb: \"create\")` once they confirm.",
      phase: "specify",
    };
  }

  const lines: string[] = [];
  lines.push(
    `Skills in this Memex: ${skills.length}. Each is listed with its handle, name, capability flags, ref, and the description it dispatches on. Call \`get_skill\` on a Skill's ref to read its full SKILL.md + auxiliary-file table, and \`list(of: 'skills')\` to re-enumerate.`,
  );
  lines.push("");
  for (const s of skills) {
    const flags: string[] = [];
    if (s.capabilities.codebaseAccess) flags.push("codebase-access");
    if (s.capabilities.codeEditing) flags.push("code-editing");
    if (s.capabilities.externalTools) flags.push("external-tools");
    const caps = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
    // Keep this a SINGLE-line template literal (std-15 prose-location drift-guard).
    lines.push(`- ${s.handle} "${s.name}"${caps} · ref: ${s.ref} — ${s.description}`);
  }
  lines.push("");
  lines.push(
    "To author: draft a new Skill from the user's plain-language description and create it with `skill(verb: \"create\")`; curate an existing one with `skill` (edit / delete / restore) — the one verbed write path the manual UI and MCP share. Gate every mutation with `render_confirmation` first. Navigate the reader to a Skill with `render_navigate`; quote exact SKILL.md text with `render_quote`, never inline quotation marks. You never execute a Skill or touch code — hand off with `render_handoff` for anything outside skill authoring.",
  );

  return { context: lines.join("\n"), phase: "specify" };
}
