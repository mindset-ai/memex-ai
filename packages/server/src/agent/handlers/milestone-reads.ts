// spec-590 t-12 (S14) — the milestone reads `get` and `list` delegate to:
//   list({ of: 'milestones', memex, stage? }) → milestonesListView
//   get on `…/milestones/ms-N`                → milestoneContentView (+ the latest 10 events)
//   get(view: 'history') on `…/milestones/ms-N` → milestoneHistoryView (paged)
//   get on `…/milestones/ms-N/acs/ac-N`       → milestoneAcContentView
//
// Reads are verbs on the existing read tools, never a tool of their own (std-54). Each
// view is a thin renderer over the milestone service's reads (services/milestones,
// t-7): every word a person also sees — status text, the target label, the fact
// strings, the original-plan line, the Plan warning, Start's blocker lines — is
// rendered UNCHANGED, so the MCP text matches the page (ac-19).
//
// Bounded (std-39, spec-538): the list and the history page go through
// boundRenderedList with a counted "… N more" line; a milestone read carries only the
// latest 10 history events and points at view 'history' for the rest (ac-25).
//
// Switched off (ac-38): get resolves the ref through resolveRefArg, which answers a
// milestone ref in a switched-off Memex with the not-found an absent ref gets; the list
// refuses with MILESTONES_DISABLED_MESSAGE. Refs out are canonical; no UUID is ever
// rendered (std-10) — people by name, Specs and ACs by ref.
//
// spec-591 t-7 (dec-7, dec-10) — sign-off and Done, rendering only:
//   - the list leaves Done milestones out and ends with a counted pointer to
//     `stage: 'done'`; a stage lists that stage only, Done newest first with the Done
//     tab's words (getMilestoneList, t-6);
//   - get ms-N shows the stage; in Sign off what is left to settle (counts, then the
//     leftover and open-issue handles, the first SIGN_OFF_NAMED_MAX named); when Done the
//     frozen record in t-6's words (text.ts, never re-worded here); each milestone AC its
//     acceptance, exception, covering Specs and evidence count;
//   - every act only a person may do (start, Sign off, Back to In progress, settling
//     what is left, Mark done, reopen, accept or withdraw, removing evidence) reads
//     PEOPLE_ONLY, so an agent knows it can't, and who can (std-34);
//   - the history names the sign-off kinds (stage moves, acceptance, settled issues)
//     instead of describing their objects as "— → —".
//
// spec-592 t-5 (dec-5, dec-6) — a paused milestone, rendering only:
//   - get ms-N LEADS with the pause, "Paused 14 Oct by <name>: "<reason>"" (text.ts's
//     words, the reason quoted on one line and never markup, ac-20), then the member
//     Specs not Done and not paused with the ask and the call that pauses them (ac-21),
//     then the read as before; the list line says "paused";
//   - the history names each pause and unpause and the Specs that went with it (ac-26).
// spec-593 t-4 (dec-5; ac-20, ac-7) — what still needs a reason, rendering only:
//   - get ms-N carries a "Needs a reason" block (each pending change's Spec ref, what
//     happened, who and when, then how to answer) only when there is one, and ends with
//     the Overview's footer line; the list shows each milestone's pending count;
//   - a reason given over MCP reads "added later by X, from a coding agent", from the
//     reason's own channel (reason_added_channel), as the page says it (std-34 cl-6).
// spec-608 t-5 (dec-4; ac-6) — a pending need edit's line ends with its section's ref (a
//   deleted section's too, read by id), the handle `milestone(verb: 'reason', section)`
//   takes; the block's how-to and the footer offer only what applies to what is pending:
//   `spec` and putting a tag back for a Spec's change, `section` for a need edit.
// spec-599 t-3 (dec-6; ac-6, ac-14) — archived milestones, rendering only:
//   - list({ of: 'milestones', archived: true }) lists only the archived ones, newest first,
//     each with its stage and archive line (who, when, why); without it they are left out;
//   - get on an archived ms-N (content, prompt, history, burn-up) reads it: the ref resolver
//     answers an archived doc ref with its Spec-shaped stub, so resolveMilestoneRead catches
//     that stub for a milestone ref only, AFTER the resolver's read gate and switch check,
//     and reads the milestone the error names (ArchivedDocError.archivedDoc, the resolver's
//     own row: another Memex's is still not-found, std-7). Every view opens with the archive
//     line and how to restore it; the prompt view gives only that (no planning prompt for an
//     archived milestone); the content read says its AC and section refs open after restore
//     (the resolver answers a child of an archived document with not-found, spec-521 ac-12).
//
// spec-598 t-7 (dec-4; ac-15, ac-4) — get(view: 'prompt') on `…/milestones/ms-N`:
//   - in Plan, the page's "Copy prompt: find and draft the Specs" prompt: the `plan-milestone-specs`
//     node through toButtonProcedure with the page's context (AgentHandoffBox: the full ref,
//     the tag as `scope::value`, the Memex) and the Org additions (spec-697 dec-3: the page
//     copies one line, so the procedure and the Org's additions are served only here);
//   - in any other stage, where the page offers no prompt, the Scaffold's line naming
//     the stage and its next step — returned, never thrown, as a Spec in done is.
//   - in every stage, the Org's additions to the milestone pages' other copy buttons
//     (spec-697 ac-8), which have no procedure of their own to fetch.

import { and, eq, inArray } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { docSections } from "../../db/schema.js";
import { ENVELOPE_SEAT_ALLOWANCE_CHARS, boundRenderedList } from "../../mcp/response-budget.js";
import { buildChildRef, buildDocRef, memexSlugsById } from "../../mcp/refs.js";
import {
  MILESTONE_HISTORY_PAGE_SIZE_MAX,
  assertMilestonesEnabled,
  getMilestone,
  getMilestoneList,
  listArchivedMilestones,
  listMilestoneHistory,
  type ArchivedMilestoneItem,
  type MilestoneAcView,
  type MilestoneDetail,
  type MilestoneDoneView,
  type MilestoneHistoryEvent,
  type MilestoneListItem,
  type MilestonePerson,
  type MilestoneRemovedAcView,
  type MilestoneSignOffView,
  type PendingChange,
  type PendingChangeKind,
} from "../../services/milestones/index.js";
// spec-591: stage names from the one shared stage list, as the page's stage bar (std-50).
import {
  DONE_RECORD_ROW_LABELS,
  MILESTONE_NEXT_STEP_PROSE,
  MILESTONE_PAUSE_PROSE,
  MILESTONE_PEOPLE_ONLY_TEXT,
  MILESTONE_PROMPT_PROSE,
  milestoneStageLabel as stageLabel,
  type MilestoneStage,
} from "@memex/shared";
// The pause line in the page's own words (std-50); the barrel does not carry text.ts's helper.
import { milestoneArchiveText, milestonePauseText } from "../../services/milestones/text.js";
import { parseRef } from "../../services/refs.js";
import { formatTag } from "../../services/tags.js";
import { itemButtonAdditions, servedProcedure } from "./served-procedure.js";
// spec-692 t-4 (dec-2, dec-8): a behaviour's measure, read-only, from the Enterprise Edition
// Outcome code (the one EE import a milestone file may make). Its numbers are not here: they
// are get(view: 'measures'), members only.
import type { BehaviourMeasure } from "@memex/shared";
import { callerSeesMeasuredData, measureBrief, measureLine, readMeasureDefinitions } from "../../services/.ee/outcomes/outcome-view.js";
import { ArchivedDocError, NotFoundError, ValidationError } from "../../types/errors.js";
import { resolveRefArg, type ReadView, type ResolvedRef } from "./tool-contract.js";

