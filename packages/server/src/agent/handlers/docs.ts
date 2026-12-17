// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import { afterCommit } from "../../services/after-commit.js";
import { assertMilestonesEnabled } from "../../services/milestones/switch.js";
// spec-593 t-4: the spec update hint reaches pending-reasons through the barrel (s-3 §4).
import { readPendingForSpec, type PendingForSpec } from "../../services/milestones/index.js";
import {
  z,
} from "zod";
import { boundRenderedList } from "../../mcp/response-budget.js";
import { docUrl, formatResolvedChild } from "../../formatting/formatters.js";
import { createdPageLink } from "./created-page-link.js";
import {
  buildChildRef,
  buildDocRef,
  memexSlugsById,
} from "../../mcp/refs.js";
import {
  createDocDraft,
  listDocs,
  decisionCountsByDoc,
  taskCountsByDoc,
  getDoc,
  updateDocStatus,
  updateDocTitle,
  DOC_STATUSES,
  promoteToSpec,
} from "../../services/documents.js";
import { successorHandlesByDoc } from "../../services/supersession.js";
import { latestPauseByDoc, type PauseInfo } from "../../services/spec-pause.js";
import { CREATED_PAGE_PROSE, PAUSED_LIST_PROSE } from "@memex/shared";
import {
  listDecisions,
} from "../../services/decisions.js";
import {
  listTopics,
  fetchTopic,
} from "../../services/guidance.js";
import {
  listTasks,
  getTask,
} from "../../services/tasks.js";
import {
  markIssuePromoted,
} from "../../services/issues.js";
import {
  applyTagString,
  archivedTagNameReserved,
  findTagCI,
  removeTagString,
  listDocTags,
  parseTagInput,
  formatTag,
  type ParsedTag,
} from "../../services/tags.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  formatSpecList,
  formatPromotedSpec,
  formatStandard,
  renderStandardSectionBody,
  formatTerseSpecPhase,
} from "../../formatting/formatters.js";
import {
  getStandard,
} from "../../services/standards.js";
import {
  formatSkillCatalogueAppendix,
} from "../../services/skills/skill-catalogue.js";
import {
  buildDocExportForm,
} from "../../services/doc-export.js";
// spec-448 t-5: per-user "last-seen version" marker, stamped by mutating doc
// handlers only (ac-8, ac-37) — get_doc (a read) never calls into this.
import {
  upsertDocView,
} from "../../services/docViews.js";
import {
  HANDOFF_BUTTON_BY_PHASE,
  GET_PROMPT_PROSE,
  type Phase,
  compareBoardOrder,
} from "@memex/shared";
import type { DocSummary } from "../../types/index.js";
import {
  formatState,
  fullDocState,
} from "./doc-state.js";
import {
  handoffInterpolationContext,
} from "./guidance-envelope.js";
import { itemButtonAdditions, servedProcedure } from "./served-procedure.js";
import { parseRef } from "../../services/refs.js";
import { ITEM_CONTENT_VIEWS, kindOf } from "./item-content-views.js";
import { assetsBlock } from "./assets.js";
import {
  type ReadView,
  MEMEX_DESC,
  VERBOSE_FIELD,
  isDocLikeKind,
  reqCtx,
  resolveRefArg,
  type ToolCtx,
  type ToolSpec,
} from "./tool-contract.js";

// spec-448 t-5 (ac-8, ac-37): mutating a doc counts as "seeing" it — advance the
// caller's doc_views marker to the doc's current version so a self-authored
// change is never reported back to them as a stale catch-up banner. Advisory,
// mirroring routes/documents.ts' posture: swallow failures, a marker write must
// never break the tool's real response. get_doc (a read) deliberately never
// calls this.
async function stampDocViewFromMcp(
  memexId: string,
  docId: string,
  version: number,
  ctx: ToolCtx,
): Promise<void> {
  try {
    await upsertDocView(
      { userId: ctx.userId, docId, memexId, version, channel: ctx.channel ?? "mcp" },
      reqCtx(ctx),
    );
  } catch {
    // best-effort only.
  }
}

// spec-593 t-4 (dec-5; ac-21): what a pending change did, as the hint line says it.
const HINT_WHAT: Readonly<Record<PendingForSpec["change"]["kind"], string>> = {
  spec_left: "left",
  spec_joined: "joined",
  spec_archived: "was archived on",
};

/**
 * spec-593 t-4 (dec-5; ac-21) — after a `spec update`'s tag writes have committed, one line
 * per In progress / Sign off milestone where THIS Spec now has a change needing a reason
 * (none for Plan or Done, none with Milestones off: readPendingForSpec answers [] there).
 * The hint lives here, in the handler, never in services/tags.ts, which keeps exactly its
 * three calls into the milestone module (std-55 cl-3). The read is an ordinary
 * pending-reasons call under its own runWithMemexId, outside the tag write's transaction
 * (std-36). Advisory (std-53): on a throw afterCommit logs the error object (std-14) and
 * the response is byte-identical to the one without a hint. The lines name the MCP
 * `milestone` verb, so they ride the MCP surface only: the in-app agent has no such tool.
 */
async function pendingReasonHint(ctx: ToolCtx, memexId: string, specId: string, slugs: { namespace: string; memex: string }): Promise<string> {
  if ((ctx.channel ?? "mcp") !== "mcp") return "";
  const read = await afterCommit("spec update pending-reason hint", () => readPendingForSpec(memexId, specId));
  if (!read.ok || read.value.length === 0) return "";
  const lines = read.value.map(({ milestoneHandle: ms, change }) => {
    const ref = buildDocRef(slugs, { docType: "milestone", handle: ms });
    return (
      `${change.specHandle} ${HINT_WHAT[change.kind]} ${ms} after Start. Give a reason with ` +
      `\`milestone(verb: 'reason', ref: '${ref}', spec: '${change.specHandle}', reason)\`.`
    );
  });
  return `\n\n${lines.join("\n")}`;
}

