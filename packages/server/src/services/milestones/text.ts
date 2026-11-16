// spec-590 t-7 — the milestone words: status text, fact strings, the original-plan line,
// the Plan warning and what Start still needs (ac-19).
//
// Computed once, on the server, and rendered unchanged by every surface — the Milestones
// page, the milestone page, MCP and REST — and used by the write side (t-6's Start
// refuses with milestoneStartBlockers' lines). Pure: no database, no clock of its own
// (callers pass `now`), and UTC only, so the same milestone at the same moment reads
// identically in every time zone. A target is a calendar date fixed to GMT (dec-6).

import type { DoneRecord } from "@memex/shared";
import type { MilestoneStage } from "../../db/schema.js";

/** dec-2: how a member Spec that was Done before the milestone started reads. */
export const DONE_BEFORE_START_TEXT = "Done before this milestone started, not counted";

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Midnight UTC of a `YYYY-MM-DD` calendar date, as epoch ms.
function calendarDateMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function utcTodayMs(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/** Whole UTC calendar days from `now`'s UTC date to the target date; negative once past (dec-6). */
export function daysToTarget(targetDate: string, now: Date): number {
  return Math.round((calendarDateMs(targetDate) - utcTodayMs(now)) / DAY_MS);
}

export function formatDaysToTarget(days: number): string {
  if (days === 0) return "Due today";
  if (days > 0) return `${plural(days, "day", "days")} to target`;
  return `Overdue by ${plural(-days, "day", "days")}`;
}

function formatCalendarDate(date: string, withYear: boolean): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} ${MONTHS[m! - 1]}${withYear ? ` ${y}` : ""}`;
}

/** "Due 30 Oct" (the year only when it is not `now`'s UTC year) or "No date". */
export function formatTargetLabel(targetDate: string | null, now: Date): string {
  if (!targetDate) return "No date";
  const sameYear = Number(targetDate.slice(0, 4)) === now.getUTCFullYear();
  return `Due ${formatCalendarDate(targetDate, !sameYear)}`;
}

export interface MilestoneStatusInput {
  stage: MilestoneStage;
  /** Member Specs that count toward the milestone (Done-before-start excluded). */
  countedSpecs: number;
  targetDate: string | null;
  /** spec-591: the current completion, set exactly while the milestone is Done. */
  doneAt?: Date | null;
}

/** Start needs a counted Spec and a target: one line per missing condition, Spec first. */
export function milestoneStartBlockers(input: Omit<MilestoneStatusInput, "stage">): string[] {
  return [
    ...(input.countedSpecs > 0 ? [] : ["Add at least one Spec"]),
    ...(input.targetDate ? [] : ["Set a target date"]),
  ];
}

/**
 * The one-line status. In progress: days to target. In Plan: the first thing Start
 * still needs, in the Start box's order (Spec first), or "Ready to start". A Plan
 * milestone missing both reads "No Specs yet": the list has room for one line, and the
 * missing Spec is the first line the Start box shows.
 */
export function milestoneStatusText(input: MilestoneStatusInput, now: Date): string {
  // spec-591: a Done milestone reads its completion date, not days to a target it has met or missed.
  if (input.stage === "done" && input.doneAt) return `Done ${formatInstantDate(input.doneAt)}`;
  if (input.stage !== "plan") {
    // A started milestone always has a target (milestones_target_date_once_started).
    return input.targetDate ? formatDaysToTarget(daysToTarget(input.targetDate, now)) : "No target date";
  }
  if (input.countedSpecs === 0) return "No Specs yet";
  if (!input.targetDate) return "Needs a target date";
  return "Ready to start";
}

export function formatSpecsBreakdown(parts: {
  inVerify: number;
  inBuild: number;
  notStarted: number;
  doneEarlier: number;
}): string {
  return [
    parts.inVerify > 0 ? `${parts.inVerify} in Verify` : null,
    parts.inBuild > 0 ? `${parts.inBuild} in Build` : null,
    parts.notStarted > 0 ? `${parts.notStarted} not started` : null,
    parts.doneEarlier > 0 ? `${parts.doneEarlier} done earlier, not counted` : null,
  ]
    .filter((p): p is string => p !== null)
    .join(" · ");
}

export function formatScope(joined: number, left: number): string {
  if (joined === 0 && left === 0) return "Same as the original plan";
  return `+${joined} / −${left} against the original plan`;
}

/** "24 Oct 2026": an instant's UTC calendar date, with the year. */
export function formatInstantDate(at: Date): string {
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** dec-1: the original plan is never shown bare. Dates are UTC. */
export function formatOriginalPlan(plan: {
  recordedAt: Date;
  specCount: number;
  acCount: number;
  targetDate: string;
}): string {
  return [
    `Original plan · recorded ${formatInstantDate(plan.recordedAt)}, when the milestone started`,
    plural(plan.specCount, "Spec", "Specs"),
    plural(plan.acCount, "AC", "ACs"),
    `target ${formatCalendarDate(plan.targetDate, true)}`,
  ].join(" · ");
}

/** dec-2: the Plan warning names the count and points at Start milestone. */
export function formatPlanWarning(count: number): string {
  const subject = count === 1 ? "1 Spec is" : `${count} Specs are`;
  return `${subject} already in Build or Verify while this milestone is in Plan. Start milestone to record the plan.`;
}

// ── spec-591 t-6: sign-off and Done ──────────────────────────────────────────
//
// The words the Sign off view, the Done record page and the Done tab show as sent (s-2,
// s-3 "Server words"). Handles and display snapshots only (std-31). Dates are UTC: a day
// within the reader's year reads "22 Oct", another year "22 Oct 2025"; the record's dates
// always carry the year, because a record is read long after it was made.

/** dec-6: the line under "Specs left" when no member Spec is left. */
export const ALL_SPECS_DONE_TEXT = "All Specs are Done.";
/** A leftover in Verify: it is waiting on its own verification, not on sign-off. */
export const WAITING_ON_VERIFY_TEXT = "Waiting on verify";
/** dec-2: a milestone AC with no covering Spec and no note. */
export const NO_EVIDENCE_TEXT = "No evidence yet. The owner accepts it.";
/** The Done record page's "What happens now". */
export const DONE_WHAT_HAPPENS_NOW_TEXT =
  "This milestone is on the Done tab of the Milestones page. Its tag stays on its Specs, so the board filter and this record keep working.";

/**
 * A Spec phase as its pill reads it: the key capitalised (Draft, Specify, Build, Verify,
 * Done). Derived, never a key-to-label table, which the spec-591 stage-list guard would
 * read as a second copy of the milestone stages (Done is both a phase and a stage).
 */
function phaseLabel(phase: string): string {
  return phase.length > 0 ? `${phase[0]!.toUpperCase()}${phase.slice(1)}` : phase;
}

/** "22 Oct", or "22 Oct 2025" when the instant is not in `now`'s UTC year. */
function formatShortDate(at: Date, now: Date): string {
  const day = `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
  return at.getUTCFullYear() === now.getUTCFullYear() ? day : `${day} ${at.getUTCFullYear()}`;
}