type Slugs = ResolvedRef["slugs"];

/** The words for an act only a person may do, over MCP (std-34): the agent can't, a person can. */
const PEOPLE_ONLY = MILESTONE_PEOPLE_ONLY_TEXT;

// What the reserve around a bounded list must hold: its header and the marker.
// spec-598 dec-5: plus the milestone footer the seat appends after a content read, reserved
// at the seat's allowance so the whole response stays under the budget (spec-538).
const MARKER_RESERVE = 240 + ENVELOPE_SEAT_ALLOWANCE_CHARS;

/** How many leftover Specs and open issues get ms-N names in Sign off; the rest are counted. */
const SIGN_OFF_NAMED_MAX = 20;

const personName = (p: Pick<MilestonePerson, "name"> | null) => p?.name ?? "a former member";
const msRefOf = (slugs: Slugs, handle: string) => buildDocRef(slugs, { docType: "milestone", handle });
const specRefOf = (slugs: Slugs, handle: string) => buildDocRef(slugs, { docType: "spec", handle });
const minute = (at: Date) => `${new Date(at).toISOString().slice(0, 16)}Z`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** A Spec phase as its pill reads it (specify → Specify), derived, never a second label table. */
const phaseLabel = (phase: string) => (phase.length > 0 ? `${phase[0]!.toUpperCase()}${phase.slice(1)}` : phase);
const peopleOnly = (act: string) => `${act}: ${PEOPLE_ONLY}.`;

/** Keep whole lines under the response budget; say how many were dropped. */
function bounded(head: string, lines: string[], more: (n: number) => string, alsoReserved = 0): string {
  const { kept, omitted } = boundRenderedList(lines, { reservedChars: head.length + MARKER_RESERVE + alsoReserved });
  return [head, ...kept, ...(omitted > 0 ? [more(omitted)] : [])].join("\n");
}

/** The first SIGN_OFF_NAMED_MAX entries, the rest counted. */
function named(entries: readonly string[]): string {
  const shown = entries.slice(0, SIGN_OFF_NAMED_MAX).join(", ");
  return entries.length > SIGN_OFF_NAMED_MAX ? `${shown} and ${entries.length - SIGN_OFF_NAMED_MAX} more` : shown;
}

// ── list({ of: 'milestones' }) ──────────────────────────────────────────────

/** spec-592 (ac-20): a paused milestone keeps its place and stage; the line says it is paused. */
const pausedMark = (m: MilestoneListItem) => (m.paused ? " · paused" : "");
/** "1 change needs a reason" / "N changes need a reason" (spec-593: the row pill's words). */
const needReason = (n: number) => `${n} ${n === 1 ? "change needs" : "changes need"} a reason`;

function listLine(slugs: Slugs, m: MilestoneListItem): string {
  const assignees = m.assignees.length > 0 ? ` · assignees: ${m.assignees.map(personName).join(", ")}` : "";
  const reasons = m.pendingReasonCount > 0 ? ` · ${needReason(m.pendingReasonCount)}` : "";
  return (
    `${m.position}. ref: ${msRefOf(slugs, m.handle)} "${m.title}" · ${stageLabel(m.stage)}${pausedMark(m)} · ` +
    `Specs ${m.specsDone.done}/${m.specsDone.total} done · ${m.targetLabel} · ${m.statusText} · ` +
    `owner: ${personName(m.owner)}${assignees}${reasons}`
  );
}

/** A Done milestone as the Done tab shows it: done date, against target, the record's counts. */
function doneListLine(slugs: Slugs, m: MilestoneListItem): string {
  const d = m.done;
  if (!d) return listLine(slugs, m);
  const extras = [d.exceptionsText, d.reopenedText].filter((x): x is string => x !== null);
  // The target line as the Done tab prints it: "Target 30 Oct 2026 · 2 days late", or
  // "No target date" (a bare "On target" against no date would claim one).
  return (
    `${m.position}. ref: ${msRefOf(slugs, m.handle)} "${m.title}"${pausedMark(m)} · ${m.statusText} · ${d.targetLine} · ` +
    `${d.summaryText}${extras.map((x) => ` · ${x}`).join("")} · owner: ${personName(m.owner)}`
  );
}

/** dec-10: the line the default list ends with, so an agent knows Done milestones exist. */
function donePointer(n: number): string {
  return `${plural(n, "Done milestone", "Done milestones")}: list({ of: 'milestones', stage: 'done' })`;
}

function listHead(stage: MilestoneStage | undefined, n: number): string {
  if (stage === undefined) return `Milestones (${n}), in priority order:`;
  if (stage === "done") return `Done milestones (${n}), newest first:`;
  return `Milestones in ${stageLabel(stage)} (${n}), in priority order:`;
}

function emptyList(stage: MilestoneStage | undefined, pointer: string | null): string {
  if (stage === "done") return "No Done milestones in this Memex.";
  if (stage !== undefined) return `No milestones in ${stageLabel(stage)} in this Memex.`;
  // Only Done milestones: say so and point at them, never "none yet" (dec-10).
  return pointer ? `No milestones in this Memex that aren't Done.\n${pointer}` : "No milestones in this Memex yet.";
}

/** spec-599: an archive line as text, the reason quoted on one line (user text, never markup). */
function archiveLine(archive: { at: Date; byName: string | null; reason: string | null }): string {
  return milestoneArchiveText(
    { at: archive.at, byName: archive.byName ? oneLine(archive.byName) : null, reason: archive.reason ? quoted(archive.reason) : null },
    new Date(),
  );
}

