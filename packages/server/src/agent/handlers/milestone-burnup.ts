// spec-592 t-6 (dec-4; ac-14, ac-22) — get({ ref: 'ms-N', view: 'burnup' }): how a milestone
// got where it is, for an agent reviewing it. A view on the existing `get` tool, never a
// tool of its own (std-54); reads.ts's GET_VIEWS routes a milestone ref's 'burnup' here.
//
// One reader: the milestone service's readBurnup (services/milestones/burnup.ts), the same
// derivation the page's chart draws from, so the counts an agent reads are the page's. This
// file only words it:
//   - a HEADER on every page: the original plan, scope now, Reached Verify, Done, days to
//     target (or Overdue; the Done date for a Done milestone), and elapsed, active and paused
//     days;
//   - CHANGE POINTS: one line per day a count changed (and Start), with the counts and their
//     change against the day before, then one line per change beneath it naming the Spec by
//     ref, who, and the reason;
//   - PAUSES: each paused interval with who paused and unpaused it, and why;
//   - SPEC TIMELINES: each Spec that was ever in scope, its phases in order with the days in
//     each while it was in this milestone.
// spec_phase_changed rows are read only here (view 'history' leaves them out, ac-15).
//
// Bounded (std-39, spec-538) like view 'history': the header is guaranteed and the body lines
// are cut into pages with boundRenderedList, `page` from 1, with a Next pointer while more
// follow. Every line is short (titles capped, reasons one line), so a page always fits.
//
// Switched off (ac-29): resolveRefArg answers a milestone ref in a switched-off Memex with the
// not-found an absent ref gets. Refs out are canonical; no UUID is rendered (std-10).

import { boundRenderedList } from "../../mcp/response-budget.js";
import { buildDocRef } from "../../mcp/refs.js";
import {
  readBurnup,
  type BurnupChange,
  type BurnupChangeDay,
  type BurnupCounts,
  type BurnupPause,
  type BurnupSpecTimeline,
  type MilestoneBurnup,
} from "../../services/milestones/index.js";
import { milestoneStageLabel as stageLabel } from "@memex/shared";
import { ValidationError } from "../../types/errors.js";
import { type ReadView, type ResolvedRef } from "./tool-contract.js";
// spec-599 t-3: the read that also opens an archived milestone (its burn-up stops at Archived).
import { archiveLeadFor, resolveMilestoneRead } from "./milestone-reads.js";

type Slugs = ResolvedRef["slugs"];

// What the reserve around a page must hold beyond its header: the Next line and slack.
const MARKER_RESERVE = 240;
/** A Spec title is cut to this many characters on a line, so every line stays short. */
const TITLE_MAX = 120;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const days = (n: number) => plural(n, "day", "days");
const minute = (at: Date) => `${new Date(at).toISOString().slice(0, 16)}Z`;
const dateOf = (at: Date) => new Date(at).toISOString().slice(0, 10);
/** A Spec phase as its pill reads it (verify → Verify), derived, never a second label table. */
const phaseLabel = (phase: string | null) => (phase ? `${phase[0]!.toUpperCase()}${phase.slice(1)}` : "Unknown phase");
/** Free text on one line: a run of line breaks, with the spaces around it, becomes one space. */
const oneLine = (text: string) => text.replace(/[ \t]*[\r\n]+[ \t]*/g, " ");
const titleOf = (title: string | null) =>
  title === null ? "" : ` "${oneLine(title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX)}…` : title)}"`;
const reasonOf = (reason: string | null) => (reason ? ` · reason: "${oneLine(reason)}"` : "");
const signed = (n: number) => (n > 0 ? ` (+${n})` : n < 0 ? ` (−${-n})` : "");

// ── header ──────────────────────────────────────────────────────────────────

function targetLine(b: MilestoneBurnup): string {
  // spec-599 (dec-4): an archived milestone's Target tile, in the page's words.
  if (b.archived) return `Target: ${b.target.date ?? "none"} · ${b.archived.targetText ?? "archived"}`;
  if (b.stage === "done" && b.doneAt) return `Done ${dateOf(b.doneAt)}${b.target.date ? ` · target ${b.target.date}` : ""}`;
  if (!b.target.date || b.target.daysToTarget === null) return "Target: none";
  const d = b.target.daysToTarget;
  const when = d === 0 ? "due today" : d > 0 ? `${days(d)} to target` : `Overdue by ${days(-d)}`;
  return `Target: ${b.target.date} · ${when}`;
}

function headerLines(ref: string, b: MilestoneBurnup, page: number, pageCount: number): string[] {
  const { current: c, time } = b;
  return [
    `ref: ${ref}`,
    `Burn-up of ${b.handle} · ${stageLabel(b.stage)} · page ${page} of ${pageCount}`,
    `Original plan: ${plural(b.originalPlan.specCount, "Spec", "Specs")} at Start on ${b.originalPlan.date} · target ${b.originalPlan.targetDate}`,
    `Now: ${plural(c.inScope, "Spec", "Specs")} in scope · ${c.reachedVerify} reached Verify · ${c.done} Done`,
    targetLine(b),
    `Time: ${days(time.elapsedDays)} elapsed · ${time.activeDays} active · paused ${days(time.pausedDays)}`,
    // The last point's day: today, or done_at's day for a Done milestone.
    `Series: one point a day, ${b.range.start} → ${b.points[b.points.length - 1]?.date ?? b.range.start}; the axis runs to ${b.range.end}.`,
    ...(b.empty ? ["No Specs in scope on any day."] : []),
    // spec-599 (dec-4, ac-19): the series stops at the Archived line while it is archived.
    ...(b.archived ? [`Archived ${b.archived.date}: the series stops there.`] : []),
  ];
}