const reopenedPhrase = (n: number) => (n === 1 ? "reopened once" : `reopened ${n}×`);

/** A list of handles, the first `max` named and the rest counted. */
function namedList(handles: readonly string[], max = 20): string {
  const shown = handles.slice(0, max).join(", ");
  return handles.length > max ? `${shown} and ${handles.length - max} more` : shown;
}

// ── the Sign off view ─────────────────────────────────────────────────────────

export interface SignOffCounts {
  /** Live member Specs not Done; each holds Mark done. */
  specsNotDone: number;
  /** Milestone ACs not accepted; each holds Mark done. */
  acsNotAccepted: number;
  /** Open issues on members in Build, Verify or Done: advisory, never blocking (dec-6). */
  openIssues: number;
}

/**
 * The callout at the top of Sign off: what still holds Mark done, then (quieter, on its
 * own line) the open issues, which never block. The blocking counts and the advisory count
 * never share a line (dec-6). Zero counts are left out.
 */
export function signOffCallout(c: SignOffCounts): { title: string; body: string; advisory: string | null } {
  const advisory =
    c.openIssues > 0
      ? `Also open: ${plural(c.openIssues, "issue", "issues")}. These don't block; you'll be warned at Mark done.`
      : null;
  if (c.specsNotDone === 0 && c.acsNotAccepted === 0) {
    return { title: "Ready.", body: "Every Spec is Done and every milestone AC is accepted.", advisory };
  }
  const parts = [
    c.specsNotDone > 0 ? `${plural(c.specsNotDone, "Spec", "Specs")} not Done` : null,
    c.acsNotAccepted > 0 ? `${plural(c.acsNotAccepted, "milestone AC", "milestone ACs")} to accept` : null,
  ].filter((p): p is string => p !== null);
  return {
    title: "Sign-off is the owner's check that the milestone is really finished.",
    body: `Before Mark done: ${parts.join(" · ")}.`,
    advisory,
  };
}