function archivedListLine(slugs: Slugs, m: ArchivedMilestoneItem): string {
  return (
    `- ref: ${msRefOf(slugs, m.handle)} "${m.title}" · ${stageLabel(m.stage)} · tag ${formatTag(m.tag)} · ` +
    `${plural(m.specCount, "Spec", "Specs")} · owner: ${personName(m.owner)} · ${archiveLine(m.archive)}`
  );
}

/** spec-599 (dec-6): list({ of: 'milestones', archived: true }) — only the archived, newest first. */
async function archivedList(memexId: string): Promise<string> {
  const items = await listArchivedMilestones(memexId);
  if (items.length === 0) return "No archived milestones in this Memex.";
  const slugs = await memexSlugsById(memexId);
  if (!slugs) throw new NotFoundError("Memex not found");
  const tail = "Read-only while archived. Restore one with milestone(verb: 'restore', ref, reason): it comes back in its stage, at the bottom of the ranking, with its tag.";
  const body = bounded(
    `Archived milestones (${items.length}), newest first:`,
    items.map((m) => archivedListLine(slugs, m)),
    (n) => `… ${n} more not shown — read one with get({ ref }).`,
    tail.length + 1,
  );
  return `${body}\n${tail}`;
}

/** list(of: "milestones") — a Memex's milestones not Done, in priority order; or one stage; or the archived. */
export const milestonesListView: ReadView = {
  async handler(input, ctx) {
    const memexId = await ctx.resolveMemex(input.memex as string | undefined);
    await assertMilestonesEnabled(memexId);
    if (input.archived === true && input.stage !== undefined) {
      throw new ValidationError("`list(of: \"milestones\")` takes archived or stage, not both: archived milestones are listed apart from every stage.");
    }
    if (input.archived === true) return archivedList(memexId);
    // The vocabulary is checked by `list` (LIST_VALUES) before this runs.
    const stage = input.stage as MilestoneStage | undefined;
    const list = await getMilestoneList(memexId, stage ? { stage } : {});
    const pointer = stage === undefined && list.doneCount > 0 ? donePointer(list.doneCount) : null;
    if (list.items.length === 0) return emptyList(stage, pointer);
    const slugs = await memexSlugsById(memexId);
    if (!slugs) throw new NotFoundError("Memex not found");
    const lines = list.items.map((m) => (m.stage === "done" ? doneListLine(slugs, m) : listLine(slugs, m)));
    const body = bounded(
      listHead(stage, list.items.length),
      lines,
      (n) => `… ${n} more not shown — this Memex holds more milestones than one response can carry. Read one with get({ ref }).`,
      pointer ? pointer.length + 1 : 0,
    );
    return pointer ? `${body}\n${pointer}` : body;
  },
};

// ── history events ──────────────────────────────────────────────────────────

/** A history value as words: people by name, positions as #N, never an id. */
function describe(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.length > 0 ? value.map(describe).join(", ") : "nobody";
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v.name === "string") return v.name;
    if (typeof v.position === "number") return `#${v.position}`;
  }
  return "—";
}

function eventDetail(slugs: Slugs, e: MilestoneHistoryEvent): string {
  switch (e.kind) {
    case "created": {
      const to = (e.toValue ?? {}) as { title?: unknown; tag?: unknown };
      return `created "${describe(to.title)}", tag ${describe(to.tag)}`;
    }
    case "spec_joined":
    case "spec_left":
      return `${e.kind === "spec_joined" ? "Spec joined" : "Spec left"} ${e.specHandle ? specRefOf(slugs, e.specHandle) : "(a deleted Spec)"}`;
    // spec-591 dec-8: a member Spec archived by any route (won't do at sign-off is an archive
    // marked so), or restored, a member again. The reason rides the line's own `reason:`.
    case "spec_archived": {
      const via = (e.toValue as { via?: unknown } | null)?.via;
      const ref = e.specHandle ? specRefOf(slugs, e.specHandle) : "(a deleted Spec)";
      return `Spec archived ${ref}${via === "wont_do" ? " (won't do)" : ""}`;
    }
    case "spec_restored":
      return `Spec restored ${e.specHandle ? specRefOf(slugs, e.specHandle) : "(a deleted Spec)"}, a member again`;
    // spec-591 t-7 (dec-8): the sign-off kinds name what they hold, never "— → —"; a
    // backward move's reason and a won't-fix reason ride the line's own `reason:`.
    case "stage_changed": {
      const stageOf = (v: unknown) => stageLabel(String((v as { stage?: unknown } | null)?.stage ?? "?"));
      return `stage ${stageOf(e.fromValue)} → ${stageOf(e.toValue)}`;
    }
    case "ac_accepted": {
      const v = (e.toValue ?? {}) as { ac?: unknown; exception?: unknown };
      const exception = typeof v.exception === "string" ? ` with exception: ${oneLine(v.exception)}` : "";
      return `milestone AC ${describe(v.ac)} accepted${exception}`;
    }
    case "ac_acceptance_withdrawn":
      return `milestone AC ${describe((e.fromValue as { ac?: unknown } | null)?.ac)} acceptance withdrawn`;
    // spec-608 dec-2: from_value is the AC as it stood, its acceptance included; the reason
    // rides the line's own `reason:`.
    case "ac_removed": {
      const v = (e.fromValue ?? {}) as { ac?: unknown; acceptedAt?: unknown };
      const ac = v.ac ?? (e.toValue as { ac?: unknown } | null)?.ac;
      const accepted = typeof v.acceptedAt === "string" ? ", its acceptance with it" : "";
      return `milestone AC ${describe(ac)} removed${accepted}`;
    }
    case "issue_settled": {
      const v = (e.toValue ?? {}) as { issue?: unknown; action?: unknown; task?: unknown; spec?: unknown };
      const on = e.specHandle ? ` on ${e.specHandle}` : "";
      return `issue ${describe(v.issue)}${on} settled: ${settledOutcome(e.toValue)}`;
    }
    // spec-592 dec-3 (ac-26): who, when and why ride the line's own by/reason; to_value
    // names the Specs paused or unpaused with it.
    case "paused":
    case "unpaused": {
      const specs = (e.toValue as { specs?: unknown } | null)?.specs;
      const refs = Array.isArray(specs) ? specs.filter((h): h is string => typeof h === "string").map((h) => specRefOf(slugs, h)) : [];
      return `milestone ${e.kind}${refs.length > 0 ? ` with ${refs.join(", ")}` : ""}`;
    }
    case "started":
      return "started; the original plan was recorded";
    case "archived":
      return "archived";
    // spec-608 dec-4: a need section written after Start, by its title as recorded and what
    // was done to it; never its text (the row holds none).
    case "need_edited": {
      const v = (e.toValue ?? {}) as { title?: unknown; action?: unknown };
      const title = typeof v.title === "string" ? quoted(v.title) : "(untitled)";
      return `need section ${title} ${typeof v.action === "string" ? oneLine(v.action) : "edited"}`;
    }
    // spec-599 dec-5: restored in the stage it was archived in.
    case "restored": {
      const stage = (e.toValue as { stage?: unknown } | null)?.stage;
      return `restored in ${typeof stage === "string" ? stageLabel(stage as MilestoneStage) : "its stage"}`;
    }
    default:
      return `${e.kind.replace(/_/g, " ")}: ${describe(e.fromValue)} → ${describe(e.toValue)}`;
  }
}

