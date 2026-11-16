// spec-592 t-7 — the burn-up's shape as `GET /milestones/:handle/burnup` returns it
// (services/milestones/burnup-series.ts MilestoneBurnup, spec-592 t-6; dec-1, dec-4).
// Types only; instants arrive as ISO strings, days as YYYY-MM-DD (GMT, as the target
// date, spec-590 dec-6). Pages import them from ./milestones, which re-exports them beside
// fetchMilestoneBurnup; they live here so that client stays one readable file.
//
// Only the fields the page's chart reads are mirrored. The route also sends `changeDays`
// and `specTimelines` (MCP's view 'burnup' renders them); the chart has no use for them,
// so they are left untyped rather than copied in full.

import type { MilestoneStage } from '@memex/shared';

/** Specs in scope, in Verify or Done, and Done, on one day (dec-1). */
export interface MilestoneBurnupCounts {
  inScope: number;
  reachedVerify: number;
  done: number;
}

/** One UTC day's state at its end (today: now). */
export interface MilestoneBurnupPoint extends MilestoneBurnupCounts {
  date: string;
}

/** A Spec that left scope on a drop's day, with why (spec-593's reason, when given). */
export interface MilestoneBurnupDropSpec {
  handle: string;
  /** Null for a Spec since hard-deleted whose title no row kept. */
  title: string | null;
  kind: 'left' | 'archived';
  at: string;
  reason: string | null;
  byName: string | null;
}

/** A day Specs left scope: the chart's "−N" tick. */
export interface MilestoneBurnupDrop {
  date: string;
  count: number;
  specs: MilestoneBurnupDropSpec[];
}

/** A paused interval, clipped to Start → until (dec-3). `to` null: still paused. */
export interface MilestoneBurnupPause {
  from: string;
  to: string | null;
  fromDate: string;
  /** The day the pause ended; today (or the Done day) while still paused. */
  toDate: string;
  days: number;
  reason: string | null;
  byName: string | null;
  unpauseReason: string | null;
  unpausedByName: string | null;
}

/**
 * spec-599 dec-4 (ac-19): the archive the series stops at, while the milestone is archived
 * (services/milestones/burnup-series.ts BurnupArchived), derived on read.
 */
export interface MilestoneBurnupArchived {
  at: string;
  /** The Archived line's day, YYYY-MM-DD (UTC). */
  date: string;
  byName: string | null;
  reason: string | null;
  /** Whole UTC days from the archive day to the target: positive before, negative after; null with no target. */
  daysBeforeTarget: number | null;
  /** The Target tile's words: "Archived 3 days before target"; null with no target. */
  targetText: string | null;
}

export interface MilestoneBurnup {
  handle: string;
  stage: MilestoneStage;
  startedAt: string;
  doneAt: string | null;
  until: string;
  /** spec-599: the archive the series stops at, while the milestone is archived; null otherwise. */
  archived: MilestoneBurnupArchived | null;
  /** The x-axis: Start's day → the later of today and the target. */
  range: { start: string; end: string; today: string };
  originalPlan: { date: string; specCount: number; targetDate: string };
  target: { date: string | null; daysToTarget: number | null };
  /** One per day, Start → today (or the Done day); never a point after today. */
  points: MilestoneBurnupPoint[];
  current: MilestoneBurnupCounts;
  /** No day had a Spec in scope (ac-30's empty state). */
  empty: boolean;
  drops: MilestoneBurnupDrop[];
  pauses: MilestoneBurnupPause[];
}