/** The lines under a disabled Mark done: one per missing condition, never "and/or". */
export function markDoneBlockers(specsNotDone: number, acsNotAccepted: number): string[] {
  return [
    ...(specsNotDone > 0 ? [`${plural(specsNotDone, "Spec is", "Specs are")} not Done`] : []),
    ...(acsNotAccepted > 0 ? [`${plural(acsNotAccepted, "milestone AC is", "milestone ACs are")} not accepted`] : []),
  ];
}

// ── Mark done's confirm dialog (dec-6) ───────────────────────────────────────

export interface MarkDoneSummaryCounts {
  /** Counted member Specs that are Done (a Spec Done before Start is never counted). */
  specsDone: number;
  acs: number;
  acsAccepted: number;
  acsWithException: number;
  wontDo: number;
  moved: number;
  /** dec-15: planned Specs removed by a plain tag removal. */
  removed: number;
  archivedElsewhere: number;
  /** Each issue settled at this sign-off, as settledIssueLine writes it. */
  settledIssues: readonly string[];
}

/**
 * The summary Mark done's dialog lists: "n Specs Done"; "n milestone ACs accepted[, n with
 * an exception]" when there are ACs; "n won't do"; "n moved"; "n removed" and "n archived
 * elsewhere" when there are any; then each settled issue's line.
 */
export function markDoneSummaryLines(c: MarkDoneSummaryCounts): string[] {
  const excepted = c.acsWithException > 0 ? `, ${c.acsWithException} with an exception` : "";
  return [
    `${plural(c.specsDone, "Spec", "Specs")} Done`,
    ...(c.acs > 0 ? [`${plural(c.acsAccepted, "milestone AC", "milestone ACs")} accepted${excepted}`] : []),
    `${c.wontDo} won't do`,
    `${c.moved} moved`,
    ...(c.removed > 0 ? [`${c.removed} removed`] : []),
    ...(c.archivedElsewhere > 0 ? [`${c.archivedElsewhere} archived elsewhere`] : []),
    ...c.settledIssues,
  ];
}

/** A settled issue's summary line: "issue-K on spec-N · bug: <outcome>" (its row's detail and state). */
export function settledIssueLine(i: { issue: string; detail: string; stateText: string }): string {
  return `${i.issue} ${i.detail}: ${i.stateText}`;
}

export const NO_ACS_WARNING_TEXT = "This milestone has no ACs: nothing was accepted";

/** The warning Alert at the top of Mark done's dialog. */
export interface MarkDoneWarningText {
  /** "n issues are still open and will be left open:", or null with none open. */
  lead: string | null;
  /** One per open issue: "issue-K on spec-N: <title>". */
  items: string[];
  /** "They stay open and are listed on the record.", or null with none open. */
  tail: string | null;
  /** NO_ACS_WARNING_TEXT, or null. */
  noAcs: string | null;
}

/** dec-6's hard warning, naming each open issue and its Spec; null when there is nothing to warn about. */
export function markDoneWarningLines(
  openIssues: ReadonlyArray<{ issue: string; onSpec: string; title: string }>,
  noAcs: boolean,
): MarkDoneWarningText | null {
  if (openIssues.length === 0 && !noAcs) return null;
  const open = openIssues.length > 0;
  return {
    lead: open ? `${plural(openIssues.length, "issue is", "issues are")} still open and will be left open:` : null,
    items: openIssues.map((i) => `${i.issue} on ${i.onSpec}: ${i.title}`),
    tail: open ? "They stay open and are listed on the record." : null,
    noAcs: noAcs ? NO_ACS_WARNING_TEXT : null,
  };
}

