import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Doc, DocSection, DocComment, Decision, Task, Tag } from "../db/schema.js";
import { formatTag } from "../services/tags.js";
import {
  allocateResponseBudget,
  effectiveBudget,
  boundRenderedList,
  ENVELOPE_SEAT_ALLOWANCE_CHARS,
  OPEN_DECISIONS_FOOTER_CHARS,
} from "../mcp/response-budget.js";
import type { DocSummary } from "../types/index.js";
import type { TaskWithBlockers } from "../services/tasks.js";
import type { DocCommentsResult } from "../services/comments.js";
import type { ExecutionPlan } from "../services/execution_plans.js";
import type { DecisionOption } from "../services/decisions.js";
import type {
  StandardListEntry,
  StandardWithSections,
  AffectedStandardMatch,
} from "../services/standards.js";
import { buildChildRef, buildDocRef, CHILD_PREFIX_BY_KIND, docTypeForUrl } from "../mcp/refs.js";
import { FOOTER_DELIMITER } from "../mcp/footer-delimiter.js";
import { formatRef } from "../services/refs.js";
import {
  BASE_SCAFFOLD,
  BUILD_AC_NAG_PROSE,
  SENSITIVE_WARNING_PROSE,
  CODE_GROUNDING_HEADER_PROSE,
  GET_PROMPT_PROSE,
  toNudge,
  toNudgeBlocks,
  cadencePointer,
  toHandoffEssence,
  timeAgo,
  capitalizeDisplayName,
  type GuidanceBlock,
  type PhaseNode,
  type SpecPhase,
  type ToNudgeInput,
  // spec-542: the grounding dimension the Scaffold selects on.
  type GroundingState,
  // spec-510 dec-4: the agent-surface dimension.
  type GuidanceChannel,
} from "@memex/shared";
import type { AcWithVerification } from "../services/acs.js";
// spec-589 t-6 (ac-18): the pause marker and fact on a verbose list_docs row.
import { PAUSED_LIST_PROSE, renderPauseFact } from "@memex/shared";
import type { PauseInfo } from "../services/spec-pause.js";
import type { CadencePrediction } from "../services/guidance-cadence.js";

// b-33 / b-68 t-7: per-phase static prose (intent, allowance, footer,
// behavioural blocks, code-grounding nudge, standards protocol) is now driven
// by `BASE_SCAFFOLD` + `toNudge` from `@memex/shared` (one model, many
// projections — b-68 dec-6). The `agent/phases/<phase>/mcp-footer.md` and
// `mcp-descriptions.md` (retired) files this module used to read have been retired.
// `_base/standards-protocol.md` is the only remaining file read here; it lives
// outside the per-phase folders and is unrelated to nudge composition (mirrors
// the path-resolution pattern in `agent/skills.ts`).
const __formattersDirname = dirname(fileURLToPath(import.meta.url));
const PHASES_DIR = resolve(__formattersDirname, "..", "agent", "phases");

function readPhaseFile(phase: string, file: string): string {
  return readFileSync(resolve(PHASES_DIR, phase, file), "utf8").trimEnd();
}

// b-36 T-6: a formatter-side "ref context" lets callers feed in the
// namespace/memex slugs (cheap, derived from the input ref) so child
// formatters can compose canonical refs without re-querying the DB.
// Optional throughout — when absent, formatters fall back to the bare handle.
export type FormatterRefContext = { namespace: string; memex: string };

function maybeDocRef(
  slugs: FormatterRefContext | undefined,
  doc: Pick<Doc, "docType" | "handle">,
): string {
  return slugs ? buildDocRef(slugs, doc) : doc.handle;
}

function maybeChildRef(
  slugs: FormatterRefContext | undefined,
  doc: Pick<Doc, "docType" | "handle"> | undefined,
  type: "sections" | "decisions" | "tasks" | "comments" | "acs",
  seq: number,
): string {
  if (!slugs || !doc) return `${CHILD_PREFIX_BY_KIND[type]}-${seq}`;
  return buildChildRef(slugs, doc, { type, seq });
}

// Suppress unused-import warnings — `formatRef` / `docTypeForUrl` are part of
// the formatter helper surface; downstream callers may import them indirectly.
void formatRef;
void docTypeForUrl;

// `formatStandardsSearch` was removed by b-34 — the standards-search module
// became `memex-search.ts`, and that module exports its own `formatSearchResults`
// helper (path-as-heading shape, no UUIDs, aligned with b-36 D-7/D-8).
// `maybeDocRef` and `maybeChildRef` are intentionally re-exported below if
// the new search formatter needs them; today they're internal helpers.

function formatDate(date: Date | null): string {
  if (!date) return "";
  return date.toISOString().slice(0, 10);
}

// Per doc-30 dec-4 + b-105 dec-6: typed top-level routes for typed top-level
// docs. Specs route at /specs/<handle>, standards at /standards/<handle>, and
// everything else (free-form documents, execution-plans) at /docs/<handle>.
// Matches the React Router config in packages/ui/src/App.tsx.
export function docUrl(appBaseUrl: string, docType: string, handle: string): string {
  if (docType === "standard") return `${appBaseUrl}/standards/${handle}`;
  if (docType === "spec") return `${appBaseUrl}/specs/${handle}`;
  // spec-590: milestones have their own route (`milestones/ms-N`), never /docs.
  if (docType === "milestone") return `${appBaseUrl}/milestones/${handle}`;
  return `${appBaseUrl}/docs/${handle}`;
}

interface AcceptanceCriterion {
  description: string;
  done: boolean;
}

// ══════════════════════════════════════
// Full Doc State (used by all mutation responses)
// ══════════════════════════════════════

/**
 * Context for the nudge channel — passed through `formatFullDocState` so the
 * phase guidance footer can call `toNudge({ tool, phase, orgBlocks })` with
 * the right targeting context. All fields optional: when omitted, the nudge
 * still composes (tool/phase undefined → only `target.tool === undefined` /
 * `target.phase === undefined` base blocks match).
 *
 * `tool` lets the MCP layer pass the name of the tool emitting this response
 * (e.g. `section`) so per-tool Org additions can attach to it. `phase`
 * is derived from the doc inside `formatSpecGuidance` and need not be passed.
 * `orgBlocks` carries the principal's Org's enabled `org_scaffold_additions`
 * rows, already filtered server-side per b-68 dec-1.
 */
/**
 * spec-510 t-3: the ONE place a `toNudge` input is built for the phase footer.
 *
 * Both the renderer below AND the seat need this input — the renderer to
 * project the text, the seat to project the BLOCKS it applies the cadence to.
 * Two hand-built inputs would be two chances to disagree on `grounding`, `tool`
 * or `orgBlocks`, and disagreement here is not cosmetic: the seat would suppress
 * against one block set while the agent received another, with nothing to
 * notice. One constructor removes the possibility rather than testing for it.
 */
export function nudgeInputFor(
  doc: Doc & { groundedStale?: boolean },
  phase: SpecPhase,
  nudge?: NudgeContext,
): ToNudgeInput {
  return {
    dataset: BASE_SCAFFOLD,
    tool: nudge?.tool,
    operation: nudge?.operation,
    phase,
    // spec-542: the grounding claim is state-keyed in the Scaffold, so the
    // caller has to say WHICH state. Passing nothing emits no claim, which is
    // correct for a read that does not know (ac-7) and wrong as a default.
    grounding: groundingStateOf(doc),
    channel: nudge?.channel,
    // spec-589 dec-5: the pause is state the read DOES know (paused_at is on the
    // row), so a Spec says true or false and the `spec-paused` block projects
    // exactly when it is paused. A non-Spec asserts nothing (undefined), so no
    // paused-targeted block fires for it. Built here, in the one constructor, so
    // the seat's cadence claims, the budget peek and the renderer agree.
    paused: doc.docType === "spec" ? doc.pausedAt != null : undefined,
    orgBlocks: nudge?.orgBlocks,
  };
}

export interface NudgeContext {
  tool?: string;
  // spec-511 t-13: the `"<tool>:<verb>"` operation, so an Org addition that
  // targets a retired name (create_task → task:create) fires on its verb only.
  operation?: string;
  orgBlocks?: readonly GuidanceBlock[];
  // spec-203 Layer 2 (dec-2): when set, the footer emits this pre-resolved FULL
  // handoff (the interpolated copy-button prompt) in place of the compressed
  // essence. The delivery decision + interpolation happen up in the centralized
  // formatState machine; the renderer stays dumb and emits whatever it's handed.
  fullHandoff?: string;
  // spec-656 (ac-1, ac-3): when set, the seat has already decided the handoff
  // slot for this response — the essence on first sight, a pointer or nothing
  // after, or an item read's third-person phase line — and the renderer emits it
  // verbatim (nothing for ""), in place of the essence fallback below.
  handoff?: string;
  // spec-510 t-3 (dec-1): when set, the footer emits this pre-composed phase
  // guidance in place of calling `toNudge` itself. Exactly the `fullHandoff`
  // contract one field up, for the same reason: the CADENCE decision needs a
  // session, the renderer has none, and the seat does. Undefined — the flag off,
  // or a surface with no cadence key — falls through to the unchanged `toNudge`
  // call below, which is what makes "flag off" byte-identical to today.
  guidance?: string;
  // spec-510 t-5 (dec-4): the agent surface this response is for. The seat holds
  // it on `ctx.channel` and until now never read it — s-3's claim that the seat
  // "already holds both the channel and the session id" was half true. Undefined
  // asserts nothing, so no channel-targeted block fires.
  channel?: GuidanceChannel;
  // spec-538 t-16 (dec-11): the read-only cadence peek's prediction of which
  // phase blocks the seat will replace with the pointer. Read ONLY by the
  // response-budget estimator, never by the renderer: the seat still decides
  // what is emitted. Undefined → reserve the full projection, as before t-16.
  cadence?: CadencePrediction;
  // spec-538 dec-13 (PR #848 M1): the Memex's slugs, so the footer can name an
  // open decision by a CANONICAL ref an agent can pass straight back. The seat
  // fetches them only when it has open decisions to name; without them the
  // footer names no ref at all rather than a bare handle the parser rejects.
  slugs?: FormatterRefContext;
}

// spec-203 dec-3 (t-3): a piece of platform-injected guidance a tool reports for
// the composer to place. The tool supplies the rendered `content` and declares
// its `zone` (above the doc / below it) — placement is data, NOT a tool-name
// conditional in the composer. Header blocks land before the doc title; footer
// blocks land after the machine footer (phase guidance / handoff), inside the
// delimited region. The composer never inspects which tool sent a block.
export type InjectedZone = "header" | "footer";
export interface InjectedBlock {
  zone: InjectedZone;
  content: string;
}

// spec-136 t-4: one-line tag strip for a doc-state header. Renders structured
// tags back to their `scope::value`/flat string form via the canonical
// formatTag, so the agent sees exactly the strings it would pass back to
// spec({verb: 'update', tags}). Returns null when the Spec carries no tags (no line).
function formatTagStrip(tags: ReadonlyArray<Pick<Tag, "scope" | "value">> | undefined): string | null {
  if (!tags || tags.length === 0) return null;
  return `Tags: ${tags.map(formatTag).join(", ")}`;
}

/**
 * What this response's guidance envelope will cost, computed from the inputs the
 * render already holds — spec-538 t-15 (dec-7's conclusion corrected).
 *
 * NOT exported: its only consumer is `formatFullDocState` below [per std-51 — a
 * single-consumer symbol belongs in that consumer, and an export widened so a
 * test can reach inside is the wrong shape]. Its behaviour is asserted through
 * the rendered output and through the per-phase drift test.
 *
 * dec-7 justified `envelopeChars: 0` with "this one does not know it and must not
 * pretend to". Half of that stands: the render cannot measure the COMPOSED
 * envelope, because `spec-traffic.ts` attaches it after the handler returns and
 * `target` only exists as a side effect of `ctx.resolveRef()` inside the handler.
 *
 * The other half was wrong. The render holds the envelope's INPUTS, and has since
 * spec-203 dec-2 — before this Spec was written:
 *   - `toNudge` is pure, total and stateless (`scaffold-model.ts:345`);
 *   - `nudge` carries `tool`, `orgBlocks` and the pre-resolved `fullHandoff`;
 *   - `doc.status` IS the phase, derived the same way at the seat.
 * So this is a COMPUTATION over the same projection the seat will use, not a
 * guess about it [per std-50 cl-1 — the fact from the thing].
 *
 * NOT dec-7 option (a): the reserve tracks THIS response, never the population
 * maximum. Reserving MEASURED_ENVELOPE_MAX_CHARS flat would pull the majority of
 * reads into tier 2/3 and collide with ac-26 — the objection that still holds.
 */
/**
 * The Spec's grounding state, as a value the Scaffold can select on (spec-542).
 *
 * ONE definition, called from both `toNudge` call sites in this file. Two
 * independent derivations are exactly how the emission and the response-budget
 * estimate drift apart, and the estimate exists to measure what the seat will
 * emit — "a COMPUTATION over the same projection the seat will use, not a guess
 * about it [per std-50 cl-1]".
 *
 * Pure, and free: `groundedInCode` is a column, and `groundedStale` is already
 * derived once per read by `getDoc` (spec-409 dec-4), which is the read the
 * footer seat performs anyway (`fullDocState` -> `getDoc`). No extra query.
 *
 * Returns `undefined` for "not enough known", which makes NO grounding claim at
 * all rather than a reassuring one:
 *   - a doc that is not a Spec has no grounding concept;
 *   - grounded with staleness ABSENT is grounded-but-unverified-freshness.
 *     Rendering `grounded` there would assert freshness nobody checked — a
 *     silent default, which std-50 forbids and which is this Spec's own defect
 *     class. On the real path the flag is always derived, so that branch is
 *     defensive rather than expected.
 *
 * There is deliberately no `not_applicable`: it is transient to an assess_spec
 * call and never persisted, so no read can know it (dec-3).
 */
