// spec-592 t-7 — the burn-up's words and its x-axis ticks (Design & UX § Burn-up). Pure:
// no React, no palette. Every day is a GMT calendar day, as the server counts them and as
// the target date is kept (spec-590 dec-6), so the chart reads the same in every time
// zone: a day string becomes the Date at that day's GMT midnight, and back.

import type { MilestoneBurnup, MilestoneBurnupDrop, MilestoneBurnupPause } from '../../../../../api/milestones';

export const DAY_MS = 86_400_000;

/** 'YYYY-MM-DD' → the Date at that day's GMT midnight. */
export function dayToDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

/** A Date → its GMT day, 'YYYY-MM-DD'. */
export function dateToDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const yearOf = (day: string) => day.slice(0, 4);

/**
 * "30 Oct", the page's date words (as "Paused 14 Oct by …"); "31 Dec 2099" when the
 * day is not in today's year, so a far target never reads as this year's.
 */
export function dayLabel(day: string, today: string): string {
  const sameYear = yearOf(day) === yearOf(today);
  return dayToDate(day).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Original plan: 8 Specs". */
export function originalPlanLabel(specCount: number): string {
  return `Original plan: ${plural(specCount, 'Spec', 'Specs')}`;
}

/** The three counts as the tooltip and summary say them, in the legend's order. */
export function countWords(counts: { inScope: number; reachedVerify: number; done: number }) {
  return {
    scope: `${plural(counts.inScope, 'Spec', 'Specs')} in scope`,
    verify: `${counts.reachedVerify} reached Verify`,
    done: `${counts.done} Done`,
  };
}

/** spec-599 dec-4: the label on an archived milestone's last day, "Archived 30 Oct". */
export function archivedLabel(day: string, today: string): string {
  return `Archived ${dayLabel(day, today)}`;
}

/**
 * The chart's accessible name: "9 Specs in scope, 7 reached Verify, 5 Done, target 30 Oct",
 * then ", archived 18 Oct" for an archived milestone (spec-599).
 */
export function burnupSummary(burnup: Pick<MilestoneBurnup, 'current' | 'target' | 'range' | 'archived'>): string {
  const words = countWords(burnup.current);
  const target = burnup.target.date ? `, target ${dayLabel(burnup.target.date, burnup.range.today)}` : '';
  const archived = burnup.archived ? `, archived ${dayLabel(burnup.archived.date, burnup.range.today)}` : '';
  return `${words.scope}, ${words.verify}, ${words.done}${target}${archived}`;
}

/** A tooltip's words: a title line, then one line per fact. */
export interface MarkWords {
  title: string;
  lines: string[];
}

function dropSpecLine(spec: MilestoneBurnupDrop['specs'][number]): string {
  const name = spec.title ? `${spec.handle} ${spec.title}` : spec.handle;
  const why = spec.reason ?? 'no reason given yet';
  return `${name} ${spec.kind === 'archived' ? 'archived' : 'left'} · ${why}`;
}

/** A scope drop's tooltip: the day, how many left, and each Spec with its reason. */
export function dropWords(drop: MilestoneBurnupDrop, today: string): MarkWords {
  return {
    title: `${dayLabel(drop.date, today)}: ${plural(drop.count, 'Spec', 'Specs')} left scope`,
    lines: drop.specs.map(dropSpecLine),
  };
}

const byLine = (verb: string, name: string | null, reason: string | null): string | null => {
  if (!name && !reason) return null;
  const who = name ? `${verb} by ${name}` : verb;
  return reason ? `${who}: ${reason}` : who;
};

/** A pause's tooltip: its span, who paused it and why, and who ended it and why. */
export function pauseWords(pause: MilestoneBurnupPause, today: string): MarkWords {
  const from = dayLabel(pause.fromDate, today);
  const title = pause.to === null ? `Paused since ${from}` : `Paused ${from} – ${dayLabel(pause.toDate, today)}`;
  const lines = [byLine('Paused', pause.byName, pause.reason), pause.to === null ? null : byLine('Unpaused', pause.unpausedByName, pause.unpauseReason)];
  return { title, lines: lines.filter((l): l is string => l !== null) };
}

/** The most labelled days the x-axis carries, however far the target. */
export const MAX_X_TICKS = 6;

/**
 * Evenly spaced whole days from `start` to `end`, at most MAX_X_TICKS of them: a year-long
 * or a decades-long range gets the same handful of ticks as a fortnight.
 */
export function xTicks(start: Date, end: Date): Date[] {
  const spanDays = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  if (spanDays <= 0) return [start];
  const step = Math.max(1, Math.ceil(spanDays / (MAX_X_TICKS - 1)));
  const count = Math.floor(spanDays / step) + 1;
  return Array.from({ length: count }, (_, i) => new Date(start.getTime() + i * step * DAY_MS));
}

/** Beyond this span a tick names its month and year, not its day. */
const DAY_TICKS_UP_TO_DAYS = 180;

/** The x-axis label for one tick: "30 Oct" over a short range, "Oct 2027" over a long one. */
export function tickLabel(date: Date, start: Date, end: Date): string {
  const spanDays = (end.getTime() - start.getTime()) / DAY_MS;
  if (spanDays <= DAY_TICKS_UP_TO_DAYS) {
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }
  return date.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}