/** What holds Mark done when its confirm read finds it held, one line each; empty when ready. */
export function markDoneHeldLines(check: {
  handle: string;
  stage: MilestoneStage;
  specsNotDone: ReadonlyArray<{ handle: string; title: string }>;
  acsNotAccepted: ReadonlyArray<{ seq: number; statement: string }>;
}): string[] {
  return [
    ...(check.stage !== "sign_off" ? [`${check.handle} is no longer in Sign off`] : []),
    ...check.specsNotDone.map((s) => `${s.handle} ${s.title} is not Done`),
    ...check.acsNotAccepted.map((a) => `ac-${a.seq} ${a.statement} is not accepted`),
  ];
}

/**
 * Sign off's "Delivered n · n won't do · n moved" (then "· n removed" and "· n archived
 * elsewhere" when there are any): the Done record sub-line's counts, as they stand now.
 */
export function signOffDeliveredLine(c: {
  delivered: number;
  wontDo: number;
  moved: number;
  removed: number;
  archivedElsewhere: number;
}): string {
  return `Delivered ${c.delivered} · ${c.wontDo} won't do · ${c.moved} moved${optionalCounts(c.removed, c.archivedElsewhere)}`;
}

/** dec-11: a paused leftover's line, "paused by <name>, <date>: <reason>". */
export function pauseLine(pause: { byName: string | null; at: Date; reason: string }, now: Date): string {
  const by = pause.byName ? ` by ${pause.byName},` : "";
  return `paused${by} ${formatShortDate(pause.at, now)}: ${pause.reason}`;
}

/**
 * spec-592 dec-3: a paused milestone's line, "Paused 14 Oct by <name>: <reason>" (the year
 * only outside `now`'s UTC year; "by <name>" only when a name is recorded, ": <reason>" only
 * when a reason is). It always starts "Paused ": the list row's pill already says Paused,
 * so the row shows the rest beside it and the whole line as its accessible name.
 */
export function milestonePauseText(pause: { at: Date; byName: string | null; reason: string | null }, now: Date): string {
  const by = pause.byName ? ` by ${pause.byName}` : "";
  const why = pause.reason ? `: ${pause.reason}` : "";
  return `Paused ${formatShortDate(pause.at, now)}${by}${why}`;
}

/**
 * spec-599 dec-4: an archived milestone's line, "Archived 14 Oct by <name>: <reason>" (the
 * banner on its page and its row in the Archived view). The year only outside `now`'s UTC
 * year; "by <name>" only when a name is recorded, ": <reason>" only when a reason is (a
 * milestone archived before spec-599 may have none).
 */
export function milestoneArchiveText(archive: { at: Date; byName: string | null; reason: string | null }, now: Date): string {
  const by = archive.byName ? ` by ${archive.byName}` : "";
  const why = archive.reason ? `: ${archive.reason}` : "";
  return `Archived ${formatShortDate(archive.at, now)}${by}${why}`;
}

/**
 * spec-599 dec-4: the Target tile of a milestone archived while started, "Archived 3 days
 * before target" / "Archived 1 day after target" / "Archived on its target date", in whole
 * UTC calendar days (spec-590 dec-6), as doneHeadline words a delivery.
 */
export function archivedAgainstTargetText(targetDate: string, archivedAt: Date): string {
  const d = daysToTarget(targetDate, archivedAt);
  if (d === 0) return "Archived on its target date";
  return `Archived ${plural(Math.abs(d), "day", "days")} ${d > 0 ? "before" : "after"} target`;
}

export type OutOfScopeKind = "wont_do" | "archived" | "moved" | "removed";

/**
 * An Out of scope row's words: "Won't do: <reason>", "Archived by <name>: <reason>",
 * "Moved to <ms>: <reason>", "Removed: <reason>" (a plain tag removal, dec-15).
 */