/** What an issue_settled row says the issue became, and what of it did not happen (dec-12, std-53). */
function settledOutcome(value: unknown): string {
  const v = (value ?? {}) as { action?: unknown; task?: unknown; spec?: unknown; milestone?: unknown; tagged?: unknown; linked?: unknown };
  if (v.action === "task") return `→ ${describe(v.task)}`;
  if (v.action !== "spec") return "won't fix";
  const untagged = v.tagged === false ? ` (not tagged to ${describe(v.milestone)})` : "";
  const unlinked = v.linked === false ? " (issue not linked)" : "";
  return `→ ${describe(v.spec)}${untagged}${unlinked}`;
}

/**
 * A reason as it sits on one history line. A reason may hold line breaks (it is stored
 * as typed); rendered raw, they would split the entry and the next line would read as a
 * line of its own, so each run of them, with the spaces around it, becomes one space.
 */
export function oneLine(text: string): string {
  // Every whitespace run, Unicode line and paragraph separators and NEL included (JS \s
  // has no U+0085), as the Scaffold's own oneLine: no character may start a second line.
  return text.replace(/[\s\u0085]+/g, " ").trim();
}

/** User text inside a "…" on one line: a `"` in it becomes `'`, so it can't close the quote early. */
export function quoted(text: string): string {
  return `"${oneLine(text).replace(/"/g, "'")}"`;
}

function eventLine(slugs: Slugs, e: MilestoneHistoryEvent): string {
  // t-25 (dec-16): a reason added after the scope change names who added it, by name only;
  // spec-593 (dec-5): and that a coding agent gave it, from the reason's own channel.
  const fromAgent = e.reasonAddedChannel === "mcp" ? ", from a coding agent" : "";
  const addedLater = e.reasonAddedByName ? ` (added later by ${oneLine(e.reasonAddedByName)}${fromAgent})` : "";
  const reason = e.reason ? ` · reason: ${quoted(e.reason)}${addedLater}` : "";
  return `- ${minute(e.createdAt)} ${eventDetail(slugs, e)} · by ${e.actorName ?? "someone"} (${e.channel})${reason}`;
}

// ── get on `…/milestones/ms-N` ──────────────────────────────────────────────

function referenceLines(m: MilestoneDetail): string[] {
  // c-30: never markdown link syntax — label, url and note as plain separate fields.
  return m.references.map(
    (r) => `- kind: ${r.kind} · label: ${r.label} · url: ${r.url}${r.note ? ` · note: ${r.note}` : ""}`,
  );
}

/** A milestone AC's covering Specs, by handle; a Spec that has left reads so (dec-7). */
function coveringHandles(ac: MilestoneAcView): string[] {
  return ac.coveringSpecs.map((c) => (c.member ? c.handle : `${c.handle} (left the milestone)`));
}

const evidenceCount = (ac: MilestoneAcView) => ac.evidence.length + ac.evidenceHidden;

/** One milestone AC on one line: acceptance, who and when, exception, covering Specs, evidence count. */
function acLine(slugs: Slugs, handle: string, ac: MilestoneAcView, measured?: string): string {
  const ref = buildChildRef(slugs, { docType: "milestone", handle }, { type: "acs", seq: ac.seq });
  const parts = [
    ac.acceptanceLabel,
    ...(ac.acceptedAt ? [`accepted by ${ac.acceptedBy ?? "someone"} on ${minute(ac.acceptedAt)}`] : []),
    ...(ac.exception ? [`exception: ${oneLine(ac.exception)}`] : []),
    ...(ac.note ? [`note: ${oneLine(ac.note)}`] : []),
    ...(ac.coveringSpecs.length > 0 ? [`covering Specs: ${coveringHandles(ac).join(", ")}`] : []),
    ...(evidenceCount(ac) > 0 ? [`evidence: ${plural(evidenceCount(ac), "note", "notes")}`] : []),
    ...(measured ? [measured] : []),
  ];
  return `- ref: ${ref} [${ac.status}] "${ac.statement}" · ${parts.join(" · ")}`;
}

/** spec-608 dec-2: a removed milestone AC on one line: its words, then who removed it, when and why. */
function removedAcLine(slugs: Slugs, handle: string, ac: MilestoneRemovedAcView): string {
  const ref = buildChildRef(slugs, { docType: "milestone", handle }, { type: "acs", seq: ac.seq });
  return `- ref: ${ref} [removed] "${ac.statement}" · ${oneLine(ac.text)}`;
}

/** How many removed ACs get ms-N names, newest first; the rest are counted (std-39 cl-4). */
const REMOVED_NAMED_MAX = 20;

/**
 * spec-608 dec-2: the removed ACs apart, counted nowhere (the page's "Removed (n)" group).
 * Removals only accumulate (a post-deploy smoke adds one per deploy), so the read names the
 * REMOVED_NAMED_MAX newest and counts the rest, as the "Needs a reason" block does.
 */
function removedAcLines(slugs: Slugs, m: MilestoneDetail): string[] {
  if (m.removedAcs.length === 0) return [];
  const newest = [...m.removedAcs]
    .sort((a, b) => new Date(b.removedAt).getTime() - new Date(a.removedAt).getTime() || b.seq - a.seq)
    .slice(0, REMOVED_NAMED_MAX);
  const more = m.removedAcs.length - newest.length;
  return [
    `Removed milestone ACs (${m.removedAcs.length}), not counted, newest first:`,
    ...newest.map((ac) => removedAcLine(slugs, m.handle, ac)),
    ...(more > 0 ? [`… ${more} more removed, not shown; each still reads by its ref.`] : []),
  ];
}

/** How much of one need section get on ms-N carries before pointing at the section's
 *  own ref (t-12 review L1): one long section must not crowd out the rest. */
const SECTION_PREVIEW_CHARS = 4_000;