function groundingStateOf(
  doc: Doc & { groundedStale?: boolean },
): GroundingState | undefined {
  if (doc.docType !== "spec") return undefined;
  if (!doc.groundedInCode) return "not_grounded";
  if (doc.groundedStale === undefined) return undefined;
  return doc.groundedStale ? "grounded_stale" : "grounded";
}

/**
 * What the seat will emit for the phase blocks, given the cadence prediction —
 * spec-538 t-16 (dec-11). Mirrors `composeCadencedGuidance`'s output exactly:
 * the blocks it shows, joined, then ONE pointer for the whole suppressed set.
 * With no prediction, or one that suppresses nothing, it is the full projection,
 * byte-identical to `toNudge` (ac-37). Ids the projection never produced are
 * ignored, so an unseen block is always reserved in full.
 */
function predictedGuidanceChars(
  blocks: readonly GuidanceBlock[],
  phase: SpecPhase,
  cadence: CadencePrediction | undefined,
): number {
  const shown = blocks.filter((b) => !cadence?.suppressedIds.has(b.id)).map((b) => b.text);
  if (shown.length < blocks.length) shown.push(cadencePointer(phase));
  return shown.join("\n\n").length;
}

function estimateEnvelopeChars(
  // spec-542: `groundedStale` is derived, not a column, so it is not on `Doc`.
  // Optional for the same reason `checkoutHolder` is optional on
  // formatFullDocState — plain-Doc callers keep compiling.
  doc: Doc & { groundedStale?: boolean },
  nudge?: NudgeContext,
): number {
  const phase = doc.status as SpecPhase;
  let guidance = 0;
  let handoff = 0;
  try {
    // spec-542 ac-13 + spec-510 t-3: the SAME input the renderer and the seat
    // use. Measuring from a separately-built input would size the envelope from
    // a string never emitted.
    guidance = predictedGuidanceChars(
      toNudgeBlocks(nudgeInputFor(doc, phase, nudge)),
      phase,
      nudge?.cadence,
    );
    handoff =
      nudge?.fullHandoff?.length ??
      (toHandoffEssence(BASE_SCAFFOLD, phase) ?? "").length;
  } catch {
    // A doc whose status is not a Spec phase (a Standard, a plain document) has
    // no phase guidance to project. Reserving only the seat allowance is correct
    // there, and this must never throw inside a read path.
    guidance = 0;
    handoff = 0;
  }
  return guidance + handoff + ENVELOPE_SEAT_ALLOWANCE_CHARS;
}

export function formatFullDocState(
  // spec-371: checkoutHolder is the resolved holder name (getDoc attaches it);
  // checked_out_by/at ride along on Doc. Optional so plain-Doc callers still compile.
  doc: Doc & {
    sections: DocSection[];
    checkoutHolder?: { name: string | null; email: string | null } | null;
    // spec-542: derived read-time by `getDoc` (spec-409 dec-4), not a column, so
    // it is not on `Doc`. Declared here rather than left to ride the object
    // untyped: the value is owned by getDoc and depended on by the grounding
    // state this function's envelope estimate measures with [per std-50] —
    // read, declared, or refused, never defaulted in silence. Optional for the
    // same reason `checkoutHolder` is, so plain-Doc callers keep compiling.
    groundedStale?: boolean;
  },
  // spec-445 dec-2 — each decision/task may carry its stored true facet keys, surfaced
  // on retrieval as context (attached by fullDocState; absent for facet-less callers).
  decisions: (Decision & { facets?: string[] })[],
  tasks: (TaskWithBlockers & { facets?: string[] })[],
  appBaseUrl?: string,
  comments?: DocCommentsResult,
  slugs?: FormatterRefContext,
  nudge?: NudgeContext,
  acVerifications?: AcWithVerification[],
  // spec-136 t-4: appended LAST so the existing positional callers (and the
  // develop nudge/acVerifications params at 7/8) keep compiling unchanged.
  tags?: ReadonlyArray<Pick<Tag, "scope" | "value">>,
  // spec-203 dec-3 (t-3): tool-injected guidance blocks. The composer is the ONE
  // place that lays out the response envelope — header blocks before the doc,
  // footer blocks after the machine footer — driven by each block's zone, never
  // by tool name. Absent for the many callers that inject nothing.
  blocks?: readonly InjectedBlock[],
): string {
  const lines: string[] = [];

  // Task comment counts (open + resolved) keyed by task id
  const taskCommentCounts = new Map<string, { open: number; resolved: number }>();
  if (comments) {
    for (const { task, comments: taskComments } of comments.tasks) {
      const open = taskComments.filter((c) => !c.resolvedAt).length;
      const resolved = taskComments.filter((c) => c.resolvedAt).length;
      if (open > 0 || resolved > 0) {
        taskCommentCounts.set(task.id, { open, resolved });
      }
    }
  }

  // ── spec-538 t-3: decide the response shape BEFORE rendering it ──────────
  //
  // The signals are built here rather than pushed inline so their cost is known
  // when the budget is divided: dec-1's allocation order takes them off the top,
  // and you cannot subtract what you have not measured. They are pushed at their
  // usual position a few lines below, unchanged.
  const signalLines: string[] = [];
  if (doc.sensitive) {
    signalLines.push("");
    signalLines.push(SENSITIVE_WARNING_PROSE.rule);
    signalLines.push(SENSITIVE_WARNING_PROSE.heading);
    // The relay ask comes SECOND, before the substance, so it frames how the
    // rest is read rather than arriving after a reader has already decided what
    // to keep. Added 2026-08-26 from a field report: an agent saw this block and
    // compressed it to one line that inverted dec-7's ask and dropped both the
    // discharge condition and the non-blocking promise. Every other line here
    // speaks to the EDIT; this one speaks to the CHANNEL.
    //
    // MCP-only, deliberately: the web banner has no intermediary to relay
    // through — the human reading it IS the recipient. The two surfaces still
    // ask the same thing ABOUT THE SPEC, which is what ac-24 requires.
    signalLines.push(SENSITIVE_WARNING_PROSE.relay);
    signalLines.push(
      doc.sensitiveByName
        ? SENSITIVE_WARNING_PROSE.contact(doc.sensitiveByName)
        : SENSITIVE_WARNING_PROSE.contactUnknown,
    );
    // dec-7: the discharge condition rides with the ask. A stop-and-ask with no
    // stated end reads as "ask before every edit", which the operator learns to
    // wave through — that destroys the signal faster than ignoring it would.
    signalLines.push(SENSITIVE_WARNING_PROSE.scope);
    signalLines.push(SENSITIVE_WARNING_PROSE.advisory);
    signalLines.push(SENSITIVE_WARNING_PROSE.rule);
  }

  const proseChars = doc.sections.reduce(
    (n, sec) => n + (sec.content?.length ?? 0) + (sec.title?.length ?? 0),
    0,
  );
  // Rendered in full first, then measured. The allocator needs the real cost to
  // pick a tier, and rendering twice in memory is cheaper than guessing wrong.
  const decisionsFull =
    decisions.length > 0 ? formatDecisionList(decisions, doc, slugs) : "";

  const tasksFull =
    tasks.length > 0 ? formatTaskList(tasks, taskCommentCounts, slugs, doc) : "";

  const budget = allocateResponseBudget({
    signalsChars: signalLines.join("\n").length,
    // t-15: computed per response, no longer 0. See estimateEnvelopeChars above
    // for why dec-7's "the render does not know it" was half right — it cannot
    // measure the composed envelope, but it holds its inputs.
    envelopeChars: estimateEnvelopeChars(doc, nudge),
    proseChars,
    decisionsFullChars: decisionsFull.length,
    decisionCount: decisions.length,
    // spec-538 dec-8 — the region the first ladder never counted.
    tasksFullChars: tasksFull.length,
    taskCount: tasks.length,
    sectionCount: doc.sections.length,
  });

  // Header
  lines.push(`# ${doc.title} [${doc.status.toUpperCase()}]`);
  lines.push(`ref: ${maybeDocRef(slugs, doc)}`);
  lines.push(`Type: ${doc.docType} | Handle: ${doc.handle}`);
  lines.push(`Status: ${doc.status} (changed ${formatDate(doc.statusChangedAt)})`);
  // spec-371: surface who currently holds the checkout + how long ago, so a reader
  // (or an agent about to edit) sees it before stepping on a colleague. Only when a
  // spec is actually held.
  if (doc.docType === "spec" && doc.checkedOutBy && doc.checkedOutAt) {
    const who =
      doc.checkoutHolder?.name?.trim() || doc.checkoutHolder?.email || "someone";
    const mins = Math.max(
      0,
      Math.round((Date.now() - new Date(doc.checkedOutAt).getTime()) / 60_000),
    );
    const ago = mins < 1 ? "less than a minute ago" : `${mins} minute${mins === 1 ? "" : "s"} ago`;
    lines.push(`Checked out by: ${who} (${ago})`);
  }
  // spec-542 ac-1 — the code-grounding state, next to the checkout signal it is
  // the sibling of. spec-371 put `Checked out by:` here "so a reader, or an
  // agent about to edit, sees it before stepping on a colleague"; grounding
  // answers a question of the same shape — has this been checked against real
  // code, by whom, when — and until now the MCP read answered it nowhere, while
  // the web UI had rendered a badge since spec-409.
  //
  // Emitted in EVERY state, following `Response shape:` below (spec-538 ac-13):
  // a line present in only one state forces the reader to infer the rest from
  // silence, and here that inference is "absence means ungrounded" — this
  // Spec's defect, one step quieter. `groundingStateOf` returns undefined only
  // when the answer is genuinely unknown (a non-Spec doc, or grounded with
  // staleness underived), and then nothing is claimed at all.
  //
  // Pushed as single lines from Scaffold constants (std-15): this file is not
  // on the drift guard's allowlist, so the prose cannot live here.
  const groundingState = groundingStateOf(doc);
  if (groundingState === "not_grounded") {
    lines.push(CODE_GROUNDING_HEADER_PROSE.none);
  } else if (groundingState === "grounded") {
    lines.push(CODE_GROUNDING_HEADER_PROSE.verified(doc.groundedByName ?? null, timeAgo(doc.groundedAt)));
  } else if (groundingState === "grounded_stale") {
    lines.push(CODE_GROUNDING_HEADER_PROSE.stale(doc.groundedByName ?? null, timeAgo(doc.groundedAt)));
  }
  if (appBaseUrl) {
    lines.push(`URL: ${docUrl(appBaseUrl, doc.docType, doc.handle)}`);
  }
  const tagStrip = formatTagStrip(tags);
  if (tagStrip) lines.push(tagStrip);
  // spec-538 ac-13 — the response says what shape it is. Three possible shapes
  // with no self-description would trade a silent overflow for a silent
  // truncation: an agent would believe it had read the Spec when it had read a
  // table of contents. Emitted at EVERY tier, including the complete one, because
  // "absence means complete" is the inference this line exists to remove.
  //
  // Single-line pushes, like every other header line here: the scaffold
  // drift-guard (std-15) fails markdown-shaped literals of two or more newlines in
  // server/src, and this file is not on its allowlist.
  // ac-32: the declaration covers all THREE content kinds. Announcing two of
  // three is the honesty defect issue-2 is about — a reader told "decisions are
  // shortened" reasonably concludes the tasks are whole.
  if (budget.tier === 1) {
    lines.push(`Response shape: COMPLETE — every section body, decision and task is below in full.`);
  } else if (budget.tier === 2) {
    lines.push(`Response shape: EXCERPTED — resolved decisions and completed tasks are summarised, open ones kept; each carries a ref that returns it in full.`);
  } else {
    lines.push(`Response shape: SECTION MAP — section bodies are NOT below, and completed tasks are summarised; fetch any part with get_doc on its ref.`);
  }
  // spec-535 dec-3 — the sensitivity warning, LAST in the header and immediately
  // before the content, so it is the final thing read before editing starts. The
  // same intent the `Checked out by:` line above already serves ("so a reader, or
  // an agent about to edit, sees it before stepping on a colleague"), given a
  // treatment that cannot be mistaken for metadata.
  //
  // Not the guidance footer, deliberately: that renders at the BOTTOM of a long
  // read, and spec-510 is moving it to "emit once per session, pointer thereafter"
  // — a cadence under which one Spec's warning could suppress another's.
  //
  // Pushed line by line from Scaffold constants (std-15). Do NOT collapse this
  // into one multi-line template literal: the scaffold drift-guard fails any
  // markdown-shaped literal of two or more newlines in server/src, and this file
  // is not on its allowlist.
  // Built above so it could be measured; emitted here, at its usual position and
  // in full at every tier. Signals are never rationed to buy room (ac-9).
  for (const line of signalLines) lines.push(line);
  lines.push("");

  // Sections
  for (let i = 0; i < doc.sections.length; i++) {
    const section = doc.sections[i];
    const num = i + 1;
    lines.push(`## ${num}. ${section.title ?? section.sectionType}`);
    // spec-538 dec-4 tier 3 (ac-12, ac-14): when section prose alone exceeds the
    // budget — spec-472's is 85,580 chars, larger than the whole measured cap on
    // its own — bodies are omitted WHOLE and announced. Never truncated mid-flow:
    // shortening a human's prose and trusting a marker to be noticed is the
    // founding defect in different clothing.
    if (budget.renderProseBodies) {
      lines.push(section.content);
    } else {
      lines.push(`[body not included — this Spec exceeds one response; fetch this section with get_doc on the ref below]`);
    }
    lines.push("");
    // spec-106 (ac-9 sectionType / ac-10 description): section metadata travels
    // in the read surface next to the ref. `description` is nullable — only
    // render the segment when present so an undescribed section stays terse.
    const descSegment = section.description ? ` | Description: ${section.description}` : "";
    lines.push(
      `Section #${num} | ref: ${maybeChildRef(slugs, doc, "sections", section.seq)} | Type: ${section.sectionType}${descSegment} | Updated: ${formatDate(section.updatedAt)}`,
    );
    lines.push("");
  }

  // Decisions
  if (decisions.length > 0) {
    // doc is the parent for every decision in this list (formatFullDocState is per-doc).
    // At tier 1 the full render measured above is reused verbatim — the common case
    // pays nothing for the ladder and its bytes are identical to before (ac-11).
    lines.push(
      budget.tier === 1
        ? decisionsFull
        : formatDecisionList(decisions, doc, slugs, budget.perDecisionChars),
    );
    lines.push("");
  }

  // Tasks
  if (tasks.length > 0) {
    lines.push(
      budget.tier === 1
        ? tasksFull
        : formatTaskList(tasks, taskCommentCounts, slugs, doc, budget.tasksBudgetChars),
    );
    lines.push("");
  }

  // spec-203 ac-15: the footer is NO LONGER composed here. There is exactly one
  // seat that decides and attaches the footer — `decideFooter`, invoked at the
  // single choke point (`runToolWithSpecTraffic`) on EVERY Spec-resolving call,
  // terse and verbose alike. The doc body this function renders carries no
  // footer of its own; the choke point appends whatever the seat returns. (The
  // `nudge` / `acVerifications` params remain on the signature for the seat's
  // own composition path, which calls `formatSpecGuidance` directly.)

  // spec-203 dec-3 (t-3): the envelope. Header blocks wrap above the doc, footer
  // blocks after the machine footer, placement by zone alone. Joining each zone
  // with "" preserves the exact bytes the call sites used to concatenate.
  const body = lines.join("\n").trimEnd();
  const headerStr = (blocks ?? [])
    .filter((b) => b.zone === "header")
    .map((b) => b.content)
    .join("");
  const footerStr = (blocks ?? [])
    .filter((b) => b.zone === "footer")
    .map((b) => b.content)
    .join("");
  return `${headerStr}${body}${footerStr}`;
}