export function outOfScopeText(o: {
  kind: OutOfScopeKind;
  reason: string | null;
  by: string | null;
  toMilestone: string | null;
}): string {
  const why = o.reason ? `: ${o.reason}` : "";
  if (o.kind === "wont_do") return `Won't do${why}`;
  if (o.kind === "moved") return `Moved to ${o.toMilestone ?? "another milestone"}${why}`;
  if (o.kind === "removed") return `Removed${why}`;
  return `${o.by ? `Archived by ${o.by}` : "Archived elsewhere"}${why}`;
}

/** An issue row's second line: "on spec-N · bug". */
export function issueDetailText(onSpec: string, type: string | null): string {
  return type ? `on ${onSpec} · ${type}` : `on ${onSpec}`;
}

export type SignOffIssueState = "open" | "wont_fix" | "task" | "spec";

/** An issue row's state: "Open", or what it was settled as (dec-12). */
export function issueStateText(i: {
  state: SignOffIssueState;
  onSpec: string;
  reason: string | null;
  task: string | null;
  spec: string | null;
  toMilestone: string | null;
}): string {
  if (i.state === "open") return "Open";
  if (i.state === "wont_fix") return i.reason ? `Won't fix: ${i.reason}` : "Won't fix";
  if (i.state === "task") return `→ ${i.task ?? "a task"} on ${i.onSpec}`;
  const spec = i.spec ?? "a new Spec";
  return i.toMilestone ? `→ ${spec} in ${i.toMilestone}` : `→ ${spec}`;
}

// ── a milestone AC's evidence (dec-2, dec-7) ──────────────────────────────────

export type MilestoneAcAcceptanceKind = "open" | "accepted" | "accepted_with_exception";

/** The text pill on a milestone AC's row; the glyph beside it is aria-hidden. */
export function acceptanceLabel(kind: MilestoneAcAcceptanceKind): string {
  if (kind === "accepted") return "Accepted";
  if (kind === "accepted_with_exception") return "Accepted with exception";
  return "Open";
}

/**
 * dec-14: the reason an edit's `ac_acceptance_withdrawn` row carries. Acceptance attests
 * to a statement, so new words need a fresh acceptance.
 */
export const STATEMENT_EDITED_REASON = "statement edited";

/**
 * dec-16: the reason the `spec_left` row carries when a member Spec moves to another Memex
 * (services/doc-move.ts). Sign off's Out of scope and the Done record read it as
 * "Removed: moved to another Memex".
 */
export const MOVED_TO_ANOTHER_MEMEX_REASON = "moved to another Memex";

/** dec-14: what an edit's reply says when it withdrew the AC's acceptance (MCP). */
export const ACCEPTANCE_WITHDRAWN_BY_EDIT_TEXT =
  "The statement changed, so its acceptance was withdrawn: the AC is Open and needs accepting again on the milestone page.";

/** A covering Spec's AC state, as the existing per-Spec verification computes it. */
export interface CoveringVerification {
  total: number;
  verified: number;
  failing: number;
  untested: number;
  /** The failing criteria, `ac-N`. */
  failingAcs: string[];
}

/**
 * dec-2: one evidence line per covering Spec, its handle and title then its phase and AC
 * state, "From Specs: spec-395 Invoice export · Done · 14 of 14 ACs verified", failing ones
 * named; a Spec that has left the milestone reads so (dec-7). With no verification read (a
 * Done milestone), the line is the Spec and its phase.
 */
export function coveringSpecText(c: {
  handle: string;
  title: string;
  phase: string;
  member: boolean;
  verification: CoveringVerification | null;
}): string {
  // dec-2 / ac-10: the handle and the title, then the phase and the AC state.
  const title = c.title.trim();
  const spec = title.length > 0 ? `${c.handle} ${title}` : c.handle;
  if (!c.member) return `From Specs: ${spec} · left the milestone`;
  // Done: the record carries the covering Specs, and their AC state is not read again.
  if (!c.verification) return `From Specs: ${spec} · ${phaseLabel(c.phase)}`;
  const v = c.verification;
  const counts = v.total === 0 ? "no ACs" : `${v.verified} of ${plural(v.total, "AC", "ACs")} verified`;
  const names = v.failingAcs.length > 0 ? `: ${v.failingAcs.join(", ")}` : "";
  const failing = v.failing > 0 ? ` · ${v.failing} failing${names}` : "";
  return `From Specs: ${spec} · ${phaseLabel(c.phase)} · ${counts}${failing}`;
}