function sectionLines(slugs: Slugs, m: MilestoneDetail): string[] {
  const doc = { docType: "milestone", handle: m.handle };
  return m.sections.map((s) => {
    const ref = buildChildRef(slugs, doc, { type: "sections", seq: s.seq });
    const body =
      s.content.length > SECTION_PREVIEW_CHARS
        ? `${s.content.slice(0, SECTION_PREVIEW_CHARS)}\n… ${s.content.length - SECTION_PREVIEW_CHARS} more characters → get({ ref: "${ref}" })`
        : s.content;
    return `- ref: ${ref} ${s.title ?? s.sectionType}\n${body}`;
  });
}

function factLines(m: MilestoneDetail): string[] {
  const { specsDone, acsAccepted, scope, target } = m.facts;
  return [
    `Specs done: ${specsDone.text}${specsDone.breakdown ? ` (${specsDone.breakdown})` : ""}`,
    `ACs accepted: ${acsAccepted.text}`,
    ...(scope ? [`Scope: ${scope.specCount} Specs · ${scope.text}`] : []),
    `Target: ${target.label}${target.daysText ? ` · ${target.daysText}` : ""}`,
  ];
}

/** Sign off, guaranteed lines: the callout, what is left as counts and handles, Mark done, who acts. */
function signOffHeadLines(so: MilestoneSignOffView): string[] {
  const open = so.issues.filter((i) => i.state === "open");
  const { markDone: md } = so;
  const leftovers = so.leftovers.map((l) => `${l.handle} (${phaseLabel(l.phase)}${l.paused ? ", paused" : ""})`);
  return [
    so.callout.title,
    so.callout.body,
    ...(so.callout.advisory ? [so.callout.advisory] : []),
    `Left to settle: ${plural(md.specsNotDone, "Spec", "Specs")} not Done · ` +
      `${plural(md.acsNotAccepted, "milestone AC", "milestone ACs")} to accept · ${plural(md.openIssues, "open issue", "open issues")}`,
    ...(so.nothingLeftText ? [so.nothingLeftText] : [`Specs left (${leftovers.length}): ${named(leftovers)}`]),
    ...(open.length > 0 ? [`Open issues (${open.length}): ${named(open.map((i) => `${i.issue} on ${i.onSpec}`))}`] : []),
    ...(md.ready ? ["Mark done: ready."] : ["Mark done needs:", ...md.blockers.map((b) => `- ${b}`)]),
    peopleOnly("Mark done, Back to In progress and settling what is left"),
  ];
}

/** Sign off, the lines that may be cut: each leftover's detail, Out of scope, every issue's state. */
function signOffBodyLines(so: MilestoneSignOffView): string[] {
  const leftover = so.leftovers
    .filter((l) => l.paused || l.detail)
    .map((l) => `- ${l.handle} · ${[l.detail, l.paused?.text].filter((x): x is string => !!x).join(" · ")}`);
  return [
    ...(leftover.length > 0 ? ["Specs left, in detail:", ...leftover] : []),
    `Out of scope (${so.outOfScope.length}):`,
    ...so.outOfScope.map((o) => `- ${o.handle} · ${o.text}`),
    `Issues (${so.issues.length}):`,
    ...so.issues.map((i) => `- ${i.issue} ${i.detail} · ${i.stateText}`),
  ];
}

/** Done, guaranteed lines: the record page's headline and sub-line, Since Done, who reopens. */
function doneHeadLines(d: MilestoneDoneView): string[] {
  return [
    d.headline,
    d.subline,
    ...(d.sinceDone.text ? [d.sinceDone.text] : []),
    d.whatHappensNow,
    peopleOnly("Reopen"),
  ];
}

/** Done, the record's rows (s-2 "Record"), in t-6's words; they may be cut under the budget. */
function doneBodyLines(d: MilestoneDoneView): string[] {
  // The labels are the shared list's, as the record page's (std-50).
  return DONE_RECORD_ROW_LABELS.flatMap(({ key, label }) => [`${label}:`, ...d.rows[key].map((l) => `- ${l}`)]);
}

/** The stage's own guaranteed lines, ending with the act a person does next. */
function stageHeadLines(m: MilestoneDetail): string[] {
  if (m.stage === "sign_off" && m.signOff) return signOffHeadLines(m.signOff);
  if (m.stage === "done" && m.done) return doneHeadLines(m.done);
  if (m.stage === "in_progress") return [peopleOnly("Move to Sign off")];
  if (m.stage !== "plan") return [];
  return [
    ...(m.startBlockers.length > 0 ? ["Start milestone needs:", ...m.startBlockers.map((b) => `- ${b}`)] : []),
    peopleOnly("Start milestone"),
  ];
}

/**
 * spec-592 (ac-20, ac-21): the lines a paused milestone's read leads with — the pause in
 * text.ts's words with the reason quoted on one line (rendered as text, never markup, as
 * spec-589 renders a Spec's pause reason), then the member Specs not Done and not paused,
 * the first SIGN_OFF_NAMED_MAX named, with the ask and the call. [] when not paused.
 */
function pauseLeadLines(slugs: Slugs, m: MilestoneDetail): string[] {
  if (!m.paused) return [];
  const { at, byName, reason } = m.paused;
  const why = reason ? quoted(reason) : null;
  const lead = milestonePauseText({ at, byName: byName ? oneLine(byName) : null, reason: why }, new Date());
  if (m.unpausedSpecs.length === 0) return [lead, MILESTONE_PAUSE_PROSE.nothingToOffer];
  const ref = msRefOf(slugs, m.handle);
  return [
    lead,
    `${MILESTONE_PAUSE_PROSE.notPausedHead(m.unpausedSpecs.length)} ${named(m.unpausedSpecs.map((h) => specRefOf(slugs, h)))}`,
    MILESTONE_PAUSE_PROSE.askBeforeWorking(ref),
  ];
}

/** Who archived a milestone, when and why, as a read carries it. */
export interface ArchiveFacts {
  at: Date;
  byName: string | null;
  reason: string | null;
}

/**
 * spec-599 (dec-6, ac-14): the lines every read of an archived milestone OPENS with, its
 * archive line (who, when, why: the reason quoted on one line) and how to restore it. [] while
 * live. Shared by the content, prompt, history and burn-up views.
 */
export function archiveLeadFor(slugs: Slugs, handle: string, archive: ArchiveFacts | null): string[] {
  if (!archive) return [];
  const ref = msRefOf(slugs, handle);
  return [
    archiveLine(archive),
    `Read-only while archived: every write on it is refused. Restore it with milestone(verb: 'restore', ref: "${ref}", reason: "…"); ` +
      "it comes back in its stage, at the bottom of the ranking, with its tag.",
  ];
}