// ══════════════════════════════════════
// Document List
// ══════════════════════════════════════

// ══════════════════════════════════════
// Memex list — entry-point formatter
// ══════════════════════════════════════
// Wraps list_memexes results with a one-line preamble and an explicit
// "ask the user which to operate in" footer. This is almost always the
// first tool a fresh agent calls, so the framing here doubles as session
// orientation: even if a client strips the McpServer `instructions`, this
// response carries the chooser rule into the conversation.
//
// Per F.5 of doc-15, identifiers are emitted in `<namespace>/<memex>` form
// (e.g. `mindset/website-rewrite`) — the same string the user types into
// the browser, and the same string scoped tools expect as their `memex`
// argument. Grouped by namespace so multi-memex orgs read cleanly.

export interface MemexListEntry {
  // Namespace slug (e.g. "mindset", or the user's personal namespace slug).
  slug: string;
  // Memex slug within the namespace (e.g. "main", "personal", "website-rewrite").
  memexSlug: string;
  name: string;
  kind: "personal" | "team";
  role: string;
}

/**
 * Optional appendix payload appended to the list_memexes output. Carries
 * the guidance-topic index so it lands in the agent's context on the
 * first orient call, regardless of whether the agent ever invokes
 * `get_information` on its own initiative.
 *
 * Why this lives here (vs in the agent reaching for get_information):
 * we observed empirically that fresh agents orient via list_memexes +
 * get_doc + list_acs + list_tasks + list_comments — and rarely call
 * get_information unprompted, even when the topic index is named in the
 * session-init prefix. Piggy-backing the index on the list_memexes
 * response guarantees the topic names land in tool-call history during
 * orientation, which raises the prior on calling get_information(topic)
 * later when a specific topic becomes load-bearing.
 */
export interface GuidanceTopicSummary {
  topic: string;
  title: string;
  whenToRead: string;
}

export function formatMemexList(
  memberships: MemexListEntry[],
  guidanceTopics: GuidanceTopicSummary[] = [],
): string {
  if (memberships.length === 0) {
    return [
      "You have no Memexes yet.",
      "",
      "A Memex is a workspace (docs, decisions, tasks, standards are scoped per Memex).",
      "Create a personal Memex by signing in to the React UI, or accept a team invite to join one.",
    ].join("\n");
  }

  // Group by namespace so a user in `mindset/main` + `mindset/website-rewrite`
  // sees the namespace heading once. Personal namespaces (single memex) still
  // render with the heading for visual consistency.
  const byNamespace = new Map<string, MemexListEntry[]>();
  for (const m of memberships) {
    const list = byNamespace.get(m.slug) ?? [];
    list.push(m);
    byNamespace.set(m.slug, list);
  }

  const lines: string[] = [];
  lines.push(
    "Each Memex is a separate workspace — docs, decisions, tasks, and standards are all scoped per Memex.",
  );
  lines.push("");
  lines.push("Your Memexes:");
  for (const [ns, entries] of byNamespace) {
    lines.push(`- **${ns}/**`);
    for (const m of entries) {
      const label = m.kind === "personal" ? "personal" : "team";
      lines.push(
        `  - \`${m.slug}/${m.memexSlug}\` — ${m.name} (${label}, role: ${m.role})`,
      );
    }
  }
  lines.push("");
  if (memberships.length === 1) {
    lines.push(
      "**Confirm with the user before mutating** — even with one Memex, don't assume it's the right place for the work — unless the person or the project has already named it.",
    );
  } else {
    lines.push(
      "**Ask the user which Memex to operate in** before any creation or mutation, unless the person or the project has already named it (in this conversation, or in the project's instructions). Don't auto-pick the personal one; don't auto-pick the only team one.",
    );
  }
  lines.push(
    "Once chosen, pass it as `memex=<namespace>/<memex>` (e.g. `memex=mindset/website-rewrite`) to scoped tools (`list_docs`, `create_doc`, `search_memex`, …).",
  );

  // Operating-depth appendix. Piggy-backs the guidance-topic index on
  // the orient call so the topic names land in the agent's context
  // during normal orientation. The agent doesn't have to know to call
  // `get_information()` separately — the topics arrive as part of
  // figuring out which memex to work in.
  if (guidanceTopics.length > 0) {
    lines.push("");
    lines.push("---");
    lines.push("");
    lines.push("## Operating depth — fetch on demand via `get_information`");
    lines.push("");
    lines.push(
      "For depth on any concept the session-init spec doesn't spell out, call `get_information({topic: '<slug>'})`. Topics available right now:",
    );
    lines.push("");
    for (const t of guidanceTopics) {
      lines.push(`- **${t.topic}** — ${t.whenToRead}`);
    }
  }

  return lines.join("\n");
}

export function formatDocList(
  docs: DocSummary[],
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  lines.push("# Documents");
  lines.push("");

  for (const d of docs) {
    const url = appBaseUrl ? `\n  URL: ${docUrl(appBaseUrl, d.docType, d.handle)}` : "";
    const ref = maybeDocRef(slugs, d);
    lines.push(
      `- **${d.title}** (${d.handle}) [${d.status.toUpperCase()}] type: ${d.docType} — ${d.sectionCount} sections, created ${formatDate(d.createdAt)}, status changed ${formatDate(d.statusChangedAt)}\n  ref: ${ref}${url}`,
    );
  }

  lines.push("");
  lines.push(`${docs.length} documents total`);
  if (docs.length > 0) {
    lines.push("");
    lines.push("Open one with `get_doc({ref})` — the response carries phase + allowed-tools guidance.");
  }

  return lines.join("\n").trimEnd();
}

// ══════════════════════════════════════
// Doc status header (prepended to comment tool responses so status stays
// visible alongside section/decision/task-centric output).
// ══════════════════════════════════════

export function formatDocStatusHeader(doc: Doc): string {
  return `Doc: ${doc.title} (${doc.handle}) · Status: ${doc.status.toUpperCase()} (changed ${formatDate(doc.statusChangedAt)})`;
}

// ══════════════════════════════════════
// Comments
// ══════════════════════════════════════

// Badge for typed comments (t-8 / Section 7 of doc-10). Visible only when the comment
// carries a non-default type or non-default source — keeps existing `discussion`/`human`
// rendering byte-identical so old tests / consumers don't churn.
function commentBadge(comment: DocComment): string {
  const parts: string[] = [];
  if (comment.source && comment.source !== "human") parts.push(comment.source.toUpperCase());
  if (comment.commentType && comment.commentType !== "discussion") {
    parts.push(comment.commentType.toUpperCase());
  }
  if (parts.length === 0) return "";
  return ` [${parts.join(" · ")}]`;
}

// doc-26 t-5: cross_reference comments now carry one of four structured FK
// columns (referenceBriefId / referenceStandardId / referenceDecisionId /
// referenceTaskId). The rendered target handle is fetched via join through the
// FK so the line always shows the entity's CURRENT handle — no handle-string
// drift across renames. Callers can pre-resolve handles into the lookup map
// and pass it in; if no handle is available the kind is rendered alone (the
// FK existence is still visible via the suffix marker).
//
// b-105: the FK column `referenceBriefId` predates the Spec → Spec rename and
// remains as-is in the DB schema; the user-facing discriminator below is
// `"spec"` so emitted prose ("Cross-reference: spec → ...") matches the new
// vocabulary.
export type CommentReferenceLookup = Map<string, { kind: "spec" | "standard" | "decision" | "task"; handle: string }>;

function commentReferenceLine(
  comment: DocComment,
  lookup?: CommentReferenceLookup,
): string | null {
  // Prefer the resolved handle when the caller pre-fetched it; otherwise
  // surface the FK kind + UUID so the line still carries information when
  // a caller hasn't joined yet.
  const resolved = lookup?.get(comment.id);
  if (resolved) {
    return `Cross-reference: ${resolved.kind} → ${resolved.handle}`;
  }
  if (comment.referenceBriefId) return `Cross-reference: spec → (id: ${comment.referenceBriefId})`;
  if (comment.referenceStandardId) return `Cross-reference: standard → (id: ${comment.referenceStandardId})`;
  if (comment.referenceDecisionId) return `Cross-reference: decision → (id: ${comment.referenceDecisionId})`;
  if (comment.referenceTaskId) return `Cross-reference: task → (id: ${comment.referenceTaskId})`;
  return null;
}

export function formatComment(
  comment: DocComment,
  lookupOrSlugs?: CommentReferenceLookup | FormatterRefContext,
  doc?: Pick<Doc, "docType" | "handle">,
): string {
  // Per b-36 T-6 / T-2 the canonical comment ref leads the body. Older
  // callers pass a `CommentReferenceLookup` Map; new callers pass
  // `{namespace, memex}` slugs + the parent doc. We distinguish by shape.
  const lookup =
    lookupOrSlugs instanceof Map ? (lookupOrSlugs as CommentReferenceLookup) : undefined;
  const slugs =
    !lookup && lookupOrSlugs && typeof lookupOrSlugs === "object" && "namespace" in lookupOrSlugs
      ? (lookupOrSlugs as FormatterRefContext)
      : undefined;

  const status = comment.resolvedAt ? "[RESOLVED]" : "[OPEN]";
  const badge = commentBadge(comment);
  const headerLines: string[] = [];
  if (slugs && doc) {
    const ref = buildChildRef(slugs, doc, { type: "comments", seq: comment.seq });
    headerLines.push(`ref: ${ref}`);
  }
  headerLines.push(
    // spec-259 t-3: comment byline shows WHO (title-cased) + WHEN (relative) —
    // `timeAgo` surfaces staleness at a glance; `formatDate` stays for the
    // non-comment callers above.
    `${status}${badge} **${capitalizeDisplayName(comment.authorName)}** (${timeAgo(comment.createdAt)}):`,
    comment.content,
  );
  const refLine = commentReferenceLine(comment, lookup);
  if (refLine) headerLines.push(refLine);
  if (comment.resolution) {
    headerLines.push(`Resolution: ${comment.resolution}`);
  }
  return headerLines.join("\n");
}

/** Every comment a grouped result holds, across its target groups. */
function groupedCommentCount(result: DocCommentsResult): number {
  const groups = [result.sections, result.decisions, result.tasks, result.acs ?? []];
  return groups.reduce((n, group) => n + group.reduce((m, e) => m + e.comments.length, 0), 0);
}

export function formatDocComments(
  result: DocCommentsResult,
  slugs?: FormatterRefContext,
  parentDoc?: Pick<Doc, "docType" | "handle">,
): string {
  const { sections, decisions, tasks } = result;
  const total = groupedCommentCount(result);

  if (total === 0) return "No comments on this document.";

  const lines: string[] = [];
  lines.push(`# Comments (${total} total)`);
  lines.push("");

  // spec-538 dec-5 (ac-20) — comments are unbounded free text that accumulates
  // for a Spec's whole life, and nothing prunes them. Measured: spec-510 at ten
  // comments reached ~55% of the client cap. Whole comments are dropped from the
  // end and announced; never cut mid-comment, for the same reason dec-4 refuses
  // to cut a section body — a half-rendered item read as a whole one is worse
  // than one that is honestly absent.
  //
  // The marker is reserved up front so announcing the omission cannot itself
  // push the response over the line it announces.
  const COMMENT_LIST_RESERVE = 240;
  const commentBudget = effectiveBudget() - COMMENT_LIST_RESERVE;
  let spent = lines.join("\n").length;
  let omitted = 0;
  let stopped = false;
  const pushGroupHeader = (...header: string[]): void => {
    if (stopped) return;
    for (const h of header) {
      spent += h.length + 1;
      lines.push(h);
    }
  };
  const pushComment = (c: DocComment): void => {
    if (stopped) {
      omitted++;
      return;
    }
    const text = formatComment(c, slugs, parentDoc);
    if (spent + text.length + 2 > commentBudget) {
      stopped = true;
      omitted++;
      return;
    }
    spent += text.length + 2;
    lines.push(text);
    lines.push("");
  };

  for (const { section, comments } of sections) {
    pushGroupHeader(
      `## Section: ${section.title ?? section.sectionType}`,
      ...(parentDoc
        ? [`Section ref: ${maybeChildRef(slugs, parentDoc, "sections", section.seq)}`]
        : []),
      "",
    );
    for (const c of comments) pushComment(c);
  }

  for (const { decision, comments } of decisions) {
    pushGroupHeader(
      `## Decision: dec-${decision.seq} — ${decision.title}`,
      ...(parentDoc
        ? [`Decision ref: ${maybeChildRef(slugs, parentDoc, "decisions", decision.seq)}`]
        : []),
      "",
    );
    for (const c of comments) pushComment(c);
  }

  for (const { task, comments } of tasks) {
    pushGroupHeader(
      `## Task: t-${task.seq} — ${task.title}`,
      ...(parentDoc
        ? [`Task ref: ${maybeChildRef(slugs, parentDoc, "tasks", task.seq)}`]
        : []),
      "",
    );
    for (const c of comments) pushComment(c);
  }

  for (const { ac, comments } of result.acs ?? []) {
    pushGroupHeader(
      `## Criterion: ac-${ac.seq}`,
      ...(parentDoc ? [`Criterion ref: ${maybeChildRef(slugs, parentDoc, "acs", ac.seq)}`] : []),
      `Statement: ${ac.statement}`,
      "",
    );
    for (const c of comments) pushComment(c);
  }

  // A Spec whose comments fit is rendered exactly as before — no marker, same
  // bytes (ac-26).
  if (omitted > 0) {
    lines.push(
      `… ${omitted} more comment${omitted === 1 ? "" : "s"} not shown — this Spec holds more comment text than one response can carry. Read one in place with get_doc on its section, decision or task ref.`,
    );
  }

  return lines.join("\n").trimEnd();
}