/** An evidence note's line, "Added by <name>, <date>: <note>". */
export function evidenceNoteText(n: { authorName: string | null; createdAt: Date; body: string }, now: Date): string {
  const by = n.authorName ? ` by ${n.authorName},` : "";
  return `Added${by} ${formatShortDate(n.createdAt, now)}: ${n.body}`;
}

/** The line standing in for the older live notes a read leaves out (past the per-AC cap). */
export function earlierEvidenceText(n: number): string {
  return `${plural(n, "earlier note", "earlier notes")} not shown`;
}

/**
 * spec-608 dec-2: a removed AC's sub-line, "ac-N · Removed 2 Nov 2026 by <name>: <reason>".
 * The name is left out when the remover is not recorded, the reason when none was given (a
 * removal in Plan). The reason is plain text, shown as given (never parsed).
 */
export function removedAcText(a: { seq: number; removedAt: Date; removedByName: string | null; removalReason: string | null }): string {
  const by = a.removedByName ? ` by ${a.removedByName}` : "";
  const why = a.removalReason ? `: ${a.removalReason}` : "";
  return `ac-${a.seq} · Removed ${formatInstantDate(a.removedAt)}${by}${why}`;
}

/** The exception line on an AC accepted with one. */
export function exceptionText(exception: string | null): string | null {
  return exception ? `Exception: ${exception}` : null;
}

// ── time and the Done record (dec-9, dec-10) ──────────────────────────────────

/**
 * dec-9: "14 days, 11 active · reopened once". spec-592 dec-3 adds the paused days between
 * them, only when there are any: "14 days, 11 active · paused 3 days · reopened once". A
 * record frozen before spec-592 has no pausedDays and reads as never paused.
 */
export function milestoneTimeText(t: {
  elapsedDays: number;
  activeDays: number;
  reopenCount: number;
  pausedDays?: number;
}): string {
  const paused = t.pausedDays ?? 0;
  return [
    `${plural(t.elapsedDays, "day", "days")}, ${t.activeDays} active`,
    ...(paused > 0 ? [`paused ${plural(paused, "day", "days")}`] : []),
    ...(t.reopenCount > 0 ? [reopenedPhrase(t.reopenCount)] : []),
  ].join(" · ");
}

/** Whole UTC calendar days from the done date to the target: positive early, negative late. */
export function daysEarly(targetDate: string, doneAt: Date): number {
  return daysToTarget(targetDate, doneAt);
}

/** "<name> delivered <date>, N days before target" (or after, or on its target date). */
export function doneHeadline(title: string, doneAt: Date, targetDate: string): string {
  const d = daysEarly(targetDate, doneAt);
  const against =
    d === 0 ? "on its target date" : `${plural(Math.abs(d), "day", "days")} ${d > 0 ? "before" : "after"} target`;
  return `${title} delivered ${formatInstantDate(doneAt)}, ${against}`;
}

/** The record's Specs that were not in the original plan (they joined after Start). */
function addedSpecs(r: DoneRecord): string[] {
  // A Spec Done before Start is shown, never counted (spec-590 dec-2), so it was not added.
  const planned = new Set([...r.originalPlan.specs, ...r.doneBeforeStart].map((s) => s.id));
  const named = [...r.delivered, ...r.wontDo, ...r.moved, ...r.removed, ...r.archivedElsewhere];
  return [...new Set(named.filter((s) => !planned.has(s.id)).map((s) => s.handle))].sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true }),
  );
}

// The counts named only when there are any: "· n removed" (dec-15), "· n archived elsewhere".
const optionalCounts = (removed: number, archivedElsewhere: number) =>
  (removed > 0 ? ` · ${removed} removed` : "") + (archivedElsewhere > 0 ? ` · ${archivedElsewhere} archived elsewhere` : "");

/**
 * The record page's sub-line: "Original plan n · added n · delivered n · n won't do · n moved"
 * (then "· n removed" and "· n archived elsewhere" when there are any).
 */