function archiveLeadLines(slugs: Slugs, m: MilestoneDetail): string[] {
  if (!m.archived) return [];
  return [
    ...archiveLeadFor(slugs, m.handle, m.archived),
    // std-34 / spec-521 ac-12: a child of an archived document reads as not-found, so the
    // refs below are named for after a restore, and everything they hold is shown here.
    "Its AC and section refs below open again once it is restored; until then, this read holds what they say.",
  ];
}

function headLines(slugs: Slugs, m: MilestoneDetail, seqs: SectionSeqs): string[] {
  const assignees = m.assignees.length > 0 ? m.assignees.map(personName).join(", ") : "none";
  return [
    ...archiveLeadLines(slugs, m),
    ...pauseLeadLines(slugs, m),
    `ref: ${msRefOf(slugs, m.handle)}`,
    `Milestone ${m.handle} "${m.title}" · ${stageLabel(m.stage)} · tag ${m.tag.scope ? `${m.tag.scope}::` : ""}${m.tag.value}`,
    `Owner: ${personName(m.owner)} · Assignees: ${assignees}`,
    `Status: ${m.statusText} · ${m.targetLabel}`,
    // spec-603 dec-1: what milestone(verb: "update") takes as expectedRevision.
    `Revision: ${m.revision}`,
    ...(m.time ? [`Time: ${m.time.text}`] : []),
    ...(m.planWarning ? [`Warning: ${m.planWarning.text}`] : []),
    // An archived milestone takes no stage act until it is restored (spec-599).
    ...(m.archived ? [] : stageHeadLines(m)),
    ...(m.originalPlan ? [m.originalPlan.text] : []),
    // spec-592 t-6 (dec-4, ac-14): one pointer to the burn-up view, from what this read holds.
    ...(m.startedAt ? [`Burn-up: get({ ref: "${msRefOf(slugs, m.handle)}", view: "burnup" })`] : []),
    ...needsReasonLines(slugs, m, seqs),
  ];
}

// ── what still needs a reason (spec-593 t-4) ────────────────────────────────

/** How many pending changes get a line of their own on get ms-N; the rest are counted. */
const PENDING_NAMED_MAX = 20;

const PENDING_WHAT: Readonly<Record<PendingChangeKind, string>> = {
  spec_left: "left the milestone",
  spec_joined: "joined the milestone",
  spec_archived: "was archived",
  // spec-608 dec-4: a need section edited after Start; the line names the section, not a Spec.
  need_edited: "was edited",
};

/** What a pending change did, in the words the block and the `reason` verb's reply share. */
export const pendingWhat = (kind: PendingChangeKind): string => PENDING_WHAT[kind];

/** spec-608 t-5: each pending need edit's section seq, by section id (what the edit records). */
type SectionSeqs = ReadonlyMap<string, number>;

/**
 * The seq of every need section a named pending edit names, so the block can give its ref,
 * the handle `milestone(verb: 'reason', section)` takes. A live section's comes with the
 * read (m.sections); a section deleted after Start (its deletion is the edit asking) is not
 * there, so those few, and only when there are any, are read by primary key under the
 * Memex's tenant context: at most PENDING_NAMED_MAX ids, one statement (std-39, std-36).
 */
async function pendingSectionSeqs(memexId: string, m: MilestoneDetail): Promise<SectionSeqs> {
  const seqs = new Map(m.sections.map((s) => [s.id, s.seq] as const));
  const missing = m.pendingReasons
    .slice(0, PENDING_NAMED_MAX)
    .flatMap((p) => (p.section && !seqs.has(p.section.id) ? [p.section.id] : []));
  if (missing.length === 0) return seqs;
  const rows = await runWithMemexId(memexId, async () =>
    db
      .select({ id: docSections.id, seq: docSections.seq })
      .from(docSections)
      .where(and(eq(docSections.memexId, memexId), eq(docSections.docId, m.id), inArray(docSections.id, missing))),
  );
  for (const r of rows) seqs.set(r.id, r.seq);
  return seqs;
}

/**
 * One pending change: its Spec (by ref; by handle once deleted) or need section (by title,
 * then its ref, the handle the reason verb's `section` takes), what happened, who, how, when.
 */
function pendingLine(slugs: Slugs, m: MilestoneDetail, seqs: SectionSeqs, p: PendingChange): string {
  const what = p.section
    ? `need section ${quoted(p.section.title)}`
    : p.specId
      ? `ref: ${specRefOf(slugs, p.specHandle)}`
      : `${p.specHandle} (a deleted Spec)`;
  const seq = p.section ? seqs.get(p.section.id) : undefined;
  const sectionRef =
    seq !== undefined ? ` · ref: ${buildChildRef(slugs, { docType: "milestone", handle: m.handle }, { type: "sections", seq })}` : "";
  return `- ${what} ${pendingWhat(p.kind)} · by ${p.actorName ?? "someone"} (${p.channel}) · ${minute(p.createdAt)}${sectionRef}`;
}

const isNeedEdit = (p: PendingChange) => p.kind === "need_edited";

/**
 * The "Needs a reason" block: none while nothing is pending (ac-20). Never an event id
 * (std-10). spec-608 t-5 (std-34): it says how to answer what is actually pending — a
 * Spec's change by `spec` (or undone by putting the tag back), a need edit by `section`,
 * which nothing can undo — and never offers a step that does not apply.
 */
function needsReasonLines(slugs: Slugs, m: MilestoneDetail, seqs: SectionSeqs): string[] {
  const pending = m.pendingReasons;
  if (pending.length === 0) return [];
  const more = pending.length - PENDING_NAMED_MAX;
  const ref = msRefOf(slugs, m.handle);
  return [
    `Needs a reason (${pending.length}):`,
    ...pending.slice(0, PENDING_NAMED_MAX).map((p) => pendingLine(slugs, m, seqs, p)),
    ...(more > 0 ? [`… ${more} more not shown; they show here as these are answered.`] : []),
    ...(pending.some((p) => !isNeedEdit(p))
      ? [
          `Give one with milestone(verb: 'reason', ref: "${ref}", spec: "spec-N", reason: "…") when you know why; ` +
            `to undo a change instead, put the tag back with spec(verb: "update").`,
        ]
      : []),
    ...(pending.some(isNeedEdit)
      ? [
          `For a need section's edit, give one with milestone(verb: 'reason', ref: "${ref}", section: "s-N", reason: "…"), ` +
            `naming the section by the ref shown, when you know why.`,
        ]
      : []),
  ];
}

