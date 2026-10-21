// spec-590 t-7 — the milestone words: status text, fact strings, the original-plan line,
// the Plan warning and what Start still needs (ac-19).
//
// Computed once, on the server, and rendered unchanged by every surface — the Milestones
// page, the milestone page, MCP and REST — and used by the write side (t-6's Start
// refuses with milestoneStartBlockers' lines). Pure: no database, no clock of its own
// (callers pass `now`), and UTC only, so the same milestone at the same moment reads
// identically in every time zone. A target is a calendar date fixed to GMT (dec-6).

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

function formatInstantDate(at: Date): string {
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