// ── body ────────────────────────────────────────────────────────────────────

const counts = (c: BurnupCounts, d: BurnupCounts) =>
  `scope ${c.inScope}${signed(d.inScope)} · Reached Verify ${c.reachedVerify}${signed(d.reachedVerify)} · Done ${c.done}${signed(d.done)}`;

function changeLine(slugs: Slugs, c: BurnupChange): string {
  const spec = `ref: ${buildDocRef(slugs, { docType: "spec", handle: c.spec.handle })}`;
  const what = c.kind === "phase" ? `${phaseLabel(c.fromPhase)} → ${phaseLabel(c.toPhase)}` : c.kind;
  return `  - ${minute(c.at)} ${spec} ${what} · by ${c.byName ?? "someone"}${reasonOf(c.reason)}`;
}

function changeDayLines(slugs: Slugs, day: BurnupChangeDay): string[] {
  const head = `- ${day.date}${day.isStart ? " Start" : ""} · ${counts(day, day.delta)}`;
  return [head, ...day.changes.map((c) => changeLine(slugs, c))];
}

function pauseLine(p: BurnupPause): string {
  const end = p.to ? minute(p.to) : "still paused";
  const unpaused = p.to ? ` · unpaused by ${p.unpausedByName ?? "someone"}${p.unpauseReason ? `: "${oneLine(p.unpauseReason)}"` : ""}` : "";
  const why = p.reason ? `: "${oneLine(p.reason)}"` : "";
  return `- ${minute(p.from)} → ${end} · ${days(p.days)} · paused by ${p.byName ?? "someone"}${why}${unpaused}`;
}

function timelineLine(slugs: Slugs, t: BurnupSpecTimeline): string {
  const ref = buildDocRef(slugs, { docType: "spec", handle: t.handle });
  const phases = t.segments.map((s) => `${phaseLabel(s.phase)} ${days(s.days)}`).join(" → ");
  return `- ref: ${ref}${titleOf(t.title)} · ${phases}${t.inScopeNow ? " (now)" : " · left the milestone"}`;
}

function bodyLines(slugs: Slugs, b: MilestoneBurnup): string[] {
  return [
    `Change points (${b.changeDays.length} days; one per day a count changed, oldest first):`,
    ...b.changeDays.flatMap((d) => changeDayLines(slugs, d)),
    `Pauses (${b.pauses.length}):`,
    ...b.pauses.map(pauseLine),
    `Spec timelines (${b.specTimelines.length}; days in each phase while in this milestone):`,
    ...b.specTimelines.map((t) => timelineLine(slugs, t)),
  ];
}

/** The body cut into pages, each fitting under the budget beside a header of `reserved` chars. */
function pagesOf(lines: readonly string[], reserved: number): string[][] {
  const pages: string[][] = [];
  let rest = [...lines];
  while (rest.length > 0) {
    const { kept } = boundRenderedList(rest, { reservedChars: reserved + MARKER_RESERVE });
    const take = Math.max(1, kept.length);
    pages.push(rest.slice(0, take));
    rest = rest.slice(take);
  }
  return pages;
}

/** get(view: "burnup") on a milestone ref: its burn-up, a page at a time. */
export const milestoneBurnupView: ReadView = {
  async handler(input, ctx) {
    const page = (input.page as number | undefined) ?? 1;
    if (!Number.isInteger(page) || page < 1) throw new ValidationError("page is a whole number from 1.");
    const ref = input.ref as string;
    const resolved = await resolveMilestoneRead(ctx, ref);
    const burnup = await readBurnup(resolved.memexId, resolved.doc);
    // The page count in the header changes its length by a few digits at most; the
    // reserve absorbs that, so the cut is made once against the widest header.
    // spec-599: an archived milestone's burn-up opens with its archive line, as its content
    // does; it is part of the header the budget reserves for.
    const lead = archiveLeadFor(resolved.slugs, resolved.doc.handle, resolved.archive);
    const widest = [...lead, ...headerLines(ref, burnup, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)].join("\n");
    const pages = pagesOf(bodyLines(resolved.slugs, burnup), widest.length);
    const pageCount = Math.max(1, pages.length);
    const head = [...lead, ...headerLines(ref, burnup, page, pageCount)];
    const lines = pages[page - 1];
    if (!lines) return [...head, "No lines on this page."].join("\n");
    const next = page < pageCount ? [`Next: get({ ref: "${ref}", view: "burnup", page: ${page + 1} })`] : [];
    return [...head, ...lines, ...next].join("\n");
  },
};