/** The line get ms-N ends with while something needs a reason (the Overview's footer wording). */
function needsReasonFooter(m: MilestoneDetail): string | null {
  if (m.pendingReasonCount === 0) return null;
  // Only a Spec's change can be put back; a need edit can only be explained (std-34).
  const putBack = m.pendingReasons.some((p) => !isNeedEdit(p)) ? ", or put a Spec back with `spec update` tags" : "";
  return `${needReason(m.pendingReasonCount)}: \`milestone(verb: 'reason', …)\` for each${putBack}.`;
}

/** The latest history and the pointer to the rest: always carried, whatever else the
 *  milestone holds (ac-25; t-12 review L1). */
function historyLines(slugs: Slugs, m: MilestoneDetail): string[] {
  const ref = msRefOf(slugs, m.handle);
  const { events, total, remaining } = m.history;
  return [
    `History (latest ${events.length} of ${total}, newest first):`,
    ...events.map((e) => eventLine(slugs, e)),
    ...(remaining > 0 ? [`${remaining} more → get({ ref: "${ref}", view: "history" })`] : []),
  ];
}

/** The parts that may be cut under the response budget, most useful first: the Done
 *  record or Sign off's detail, the Specs and ACs, then the references, then the need's
 *  sections (each already capped). */
function bodyLines(slugs: Slugs, m: MilestoneDetail, measured: ReadonlyMap<number, string> = new Map()): string[] {
  const specs = m.specs.map(
    (s) => `- ref: ${specRefOf(slugs, s.handle)} [${s.phase}] "${s.title}"${s.note ? ` (${s.note})` : ""}`,
  );
  return [
    ...(m.done ? doneBodyLines(m.done) : []),
    ...(m.signOff ? signOffBodyLines(m.signOff) : []),
    `Specs in order of work (${m.specs.length}):`,
    ...specs,
    `Milestone ACs (${m.acs.length}); accepting or withdrawing one: ${PEOPLE_ONLY}.`,
    ...m.acs.map((ac) => acLine(slugs, m.handle, ac, measured.get(ac.seq))),
    // spec-608 dec-2: removed ACs apart, counted nowhere (the page's "Removed (n)" group).
    ...removedAcLines(slugs, m),
    `References (${m.references.length}):`,
    ...referenceLines(m),
    `Need (${m.sections.length} sections):`,
    ...sectionLines(slugs, m),
  ];
}

/** The milestone a get on `…/milestones/ms-N` (or one of its ACs) names, read through the service. */
/** What a milestone read needs of its ref: the Memex, its slugs and the milestone document. */
export interface MilestoneRead {
  memexId: string;
  slugs: Slugs;
  doc: { id: string; handle: string };
  /** spec-599: who archived it, when and why, while it is archived; null for a live milestone. */
  archive: ArchiveFacts | null;
}

/**
 * A milestone ref resolved for a READ, an archived milestone included (spec-599 dec-6). The
 * ref resolver answers an archived doc ref with ArchivedDocError (spec-521's stub, no opt-in)
 * only past its read gate and, for a milestone, the Milestones switch (resolveRefArg turns a
 * hidden one into the plain not-found first). The error names the document from the row the
 * resolver read (archivedDoc): when that row is a MILESTONE, serve it, archived; any other
 * archived document (a Spec, a Standard, a doc, whatever path named it) keeps the resolver's
 * stub, re-thrown untouched. A child of an archived milestone never reaches here as this
 * error: it is the resolver's not-found. The ref is parsed only for its Memex slugs.
 */
export async function resolveMilestoneRead(ctx: Parameters<ReadView["handler"]>[1], ref: string): Promise<MilestoneRead> {
  try {
    const resolved = await resolveRefArg(ctx, ref);
    return { memexId: resolved.memexId, slugs: resolved.slugs, doc: resolved.doc, archive: null };
  } catch (err) {
    const archived = err instanceof ArchivedDocError ? err.archivedDoc : undefined;
    const parsed = parseRef(ref);
    if (!archived || archived.docType !== "milestone" || !archived.archivedAt || !parsed.ok) throw err;
    return {
      memexId: archived.memexId,
      slugs: { namespace: parsed.ref.namespace, memex: parsed.ref.memex },
      doc: { id: archived.docId, handle: archived.handle },
      archive: { at: archived.archivedAt, byName: archived.archivedByName, reason: archived.archiveReason },
    };
  }
}

async function readMilestone(ctx: Parameters<ReadView["handler"]>[1], ref: string) {
  const resolved = await resolveMilestoneRead(ctx, ref);
  const detail = await getMilestone(resolved.memexId, resolved.doc.id);
  // A milestone document always has its milestones row (create writes both in one
  // transaction); a missing one reads as the not-found any absent ref gets.
  if (!detail) throw new NotFoundError(`Ref "${ref}" not found`);
  return { resolved, detail };
}

/** get on a milestone ref: the milestone, its facts and the latest 10 history events. */
export const milestoneContentView: ReadView = {
  async handler(input, ctx) {
    const { resolved, detail } = await readMilestone(ctx, input.ref as string);
    const seqs = await pendingSectionSeqs(resolved.memexId, detail);
    // The head, the facts and the history are guaranteed; the body gets the budget
    // they leave (t-12 review L1: a huge need section once pushed the history and
    // its pointer out of the response).
    const head = [...headLines(resolved.slugs, detail, seqs), ...factLines(detail)].join("\n");
    const history = historyLines(resolved.slugs, detail).join("\n");
    // spec-593: the footer line rides last, guaranteed like the history.
    const footer = needsReasonFooter(detail);
    const tail = footer ? `${history}\n${footer}` : history;
    // spec-692 t-4: each measured AC carries its measure's definition, read-only (dec-2: the
    // event key for members only; no numbers here for anyone).
    const measured = await measuredBriefs(ctx, resolved.memexId, resolved.doc.id);
    const body = bounded(
      head,
      bodyLines(resolved.slugs, detail, measured),
      (n) =>
        `… ${n} more lines not shown — this milestone holds more than one response can carry. Read a section with get({ ref }) on its ref.`,
      tail.length + 1,
    );
    return `${body}\n${tail}`;
  },
};

/** The Scaffold node the milestone page's handoff box copies (AgentHandoffBox). */
const MILESTONE_PROMPT_BUTTON_ID = "plan-milestone-specs";