/**
 * spec-599 (ac-11): refuse the call up front when any tag it adds names an archived tag
 * (case-insensitively, as applyTagString resolves it), with applyTagString's own refusal.
 * A malformed tag string is refused here too, by the same parse. One lookup per tag named.
 */
async function refuseArchivedTags(memexId: string, raws: readonly string[]): Promise<void> {
  for (const raw of raws) {
    const { scope, value } = parseTagInput(raw);
    const existing = await findTagCI(memexId, scope, value);
    if (existing?.archivedAt) throw archivedTagNameReserved();
  }
}

// spec-511 t-12 (dec-8): the body of the retired update_doc, now
// spec(verb: "update"). It serves every doc-like kind, as update_doc did — a
// Standard's tags and a document's title included. (spec-664: the publish_spec alias
// now reaches the `ready` verb instead — draft is a flag, not a phase.)
export async function updateDocVerb(
  input: Record<string, unknown>,
  ctx: ToolCtx,
): Promise<string> {
  const ref = input.ref as string;
  const status = input.status as string | undefined;
  const title = input.title as string | undefined;
  const tagsToAdd = input.tags as string[] | undefined;
  const tagsToRemove = input.removeTags as string[] | undefined;
  const from = input.from as string | undefined;

  const hasTagWork =
    (tagsToAdd && tagsToAdd.length > 0) || (tagsToRemove && tagsToRemove.length > 0);
  if (status === undefined && title === undefined && !hasTagWork) {
    throw new ValidationError(
      'spec(verb: "update") requires at least one of: status, title, tags, removeTags.',
    );
  }
  // dec-9: `from` guards a status move, so it means nothing without one. Refused
  // before any lookup [per std-53].
  if (from !== undefined && status === undefined) {
    throw new ValidationError('spec(verb: "update") takes `from` only with a `status` to move to.');
  }
  const resolved = await resolveRefArg(ctx, ref);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `spec(verb: "update") expects a doc-level ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc: before, slugs } = resolved;
  // spec-599 (ac-11, std-53): an archived tag in `tags` would be refused by applyTagString
  // only AFTER the status and title writes below had committed, half-applying the call.
  // So each tag to add is checked first, with the same refusal and words, before any write.
  if (tagsToAdd) await refuseArchivedTags(memexId, tagsToAdd);

  // dec-9: a document already at the target status is left alone under `from`
  // (the retired publish_spec's re-publish no-op, ac-6); one anywhere other than
  // `from` is refused by updateDocStatus before anything is written.
  const statusSettled = from !== undefined && before.status === status;
  if (status !== undefined && !statusSettled) {
    // spec-122 dec-2/dec-5: thread the activity contract (WHO + HOW) onto the
    // status transition so Pulse attributes the phase move to the human +
    // surface.
    await updateDocStatus(memexId, before.id, status, {
      ctx: reqCtx(ctx),
      // spec-566 t-8 (dec-9): the service requires this for one move only —
      // leaving `done` — and refuses, typed, without it.
      reason: input.reason as string | undefined,
      expectedStatus: from,
    });
    // spec-219 Phase 2 (sole-author): the transition guidance (assess_spec
    // tip + coverage nudge) is owned by composeGuidanceEnvelope; signal the
    // transition, don't author it here.
    if (ctx.footerSlot) {
      ctx.footerSlot.signal = {
        kind: "doc_transition",
        beforeStatus: before.status,
        target: status,
        docType: before.docType,
      };
    }
  }
  if (title !== undefined) {
    await updateDocTitle(memexId, before.id, title);
  }
  // Tag writes route through the tags service (never raw inserts): applyTagString
  // handles create-or-pick + per-scope mutual exclusivity; removeTagString resolves
  // the existing tag and drops the link (no-op if absent). Attribution: the link's
  // added_by is ctx.userId (mirrors the assign handler), and reqCtx carries the
  // actor (actorUserId, plus actorName where the surface knows it; the tags service
  // resolves it otherwise) and the channel onto the bus event → activity_log, so the
  // row is never unattributed (std-32 cl-8; spec-590 t-5 — this was `{channel,
  // userId}`, and userId is not a RequestCtx field). spec-156 ac-19: the channel
  // follows the invoking surface (`in_app_agent` for the in-app agent), defaulting
  // to `mcp`, as reqCtx does.
  const tagCtx = reqCtx(ctx);
  const appliedTags: string[] = [];
  const removedTags: string[] = [];
  // spec-590 t-8 (ac-35, std-53): a tag that made the Spec join a milestone whose
  // post-commit placement failed comes back with a warning; the tag stands.
  const placementWarnings: string[] = [];
  if (tagsToAdd) {
    for (const raw of tagsToAdd) {
      const tag = await applyTagString(tagCtx, memexId, before.id, raw, ctx.userId);
      appliedTags.push(formatTag(tag));
      if (tag.placementWarning) placementWarnings.push(tag.placementWarning);
    }
  }
  if (tagsToRemove) {
    for (const raw of tagsToRemove) {
      const tag = await removeTagString(tagCtx, memexId, before.id, raw);
      if (tag) removedTags.push(formatTag(tag));
    }
  }

  // spec-448 t-5 (ac-8, ac-37): this handler mutated the doc (status/title/
  // tags), so stamp the caller's doc_views marker. `before.version` is the
  // doc's current version — none of status/title/tag writes touch
  // `documents.version` (only cutVersion does), so no re-fetch is needed.
  await stampDocViewFromMcp(memexId, before.id, before.version, ctx);

  // One-line summary of any tag mutation, shared by both response shapes so
  // the agent learns what landed without a follow-up get_doc.
  const tagParts: string[] = [];
  if (appliedTags.length > 0) tagParts.push(`tagged ${appliedTags.join(", ")}`);
  if (removedTags.length > 0) tagParts.push(`removed ${removedTags.join(", ")}`);
  const tagSuffix = tagParts.length > 0 ? ` (${tagParts.join("; ")})` : "";
  // After the outcome line, never instead of it (std-53 cl-3); absent when clean (cl-7).
  // spec-593 t-4: after the warnings, and only after tag work; "" when nothing asks.
  const warningTail =
    placementWarnings.map((w) => `\n\n${w}`).join("") +
    (hasTagWork ? await pendingReasonHint(ctx, memexId, before.id, slugs) : "");

  if (ctx.verbose) {
    const state = await fullDocState(memexId, before.id);
    const url = await ctx.workspaceUrl(memexId);
    // spec-219 Phase 2 (sole-author): the transition guidance is signalled
    // above; composeGuidanceEnvelope authors it. `tagSuffix` is a FACT
    // (result-reporting), so it rides the body, not the footer.
    const body = await formatState(url, state, ctx);
    return (tagSuffix ? `${body}\n${tagSuffix.trim()}` : body) + warningTail;
  }
  const fresh = await getDoc(memexId, before.id);
  // Per dec-1: on a status change include the deterministic phase header so
  // the agent learns the new "Allowed now" without another assess_spec.
  const phaseLine =
    status !== undefined && fresh.docType === "spec"
      ? formatTerseSpecPhase(fresh.status)
      : null;
  const phaseSuffix = phaseLine ? ` ${phaseLine}` : "";
  const freshRef = buildDocRef(slugs, fresh);
  if (statusSettled && title === undefined && !hasTagWork) {
    return `ref: ${freshRef} is already "${fresh.status}" — nothing changed.${phaseSuffix}`;
  }
  return `ref: ${freshRef} updated.${tagSuffix}${phaseSuffix}${warningTail}`;
}

/** Board order for Spec summaries; a summary without a key (never a Spec, by the
 *  database CHECK) sorts last rather than throwing. */
function byBoardOrder(a: DocSummary, b: DocSummary): number {
  if (a.boardKey == null || b.boardKey == null) {
    return a.boardKey == null ? (b.boardKey == null ? 0 : 1) : -1;
  }
  return compareBoardOrder({ boardKey: a.boardKey, id: a.id }, { boardKey: b.boardKey, id: b.id });
}

/** spec-625 dec-1: the view `get` answers an item ref with (AC, Issue, comment,
 *  milestone AC), read from the table both tools share. A ref that does not parse
 *  returns undefined and meets resolveRefArg's own error (the UUID refusal included). */
function getContentViewFor(ref: string): ReadView | undefined {
  const parsed = parseRef(ref);
  return parsed.ok ? ITEM_CONTENT_VIEWS[kindOf(parsed.ref)] : undefined;
}

export const docsTools: ToolSpec[] = [
  {
    name: "get_information",
    annotations: { title: "Memex reference docs", readOnlyHint: true, destructiveHint: false },
    description:
      "Reference documentation on Memex concepts: the phases, acceptance criteria and how tests are tagged to them (AC emission), decisions vs tasks, milestones, and more. The session-init prompt is intentionally minimal; the depth lives here. " +
      "Call with no arguments to get the topic index — each entry shows when that topic applies. " +
      "Call with `topic='<slug>'` to fetch the full body of one topic, including any topic another tool's description or response names. " +
      "`topic='ac-emission'` explains how a test is tagged to an acceptance criterion during build; an untagged test leaves its criterion unverified, with no error on either side.",
    schema: {
      topic: z.string().optional().describe(
        "Slug of a topic to fetch (e.g. 'ac-emission', 'phases', 'decisions-vs-tasks'). Omit to get the topic index.",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input) {
      const topic = input.topic as string | undefined;
      if (!topic) {
        const index = await listTopics();
        if (index.length === 0) {
          return "No guidance topics published yet.";
        }
        const lines = [
          "Available guidance topics. Call get_information(topic='<slug>') to fetch one.",
          "",
        ];
        for (const t of index) {
          lines.push(`- **${t.topic}** — ${t.title}`);
          if (t.whenToRead) lines.push(`  _When to read:_ ${t.whenToRead}`);
        }
        return lines.join("\n");
      }
      const t = await fetchTopic(topic);
      return `# ${t.title}\n\n_When to read:_ ${t.whenToRead}\n\n${t.body}`;
    },
  },

  // ── Doc CRUD ──────────────────────────────────────────────
  {
    name: "list_docs",
    annotations: { title: "List documents", readOnlyHint: true, destructiveHint: false },
    // spec-521 dec-3 (ac-6, ac-8, ac-13): the default is EVERY phase, with archived
    // the only exclusion, and the response states what it withheld. The old default
    // was a hardcoded specify/build/verify whitelist that silently dropped every
    // draft-phase and done Spec — so "what Specs tagged `testbash` mention login?" returned
    // nothing and nothing said the set had been narrowed. The wrong answer looked
    // exactly like a right one, which is the defect this fixes; the narrow filter was
    // never the problem, its INVISIBILITY was.
    description:
      "List Specs in a Memex with decision/task counts and lineage. " +
      "By DEFAULT this returns Specs in EVERY phase — specify, build, verify and done — and excludes only ARCHIVED ones. Superseded Specs are included, each row carrying its successor. " +
      "The response header states how many Specs exist, how many are shown, and how many were withheld as archived, so an answer drawn from a filtered set is never mistaken for an answer drawn from all of them. " +
      "Pass `statusIn` to NARROW to particular phases (e.g. the active working set). Pass `docType` to filter by document type (defaults to 'spec'). Pass `tags` to narrow to Specs carrying the given tags — facet semantics: AND across different scopes, OR within one scope. " +
      "Specs come back in the Memex's board order, top of the board first — the one shared priority order `spec(verb: 'place')` changes (a filtered list keeps that order). Other document types are listed newest first.",
    schema: {
      memex: z.string().optional().describe(MEMEX_DESC),
      docType: z
        .string()
        .optional()
        .describe(
          "Document type filter. Defaults to 'spec'. Other values (e.g. 'standard', 'document', 'execution_plan') filter directly.",
        ),
      statusIn: z
        .array(z.string())
        .optional()
        .describe(
          "Narrow to these phases. OMIT for the default, which is every phase except archived (specify, build, verify, done). " +
            'Pass e.g. ["specify","build","verify"] for just the active working set. Archived Specs are never returned regardless of what you pass here.',
        ),
      tags: z
        .array(z.string())
        .optional()
        .describe(
          "Tag filter — array of `scope::value` (e.g. `priority::high`) or flat (e.g. `bug`) strings. " +
            "AND across distinct scopes, OR within a single scope; each flat tag is its own AND clause.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const memex = input.memex as string | undefined;
      const docTypeArg = (input.docType as string | undefined) ?? "spec";
      const tagFilter = input.tags as string[] | undefined;
      const memexId = await ctx.resolveMemex(memex);
      // spec-590 t-12 review (H1; ac-10, ac-38): milestones are listed in priority
      // order by list({ of: "milestones" }), never here — listDocs would hand back
      // their titles whatever the Milestones switch says. Switched off, this is the
      // same fixed refusal every milestone read gives, so it reveals nothing.
      if (["milestone", "milestones"].includes(docTypeArg.trim().toLowerCase())) {
        await assertMilestonesEnabled(memexId);
        throw new ValidationError(
          'list_docs does not list milestones. List them with list({ of: "milestones" }), in priority order.',
        );
      }

      // Parse each `scope::value` string into the structured ParsedTag the
      // listDocs facet filter expects (parseTagInput validates + splits on the
      // first `::`). Empty/whitespace entries throw — surfaced as a
      // ValidationError at the boundary rather than silently dropped.
      const parsedTags: ParsedTag[] | undefined =
        tagFilter && tagFilter.length > 0 ? tagFilter.map(parseTagInput) : undefined;

      // spec-521 dec-3: fetch the WHOLE set for this docType+tags ONCE, archived
      // included, then partition in memory. One query rather than a second
      // count-the-archived round trip (std-39 cl-5), and it is what lets the header
      // report honest totals — you cannot say what you withheld if you never fetched
      // it. `documents` has no index on `status`, so phase filtering was always a
      // scan of this Memex's rows; doing it in memory costs nothing extra.
      const statusNarrow = input.statusIn as string[] | undefined;
      const everything = await listDocs(memexId, {
        docType: docTypeArg,
        includeArchived: true,
        // spec-178 t-11 / dec-11 (ac-37): the MCP/agent enumeration must NOT
        // surface handhold demo specs. The REST board route omits this flag so
        // its cards still show demo specs (with the DEMO badge); only this
        // agent-facing list path opts into the exclusion.
        excludeDemo: true,
        ...(parsedTags ? { tags: parsedTags } : {}),
      });

      const archivedCount = everything.filter((d) => d.archivedAt).length;
      // spec-455 t-5 (ac-10): Specs are listed in BOARD order (board_key, then id —
      // the order the board shows), so an agent can read the order before placing
      // relative to it. Sorted here, for this list only: listDocs keeps its
      // newest-first order for the REST consumers that rely on it. Keys are never
      // rendered — the position in the list IS the order.
      const unarchived = everything.filter((d) => !d.archivedAt);
      const live = docTypeArg === "spec" ? [...unarchived].sort(byBoardOrder) : unarchived;
      const docs =
        statusNarrow && statusNarrow.length > 0
          ? live.filter((d) => statusNarrow.includes(d.status))
          : live;
      const narrowedOut = live.length - docs.length;

      // spec-300 t-7 (dec-7, ac-29): on the primary Memex orient (the default
      // spec listing), append the active Skill catalogue to this early tool
      // response — the way list_memexes appends the topic index — so the agent
      // learns skills exist without being told to look. Gated on docType 'spec'
      // (the orient call, not a filtered listing) AND on skills existing (the
      // appendix is "" otherwise). This is a shared tool spec, so the SAME
      // catalogue reaches the in-app agent and a connected coding agent (ac-29).
      const catalogue =
        docTypeArg === "spec"
          ? await formatSkillCatalogueAppendix(memexId)
          : "";

      // spec-589 t-6 (ac-18, ac-6, dec-5): the paused rows among those shown, read
      // from the row's own flag. Counted in the header, so a pause still reaches the
      // agent when the budget below drops the paused row itself. Who, when and why
      // come from ONE batched read of these ids only — none when nothing is paused
      // [std-39]. Both modes need the reason: ac-6 asks for "why" in the listing.
      const pausedShown = docs.filter((d) => d.pausedAt);
      const readPauses = () =>
        pausedShown.length > 0
          ? latestPauseByDoc(memexId, pausedShown.map((d) => d.id))
          : Promise.resolve(new Map<string, PauseInfo>());

      // spec-521 ac-8 — THE HONEST HEADER. Load-bearing, not decoration: it is the
      // actual fix for the original defect. The response states what it contains AND
      // what it is excluding, so an answer drawn from a filtered set can never again
      // look like an answer drawn from all of it. The rule generalises — any limit
      // added here later that hides a row MUST be visible in this line.
      const header = (shown: number): string => {
        const parts = [`${shown} of ${everything.length}`];
        if (pausedShown.length > 0) parts.push(PAUSED_LIST_PROSE.headerCount(pausedShown.length));
        if (archivedCount > 0) parts.push(`${archivedCount} archived, hidden`);
        if (narrowedOut > 0) {
          parts.push(`${narrowedOut} outside statusIn ${JSON.stringify(statusNarrow)}`);
        }
        if (archivedCount === 0 && narrowedOut === 0) {
          parts.push("nothing withheld");
        } else if (!statusNarrow) {
          parts.push('narrow with statusIn: ["specify","build","verify"]');
        }
        return `${docTypeArg === "spec" ? "Specs" : `${docTypeArg} docs`} in this Memex — ${parts.join("; ")}\n`;
      };

      if (ctx.verbose) {
        const url = await ctx.workspaceUrl(memexId);
        const pauses = await readPauses();
        return header(docs.length) + formatSpecList(docs, url, undefined, pauses) + catalogue;
      }

      if (docs.length === 0) {
        // Even the empty case states the totals — "no results" and "no results in
        // the slice you asked for" are different answers, and the caller needs to
        // know which one it got.
        return `${header(0)}(none)${catalogue}`;
      }
      const slugs = await memexSlugsById(memexId);
      // std-39 cl-5: two bulk GROUP BY queries for the whole page, not two per row.
      // The former per-doc listDecisions/listTasks fan-out was tolerable at ~115 rows
      // and is not at several hundred, which is exactly what widening the default set
      // produces — so the N+1 is retired here rather than multiplied.
      const docIds = docs.map((d) => d.id);
      const [decisionCounts, taskCounts, successorHandles, pauses] = await Promise.all([
        decisionCountsByDoc(memexId, docIds),
        taskCountsByDoc(memexId, docIds),
        successorHandlesByDoc(memexId, docs),
        readPauses(),
      ]);
      // spec-538 dec-5 (ac-20, ac-21) — this list grows with the number of
      // documents in the Memex, which only ever increases and which nothing
      // prunes. Measured on the default path: 467 docs x 187 chars = 88,494,
      // refused by the client and spilled to a file — on the highest-traffic
      // read of the surface. An agent calling this to orient was getting a file
      // path instead of a list.
      const head = header(docs.length);
      const entries = docs
          .map((d) => {
            const ref = slugs ? buildDocRef(slugs, d) : d.handle;
            // ac-13: a superseded Spec STAYS in the set and carries its successor, so
            // the list itself says which Specs have been replaced. Dropping them would
            // be a second silent exclusion — the accretion dec-3 rules out.
            const successor = successorHandles.get(d.id);
            const supersededSeg = successor ? ` · superseded by ${successor}` : "";
            // spec-589 t-6 (ac-18, ac-6, dec-5): a paused Spec is marked in the same
            // bracket, after supersession (the order the response header lines take),
            // with a short reason. A flag with no journal row still shows the pause.
            const pausedSeg = d.pausedAt
              ? PAUSED_LIST_PROSE.terseSegment(pauses.get(d.id)?.reason ?? "")
              : "";
            // spec-664 (ac-3): a Spec flagged draft says so beside its phase.
            const draftSeg = d.draftAt ? " · draft" : "";
            const decisionCount = decisionCounts.get(d.id) ?? 0;
            const taskCount = taskCounts.get(d.id) ?? 0;
            return `- ref: ${ref} [${d.docType}, ${d.status}${draftSeg}${supersededSeg}${pausedSeg}] "${d.title}" (${decisionCount} decisions, ${taskCount} tasks)`;
          });

      // The marker is reserved BEFORE the split, so announcing the omission
      // cannot itself push the response over the line it announces.
      // spec-589 t-6: plus room to name paused rows the cut leaves out — reserved
      // at its longest (the longest handles), since which rows fall is not known yet.
      const OMISSION_MARKER_RESERVE = 240;
      const pausedNoteReserve = PAUSED_LIST_PROSE.omittedPaused(
        pausedShown.map((d) => d.handle).sort((a, b) => b.length - a.length),
      ).length;
      const { kept, omitted } = boundRenderedList(entries, {
        reservedChars: head.length + catalogue.length + OMISSION_MARKER_RESERVE + pausedNoteReserve,
      });

      // A Memex small enough to list comfortably lists exactly as it did before
      // — same header, same lines, no marker (ac-26).
      if (omitted === 0) {
        return head + kept.join("\n") + catalogue;
      }

      // Never a silent truncation: say how many are missing and name the
      // arguments that actually narrow this call — docType, statusIn and tags
      // are real parameters on this tool, not advice invented for the message.
      const note =
        `\n… ${omitted} more not shown — this Memex holds more documents than one response can carry. ` +
        `Narrow with docType, statusIn or tags, or use search_memex.` +
        // spec-589 t-6: a cut never hides a pause — name the paused rows it dropped.
        PAUSED_LIST_PROSE.omittedPaused(
          docs.slice(kept.length).filter((d) => d.pausedAt).map((d) => d.handle),
        );
      return head + kept.join("\n") + note + catalogue;
    },
  },
  {
    name: "get_doc",
    annotations: { title: "Get document", readOnlyHint: true, destructiveHint: false },
    description:
      "Get a document, or one part of one. Given a document ref it returns the full picture: sections, decisions, tasks, comments, blockers, statuses and phase-aware guidance. " +
      "Given a DECISION, SECTION or TASK ref it returns just that part, in full and never shortened — which is how you read something a large document's response only had room to summarise. " +
      "Given an AC, ISSUE, COMMENT or milestone-AC ref it returns that item, exactly as get({ ref }) does. " +
      "The response includes the public URL — no separate get_doc_url call needed.",
    schema: {
      ref: z
        .string()
        .describe(
          "Canonical ref to a document (e.g. `mindset/main/specs/spec-N`, `mindset/main/docs/doc-N`) or to one item in it: `…/sections/s-M`, `…/decisions/dec-M`, `…/tasks/t-M`, `…/acs/ac-M`, `…/issues/issue-M`, `…/comments/c-M`, `…/milestones/ms-N/acs/ac-M`. NOT a UUID.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      // spec-625 dec-1 — an AC, Issue, comment or milestone-AC ref is answered by the
      // content view `get` uses for it, chosen from the ref's SHAPE before any lookup
      // (the view resolves the ref itself, so it resolves once [per std-39]). readAs
      // tells the envelope this is a `get` read, so it carries get's envelope and not
      // get_doc's orient overview, coverage header and activity block (ac-6).
      const delegate = getContentViewFor(ref);
      if (delegate) {
        ctx.readAs = "get";
        return delegate.handler({ ref, verbose: input.verbose }, ctx);
      }
      const resolved = await resolveRefArg(ctx, ref);
      // spec-538 dec-6 (ac-23) — a sub-ref returns THE CHILD, not an error and
      // not the parent document.
      //
      // This is what makes dec-1's truncation marker a door. It also clears the
      // 70 `expects a doc-level ref; got decision/section/task` errors (~12
      // users / 30 days) that spec-472 dec-5 identified — ahead of the redesign
      // that owns them. spec-472 dec-5 currently says a sub-ref resolves to the
      // PARENT; combined with this Spec that is a loop (the parent read is the
      // one that was truncated), so dec-6 asked for the clause to say CHILD and
      // carried the request to spec-511 dec-1 c-7.
      //
      // A child of an archived Spec still 404s: the resolver refuses it upstream
      // (spec-521 dec-2), so widening here cannot weaken that.
      if (
        resolved.entity.kind === "decision" ||
        resolved.entity.kind === "section" ||
        resolved.entity.kind === "task"
      ) {
        const childUrl = await ctx.workspaceUrl(resolved.memexId);
        // A task's blocked/READY label is derived from its blockers, which the
        // resolver does not load. Rendering the bare row would print READY for a
        // task that is actually BLOCKED — a confident lie is worse than a missing
        // field, so the blockers are fetched rather than defaulted away.
        const entity =
          resolved.entity.kind === "task"
            ? ({
                kind: "task" as const,
                row: await getTask(
                  resolved.memexId,
                  resolved.entity.row.id,
                  resolved.doc.id,
                ),
              })
            : resolved.entity;
        return formatResolvedChild(entity, resolved.doc, resolved.slugs, childUrl);
      }
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `get_doc expects a document, or a decision / section / task within one; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs } = resolved;

      if (ctx.verbose) {
        const url = await ctx.workspaceUrl(memexId);
        if (doc.docType === "standard") {
          const standard = await getStandard(memexId, doc.id);
          return formatStandard(standard, url);
        }
        const state = await fullDocState(memexId, doc.id);
        // spec-219 ac-10 / dec-4: the AC-coverage header is NO LONGER injected
        // here. The single seat (`composeGuidanceEnvelope`) composes it — verbose
        // AND get_doc only — and the choke point (`runToolWithSpecTraffic`)
        // prepends it above the body. Centralizing both header and footer in the
        // one seat is the whole point (ac-6); this handler renders only the body.
        // spec-660 dec-2: every asset on the document follows the body.
        const body = await formatState(url, state, ctx);
        const assets = await assetsBlock(resolved, ctx);
        return assets ? `${body}\n\n${assets}` : body;
      }

      // Terse: agent already has the doc context injected by the system
      // prompt; this is for the rare case it explicitly asks. Carries the
      // canonical ref so a follow-up tool call can use it directly.
      const docRef = buildDocRef(slugs, doc);
      if (doc.docType === "standard") {
        const standard = await getStandard(memexId, doc.id);
        const header = `ref: ${docRef} "${standard.title}" (status=${standard.status}, ${standard.driftCount} open drift)`;
        const sectionLines = standard.sections
          .map((s) => {
            const sectionRef = buildChildRef(slugs, doc, { type: "sections", seq: s.seq });
            const body = renderStandardSectionBody(
              s.content,
              standard.clauses.filter((c) => c.sectionId === s.id),
            );
            return `## ${s.title ?? s.sectionType} [${s.sectionType}] (ref: ${sectionRef})\n${body}`;
          })
          .join("\n\n");
        return `${header}\n\n${sectionLines}`;
      }
      // spec-136 t-4: surface the Spec's tags inline even in the terse shape so
      // get_doc always returns them (the verbose path renders them via formatState).
      const docTags = await listDocTags(memexId, doc.id);
      const tagSuffix =
        docTags.length > 0 ? ` Tags: ${docTags.map(formatTag).join(", ")}.` : "";
      // spec-660 dec-2: the terse read lists every asset too.
      const assets = await assetsBlock(resolved, ctx);
      const line = `ref: ${docRef} "${doc.title}" [${doc.docType}, ${doc.status}].${tagSuffix}`;
      return assets ? `${line}\n\n${assets}` : line;
    },
  },
  {
    name: "create_doc",
    annotations: { title: "Create document", readOnlyHint: false, destructiveHint: false },
    description:
      "Create a new Spec. `purpose` is required except when promoting (`promoteFromTaskRef` / `promoteFromIssueRef`): it is the Overview narrative. Optional `decisions` seeds open decisions on creation. Optional `promoteFromTaskRef` (a canonical task ref) creates a child Spec whose parent is the task's source Spec, preserving lineage. Optional `promoteFromIssueRef` (a canonical issue ref) does the same from an Issue — the child Spec is parented to the Issue's source Spec, the Issue → converted, and it auto-resolves when the child Spec reaches done. Optional `docType` defaults to 'spec'; pass any other docType the service layer recognises ('standard', 'document', 'execution_plan'). `search_memex({ query })` shows whether an existing Spec, Standard, or prior Decision already covers this, so any overlap can be raised before creating. " +
      "**A new Spec starts in specify, with no scope acceptance criteria**; `ac({ verb: 'create', ref: '<this-spec>', kind: 'scope', statement: '...' })` adds them: plain-English statements of what 'done' looks like, which anchor every downstream decision. A Spec usually has three to six; without them it has no measurable success criteria.",
    schema: {
      memex: z
        .string()
        .optional()
        .describe(
          MEMEX_DESC +
            " (not needed if promoteFromTaskRef or promoteFromIssueRef is provided — the Memex is inferred from the source)",
        ),
      title: z.string().describe("Spec title (1–500 chars)."),
      purpose: z
        .string()
        .optional()
        .describe("Overview narrative. Required unless `promoteFromTaskRef` / `promoteFromIssueRef` is used."),
      docType: z
        .string()
        .optional()
        .describe(
          "Document type. Defaults to 'spec'. Pass 'standard', 'document', or 'execution_plan' to override.",
        ),
      decisions: z
        .array(
          z.object({
            title: z.string(),
            context: z.string().optional(),
          }),
        )
        .optional()
        .describe("Seed open decisions at creation."),
      promoteFromTaskRef: z
        .string()
        .optional()
        .describe(
          "Promote a task to a child Spec. Canonical task ref (e.g. `mindset/main/specs/spec-N/tasks/t-N`). Lineage preserved.",
        ),
      promoteFromIssueRef: z
        .string()
        .optional()
        .describe(
          "Promote an Issue to a child Spec. Canonical issue ref (e.g. `mindset/main/specs/spec-N/issues/issue-N`). The child Spec is parented to the Issue's SOURCE Spec (lineage preserved); the Issue → converted and auto-resolves when the child Spec reaches done.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const args = input as {
        memex?: string;
        title: string;
        purpose?: string;
        docType?: string;
        decisions?: Array<{ title: string; context?: string }>;
        promoteFromTaskRef?: string;
        promoteFromIssueRef?: string;
      };
      // spec-590 (ac-36): a milestone is not a generic document. create_doc would mint
      // it with no tag binding, no milestones row and no history; refused before
      // anything is read or written [per std-53], naming the path that does it.
      if (["milestone", "milestones"].includes(args.docType?.trim().toLowerCase() ?? "")) {
        throw new ValidationError(
          'create_doc does not create milestones. Create one with milestone(verb: "create", memex, title, owner, tag).',
        );
      }

      if (args.promoteFromIssueRef) {
        const resolved = await resolveRefArg(ctx, args.promoteFromIssueRef, "promoteFromIssueRef");
        if (resolved.entity.kind !== "issue") {
          throw new ValidationError(
            `promoteFromIssueRef must resolve to an issue; got ${resolved.entity.kind}.`,
          );
        }
        // The Issue's SOURCE Spec is its parent doc (issues.doc_id → documents.id).
        // promoteToSpec parents the child Spec on it, preserving lineage (ac-23).
        const sourceDoc = resolved.doc;
        const child = await promoteToSpec(
          resolved.memexId,
          sourceDoc.id,
          args.title,
          args.purpose,
          ctx.userId,
          reqCtx(ctx),
        );
        // Issue → converted, record promoted_doc_id so the child-done hook resolves
        // it later (ac-24). NOT resolved now — only when the child Spec reaches done.
        // spec-591 dec-8 (std-32): the promotion is attributed like the Spec it created.
        await markIssuePromoted(resolved.memexId, resolved.entity.row.id, child.id, reqCtx(ctx));
        await stampDocViewFromMcp(resolved.memexId, child.id, child.version, ctx);
        const childRef = buildDocRef(resolved.slugs, child);
        if (ctx.verbose) {
          return `Promoted Issue issue-${resolved.entity.row.seq} to child Spec ref: ${childRef} "${child.title}" (parent: ${sourceDoc.handle}). Issue → converted; auto-resolves when the child Spec reaches done.`;
        }
        // spec-666 t-4 (ac-4): the new Spec's page, so the agent can hand it over.
        const link = await createdPageLink(ctx, resolved.memexId, (base) => docUrl(base, child.docType, child.handle));
        return `Promoted issue issue-${resolved.entity.row.seq} to Spec ref: ${childRef} "${child.title}".${link}`;
      }

      if (args.promoteFromTaskRef) {
        const resolved = await resolveRefArg(ctx, args.promoteFromTaskRef, "promoteFromTaskRef");
        if (resolved.entity.kind !== "task") {
          throw new ValidationError(
            `promoteFromTaskRef must resolve to a task; got ${resolved.entity.kind}.`,
          );
        }
        const item = await getTask(resolved.memexId, resolved.entity.row.id);
        const sourceDoc = resolved.doc;
        const child = await promoteToSpec(
          resolved.memexId,
          sourceDoc.id,
          args.title,
          args.purpose,
          ctx.userId,
          reqCtx(ctx),
        );
        await stampDocViewFromMcp(resolved.memexId, child.id, child.version, ctx);
        if (ctx.verbose) {
          const url = await ctx.workspaceUrl(resolved.memexId);
          return formatPromotedSpec(child, sourceDoc, item, url);
        }
        const childRef = buildDocRef(resolved.slugs, child);
        const link = await createdPageLink(ctx, resolved.memexId, (base) => docUrl(base, child.docType, child.handle));
        return `Promoted task t-${item.seq} to Spec ref: ${childRef} "${child.title}".${link}`;
      }

      const memexId = await ctx.resolveMemex(args.memex);
      if (!args.purpose) {
        throw new ValidationError("create_doc requires `purpose` (Overview narrative).");
      }
      // Default to canonical 'spec' for callers that don't pass an explicit
      // docType.
      const docType = args.docType ?? "spec";
      // spec-664 dec-1: every Spec starts in specify, on every channel (MCP, the
      // web app, the in-app agent), never flagged draft. createDocDraft owns that
      // default, so no channel passes a status of its own. (spec-464 removed the
      // traffic-driven draft→specify auto-advance this used to lean on.)
      const doc = await createDocDraft(
        memexId,
        args.title,
        args.purpose,
        docType,
        args.decisions,
        undefined,
        ctx.userId,
        reqCtx(ctx),
      );
      await stampDocViewFromMcp(memexId, doc.id, doc.version, ctx);
      if (ctx.verbose) {
        const state = await fullDocState(memexId, doc.id);
        const url = await ctx.workspaceUrl(memexId);
        return await formatState(url, state, ctx);
      }
      // spec-560 dec-2: post-commit — the doc already exists. This read only chooses
      // between the canonical ref and the bare handle, so a transient must degrade to
      // the handle, never report the created doc as failed.
      const slugsRead = await afterCommit("doc ref slugs", () => memexSlugsById(memexId));
      const slugs = slugsRead.ok ? slugsRead.value : null;
      const docRef = slugs ? buildDocRef(slugs, doc) : doc.handle;
      // spec-219 Phase 2 (sole-author): create_doc resolves no ref, so the choke
      // never set a target. Record the just-created doc so composeGuidanceEnvelope
      // runs for it (like every other Spec-resolving tool), and signal the event
      // — the activation-moment scope-AC / standard-clauses guidance is authored
      // by composeGuidanceEnvelope, not here.
      ctx.recordTargetDoc?.(memexId, doc.id);
      if (ctx.footerSlot) {
        ctx.footerSlot.signal = { kind: "doc_created", docRef, docType };
      }
      // spec-666 t-4 (ac-4): name the type that was made (a Standard is not a Spec),
      // and end with the page's URL plus the instruction to give it to the user. The
      // URL read is post-commit like the slugs read above, so it degrades to no line.
      const link = await createdPageLink(ctx, memexId, (base) => docUrl(base, doc.docType, doc.handle));
      // spec-669 dec-1: a new Standard has no short name or plain sentence yet, and only
      // its author can write them — say so where the author is looking.
      const describe = doc.docType === "standard" ? `\n${CREATED_PAGE_PROSE.describeStandard(docRef)}` : "";
      return `${CREATED_PAGE_PROSE.docNoun(doc.docType)} created: ref: ${docRef} "${doc.title}".${link}${describe}`;
    },
  },
  // ── Section CRUD ──────────────────────────────────────────
];

/** spec-511 t-15 (dec-11): the read `get(ref, view)` delegates to — formerly the
 *  `get_prompt` tool, now a retired alias of `get`. Unchanged, so the view returns
 *  exactly what the tool did. */
export const promptView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (!isDocLikeKind(resolved.entity.kind)) {
      throw new ValidationError(
        `get_prompt expects a doc-level Spec ref; got ${resolved.entity.kind}.`,
      );
    }
    const { memexId, doc } = resolved;
    if (doc.docType !== "spec") {
      throw new ValidationError(
        `get_prompt expects a Spec; ${doc.handle} is a ${doc.docType}. Handoff prompts exist only on Specs.`,
      );
    }
    // dec-1: select for the CURRENT phase through the SAME map the UI copy
    // button and the footer essence select through (spec-203 dec-1) — node
    // selection is single-source by construction. done carries no node;
    // explain, never throw or return empty (ac-7 / scope ac-4).
    const phase = doc.status as Phase;
    const buttonId = HANDOFF_BUTTON_BY_PHASE[phase];
    if (!buttonId) {
      // spec-697 ac-8: a phase with no procedure still has copy buttons on the Spec page
      // (in done, "Reopen it"); the Org's additions to them are served here too.
      const orgBlocks = ctx.getOrgBlocksForNudge ? await ctx.getOrgBlocksForNudge() : undefined;
      const additions = itemButtonAdditions("spec", { handle: doc.handle }, orgBlocks);
      const none = GET_PROMPT_PROSE.noHandoff(phase);
      return additions ? `${none}\n\n${additions}` : none;
    }
    const baseUrl = await ctx.workspaceUrl(memexId);
    const context = handoffInterpolationContext(baseUrl, doc);
    if (!context) return GET_PROMPT_PROSE.noContext;
    // spec-697 dec-3 (ac-8): the copy button puts one line on the clipboard and the
    // agent reads the procedure here, so the Org's additions ride this read and never
    // the clipboard: the phase handoff's own (toButtonProcedure), then those for the
    // Spec page's other buttons, which have no procedure of their own to fetch.
    const orgBlocks = ctx.getOrgBlocksForNudge
      ? await ctx.getOrgBlocksForNudge()
      : undefined;
    const prompt = servedProcedure({ scope: "spec", buttonId, context, orgBlocks });
    if (prompt === null) {
      // Unreachable while every HANDOFF_BUTTON_BY_PHASE id has a node in
      // BASE_SCAFFOLD (pinned by shared tests) — a missing node is scaffold
      // corruption, not a caller error.
      throw new Error(`No PromptButtonNode found for buttonId="${buttonId}".`);
    }
    return prompt;
  },
};

/** spec-511 t-15 (dec-11): the read `get(ref, view)` delegates to — formerly the
 *  `export_doc` tool, now a retired alias of `get`. Unchanged, so the view returns
 *  exactly what the tool did. */
export const exportView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (!isDocLikeKind(resolved.entity.kind)) {
      throw new ValidationError(
        `export_doc expects a doc-level ref; got ${resolved.entity.kind}.`,
      );
    }
    return buildDocExportForm(resolved.memexId, resolved.doc.id);
  },
};