export function doneSubline(r: DoneRecord): string {
  return (
    `Original plan ${r.originalPlan.specs.length} · added ${addedSpecs(r).length} · delivered ${r.delivered.length} · ` +
    `${r.wontDo.length} won't do · ${r.moved.length} moved${optionalCounts(r.removed.length, r.archivedElsewhere.length)}`
  );
}

/** The record page's rows (s-2 "Record"), each a list of lines. */
export interface DoneRecordRows {
  timeline: string[];
  scope: string[];
  descoped: string[];
  issues: string[];
  acceptance: string[];
  people: string[];
}

/** A stage move as the timeline reads it (done-record.ts's StageMove). */
interface TimelineMove {
  from: string;
  to: string;
  at: Date;
  reason?: string | null;
  by?: string | null;
}

function timelineRow(r: DoneRecord, startedAt: Date, moves: readonly TimelineMove[]): string[] {
  const firstDone = moves.find((m) => m.to === "done");
  const reopens = moves.filter((m) => m.from === "done" && m.to === "sign_off");
  return [
    `Started ${formatInstantDate(startedAt)} → done ${formatInstantDate(new Date(r.doneAt))}`,
    milestoneTimeText(r.time),
    ...(r.time.reopenCount > 0 && firstDone ? [`First marked done ${formatInstantDate(firstDone.at)}`] : []),
    ...reopens.map((m) => `Reopened ${formatInstantDate(m.at)}${m.by ? ` by ${m.by}` : ""}: ${m.reason ?? "no reason recorded"}`),
  ];
}

function descopedRow(r: DoneRecord): string[] {
  const line = (handle: string, o: Parameters<typeof outOfScopeText>[0]) => `${handle} · ${outOfScopeText(o)}`;
  const rows = [
    ...r.wontDo.map((s) => line(s.handle, { kind: "wont_do", reason: s.reason, by: s.by, toMilestone: null })),
    ...r.moved.map((s) => line(s.handle, { kind: "moved", reason: s.reason, by: null, toMilestone: s.toMilestone })),
    ...r.removed.map((s) => line(s.handle, { kind: "removed", reason: s.reason, by: s.by, toMilestone: null })),
    ...r.archivedElsewhere.map((s) => line(s.handle, { kind: "archived", reason: s.reason, by: s.by, toMilestone: null })),
  ];
  return rows.length > 0 ? rows : ["Nothing descoped"];
}

function issuesRow(r: DoneRecord): string[] {
  const rows = [
    ...r.issues.settled.map((i) => `${i.issue} on ${i.onSpec} · ${issueStateText({ ...i, state: i.action, toMilestone: i.milestone })}`),
    ...r.issues.open.map((i) => `Left open: ${i.issue} on ${i.onSpec}`),
  ];
  return rows.length > 0 ? rows : ["No issues"];
}

function acceptanceRow(r: DoneRecord): string[] {
  const accepted =
    r.acs.length === 0
      ? ["No milestone ACs"]
      : r.acs.map((a) => {
          const label = acceptanceLabel(a.exception ? "accepted_with_exception" : "accepted");
          const by = a.acceptedBy ? ` by ${a.acceptedBy}` : "";
          const exception = a.exception ? `: ${a.exception}` : "";
          return `ac-${a.seq}: ${a.statement} · ${label}${by}, ${formatInstantDate(new Date(a.acceptedAt))}${exception}`;
        });
  return [...accepted, ...removedAcsLines(r)];
}

/**
 * spec-608 dec-2: "n removed", then each removed AC with its words, who, when and why. Nothing
 * when none was removed, or for a record frozen before spec-608 (no removedAcs key).
 */
function removedAcsLines(r: DoneRecord): string[] {
  const removed = r.removedAcs ?? [];
  if (removed.length === 0) return [];
  return [
    `${removed.length} removed`,
    ...removed.map((a) => {
      const by = a.removedBy ? ` by ${a.removedBy}` : "";
      const why = a.reason ? `: ${a.reason}` : "";
      return `ac-${a.seq}: ${a.statement} · Removed ${formatInstantDate(new Date(a.removedAt))}${by}${why}`;
    }),
  ];
}