/** get(view: "prompt") on a milestone ref: the page's planning prompt in Plan, else the stage's next step. */
export const milestonePromptView: ReadView = {
  async handler(input, ctx) {
    const { resolved, detail } = await readMilestone(ctx, input.ref as string);
    // spec-599: no planning prompt for an archived milestone (it would ask for Specs carrying
    // an archived tag); the archive line and how to restore it instead, in every stage.
    if (detail.archived) return archiveLeadFor(resolved.slugs, detail.handle, detail.archived).join("\n");
    // The context the page passes, in its formats: the canonical ref, never the ref as
    // typed (std-10), the tag as the board filter writes it, and `<ns>/<mx>`.
    const context = {
      milestoneRef: msRefOf(resolved.slugs, detail.handle),
      tag: formatTag(detail.tag),
      memex: `${resolved.slugs.namespace}/${resolved.slugs.memex}`,
    };
    if (detail.stage !== "plan") {
      const line = MILESTONE_PROMPT_PROSE.notInPlan(detail.handle, stageLabel(detail.stage), MILESTONE_NEXT_STEP_PROSE[detail.stage]);
      const orgBlocks = ctx.getOrgBlocksForNudge ? await ctx.getOrgBlocksForNudge() : undefined;
      const additions = itemButtonAdditions("milestone", context, orgBlocks);
      return additions ? `${line}

${additions}` : line;
    }
    // spec-697 dec-3 (ac-8): the page copies one line; the procedure and the Org's
    // additions (to it and to the milestone pages' other buttons) are served here.
    const orgBlocks = ctx.getOrgBlocksForNudge ? await ctx.getOrgBlocksForNudge() : undefined;
    const prompt = servedProcedure({ scope: "milestone", buttonId: MILESTONE_PROMPT_BUTTON_ID, context, orgBlocks });
    // Unreachable while the node is in BASE_SCAFFOLD (the page copies it too): corruption, not a caller error.
    if (prompt === null) throw new Error(`No PromptButtonNode found for buttonId="${MILESTONE_PROMPT_BUTTON_ID}".`);
    return prompt;
  },
};

/** get(view: "history") on a milestone ref: its history, newest first, one page at a time. */
export const milestoneHistoryView: ReadView = {
  async handler(input, ctx) {
    const page = input.page as number | undefined;
    if (page !== undefined && (!Number.isInteger(page) || page < 1)) {
      throw new ValidationError("page is a whole number from 1.");
    }
    const ref = input.ref as string;
    const resolved = await resolveMilestoneRead(ctx, ref);
    const history = await listMilestoneHistory(resolved.memexId, resolved.doc.id, {
      page: page ?? 1,
      pageSize: MILESTONE_HISTORY_PAGE_SIZE_MAX,
    });
    // spec-599: an archived milestone's history opens with its archive line, as its content does.
    const lead = archiveLeadFor(resolved.slugs, resolved.doc.handle, resolved.archive);
    const head =
      `${lead.map((l) => `${l}\n`).join("")}ref: ${ref}\nHistory: page ${history.page} of ${Math.max(history.pageCount, 1)} ` +
      `(${history.total} events, newest first):`;
    const next = history.hasMore ? [`Next: get({ ref: "${ref}", view: "history", page: ${history.page + 1} })`] : [];
    const lines = history.events.map((e) => eventLine(resolved.slugs, e));
    if (lines.length === 0) return `${head}\nNo events on this page.`;
    return [bounded(head, lines, (n) => `… ${n} more on this page not shown.`), ...next].join("\n");
  },
};

/** spec-692 t-4: each measured AC's measure in short, by seq, worded for this reader. */
async function measuredBriefs(ctx: Parameters<ReadView["handler"]>[1], memexId: string, milestoneId: string): Promise<Map<number, string>> {
  const defs = await readMeasureDefinitions(memexId, milestoneId);
  if (defs.size === 0) return new Map();
  const member = await callerSeesMeasuredData(ctx, memexId);
  return new Map([...defs].map(([seq, m]) => [seq, measureBrief(m, member)]));
}

/** One milestone AC in full: acceptance, exception, covering Specs, evidence and who acts. */
function acDetailHead(ref: string, ac: MilestoneAcView, measure?: { def: BehaviourMeasure; member: boolean }): string[] {
  const accepted = ac.acceptedAt
    ? [
        `Accepted by ${ac.acceptedBy ?? "someone"} on ${minute(ac.acceptedAt)}${ac.note ? ` · note: ${oneLine(ac.note)}` : ""}`,
        ...(ac.exceptionText ? [oneLine(ac.exceptionText)] : []),
        peopleOnly("Withdrawing the acceptance"),
      ]
    : [peopleOnly("Accepting it")];
  const covering = coveringHandles(ac);
  return [
    `ref: ${ref} [${ac.status}] "${ac.statement}" · ${ac.acceptanceLabel}`,
    ...accepted,
    `Covering Specs: ${covering.length > 0 ? covering.join(", ") : "none"}`,
    `Evidence: ${plural(evidenceCount(ac), "note", "notes")}`,
    peopleOnly("Removing an evidence note (its author only)"),
    ...(measure ? [measureLine(measure.def, measure.member)] : []),
  ];
}

/**
 * get on `…/milestones/ms-N/acs/ac-N`: one milestone AC. Read through getMilestone, so the
 * covering Specs and the evidence come in the same words the page shows (t-6) — a fixed
 * handful of statements on one connection, whatever the milestone holds (std-39).
 */
export const milestoneAcContentView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    // An AC ref is a child ref: the resolver answers one of an archived milestone with its
    // not-found (spec-521), so it resolves as before, through resolveRefArg.
    const resolved = await resolveRefArg(ctx, ref);
    const detail = await getMilestone(resolved.memexId, resolved.doc.id);
    if (!detail) throw new NotFoundError(`Ref "${ref}" not found`);
    if (resolved.entity.kind !== "milestone_ac") {
      throw new ValidationError(`Expected a milestone AC ref; got ${resolved.entity.kind}.`);
    }
    const seq = resolved.entity.row.seq;
    const ac = detail.acs.find((a) => a.seq === seq);
    if (!ac) {
      // spec-608 dec-2: a removed AC keeps its record, so its ref still reads.
      const removed = detail.removedAcs.find((a) => a.seq === seq);
      if (!removed) throw new NotFoundError(`Ref "${ref}" not found`);
      return [`ref: ${ref} [removed] "${removed.statement}"`, oneLine(removed.text), "Removed: counted nowhere."].join("\n");
    }
    const def = (await readMeasureDefinitions(resolved.memexId, resolved.doc.id)).get(ac.seq);
    const measure = def ? { def, member: await callerSeesMeasuredData(ctx, resolved.memexId) } : undefined;
    const head = acDetailHead(ref, ac, measure).join("\n");
    return bounded(head, ac.evidenceLines.map((l) => `- ${l}`), (n) => `… ${n} more evidence lines not shown.`);
  },
};