export function formatReviewComments(
  result: DocCommentsResult,
  slugs?: FormatterRefContext,
  parentDoc?: Pick<Doc, "docType" | "handle">,
): string {
  const { sections, decisions, tasks } = result;
  const total = groupedCommentCount(result);

  if (total === 0) return "No open comments to review.";

  const lines: string[] = [];
  lines.push(`# Review: ${total} open comments`);
  lines.push("");
  lines.push(
    "For each comment, consider the feedback in context. " +
    "Use section(verb: 'update') / decision(verb: 'resolve') / task({verb: 'update', status}) to make changes, " +
    "then comment({verb: 'resolve', ref, resolution}) describing what was done."
  );
  lines.push("");

  for (const { section, comments } of sections) {
    lines.push("---");
    lines.push("");
    lines.push(`## Section: ${section.title ?? section.sectionType}`);
    if (parentDoc) {
      lines.push(`Section ref: ${maybeChildRef(slugs, parentDoc, "sections", section.seq)}`);
    }
    lines.push("");
    lines.push("### Current content");
    lines.push(section.content);
    lines.push("");
    lines.push(`### Open comments (${comments.length})`);
    for (const c of comments) {
      lines.push(formatComment(c, slugs, parentDoc));
      lines.push("");
    }
  }

  for (const { decision, comments } of decisions) {
    lines.push("---");
    lines.push("");
    lines.push(`## Decision: dec-${decision.seq} — ${decision.title} [${decision.status.toUpperCase()}]`);
    if (parentDoc) {
      lines.push(`Decision ref: ${maybeChildRef(slugs, parentDoc, "decisions", decision.seq)}`);
    }
    if (decision.context) {
      lines.push("");
      lines.push("### Context");
      lines.push(decision.context);
    }
    lines.push("");
    lines.push(`### Open comments (${comments.length})`);
    for (const c of comments) {
      lines.push(formatComment(c, slugs, parentDoc));
      lines.push("");
    }
  }

  for (const { task, comments } of tasks) {
    lines.push("---");
    lines.push("");
    lines.push(`## Task: t-${task.seq} — ${task.title} [${task.status.toUpperCase()}]`);
    if (parentDoc) {
      lines.push(`Task ref: ${maybeChildRef(slugs, parentDoc, "tasks", task.seq)}`);
    }
    lines.push("");
    lines.push("### Description");
    lines.push(task.description);
    lines.push("");
    lines.push(`### Open comments (${comments.length})`);
    for (const c of comments) {
      lines.push(formatComment(c, slugs, parentDoc));
      lines.push("");
    }
  }

  for (const { ac, comments } of result.acs ?? []) {
    lines.push("---");
    lines.push("");
    lines.push(`## Criterion: ac-${ac.seq} [${ac.status.toUpperCase()}]`);
    if (parentDoc) {
      lines.push(`Criterion ref: ${maybeChildRef(slugs, parentDoc, "acs", ac.seq)}`);
    }
    lines.push("");
    lines.push("### Current statement");
    lines.push(ac.statement);
    lines.push("");
    lines.push(`### Open comments (${comments.length})`);
    for (const c of comments) {
      lines.push(formatComment(c, slugs, parentDoc));
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd();
}

export function formatCommentList(
  comments: DocComment[],
  slugs?: FormatterRefContext,
  doc?: Pick<Doc, "docType" | "handle">,
): string {
  if (comments.length === 0) return "No comments on this section.";

  const open = comments.filter((c) => !c.resolvedAt);
  const resolved = comments.filter((c) => c.resolvedAt);

  const lines: string[] = [];
  lines.push(`# Comments (${open.length} open, ${resolved.length} resolved)`);
  lines.push("");

  for (const c of open) {
    lines.push(formatComment(c, slugs, doc));
    lines.push("");
  }

  if (resolved.length > 0) {
    lines.push("---");
    lines.push("## Resolved");
    lines.push("");
    for (const c of resolved) {
      lines.push(formatComment(c, slugs, doc));
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd();
}

// ══════════════════════════════════════
// Decisions
// ══════════════════════════════════════

function decisionStatusBadge(decision: Decision): string {
  switch (decision.status) {
    case "resolved":
      return "[RESOLVED]";
    case "candidate":
      return "[CANDIDATE]";
    case "rejected":
      return "[REJECTED]";
    case "open":
    default:
      return "[OPEN]";
  }
}

// t-20 W-A: when a parent doc is in scope, surface the qualified `doc-N:D-M`
// handle as the canonical reference (Specs and free-form documents share the
// `doc-N` namespace per the revised doc-26). Falls back to the bare `D-M` form
// when no parent doc is supplied (the formatDecisionList caller path). The
// bare prefix is `D-`; the qualified suffix uses the parent's stored handle
// as-is.
function decisionRef(decision: Decision, parentDoc?: Doc): string {
  if (parentDoc?.handle) return `${parentDoc.handle}:D-${decision.seq}`;
  return `D-${decision.seq}`;
}

// Source pill — only rendered for non-default ('agent') values to keep the existing
// human-authored decision output byte-identical for legacy consumers.
function decisionSourcePill(decision: Decision): string {
  if (decision.source === "agent") return " [AGENT]";
  return "";
}

// b-97 t-1 dec-1: when a resolved decision has both `options` and a non-null
// `chosenOptionIndex`, surface the picked option's label inline so an agent
// reading `get_doc` markdown can see WHAT was chosen, not just the resolution
// prose. Returns null when the decision didn't go through the option-picker
// path (no options, or resolved without setting chosenOptionIndex) so the
// caller can decide whether to emit the line at all.
function decisionChoseLine(decision: Decision): string | null {
  if (decision.chosenOptionIndex === null || decision.chosenOptionIndex === undefined) {
    return null;
  }
  const options = (decision.options as DecisionOption[] | null) ?? [];
  const chosen = options[decision.chosenOptionIndex];
  if (!chosen) return null;
  return `  Chose: ${chosen.label}`;
}

// b-97 t-1 dec-1: surface the structured options on any decision that has
// them (open / candidate / resolved). An agent reading the spec can see
// what's on the table without calling `decision(verb: "approve")` or
// `get_decision_impact` to fetch the options separately. Returns null when
// no options are stored; the caller skips emitting the block entirely.
function decisionOptionsBlock(decision: Decision): string | null {
  const options = (decision.options as DecisionOption[] | null) ?? [];
  if (options.length === 0) return null;
  const chosen = decision.chosenOptionIndex;
  const lines = ["  Options:"];
  options.forEach((opt, idx) => {
    const marker = chosen === idx ? " ← CHOSEN" : "";
    lines.push(`    ${idx}. ${opt.label}${marker}`);
    if (opt.trade_offs) {
      lines.push(`       Trade-offs: ${opt.trade_offs}`);
    }
  });
  return lines.join("\n");
}

// spec-538 t-3 (ac-8) — cut prose to a budget without pretending it was whole.
// Returns the kept text plus whether anything was dropped, so the caller can say
// so rather than leaving an abrupt ending to be noticed.
function excerptFor(text: string, max: number): { text: string; truncated: boolean } {
  if (!Number.isFinite(max) || text.length <= max) return { text, truncated: false };
  if (max <= 0) return { text: "", truncated: true };
  return { text: text.slice(0, max).trimEnd(), truncated: true };
}

function formatDecision(
  decision: Decision & { facets?: string[] },
  parentDoc?: Doc,
  slugs?: FormatterRefContext,
  // spec-538 dec-1 — how much of this decision's RESOLUTION may be spent.
  // Infinity renders exactly as before (tier 1, the common case, ac-11); a finite
  // budget excerpts the resolution and drops the background (dec-1 option (b) is
  // "first N characters of the resolution plus a marker and the ref" — context and
  // options are background, not the settled answer); 0 leaves headline + ref only,
  // which is where the excerpt floor lands rather than emitting a fragment nobody
  // could act on.
  perDecisionChars: number = Number.POSITIVE_INFINITY,
): string {
  const status = decisionStatusBadge(decision);
  const source = decisionSourcePill(decision);
  const refLabel = decisionRef(decision, parentDoc);
  const lines = [`- ${refLabel} ${status}${source}: "${decision.title}"`];
  // spec-538 dec-8 — status decides. An OPEN decision is the one thing on a
  // Spec a reader must act on; cutting it as hard as one settled three weeks ago
  // inverts the rule. dec-5 rejected this shape on a sample where all seven
  // decisions were resolved, so it cut identically — an argument from one
  // sample, not from the principle. Amended there.
  const budgeted = Number.isFinite(perDecisionChars) && decision.status !== "open";
  // The allowance is what this decision may occupy IN TOTAL, so the scaffolding it
  // cannot drop — the headline, the marker, the ref line — is measured first and
  // the resolution gets what is left. Budgeting the resolution alone was the first
  // version, and it overran by roughly 140 chars per decision: the bound held for
  // the excerpt and not for the response, which is the only one that matters.
  const fixedCost = budgeted
    ? lines[0].length +
      (decision.resolution ? 60 : 0) +
      (parentDoc ? 80 : 0)
    : 0;
  const resolutionBudget = budgeted
    ? Math.max(0, perDecisionChars - fixedCost)
    : perDecisionChars;
  if (decision.resolution) {
    const kept = excerptFor(decision.resolution, resolutionBudget);
    if (kept.text) lines[0] += ` → "${kept.text}"`;
    // The marker is the honest half of the excerpt: an agent must be able to tell
    // text was withheld without inferring it from a sentence that stops. The ref
    // line below is the door (spec-538 dec-6 makes it open).
    // ac-32 — say what was actually removed. The old marker spoke only of the
    // resolution while context, options and facets were DELETED entirely, and
    // it said "shortened" even when the allowance was 0 and nothing was shown.
    if (kept.truncated) {
      lines.push(
        kept.text
          ? `  … [resolution shortened; context and options not shown — the full decision is at the ref below]`
          : `  … [resolution not shown — the full decision is at the ref below]`,
      );
    }
  }
  // Background is dropped rather than shortened once a budget applies. Truncating
  // context AND resolution would spend the same bytes twice on the same decision
  // and leave neither usable.
  if (!budgeted) {
    const chose = decisionChoseLine(decision);
    if (chose) lines.push(chose);
    const options = decisionOptionsBlock(decision);
    if (options) lines.push(options);
    if (decision.context) {
      lines.push(`  Context: ${decision.context}`);
    }
  }
  // spec-445 dec-2 — the decision's facet classification, surfaced on retrieval as
  // context (it informs the ballots of the tasks that implement it; it never pre-fills them).
  if (!budgeted && decision.facets && decision.facets.length > 0) {
    lines.push(`  Facets: ${decision.facets.join(", ")}`);
  }
  // The ref is emitted at EVERY budget, including 0 — it is what makes a shortened
  // decision a door rather than a dead end.
  if (parentDoc) {
    const canonical = maybeChildRef(slugs, parentDoc, "decisions", decision.seq);
    lines.push(`  ref: ${canonical}`);
  }
  return lines.join("\n");
}

// spec-538 t-10 (ac-23, ac-24) — render ONE addressed child, in full.
//
// dec-1 chose the bounded excerpt over headline-only because headline-only
// "requires the agent to know it should ask for more, and the founding incident
// is an agent that did not know". The excerpt was meant to be a door. Until
// dec-6 there was no door: nothing on the surface read a single decision, and
// `get_doc` refused the ref outright.
//
// NEVER EXCERPTED (ac-24). A child fetched by its own ref is the thing the
// truncation marker pointed at. Budgeting it would send the reader back to the
// same locked room — so the budget deliberately does not reach here. One child
// cannot approach the cap: the largest resolution measured anywhere is a few
// thousand characters against a body budget of forty thousand.
export function formatResolvedChild(
  entity:
    | { kind: "decision"; row: Decision & { facets?: string[] } }
    | { kind: "section"; row: DocSection }
    | { kind: "task"; row: TaskWithBlockers },
  doc: Doc,
  slugs?: FormatterRefContext,
  appBaseUrl?: string,
): string {
  const lines: string[] = [];
  lines.push(`ref: ${maybeDocRef(slugs, doc)} — one ${entity.kind}, in full`);
  if (appBaseUrl) {
    lines.push(`URL: ${docUrl(appBaseUrl, doc.docType, doc.handle)}`);
  }
  lines.push("");

  if (entity.kind === "decision") {
    lines.push(formatDecision(entity.row, doc, slugs));
  } else if (entity.kind === "task") {
    lines.push(formatTask(entity.row, undefined, slugs, doc));
  } else {
    const section = entity.row;
    lines.push(`## ${section.title ?? section.sectionType}`);
    lines.push(section.content);
    lines.push("");
    lines.push(
      `Section #${section.seq} | ref: ${maybeChildRef(slugs, doc, "sections", section.seq)} | Type: ${section.sectionType} | Updated: ${formatDate(section.updatedAt)}`,
    );
  }

  return lines.join("\n");
}

function formatDecisionList(
  decs: (Decision & { facets?: string[] })[],
  parentDoc?: Doc,
  slugs?: FormatterRefContext,
  perDecisionChars: number = Number.POSITIVE_INFINITY,
): string {
  const open = decs.filter((d) => d.status === "open");
  const resolved = decs.filter((d) => d.status === "resolved");

  const lines: string[] = [];
  lines.push(
    `## Decisions (${decs.length} total: ${open.length} open, ${resolved.length} resolved)`
  );

  // The `## Decisions (…)` header above is part of what this block spends, so it
  // is charged across the entries rather than added on top of a budget that has
  // already been divided.
  const headerShare = Number.isFinite(perDecisionChars) && decs.length > 0
    ? Math.ceil((lines[0].length + 1) / decs.length)
    : 0;
  const perEntry = Number.isFinite(perDecisionChars)
    ? Math.max(0, perDecisionChars - headerShare)
    : perDecisionChars;

  for (const d of decs) {
    // Pass parentDoc through so each list entry surfaces the qualified `M-N:D-M`
    // handle (t-20 W-A) when a parent doc is in scope.
    lines.push(formatDecision(d, parentDoc, slugs, perEntry));
  }

  return lines.join("\n");
}

// ══════════════════════════════════════
// Tasks
// ══════════════════════════════════════

function formatCommentBadge(counts?: { open: number; resolved: number }): string {
  if (!counts) return "";
  const parts: string[] = [];
  if (counts.open > 0) parts.push(`${counts.open} open`);
  if (counts.resolved > 0) parts.push(`${counts.resolved} resolved`);
  if (parts.length === 0) return "";
  const label = counts.open + counts.resolved === 1 ? "comment" : "comments";
  return ` [${parts.join(", ")} ${label}]`;
}

function formatTask(
  t: TaskWithBlockers & { facets?: string[]; servesAcSeqs?: number[] },
  commentCounts?: { open: number; resolved: number },
  slugs?: FormatterRefContext,
  parentDoc?: Pick<Doc, "docType" | "handle">,
  // spec-538 dec-8 — how much this task may occupy IN TOTAL. Infinity renders
  // exactly as before. A finite budget applies the rule:
  //
  //   what is finished becomes a summary; what is outstanding stays readable
  //
  // so a COMPLETE task collapses to a map (title, status, criteria count, ref)
  // while an incomplete one keeps its description and its unchecked criteria.
  // Tasks were the one region the first ladder never counted; measured on
  // spec-538 they were 33,689 chars — of which 9 complete tasks carried 30,606.
  budgetChars: number = Number.POSITIVE_INFINITY,
): string {
  let statusLabel: string;
  if (t.blocked) {
    const blockerNames: string[] = [];
    for (const d of t.blockedByDecisions) blockerNames.push(`dec-${d.seq}`);
    for (const w of t.blockedByTasks) blockerNames.push(`t-${w.seq}`);
    statusLabel = `BLOCKED by ${blockerNames.join(", ")}`;
  } else if (t.status === "not_started") {
    statusLabel = "READY";
  } else {
    statusLabel = t.status.toUpperCase();
  }

  const badge = formatCommentBadge(commentCounts);
  const lines = [`- t-${t.seq} [${statusLabel}]: "${t.title}"${badge}`];
  // spec-579: what the task serves, kept under the header so it survives the budget.
  if (t.servesAcSeqs && t.servesAcSeqs.length > 0) {
    lines.push(`  Serves: ${t.servesAcSeqs.map((n) => `ac-${n}`).join(", ")}`);
  }
  const budgeted = Number.isFinite(budgetChars);
  const criteria = (t.acceptanceCriteria ?? []) as AcceptanceCriterion[];
  const checked = criteria.filter((c) => c.done).length;
  const isComplete = t.status === "complete";

  if (budgeted && isComplete) {
    // MAP. The work is done; the detail is history, one call away at the ref.
    if (criteria.length > 0) {
      lines.push(
        `  [${criteria.length} acceptance criteria, ${checked} checked · description not included — get_doc on the ref below]`,
      );
    } else {
      lines.push(`  [description not included — get_doc on the ref below]`);
    }
  } else if (!budgeted) {
    if (t.description) lines.push(`  ${t.description}`);
    if (t.sectionRef) lines.push(`  Section: ${t.sectionRef}`);
    // spec-445 dec-2 — the task's facet classification, surfaced on retrieval.
    if (t.facets && t.facets.length > 0) {
      lines.push(`  Facets: ${t.facets.join(", ")}`);
    }
    if (criteria.length > 0) {
      lines.push(`  Acceptance criteria:`);
      for (const c of criteria) {
        lines.push(`    ${c.done ? "[x]" : "[ ]"} ${c.description}`);
      }
    }
  } else {
    // An OUTSTANDING task under a budget. Everything inside it is bounded —
    // the first version budgeted only the description and left the criteria
    // list free, which is a per-item guarantee wearing a budget's clothes:
    // 6 unchecked criteria x 130 chars x 50 tasks is 39,000 unaccounted chars.
    // ac-31 exists because that is exactly how this Spec's first bound failed.
    const overhead = lines[0].length + 220; // ref line + the two markers below
    const spendable = Math.max(0, budgetChars - overhead);

    // Criteria come first and get the larger share: they are what an agent acts
    // on, where the description is why. Unchecked ones are listed until the
    // share runs out; CHECKED ones never list at all, only count.
    const forCriteria = Math.floor(spendable * 0.6);
    const unchecked = criteria.filter((c) => !c.done);
    const shown: string[] = [];
    let spent = 0;
    for (const c of unchecked) {
      const line = `    [ ] ${c.description}`;
      if (spent + line.length + 1 > forCriteria) break;
      spent += line.length + 1;
      shown.push(line);
    }

    if (t.description) {
      const kept = excerptFor(t.description, spendable - spent);
      if (kept.text) lines.push(`  ${kept.text}`);
      if (kept.truncated) {
        lines.push(`  … [description shortened — the full task is at the ref below]`);
      }
    }

    if (criteria.length > 0) {
      lines.push(`  Acceptance criteria:`);
      const hidden = unchecked.length - shown.length;
      if (checked > 0 || hidden > 0) {
        const parts: string[] = [];
        if (checked > 0) parts.push(`${checked} checked`);
        if (hidden > 0) parts.push(`${hidden} more outstanding`);
        lines.push(`    [${parts.join(", ")}, not listed — see the ref below]`);
      }
      for (const line of shown) lines.push(line);
    }
  }

  // The ref is emitted at every budget — it is what makes a mapped task a door.
  if (parentDoc) {
    const canonical = maybeChildRef(slugs, parentDoc, "tasks", t.seq);
    lines.push(`  ref: ${canonical}`);
  }
  return lines.join("\n");
}

function formatTaskList(
  items: (TaskWithBlockers & { facets?: string[] })[],
  commentCounts?: Map<string, { open: number; resolved: number }>,
  slugs?: FormatterRefContext,
  parentDoc?: Pick<Doc, "docType" | "handle">,
  perTaskChars: number = Number.POSITIVE_INFINITY,
): string {
  const ready = items.filter((t) => !t.blocked && t.status === "not_started");
  const blocked = items.filter((t) => t.blocked);
  const inProgress = items.filter((t) => t.status === "in_progress");
  const complete = items.filter((t) => t.status === "complete");

  const lines: string[] = [];
  lines.push(
    `## Tasks (${items.length} total: ${ready.length} ready, ${blocked.length} blocked, ${inProgress.length} in progress, ${complete.length} complete)`
  );

  // spec-538 dec-8 — a COMPLETE task collapses to a fixed-size map whatever the
  // allowance, so the negotiable budget belongs entirely to the outstanding
  // work. Splitting it across all items would starve the tasks a reader is
  // actually working on to pay for history nobody is reading.
  const outstanding = items.filter((t) => t.status !== "complete").length;
  const completeCount = items.length - outstanding;

  // ONE subtraction chain, in order. An earlier version reserved the list-level
  // costs twice — once here and once at the bound below — so the single
  // outstanding task no longer fitted in its own list and was dropped whole.
  const OMISSION_RESERVE = 200;
  const listReserve = lines[0].length + OMISSION_RESERVE;
  const available = Number.isFinite(perTaskChars)
    ? Math.max(0, perTaskChars - listReserve)
    : Number.POSITIVE_INFINITY;

  // A mapped task costs a fixed floor whatever the allowance. Reserve those
  // first, then divide what is left among the work still outstanding — the
  // budget belongs to what someone is doing, not to what is finished.
  const MAPPED_TASK_COST = 260;
  const forOutstanding = Number.isFinite(available)
    ? Math.max(0, available - MAPPED_TASK_COST * completeCount)
    : Number.POSITIVE_INFINITY;
  const perOutstanding =
    Number.isFinite(available) && outstanding > 0
      ? Math.floor(forOutstanding / outstanding)
      : forOutstanding;

  const render = (t: TaskWithBlockers & { facets?: string[] }): string =>
    formatTask(
      t,
      commentCounts?.get(t.id),
      slugs,
      parentDoc,
      t.status === "complete" ? perTaskChars : perOutstanding,
    );

  if (!Number.isFinite(perTaskChars)) {
    for (const t of items) lines.push(render(t));
    return lines.join("\n");
  }

  // Even at a zero allowance a task costs a floor — its headline, its ref, its
  // criteria count — roughly 200 chars that cannot be dropped. At 200 tasks the
  // floor ALONE is the whole budget. So the list itself is bounded, exactly as
  // `list_docs` had to be (dec-5's correction: one line per item is not a bound,
  // it is a coefficient).
  //
  // Outstanding work is rendered first, so when the list must be cut it is the
  // finished tasks that fall off the end — the same rule as everywhere else.
  const outstandingFirst = [
    ...items.filter((t) => t.status !== "complete"),
    ...items.filter((t) => t.status === "complete"),
  ];
  const { kept, omitted } = boundRenderedList(outstandingFirst.map(render), {
    budgetChars: Math.max(1, available),
    reservedChars: 0, // already taken out of `available` above
  });
  for (const entry of kept) lines.push(entry);
  if (omitted > 0) {
    lines.push(
      `… ${omitted} more task${omitted === 1 ? "" : "s"} not shown — this Spec holds more than one response can carry; fetch one with get_doc on its ref.`,
    );
  }

  return lines.join("\n");
}

// Pre-task reminder block — prepended to formatReadyTasks so every entry into
// `build` carries the standards-first / read-before-write / honest-verification
// framing the workflow skill calls out as non-negotiable.
const READY_TASKS_PREAMBLE = [
  "**Before you start a task:**",
  "1. Re-read the Spec narrative with `get_doc(specHandle)` — resolved decisions are constraints on how you implement.",
  "2. `search_memex({ query, kind: 'standard' })` for the area you're touching. Zero results isn't a skip-signal; it's a cold-start signal — note the gap and, once a pattern stabilises, create the standard with `create_doc({ docType: 'standard' })`.",
  "3. Read the existing code before writing new code.",
  "",
  "A task is `complete` only when verification actually runs — type checks pass, tests pass, the new code path is exercised. Plausibility is the failure mode.",
].join("\n");

export function formatReadyTasks(
  items: Task[],
  docHandle: string,
  slugs?: FormatterRefContext,
  parentDoc?: Pick<Doc, "docType" | "handle">,
): string {
  if (items.length === 0) {
    return `# Ready Tasks\n\nNo unblocked, not-started tasks in ${docHandle}.\n\nAll tasks are either blocked, in progress, or complete.`;
  }

  const lines: string[] = [];
  lines.push(`# Ready Tasks (${items.length})`);
  lines.push("");
  lines.push(READY_TASKS_PREAMBLE);
  lines.push("");
  lines.push("These tasks are unblocked and ready to start:");
  lines.push("");

  for (const t of items) {
    const taskRef = parentDoc
      ? maybeChildRef(slugs, parentDoc, "tasks", t.seq)
      : `t-${t.seq}`;
    lines.push(`- t-${t.seq}: "${t.title}"`);
    lines.push(`  ${t.description}`);
    lines.push(
      `  → Start with \`task({verb: "update", ref: "${taskRef}", status: "in_progress"})\``,
    );
  }

  return lines.join("\n");
}

// ══════════════════════════════════════
// Phase-Aware Spec Guidance
// ══════════════════════════════════════
// For Specs, guidance is driven off lifecycle status (specify → build → verify →
// done; spec-664 made draft a flag beside the phase — see doc-10 / std-19 for the SDD Standard). The status-rename
// agent is widening the enum in parallel; both legacy ("review"/"implementation")
// and new ("specify"/"build"/"verify") values map onto the same phase so the right
// copy ships regardless of which lands first. Non-Spec docs and any unrecognised
// status fall back to data-shape inference.

// spec-355 dry-1: SpecPhase is canonical in @memex/shared (imported above).

/**
 * sol-4 (spec-368): the single source of phase derivation. Maps a raw doc
 * status (legacy + canonical Spec phases) onto the five-element SpecPhase enum,
 * returning `null` for any unrecognised status. Previously duplicated in
 * `agent/context-builder.ts` (`statusToPhase`), which now delegates here.
 */
export function phaseFromStatus(status: string): SpecPhase | null {
  switch (status) {
    // spec-664: draft is no longer a phase. A Spec never carries it (CHECK
    // documents_spec_not_draft); a non-Spec document that still starts in 'draft'
    // reads as the first phase, which is what its guidance always was.
    case "draft":
    case "specify":
    case "review":
      return "specify";
    case "build":
    case "implementation":
      return "build";
    case "verify":
      return "verify";
    case "done":
    case "approved":
      return "done";
    default:
      return null;
  }
}

// b-68 t-7: phase static prose (intent + allowance) is now sourced from
// `BASE_SCAFFOLD.phases[phase]` rather than hand-written switch statements.
// The structured `{allowed, blocked}` arrays on the PhaseNode are the data
// form of the legacy `**Allowed now:** ... **Blocked now:** ...` line. We
// render them back into that same text shape so existing tool responses stay
// close to byte-identical for the agent.
function phaseNode(phase: SpecPhase): PhaseNode | undefined {
  return BASE_SCAFFOLD.phases.find((p) => p.phase === phase);
}

function renderAllowanceLine(phase: SpecPhase): string {
  const node = phaseNode(phase);
  if (!node) return "";
  // Done is a degenerate case: the allowance set is "read-only" — pinned
  // as a single sentence rather than a list of every read tool, matching the
  // legacy line shape ("Read-only. Spec is closed.").
  if (phase === "done") {
    return "Read-only. Spec is closed.";
  }
  // Verify is similarly compressed: the data-form lists which mutators stay
  // available, but the legacy line surfaces the human-only `done` block as
  // the load-bearing fact. Preserve that phrasing.
  if (phase === "verify") {
    return "**Allowed now:** validation + revision. **Human-only:** moving to `done`.";
  }
  // Build allowance is rendered as the legacy summary phrase rather than the
  // data-form list — the structured allowance carries the same information
  // (full task surface + sections + decisions + drift / standard-change
  // proposals) but the prose line is what the agent already expects.
  if (phase === "build") {
    return "**Allowed now:** full task surface, execution plans, `standard(verb: \"flag-drift\")`, `standard(verb: \"propose-change\")`, sections, decisions.";
  }
  // Specify carries the data-form allowance (decisions + sections,
  // tasks blocked). Render the structured arrays back into the canonical line
  // shape so callers see the original wording.
  const allowedList = node.allowance.allowed
    .map((name) => {
      // Decoration parity with the legacy line: decision(verb: "create") is the
      // candidate-aware variant in specify.
      if (name === 'decision(verb: "create")') return "`decision(verb: \"create\")` (incl. status='candidate')";
      return `\`${name}\``;
    })
    .join(", ");
  // The legacy line spelled blocked tools out explicitly: "task creation
  // (`create_task`)", now `task(verb: "create")`, "execution plans". Pull the same phrasing from the
  // structured `blocked` set.
  const blockedLabel = (() => {
    const set = new Set(node.allowance.blocked);
    const parts: string[] = [];
    if (set.has("task")) parts.push('task creation (`task(verb: "create")`)');
    if (set.has("execution_plans")) parts.push("execution plans");
    return parts.join(", ");
  })();
  return `**Allowed now:** ${allowedList}. **Blocked now:** ${blockedLabel}.`;
}

function renderHeaderLine(phase: SpecPhase): string {
  const node = phaseNode(phase);
  if (!node) return "";
  return `**Phase:** ${phase} — ${node.intent}`;
}

/**
 * Per dec-1 of doc-20: terse `spec(verb: update)` (formerly update_doc / publish_spec) responses
 * include a one-line phase summary so the agent doesn't need a follow-up
 * `assess_spec` call to learn what's allowed at the new phase. Returns
 * `null` if the status isn't a Spec phase (no header to render).
 *
 * b-68 t-7: the allowance text is derived from `BASE_SCAFFOLD.phases`
 * (specifically `phaseNode(phase).allowance`) rather than hand-coded.
 */
export function formatTerseSpecPhase(status: string): string | null {
  const phase = phaseFromStatus(status);
  if (!phase) return null;
  return `Phase: ${phase}. ${renderAllowanceLine(phase).replace(/\*\*/g, "")}`;
}

/**
 * spec-121 mechanism 1 — the build-phase uncovered-AC nag footer.
 *
 * Pure: given a Spec handle and its ACs (with derived verification state),
 * returns the footer naming every AC that is `untested` or `failing`, split
 * into two labelled groups with their own remediation verb. Returns "" when no
 * AC needs attention — i.e. all ACs are `verified` or `stale` (dec-3: only a
 * passing test clears the nag; `stale` counts as covered-and-passing).
 *
 * Covers BOTH scope and implementation ACs (dec-4). The static prose comes
 * from `BUILD_AC_NAG_PROSE` in the Scaffold (dec-2); only the dynamic grouping
 * and ref interpolation happen here.
 */
export function renderAcNagFooter(
  specHandle: string,
  acs: AcWithVerification[],
): string {
  const untested = acs.filter((a) => a.verificationState === "untested");
  const failing = acs.filter((a) => a.verificationState === "failing");
  if (untested.length === 0 && failing.length === 0) return "";

  const handles = (rows: AcWithVerification[]): string =>
    rows.map((r) => `ac-${r.ac.seq}`).join(" ");

  const lines: string[] = [
    BUILD_AC_NAG_PROSE.heading(specHandle, untested.length + failing.length),
  ];
  if (untested.length > 0) {
    lines.push(
      `  ${BUILD_AC_NAG_PROSE.untestedLabel} (${untested.length}): ${handles(untested)}`,
    );
    lines.push(
      `    ${BUILD_AC_NAG_PROSE.untestedInstruction} ${BUILD_AC_NAG_PROSE.tagAcCall(untested[0].canonicalRef)}`,
    );
  }
  if (failing.length > 0) {
    lines.push(
      `  ${BUILD_AC_NAG_PROSE.failingLabel} (${failing.length}): ${handles(failing)}`,
    );
    lines.push(`    ${BUILD_AC_NAG_PROSE.failingInstruction}`);
  }
  return lines.join("\n");
}

// spec-203 ac-15 / spec-219 ac-6: exported so the single footer seat
// (`composeGuidanceEnvelope`) can author the FULL phase footer through this
// composer. The seat remains the sole author/decider; no other code path
// composes a footer. `formatFullDocState` no longer calls it (the body carries
// no footer of its own).
//
// spec-219 ac-6/ac-7: `formatSpecGuidanceBody` returns the DELIMITER-LESS footer
// body — the single `FOOTER_DELIMITER` is owned by the choke point
// (`runToolWithSpecTraffic`), which writes it exactly once when it assembles
// `header + body + FOOTER_DELIMITER + footer`. The seat returns this body as the
// `footer` of its envelope. `formatSpecGuidance` is kept as a thin wrapper that
// prefixes the one delimiter, preserving its self-contained contract for direct
// callers/tests (returns `null`-free, leads with the delimiter for a Spec).
export function formatSpecGuidanceBody(
  doc: Doc & { groundedStale?: boolean },
  decs: Decision[],
  tasksList: TaskWithBlockers[],
  nudge?: NudgeContext,
  acVerifications?: AcWithVerification[],
): string | null {
  if (doc.docType === "spec") {
    const phase = phaseFromStatus(doc.status);
    if (phase)
      return renderSpecPhaseGuidance(doc, phase, decs, tasksList, nudge, acVerifications);
  }
  return null;
}

export function formatSpecGuidance(
  doc: Doc & { groundedStale?: boolean },
  decs: Decision[],
  tasksList: TaskWithBlockers[],
  nudge?: NudgeContext,
  acVerifications?: AcWithVerification[],
): string {
  const body = formatSpecGuidanceBody(doc, decs, tasksList, nudge, acVerifications);
  if (body !== null) return `${FOOTER_DELIMITER}\n${body}`;
  return formatLegacyDataShapeGuidance(doc, decs, tasksList);
}

/**
 * b-68 t-7: the phase guidance footer appended to Spec doc responses.
 * Composed from `toNudge({ dataset: BASE_SCAFFOLD, tool, phase, orgBlocks })`
 * for the static prose (phase header, allowance, per-phase footer,
 * behavioural blocks, code-grounding nudge, standards protocol) plus
 * dynamic per-Spec counts (open decisions, ready / in-progress / blocked
 * tasks) rendered from `decs` and `tasksList`.
 *
 * Replaces the previous switch-statement that hand-composed the phase
 * header, the allowance line, and a per-phase `mcp-footer.md` (retired) read. The
 * toNudge projection now owns ALL static prose for the nudge channel;
 * phase-targeted Org additions (b-68 t-3) join the composition with no
 * further code changes.
 */
function renderSpecPhaseGuidance(
  doc: Doc & { groundedStale?: boolean },
  phase: SpecPhase,
  decs: Decision[],
  tasksList: TaskWithBlockers[],
  nudge?: NudgeContext,
  acVerifications?: AcWithVerification[],
): string {
  // spec-219 ac-6/ac-7: the footer body is DELIMITER-LESS. The single
  // FOOTER_DELIMITER (spec-203 dec-3) is no longer emitted here — the choke
  // point owns it and writes it exactly once between body and footer. See
  // formatSpecGuidanceBody / runToolWithSpecTraffic.
  const lines: string[] = [];
  const openDecs = decs.filter((d) => d.status === "open");
  const resolvedDecs = decs.filter((d) => d.status === "resolved");
  const ready = tasksList.filter((t) => !t.blocked && t.status === "not_started");
  const blocked = tasksList.filter((t) => t.blocked);
  const inProgress = tasksList.filter((t) => t.status === "in_progress");

  // Static prose — composed by `toNudge`. The projection emits the global
  // shared-nudge blocks (about-spec, mutation-protocol, code-grounding,
  // standards-protocol) followed by phase-targeted blocks (phase header at
  // order:0, allowance at order:1, mcp-footer at order:2, behavioural blocks
  // at order:10-13). Phase-targeted Org additions (b-68 t-3) interleave
  // automatically because they share `target: { phase }` shape.
  // spec-510 t-3: `nudge.guidance` is the seat's CADENCED composition — the
  // same blocks, with ones this session has already seen replaced by a single
  // pointer. Undefined (no cadence key, or a claim-store failure) falls through to the
  // unchanged projection, so a keyless call is byte-identical to pre-spec-510.
  const nudgeText = nudge?.guidance ?? toNudge(nudgeInputFor(doc, phase, nudge));
  if (nudgeText.length > 0) {
    lines.push(nudgeText);
  }

  // spec-203: the current phase's handoff in the footer. Layer 2 (the
  // centralized formatState machine) hands us the FULL interpolated handoff to
  // deliver once per (user, session, spec, phase) via `nudge.fullHandoff`;
  // absent that, Layer 1 emits the compressed, token-free essence on every
  // response. Either way a chat-driven agent (which never copies the button)
  // gets the phase's handoff. Job-then-state: the handoff ("here's your job this
  // phase") precedes the dynamic open-decision / task counts below ("here's the
  // current state"). done yields no essence.
  const handoffBlock = nudge?.fullHandoff ?? toHandoffEssence(BASE_SCAFFOLD, phase);
  if (!nudge?.fullHandoff && nudge?.handoff !== undefined) {
    if (nudge.handoff) {
      lines.push("");
      lines.push(nudge.handoff);
    }
  } else if (handoffBlock) {
    lines.push("");
    lines.push(handoffBlock);
    // spec-263 dec-4 (ac-11): when the block is the compressed ESSENCE (not the
    // once-per-session full embed, which IS the prompt), the one-line get_prompt
    // pointer rides it — suppressed on the prompt read's own responses (spec-511
    // t-15: get(view: prompt), formerly the get_prompt tool).
    if (!nudge?.fullHandoff && nudge?.operation !== "get:prompt") {
      lines.push(GET_PROMPT_PROSE.pointer);
    }
  }

  // Dynamic per-Spec counts — stay in code because they're derived from the
  // current doc snapshot, not from the static scaffold.
  switch (phase) {
    case "specify": {
      lines.push("");
      if (openDecs.length > 0) {
        lines.push(
          `**${openDecs.length} open decision${openDecs.length === 1 ? "" : "s"} to resolve before \`build\`:**`,
        );
        // spec-538 dec-13: title + ref, never the context. The verbose body this
        // footer rides lists every open decision with its ref at every budget;
        // at tier 1 it also carries the full context, but once a budget applies
        // (tier 2/3) the body drops context and options too, so the ref (dec-6)
        // is what returns a decision in full. Repeating the context here
        // was an unbounded, unreserved block (15,203 chars on a 9-decision
        // specify read, measured on int) that could push a response over the
        // declared ceiling (issue-7).
        //
        // The ref is canonical or absent, never a bare handle (PR #848 M1): a
        // bare `dec-N` sits right above the resolve hint and invites a call the
        // parser refuses. And the list is bounded by OPEN_DECISIONS_FOOTER_CHARS,
        // because a title is unbounded text (L2).
        const entries = openDecs.map((d) =>
          nudge?.slugs
            ? `- D-${d.seq}: "${d.title}" → ${maybeChildRef(nudge.slugs, doc, "decisions", d.seq)}`
            : `- D-${d.seq}: "${d.title}"`,
        );
        const moreMarker = (n: number) =>
          `- +${n} more open decision${n === 1 ? "" : "s"} — listed with their refs in the body above`;
        const { kept, omitted } = boundRenderedList(entries, {
          budgetChars: OPEN_DECISIONS_FOOTER_CHARS,
          reservedChars: moreMarker(entries.length).length,
        });
        lines.push(...kept);
        if (omitted > 0) lines.push(moreMarker(omitted));
        lines.push(
          `  → \`decision({verb: "resolve", ref: "<dec-ref>", resolution: "your resolution"})\``,
        );
        lines.push("");
      }

      if (resolvedDecs.length > 0) {
        lines.push(
          `**Recently resolved:** ${resolvedDecs.length} decision${resolvedDecs.length === 1 ? "" : "s"}. ` +
            "Make sure each is reflected in the Spec narrative — use `section(verb: 'update')` on the affected sections before moving on.",
        );
        lines.push("");
      }

      if (openDecs.length === 0 && decs.length > 0) {
        lines.push(
          "All decisions resolved. Once the narrative reflects them, advance to `build`:",
        );
        lines.push("```");
        lines.push(`spec({verb: "update", ref: "<doc-ref>", status: "build"})`);
        lines.push("```");
      } else if (decs.length === 0) {
        lines.push(
          "No decisions yet. Either there are none to make (advance to `build`), or the Spec needs a closer read to surface choices that have been hand-waved. " +
            "**For brand-new work** where the right choices only emerge through prototyping, advance to `build` with explicit build-to-learn intent — capture decisions when they appear and step back to `specify` to settle them.",
        );
      }
      return lines.join("\n");
    }

    case "build": {
      lines.push("");
      if (openDecs.length > 0) {
        lines.push(
          `⚠ **${openDecs.length} open decision${openDecs.length === 1 ? "" : "s"} on this Spec.** ` +
            "New decisions surfacing in `build` is normal but each must be resolved before any task it blocks proceeds:",
        );
        for (const d of openDecs) {
          lines.push(
            `- D-${d.seq}: "${d.title}" → \`decision({verb: "resolve", ref: "<dec-ref>", resolution: "resolution"})\``,
          );
        }
        lines.push("");
      }

      if (ready.length > 0) {
        lines.push(`**${ready.length} task${ready.length === 1 ? "" : "s"} ready to start:**`);
        for (const t of ready) {
          lines.push(
            `- T-${t.seq}: "${t.title}" → \`task({verb: "update", ref: "<task-ref>", status: "in_progress"})\``,
          );
        }
        lines.push("");
      }

      if (inProgress.length > 0) {
        lines.push(`**${inProgress.length} in progress:**`);
        for (const t of inProgress) {
          lines.push(
            `- T-${t.seq}: "${t.title}" → \`task({verb: "update", ref: "<task-ref>", status: "complete"})\` when done`,
          );
        }
        lines.push("");
      }

      if (blocked.length > 0) {
        lines.push(
          `**${blocked.length} blocked** — resolve their dependencies to unblock.`,
        );
        lines.push("");
      }

      if (
        ready.length === 0 &&
        inProgress.length === 0 &&
        blocked.length === 0 &&
        tasksList.length > 0
      ) {
        lines.push("All tasks complete. Move to `verify` for acceptance:");
        lines.push("```");
        lines.push(`spec({verb: "update", ref: "<doc-ref>", status: "verify"})`);
        lines.push("```");
      }

      // spec-121 mechanism 1 — the uncovered-AC nag. Sits at the foot of the
      // build guidance (below the task list), never above the tool's payload.
      // Dynamic per-Spec lookup (dec-2): the AC states arrive pre-computed from
      // the caller's live query; the prose comes from the Scaffold.
      if (acVerifications && acVerifications.length > 0) {
        const nag = renderAcNagFooter(doc.handle, acVerifications);
        if (nag.length > 0) {
          lines.push("");
          lines.push(nag);
        }
      }
      return lines.join("\n");
    }

    case "verify":
    case "done": {
      return lines.join("\n");
    }
  }
}

// Legacy data-shape inference. Used for non-Spec docTypes (free-form
// documents, execution-plans) and as a fallback when a Spec status isn't
// recognised. Predates the lifecycle rename and reasons from decisions/tasks
// shape rather than doc.status.
function formatLegacyDataShapeGuidance(
  doc: Doc,
  decs: Decision[],
  tasksList: TaskWithBlockers[]
): string {
  const lines: string[] = [];
  lines.push("---");

  const openDecs = decs.filter((d) => d.status === "open");
  const resolvedDecs = decs.filter((d) => d.status === "resolved");
  const hasDecisions = decs.length > 0;
  const hasTasks = tasksList.length > 0;
  const allDecisionsResolved = hasDecisions && openDecs.length === 0;

  // Phase 1 — DRAFTING: no decisions yet
  if (!hasDecisions && !hasTasks) {
    lines.push("## Next: Identify Decisions");
    lines.push("");
    lines.push(
      `This ${doc.docType} has no decisions yet. Analyse the document and identify the key choices ` +
      "that need to be made before work can begin. Decisions are gates — they force deliberation " +
      "before execution and prevent agents from charging ahead on assumptions."
    );
    lines.push("");
    lines.push("Create decisions with context explaining the options and trade-offs:");
    lines.push("```");
    lines.push(`decision({verb: "create", ref: "<doc-ref>", title: "The question?", context: "Context: Option A does X. Option B does Y. Trade-off is..."})`);
    lines.push("```");
    lines.push("");
    lines.push("Or pass decisions when creating the document:");
    lines.push("```");
    lines.push(`create_doc({title, purpose, docType: "${doc.docType}", decisions: [{title: "...", context: "..."}]})`);
    lines.push("```");
    return lines.join("\n");
  }

  // Phase 2 — DECIDING: decisions exist, some/all open, no tasks
  if (hasDecisions && openDecs.length > 0 && !hasTasks) {
    // If there are recently resolved decisions, the immediate action is to update the document
    if (resolvedDecs.length > 0) {
      lines.push(`## ACTION REQUIRED: Update the ${doc.docType}`);
      lines.push("");
      lines.push(
        `${resolvedDecs.length} decision${resolvedDecs.length > 1 ? "s have" : " has"} been resolved. ` +
        `**You must now update the ${doc.docType} to reflect ${resolvedDecs.length === 1 ? "this decision" : "these decisions"} before continuing.** ` +
        `The ${doc.docType} is the source of truth — if a decision isn't reflected in the document, ` +
        "it hasn't truly been made."
      );
      lines.push("");
      lines.push("For each resolved decision, identify which sections are affected and update them:");
      for (const d of resolvedDecs) {
        lines.push(`- D-${d.seq}: "${d.title}" → resolved: "${d.resolution}"`);
      }
      lines.push("");
      lines.push("Use `section({ verb: 'update', ref: '<section-ref>', content: '...'})` to incorporate each decision into the relevant sections.");
      lines.push("Review the sections above and update any that reference or are affected by these decisions.");
      lines.push("");
      lines.push("---");
      lines.push("");
    }

    lines.push(`## Remaining: ${openDecs.length} Open Decision${openDecs.length > 1 ? "s" : ""}`);
    lines.push("");
    lines.push(
      "Resolve these before creating tasks — tasks should be informed by decisions, not created in parallel."
    );
    lines.push("");
    for (const d of openDecs) {
      lines.push(`- D-${d.seq}: "${d.title}"`);
      if (d.context) lines.push(`  ${d.context}`);
      lines.push(`  → \`decision({verb: "resolve", ref: "<dec-ref>", resolution: "your resolution"})\``);
    }
    return lines.join("\n");
  }

  // Phase 3 — PLANNING: decisions resolved (or mostly), no/few tasks
  if (allDecisionsResolved && !hasTasks) {
    lines.push(`## ACTION REQUIRED: Update the ${doc.docType} Before Creating Tasks`);
    lines.push("");
    lines.push(
      `All decisions are resolved. **Do not create tasks yet.** First, update the ${doc.docType} ` +
      "to reflect every resolved decision:"
    );
    lines.push("");
    for (const d of resolvedDecs) {
      lines.push(`- D-${d.seq}: "${d.title}" → "${d.resolution}"`);
    }
    lines.push("");
    lines.push(
      "Go through each section above and update it to incorporate these decisions. " +
      "The approach, scope, architecture, and any other affected sections must reflect " +
      "the choices made. Use `section({ verb: 'update', ref: '<section-ref>', content: '...'})` for each affected section."
    );
    lines.push("");
    lines.push(
      `**Only after the ${doc.docType} is fully up to date**, create tasks with acceptance criteria:`
    );
    lines.push("```");
    lines.push(`task({verb: "create", ref: "<doc-ref>", title: "Title", description: "Description", acceptanceCriteria: [{description: "criterion", done: false}], sectionRef: "section_type"})`);
    lines.push("```");
    return lines.join("\n");
  }

  // Phase 4 — EXECUTING: tasks exist
  if (hasTasks) {
    const ready = tasksList.filter((t) => !t.blocked && t.status === "not_started");
    const blocked = tasksList.filter((t) => t.blocked);
    const inProgress = tasksList.filter((t) => t.status === "in_progress");

    lines.push("## Status & Next Steps");
    lines.push("");

    if (openDecs.length > 0) {
      lines.push(
        `**${openDecs.length} open decision${openDecs.length > 1 ? "s" : ""}** still blocking work:`
      );
      for (const d of openDecs) {
        lines.push(`- D-${d.seq}: "${d.title}" → \`decision({verb: "resolve", ref: "<dec-ref>", resolution: "resolution"})\``);
      }
      lines.push("");
      lines.push(
        `**ACTION REQUIRED after resolving:** Immediately update the ${doc.docType} sections to reflect each decision. ` +
        `Do not continue to the next decision or task until the ${doc.docType} reflects the choice. ` +
        "Use `section({ verb: 'update', ref: '<section-ref>', content: '...'})` on every affected section."
      );
      lines.push("");
    }

    if (ready.length > 0) {
      lines.push(`**${ready.length} task${ready.length > 1 ? "s" : ""} ready to start:**`);
      for (const t of ready) {
        lines.push(`- T-${t.seq}: "${t.title}" → \`task({verb: "update", ref: "<task-ref>", status: "in_progress"})\``);
      }
      lines.push("");
    }

    if (inProgress.length > 0) {
      lines.push(`**${inProgress.length} in progress:**`);
      for (const t of inProgress) {
        lines.push(`- T-${t.seq}: "${t.title}" → \`task({verb: "update", ref: "<task-ref>", status: "complete"})\` when done`);
      }
      lines.push("");
    }

    if (blocked.length > 0) {
      lines.push(`**${blocked.length} blocked** — resolve their dependencies to unblock.`);
      lines.push("");
    }

    if (ready.length === 0 && inProgress.length === 0 && blocked.length === 0) {
      lines.push("All tasks are complete.");
    }

    return lines.join("\n");
  }

  // Fallback — mixed state (some decisions open, some tasks)
  lines.push("## Tools");
  lines.push("");
  lines.push('- `decision({verb: "resolve", ref, resolution})` — resolve a decision');
  lines.push('- `task({verb: "create", ref, title, description, acceptanceCriteria?, sectionRef?})` — add work');
  lines.push('- `task({verb: "update", ref, status})` — "in_progress" or "complete"');
  lines.push('- `task({verb: "update", ref, addBlockerRef})` — wire dependencies');
  lines.push('- `list({ of: "tasks", ref, readyOnly: true })` — find what\'s unblocked');
  return lines.join("\n");
}

// ══════════════════════════════════════
// Spec formatters (t-6 / doc-10 Slice 1)
// ══════════════════════════════════════
// Spec-specific output for the Specs MCP slice. They reuse the existing doc-list
// shape but lead with Spec phrasing, and the status formatter highlights progress
// counts plus lineage rather than dumping the full content body.

export function formatSpecList(
  specs: DocSummary[],
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
  // spec-589 t-6 (ac-18, dec-5): the latest pause of each PAUSED row, from one
  // batched `latestPauseByDoc` the caller makes only for rows whose pausedAt is
  // set [std-39]. A row is marked from its own pausedAt either way; the map adds
  // who, when and why. A paused row missing from it still gets a pause line, from
  // the flag's own time with no name and no reason (the fallback assess uses).
  pauses?: ReadonlyMap<string, PauseInfo>,
): string {
  const lines: string[] = [];
  lines.push(`# Specs (${specs.length})`);
  lines.push("");

  if (specs.length === 0) {
    lines.push("No Specs in this Memex yet. Create one with `create_doc(title, purpose, docType: 'spec')`.");
    return lines.join("\n").trimEnd();
  }

  for (const s of specs) {
    const url = appBaseUrl ? `\n  URL: ${docUrl(appBaseUrl, s.docType, s.handle)}` : "";
    const lineage = s.parentDocId ? `, promoted from ${s.parentDocId}` : "";
    const pausedSeg = s.pausedAt ? PAUSED_LIST_PROSE.verboseMarker : "";
    const draftSeg = s.draftAt ? " · DRAFT" : "";
    const pause = s.pausedAt
      ? (pauses?.get(s.id) ?? { byName: null, at: s.pausedAt, reason: "" })
      : undefined;
    const pauseLine = pause
      ? `\n  ${renderPauseFact({ by: pause.byName, at: pause.at, reason: pause.reason })}`
      : "";
    lines.push(
      `- **${s.title}** (${s.handle}) [${s.status.toUpperCase()}${draftSeg}${pausedSeg}] — ${s.sectionCount} sections, created ${formatDate(s.createdAt)}, status changed ${formatDate(s.statusChangedAt)}${lineage}${pauseLine}\n  ref: ${maybeDocRef(slugs, s)}${url}`,
    );
  }

  lines.push("");
  lines.push(
    "Pick one and call `get_doc({ref})` — its phase determines what's allowed: `specify` is decisions only, `build` opens up tasks, `verify` is acceptance, `done` is read-only.",
  );

  return lines.join("\n").trimEnd();
}

export function formatSpecStatus(
  doc: Doc,
  decisions: Decision[],
  tasks: TaskWithBlockers[],
  lineage: Doc[],
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  lines.push(`# ${doc.title} [${doc.status.toUpperCase()}]`);
  lines.push(`Spec | ref: ${maybeDocRef(slugs, doc)} | Handle: ${doc.handle}`);
  lines.push(`Status: ${doc.status} (changed ${formatDate(doc.statusChangedAt)})`);
  if (appBaseUrl) {
    lines.push(`URL: ${docUrl(appBaseUrl, doc.docType, doc.handle)}`);
  }
  lines.push("");

  // Phase block — leads with current phase + intent + allowed/blocked tooling,
  // plus the outstanding-decisions hint when in specify. Reinforces the gate on
  // every read.
  const specPhase = phaseFromStatus(doc.status);
  if (specPhase) {
    const openDecsForPhase = decisions.filter((d) => d.status === "open");
    lines.push(renderHeaderLine(specPhase));
    lines.push(renderAllowanceLine(specPhase));
    if (specPhase === "specify" && openDecsForPhase.length > 0) {
      lines.push("");
      lines.push(
        `Open decisions to resolve before \`build\`: ${openDecsForPhase.map((d) => `D-${d.seq}`).join(", ")}`,
      );
    }
    lines.push("");
  }

  if (lineage.length > 1) {
    lines.push("## Lineage");
    const trail = lineage
      .map((d) => (d.id === doc.id ? `**${d.handle}**` : d.handle))
      .join(" → ");
    lines.push(trail);
    lines.push("");
  }

  const open = decisions.filter((d) => d.status === "open");
  const resolved = decisions.filter((d) => d.status === "resolved");
  const candidate = decisions.filter((d) => d.status === "candidate");
  const rejected = decisions.filter((d) => d.status === "rejected");
  lines.push(
    `## Decisions (${decisions.length}): ${open.length} open · ${resolved.length} resolved · ${candidate.length} candidate · ${rejected.length} rejected`,
  );
  for (const d of open) {
    lines.push(`- dec-${d.seq} [OPEN]: ${d.title}`);
  }
  for (const d of candidate) {
    lines.push(`- dec-${d.seq} [CANDIDATE]: ${d.title}`);
  }
  lines.push("");

  const ready = tasks.filter((w) => !w.blocked && w.status === "not_started");
  const blocked = tasks.filter((w) => w.blocked);
  const inProgress = tasks.filter((w) => w.status === "in_progress");
  const complete = tasks.filter((w) => w.status === "complete");
  lines.push(
    `## Tasks (${tasks.length}): ${ready.length} ready · ${blocked.length} blocked · ${inProgress.length} in progress · ${complete.length} complete`,
  );
  for (const w of inProgress) {
    lines.push(`- t-${w.seq} [IN PROGRESS]: ${w.title}`);
  }
  for (const w of ready) {
    lines.push(`- t-${w.seq} [READY]: ${w.title}`);
  }
  for (const w of blocked) {
    const blockers: string[] = [];
    for (const d of w.blockedByDecisions) blockers.push(`dec-${d.seq}`);
    for (const x of w.blockedByTasks) blockers.push(`t-${x.seq}`);
    lines.push(`- t-${w.seq} [BLOCKED by ${blockers.join(", ")}]: ${w.title}`);
  }

  return lines.join("\n").trimEnd();
}

export function formatPromotedSpec(
  child: Doc & { sections: DocSection[] },
  source: Doc,
  task: Task,
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  lines.push(`# Promoted t-${task.seq} → new Spec ${child.handle}`);
  lines.push("");
  lines.push(`Source Spec: **${source.title}** (${source.handle})`);
  lines.push(`Promoted task: t-${task.seq} — "${task.title}" (still in ${source.handle})`);
  lines.push(`New Spec: **${child.title}** (${child.handle}) [${child.status.toUpperCase()}]`);
  lines.push(`Lineage: ${source.handle} → ${child.handle}`);
  if (slugs) {
    lines.push(`ref: ${maybeDocRef(slugs, child)}`);
  }
  if (appBaseUrl) {
    lines.push(`URL: ${docUrl(appBaseUrl, child.docType, child.handle)}`);
  }
  lines.push("");
  const childRef = maybeDocRef(slugs, child);
  lines.push(
    `Next: surface the new Spec's decisions with \`decision({verb: "create", ref: "${childRef}", ...})\` and scope work via \`task({verb: "create", ref: "${childRef}", ...})\`.`,
  );
  return lines.join("\n").trimEnd();
}

// ══════════════════════════════════════
// Execution plan formatters (t-7 / doc-10 Slice 2)
// ══════════════════════════════════════

export function formatExecutionPlan(
  plan: ExecutionPlan,
  task: Task,
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  lines.push(`# Execution plan for t-${task.seq}: ${task.title}`);
  lines.push(`Plan: ${plan.title} (${plan.handle}) [${plan.status.toUpperCase()}]`);
  lines.push(`ref: ${maybeDocRef(slugs, plan)}`);
  if (appBaseUrl) {
    lines.push(`URL: ${docUrl(appBaseUrl, plan.docType, plan.handle)}`);
  }
  lines.push("");

  for (const section of plan.sections) {
    lines.push(`## ${section.title ?? section.sectionType}`);
    lines.push(section.content || "_(empty)_");
    lines.push("");
    lines.push(`Section ref: ${maybeChildRef(slugs, plan, "sections", section.seq)} | Type: ${section.sectionType}`);
    lines.push("");
  }

  lines.push("---");
  lines.push(
    "After submission, post a `readiness_check` typed comment with READY/NOT READY assessment using `comment({verb: \"add\", ref: \"<task-ref>\", type: \"readiness_check\", ...})`.",
  );

  return lines.join("\n").trimEnd();
}

export function formatDependentExecutionPlans(
  spec: Doc,
  plans: ExecutionPlan[],
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  lines.push(`# Execution plans dependent on ${spec.handle}`);
  lines.push(`Spec: ${spec.title}`);
  lines.push("");

  if (plans.length === 0) {
    lines.push("No tasks in this Spec have a linked execution plan yet.");
    return lines.join("\n").trimEnd();
  }

  lines.push(`${plans.length} plan${plans.length === 1 ? "" : "s"} found:`);
  for (const plan of plans) {
    const url = appBaseUrl ? ` — ${docUrl(appBaseUrl, plan.docType, plan.handle)}` : "";
    lines.push(
      `- **${plan.title}** (${plan.handle}) [${plan.status.toUpperCase()}] — ${plan.sections.length} sections${url}\n  ref: ${maybeDocRef(slugs, plan)}`,
    );
  }

  return lines.join("\n").trimEnd();
}

// ══════════════════════════════════════
// Decision extraction formatters (t-9 / doc-10 Slice 3)
// ══════════════════════════════════════

function formatOption(option: DecisionOption, idx: number, chosen: number | null): string {
  const marker = chosen === idx ? " ← CHOSEN" : "";
  return `  ${idx}. **${option.label}**${marker}\n     Trade-offs: ${option.trade_offs || "_(none)_"}`;
}

export function formatDecisionImpact(
  decision: Decision,
  parentDoc: Doc,
  blockedTasks: Task[],
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  // Qualified handle is the canonical reference once a parent doc is in scope (t-20 W-A);
  // source pill surfaces agent-proposed decisions distinctly (t-20 W-C).
  const qualified = `${parentDoc.handle}:dec-${decision.seq}`;
  const sourcePill = decision.source === "agent" ? " [AGENT]" : "";
  lines.push(`# Impact: ${qualified} [${decision.status.toUpperCase()}]${sourcePill}`);
  lines.push(`"${decision.title}"`);
  lines.push(`ref: ${maybeChildRef(slugs, parentDoc, "decisions", decision.seq)}`);
  lines.push(`On Spec: ${parentDoc.title} (${parentDoc.handle})`);
  if (appBaseUrl) {
    lines.push(`URL: ${docUrl(appBaseUrl, parentDoc.docType, parentDoc.handle)}`);
  }
  lines.push("");

  if (decision.context) {
    lines.push("## Context");
    lines.push(decision.context);
    lines.push("");
  }

  const options = (decision.options as DecisionOption[] | null) ?? [];
  if (options.length > 0) {
    lines.push(`## Options (${options.length})`);
    options.forEach((o, idx) => {
      lines.push(formatOption(o, idx, decision.chosenOptionIndex));
    });
    lines.push("");
  }

  if (decision.resolution) {
    lines.push("## Resolution");
    lines.push(decision.resolution);
    lines.push("");
  }

  lines.push(`## Blocked tasks (${blockedTasks.length})`);
  if (blockedTasks.length === 0) {
    lines.push("No tasks are currently blocked by this decision.");
  } else {
    for (const w of blockedTasks) {
      lines.push(`- t-${w.seq} [${w.status.toUpperCase()}]: ${w.title}`);
      lines.push(`  ref: ${maybeChildRef(slugs, parentDoc, "tasks", w.seq)}`);
    }
  }

  return lines.join("\n").trimEnd();
}

// ══════════════════════════════════════
// Standard formatters (t-10 / doc-10 Slice 4 + t-7/t-9 of doc-8)
// ══════════════════════════════════════
//
// Every read-side standards response (list_docs, get_doc, search_memex)
// ends with the same protocol footer so any agent reading a standard knows the
// expected interaction loop:
//
//   1. If the rule is wrong, propose a change via `standard(verb: "propose-change")`.
//   2. If the rule is fine but the codebase has drifted from it, post a
//      `standard(verb: "flag-drift")` so the standard owner sees it in the Drift Inbox.
//   3. When citing a standard inline, use the `[per std-N]` form so the
//      back-link can be resolved later.
//
// Centralising this string is what gives us "the agent always knows the
// protocol" without coupling every caller to a magic-string convention.

// b-33 follow-up: content lives in `phases/_base/standards-protocol.md`,
// loaded once at module init via the same `readPhaseFile` helper used by the
// per-phase footers. `_base/` is the home for cross-phase invariants
// (consistent with `role.md` (retired), `mdx-components.md` (retired), etc.). The exported symbol
// name is preserved so downstream importers keep working.
export const STANDARDS_PROTOCOL_FOOTER = readPhaseFile("_base", "standards-protocol.md");

function withStandardsProtocolFooter(body: string): string {
  return `${body}\n${STANDARDS_PROTOCOL_FOOTER}`;
}



export function formatStandardList(
  entries: StandardListEntry[],
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  lines.push("# Standards");
  lines.push("");

  if (entries.length === 0) {
    lines.push("No standards in this Memex yet.");
    return lines.join("\n").trimEnd();
  }

  for (const e of entries) {
    const url = appBaseUrl ? `\n  URL: ${docUrl(appBaseUrl, "standard", e.handle)}` : "";
    const driftTag = e.driftCount > 0 ? ` · ${e.driftCount} open drift` : "";
    const ref = maybeDocRef(slugs, { docType: "standard", handle: e.handle });
    lines.push(
      `- **${e.title}** (${e.handle}) [${e.status.toUpperCase()}] — ${e.sectionCount} sections${driftTag}, created ${formatDate(e.createdAt)}\n  ref: ${ref}${url}`,
    );
  }

  lines.push("");
  lines.push(`${entries.length} standard${entries.length === 1 ? "" : "s"} total`);
  return withStandardsProtocolFooter(lines.join("\n").trimEnd());
}

// spec-161: render a standard section's body as its clauses, each prefixed with its
// short `cl-N` handle (N = allocate-once seq). The handle gives the agent citation +
// edit targets at near-zero token cost; the canonical clause prefix is never repeated
// (the doc header establishes it once). A clause-less / not-yet-migrated section falls
// back to its raw content.
export function renderStandardSectionBody(
  content: string,
  clauses: { seq: number; body: string; position: number }[],
): string {
  if (clauses.length === 0) return content;
  return [...clauses]
    .sort((a, b) => a.position - b.position)
    .map((c) => `[cl-${c.seq}] ${c.body}`)
    .join("\n\n");
}

export function formatStandard(
  standard: StandardWithSections,
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];
  lines.push(`# ${standard.title} [${standard.status.toUpperCase()}]`);
  lines.push(
    `Type: Standard | ref: ${maybeDocRef(slugs, { docType: "standard", handle: standard.handle })} | Handle: ${standard.handle}`,
  );
  lines.push(
    `Status: ${standard.status} (changed ${formatDate(standard.statusChangedAt)})`,
  );
  if (standard.driftCount > 0) {
    lines.push(`Open drift findings: ${standard.driftCount}`);
  }
  if (appBaseUrl) {
    lines.push(`URL: ${docUrl(appBaseUrl, "standard", standard.handle)}`);
  }
  lines.push("");

  for (let i = 0; i < standard.sections.length; i++) {
    const s = standard.sections[i];
    const num = i + 1;
    lines.push(`## ${num}. ${s.title ?? s.sectionType}`);
    lines.push(renderStandardSectionBody(s.content, standard.clauses.filter((c) => c.sectionId === s.id)));
    lines.push("");
    lines.push(
      `Section #${num} | ref: ${maybeChildRef(slugs, { docType: "standard", handle: standard.handle }, "sections", s.seq)} | Type: ${s.sectionType}`,
    );
    lines.push("");
  }

  return withStandardsProtocolFooter(lines.join("\n").trimEnd());
}

// Exported but no caller today; drift flags are surfaced via formatComment in typed-comment threads. Tracked on doc-10 deferral list (item #5).
export function formatDriftFlags(
  comments: DocComment[],
  context: { docTitle: string; docHandle: string },
  slugs?: FormatterRefContext,
  parentDoc?: Pick<Doc, "docType" | "handle">,
): string {
  const lines: string[] = [];
  lines.push(`# Drift findings on ${context.docTitle} (${context.docHandle})`);
  lines.push("");

  if (comments.length === 0) {
    lines.push("No drift comments on this standard.");
    return lines.join("\n").trimEnd();
  }

  for (const c of comments) {
    const status = c.resolvedAt ? "resolved" : "open";
    lines.push(`- [${status}] by ${c.authorName} (source=${c.source ?? "human"})`);
    lines.push(`  ${c.content}`);
    if (parentDoc) {
      lines.push(`  ref: ${maybeChildRef(slugs, parentDoc, "comments", c.seq)}`);
    }
  }
  return lines.join("\n").trimEnd();
}

export function formatAffectedStandards(
  decisionHandle: string,
  matches: AffectedStandardMatch[],
  appBaseUrl?: string,
  slugs?: FormatterRefContext,
): string {
  const lines: string[] = [];

  if (matches.length === 0) {
    lines.push(
      `No standard sections in this Memex contain a [per ${decisionHandle}] reference.`,
    );
    return lines.join("\n").trimEnd();
  }

  lines.push(`# Standards referencing ${decisionHandle}`);
  lines.push("");
  for (const m of matches) {
    const url = appBaseUrl ? ` — ${docUrl(appBaseUrl, "standard", m.standard.handle)}` : "";
    lines.push(`- **${m.standard.title}** (${m.standard.handle})${url}`);
    for (const s of m.matchingSections) {
      lines.push(
        `  - section ${s.title ?? s.sectionType} (ref: ${maybeChildRef(slugs, { docType: "standard", handle: m.standard.handle }, "sections", s.seq)})`,
      );
    }
  }
  lines.push("");
  lines.push(
    `${matches.length} standard${matches.length === 1 ? "" : "s"} affected.`,
  );
  return withStandardsProtocolFooter(lines.join("\n").trimEnd());
}

// formatStandardsSearch removed by b-34 — its only live caller was the
// commented-out `search_standards` MCP spec, which is replaced wholesale by
// `search_memex`. The new `searchMemex()` core in
// services/memex-search.ts exports its own `formatSearchResults` helper
// aligned with b-34 D-4 (path-as-heading, no UUIDs) and b-36 D-7/D-8 (ref:).