/** spec-590 dec-2's words for the Specs Done before Start, named; nothing when there are none. */
function doneEarlierLine(r: DoneRecord): string[] {
  const earlier = r.doneBeforeStart.map((s) => s.handle);
  return earlier.length > 0 ? [`${DONE_BEFORE_START_TEXT}: ${namedList(earlier)}`] : [];
}

/** The Done record's rows: Timeline, Scope, Descoped, Issues, Acceptance and People (s-2). */
export function doneRecordRows(r: DoneRecord, ctx: { startedAt: Date; moves: readonly TimelineMove[] }): DoneRecordRows {
  const added = addedSpecs(r);
  const plan = r.originalPlan;
  const planLine =
    `Original plan: ${plural(plan.specs.length, "Spec", "Specs")} · ${plural(plan.acs.length, "AC", "ACs")} · ` +
    `target ${formatCalendarDate(plan.targetDate, true)}`;
  return {
    timeline: timelineRow(r, ctx.startedAt, ctx.moves),
    scope: [
      planLine,
      added.length > 0 ? `Added: ${namedList(added)}` : "Nothing added",
      ...doneEarlierLine(r),
    ],
    descoped: descopedRow(r),
    issues: issuesRow(r),
    acceptance: acceptanceRow(r),
    people: [`Owner: ${r.owner ?? "none"}`, ...(r.assignees.length > 0 ? [`Built by: ${r.assignees.join(", ")}`] : [])],
  };
}

/** The counts a Done tab row reads from its record. */
export interface DoneSummaryCounts {
  planned: number;
  delivered: number;
  wontDo: number;
  moved: number;
  /** dec-15: planned Specs removed by a plain tag removal. */
  removed: number;
  archivedElsewhere: number;
  exceptions: number;
  reopenCount: number;
  /** Positive early, negative late (daysEarly). */
  daysEarly: number;
  /** The frozen record's target (`YYYY-MM-DD`), or null when the record has none. */
  targetDate: string | null;
}

/**
 * A Done tab row's words: "Planned n · delivered n · n won't do · n moved" (then "· n removed"
 * and "· n archived elsewhere" when there are any), exceptions, reopens, target, and the
 * row's one target line, "Target 30 Oct 2026 · 2 days late" or "No target date" (t-13: the
 * client shows it as sent rather than joining a label and the days itself).
 */
export function doneSummaryTexts(c: DoneSummaryCounts): {
  summaryText: string;
  exceptionsText: string | null;
  reopenedText: string | null;
  targetText: string;
  targetLine: string;
} {
  const d = c.daysEarly;
  const targetText = d === 0 ? "On target" : `${plural(Math.abs(d), "day", "days")} ${d > 0 ? "early" : "late"}`;
  return {
    summaryText:
      `Planned ${c.planned} · delivered ${c.delivered} · ${c.wontDo} won't do · ${c.moved} moved` +
      optionalCounts(c.removed, c.archivedElsewhere),
    exceptionsText: c.exceptions > 0 ? plural(c.exceptions, "exception", "exceptions") : null,
    reopenedText: c.reopenCount > 0 ? reopenedPhrase(c.reopenCount) : null,
    targetText,
    targetLine: c.targetDate ? `Target ${formatCalendarDate(c.targetDate, true)} · ${targetText}` : "No target date",
  };
}

/** One change since Done, as the flag names it. */
export type SinceDoneItem = { kind: "reopened"; spec: string } | { kind: "raised"; spec: string; issue: string };

/**
 * dec-9: "Since Done: spec-436 reopened · issue-9 raised on spec-430", or null when nothing
 * changed. `total` counts every change; those beyond `items` are counted, not named.
 */
export function sinceDoneText(items: readonly SinceDoneItem[], total: number): string | null {
  if (total === 0) return null;
  const phrases = [
    ...new Set(items.map((i) => (i.kind === "reopened" ? `${i.spec} reopened` : `${i.issue} raised on ${i.spec}`))),
  ];
  const rest = total - items.length;
  return `Since Done: ${[...phrases, ...(rest > 0 ? [`and ${rest} more`] : [])].join(" · ")}`;
}
