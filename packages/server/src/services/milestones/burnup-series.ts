// spec-592 t-6 (dec-1, dec-4; ac-6, ac-13) — the burn-up series, built from rows. PURE: no
// database, no clock of its own (the caller passes `now`), UTC only, so it is unit-tested
// without Postgres and the page and MCP read the same numbers. burnup.ts reads the rows;
// this file turns them into the series (std-51: the seam is "rows in, series out").
//
// THE RULES (dec-4 "The derivation"; dec-1):
//   - Scope at Start is the original plan's Specs; after Start, spec_joined / spec_restored
//     put a Spec in, spec_left / spec_archived take it out.
//   - A Spec Done before Start is left out, by the progress meters' rule
//     (done-before-start.ts), decided in SQL and passed in as `doneBeforeStart`. A member at
//     Start that is not in the original plan was left out of it for exactly that reason, so it
//     stays out until its first recorded phase change (a reopen), when the reads count it too.
//   - A Spec's phase at an instant is its last recorded spec_phase_changed row's `to`; from the
//     moment it is in the milestone (Start, and again on every join or restore) until its next
//     recorded row, that row's `from`; with no later row, its current status (for a Spec since
//     hard-deleted, the status its spec_left row kept). Moves made while out of the milestone
//     write no row here, so the phase is re-derived on each entry, never carried over.
//   - A Spec that joins after Start already Done, and is reopened later, counts from its join
//     (orchestrator's call, spec-592 t-6 review): when a joiner reached Done is not recorded, so
//     only a Spec that entered Done before Start (the SQL predicate) is left out.
//   - Reached Verify = in scope and Verify or Done; Done = in scope and Done (dec-1): the phase
//     ON that day, so a Spec moved back drops off the same day.
//   - One point per UTC calendar day (spec-590 dec-6) from Start to today, or to done_at for a
//     Done milestone; each point is the state at the end of its day (now, for today). The axis
//     runs to the later of today and the target (`range.end`): days after today carry no point,
//     because phase 1 shows facts, never a forecast — and a far target can't grow the series.
//   - Rows after `until` (done_at, or now) are ignored; scope and phase rows before Start are
//     ignored (the original plan already holds Start's scope). Pause rows before Start are
//     read, so a pause opened in Plan and still open at Start is marked from Start, with its
//     reason.
//   - Time (dec-3, dec-9) is computeMilestoneTime's, from this read's own stage and pause rows:
//     elapsed is Start → until; active is elapsed less the UNION of the Done-to-reopen intervals
//     and the paused intervals (pauseIntervalsOf's folding), so the header agrees with the Done
//     record and the page's time line.
//
// Bounded (std-39): the series is one point per elapsed day (a year is 366), and the work is
// O(days × Specs + rows) in memory.

import type { MilestoneOriginalPlan, MilestoneStage } from "../../db/schema.js";
import type { PhaseValue } from "./phase-history.js";
import { computeMilestoneTime, pauseIntervalsOf } from "./done-record.js";
import { archivedAgainstTargetText, daysToTarget } from "./text.js";

const DAY_MS = 86_400_000;

// ── input ───────────────────────────────────────────────────────────────────

export interface BurnupMilestoneRow {
  readonly handle: string;
  readonly stage: MilestoneStage;
  readonly startedAt: Date;
  readonly targetDate: string | null;
  readonly doneAt: Date | null;
  readonly originalPlan: MilestoneOriginalPlan;
}

/** A Spec the series may mention: in the original plan, named by a row, or a member now. */
export interface BurnupSpecRow {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly status: string;
  /** Carries the milestone's bound tag and is not archived. */
  readonly member: boolean;
  /** done-before-start.ts's predicate against this milestone's started_at, decided in SQL. */
  readonly doneBeforeStart: boolean;
}

export const BURNUP_EVENT_KINDS = [
  "spec_joined",
  "spec_left",
  "spec_archived",
  "spec_restored",
  "spec_phase_changed",
  "paused",
  "unpaused",
  "stage_changed",
  // spec-599 (ac-19): the milestone's own archive and restore, read whatever their date, so
  // the Archived line and tile are derived on read and a restore clears them.
  "archived",
  "restored",
] as const;
export type BurnupEventKind = (typeof BURNUP_EVENT_KINDS)[number];

export interface BurnupEventRow {
  readonly id: string;
  readonly kind: BurnupEventKind;
  readonly specId: string | null;
  readonly specHandle: string | null;
  readonly fromValue: unknown;
  readonly toValue: unknown;
  readonly reason: string | null;
  readonly actorName: string | null;
  readonly createdAt: Date;
}

export interface BurnupInput {
  readonly milestone: BurnupMilestoneRow;
  readonly specs: readonly BurnupSpecRow[];
  /** Oldest first is expected, but the function orders them itself (created_at, id). */
  readonly events: readonly BurnupEventRow[];
  readonly now: Date;
}

// ── output ──────────────────────────────────────────────────────────────────

export interface BurnupCounts {
  readonly inScope: number;
  readonly reachedVerify: number;
  readonly done: number;
}

/** One UTC day's state at its end (today: now). `date` is YYYY-MM-DD. */
export interface BurnupPoint extends BurnupCounts {
  readonly date: string;
}

export interface BurnupSpecRef {
  readonly handle: string;
  /** Null for a Spec since hard-deleted whose title no row kept. */
  readonly title: string | null;
}

export type BurnupChangeKind = "joined" | "left" | "archived" | "restored" | "phase";

/** Something that changed the scope, or the phase of a Spec in scope. */
export interface BurnupChange {
  readonly at: Date;
  readonly kind: BurnupChangeKind;
  readonly spec: BurnupSpecRef;
  /** phase: the phase before and after (raw documents.status values); null otherwise. */
  readonly fromPhase: string | null;
  readonly toPhase: string | null;
  readonly reason: string | null;
  readonly byName: string | null;
}

/** A day on which something in scope changed (or Start). `delta` is against the day before. */
export interface BurnupChangeDay extends BurnupPoint {
  readonly isStart: boolean;
  readonly delta: BurnupCounts;
  readonly changes: readonly BurnupChange[];
}

export interface BurnupDropSpec extends BurnupSpecRef {
  readonly kind: "left" | "archived";
  readonly at: Date;
  readonly reason: string | null;
  readonly byName: string | null;
}

/** A day Specs left scope: the chart's "−N" tick, its Specs and reasons in the tooltip. */
export interface BurnupDrop {
  readonly date: string;
  readonly count: number;
  readonly specs: readonly BurnupDropSpec[];
}

/** A paused interval, clipped to Start → until. `to` null: still paused. */
export interface BurnupPause {
  readonly from: Date;
  readonly to: Date | null;
  readonly fromDate: string;
  /** The day the pause ended; today (or the Done day) while still paused. */
  readonly toDate: string;
  /** Length to its end (or until), in days to one decimal. */
  readonly days: number;
  readonly reason: string | null;
  readonly byName: string | null;
  readonly unpauseReason: string | null;
  readonly unpausedByName: string | null;
}

export interface BurnupSegment {
  /** documents.status value; null when no row or document says. */
  readonly phase: string | null;
  readonly from: Date;
  /** Null while it continues (still in scope, in this phase). */
  readonly to: Date | null;
  readonly days: number;
}

export interface BurnupSpecTimeline extends BurnupSpecRef {
  readonly inScopeNow: boolean;
  /** The Spec's phases while in this milestone's scope, oldest first. */
  readonly segments: readonly BurnupSegment[];
  /** Days in each phase while in scope (one decimal), keyed by documents.status value. */
  readonly daysByPhase: Readonly<Record<string, number>>;
}

/**
 * spec-599 dec-4 (ac-19): the milestone is archived now. Its latest `archived` row with no
 * `restored` row after it; the series stops there (the "Archived" line).
 */
export interface BurnupArchived {
  readonly at: Date;
  /** The Archived line's day, YYYY-MM-DD (UTC). */
  readonly date: string;
  readonly byName: string | null;
  readonly reason: string | null;
  /** Whole UTC days from the archive day to the target: positive before, negative after; null with no target. */
  readonly daysBeforeTarget: number | null;
  /** The Target tile: "Archived 3 days before target" (archivedAgainstTargetText); null with no target. */
  readonly targetText: string | null;
}

export interface MilestoneBurnup {
  readonly handle: string;
  readonly stage: MilestoneStage;
  readonly startedAt: Date;
  readonly doneAt: Date | null;
  /** The instant the last point is read at: done_at for a Done milestone, else now; never after an archive. */
  readonly until: Date;
  /** spec-599: the archive the series stops at, while the milestone is archived; null otherwise. */
  readonly archived: BurnupArchived | null;
  /** The chart's x-axis: Start's day → the later of today and the target (Done: done_at's day). */
  readonly range: { readonly start: string; readonly end: string; readonly today: string };
  readonly originalPlan: { readonly date: string; readonly specCount: number; readonly targetDate: string };
  readonly target: { readonly date: string | null; readonly daysToTarget: number | null };
  readonly points: readonly BurnupPoint[];
  /** The last point's counts. */
  readonly current: BurnupCounts;
  /** True when no day had a Spec in scope (ac-30's empty state). */
  readonly empty: boolean;
  readonly changeDays: readonly BurnupChangeDay[];
  readonly drops: readonly BurnupDrop[];
  readonly pauses: readonly BurnupPause[];
  readonly specTimelines: readonly BurnupSpecTimeline[];
  /** dec-9 / dec-3, by computeMilestoneTime: whole days, paused and Done-before-reopen time dead. */
  readonly time: {
    readonly elapsedDays: number;
    readonly activeDays: number;
    readonly pausedDays: number;
    readonly reopenCount: number;
  };
}

// ── helpers ─────────────────────────────────────────────────────────────────

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
const calendarMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const toDays = (ms: number) => Math.round((ms / DAY_MS) * 10) / 10;

function valueOf(value: unknown, key: string): string | null {
  const v = (value as Record<string, unknown> | null)?.[key];
  return typeof v === "string" ? v : null;
}
/** A spec_phase_changed row's from_value / to_value, in phase-history.ts's PhaseValue shape. */
const phaseOf = (value: unknown) => valueOf(value as Partial<PhaseValue> | null, "phase");

function ordered(rows: readonly BurnupEventRow[]): BurnupEventRow[] {
  return [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ── per-Spec tracks ─────────────────────────────────────────────────────────

interface Track {
  readonly handle: string;
  readonly title: string | null;
  /** The Spec's in-window spec_phase_changed rows, oldest first, and how many are applied. */
  readonly phaseRows: readonly BurnupEventRow[];
  cursor: number;
  /** Its phase with no recorded change to say: current status, or its spec_left snapshot's. */
  readonly fallback: string | null;
  member: boolean;
  phase: string | null;
  excluded: boolean;
  inScope: boolean;
  open: { phase: string | null; fromMs: number } | null;
  readonly segments: BurnupSegment[];
}

interface Tracks {
  readonly byKey: Map<string, Track>;
  readonly keyOf: (row: BurnupEventRow) => string | null;
}

function buildTracks(input: BurnupInput, rows: readonly BurnupEventRow[]): Tracks {
  const plan = input.milestone.originalPlan.specs;
  const planIds = new Set(plan.map((s) => s.id));
  const specById = new Map(input.specs.map((s) => [s.id, s]));
  const idByHandle = new Map<string, string>([...plan.map((s) => [s.handle, s.id] as const), ...input.specs.map((s) => [s.handle, s.id] as const)]);
  const keyOf = (row: BurnupEventRow) => row.specId ?? (row.specHandle ? (idByHandle.get(row.specHandle) ?? `handle:${row.specHandle}`) : null);

  const rowsOf = new Map<string, BurnupEventRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key) rowsOf.set(key, [...(rowsOf.get(key) ?? []), row]);
  }
  const keys = new Set([...planIds, ...input.specs.map((s) => s.id), ...rowsOf.keys()]);
  const byKey = new Map<string, Track>();
  for (const key of keys) {
    const own = rowsOf.get(key) ?? [];
    const spec = specById.get(key) ?? null;
    // Nothing ties a Spec that is neither planned, a member nor named by a row to this milestone.
    if (!planIds.has(key) && own.length === 0 && !spec?.member) continue;
    byKey.set(key, startTrack(key, own, spec, plan, planIds.has(key)));
  }
  return { byKey, keyOf };
}

function startTrack(
  key: string,
  own: readonly BurnupEventRow[],
  spec: BurnupSpecRow | null,
  plan: MilestoneOriginalPlan["specs"],
  inPlan: boolean,
): Track {
  const scopeRows = own.filter((r) => r.kind !== "spec_phase_changed");
  const phaseRows = own.filter((r) => r.kind === "spec_phase_changed");
  const left = [...own].reverse().find((r) => r.kind === "spec_left");
  const first = scopeRows[0];
  // Its first scope row since Start takes it OUT, so it was in at Start.
  const leftFirst = first?.kind === "spec_left" || first?.kind === "spec_archived";
  const memberAtStart = inPlan || (first ? leftFirst : spec?.member === true);
  const hasPhases = phaseRows.length > 0;
  const fallback = spec?.status ?? valueOf(left?.fromValue, "status");
  // Left out of the original plan while a member at Start ⇒ Done before Start: out until it
  // moves. The plan holds every member counted at Start (lifecycle.ts, specCountedSql), so
  // whenever history says it was a member at Start — a phase row, or a first scope row that
  // takes it OUT (spec_left / spec_archived) — that invariant decides. Otherwise (no row
  // since Start, or it entered after Start by a join or a restore, when it was no member at
  // Start) the SQL predicate on its live row decides, as the progress meters do. spec-603
  // t-5 (spec-592 issue-2): once a member-at-Start has left, its live row may be gone (moved
  // to another Memex) or no longer Done (reopened), and the predicate would count it from
  // Start until it left.
  const excluded = hasPhases || leftFirst ? memberAtStart && !inPlan : !inPlan && spec?.doneBeforeStart === true;
  const handle = spec?.handle ?? plan.find((s) => s.id === key)?.handle ?? own[0]?.specHandle ?? key;
  const title = spec?.title ?? valueOf(left?.fromValue, "title");
  const track = { handle, title, phaseRows, cursor: 0, fallback, member: memberAtStart, excluded, open: null, segments: [] };
  const phase = phaseOnEntry(track);
  return { ...track, phase, inScope: memberAtStart && !excluded };
}

/**
 * dec-4: a Spec's phase from the moment it is in the milestone (Start, a join, a restore) until
 * its next recorded change is that change's `from`; with no later change, its current status
 * (for a Spec since hard-deleted, the status its spec_left row kept). Applied on EVERY entry,
 * not once at Start: a Spec's moves while out of the milestone write no row here, so the phase
 * it left with is stale by the time it rejoins.
 */
function phaseOnEntry(t: Pick<Track, "phaseRows" | "cursor" | "fallback">): string | null {
  const next = t.phaseRows[t.cursor];
  return next ? phaseOf(next.fromValue) : t.fallback;
}

function closeSegment(t: Track, atMs: number, untilMs: number, stillOpen: boolean): void {
  if (!t.open) return;
  t.segments.push({
    phase: t.open.phase,
    from: new Date(t.open.fromMs),
    to: stillOpen ? null : new Date(atMs),
    days: toDays(Math.min(atMs, untilMs) - t.open.fromMs),
  });
  t.open = null;
}

const SCOPE_KIND: Partial<Record<BurnupEventKind, BurnupChangeKind>> = {
  spec_joined: "joined",
  spec_left: "left",
  spec_archived: "archived",
  spec_restored: "restored",
};

/** Applies one scope or phase row to its Spec; returns what it changed in scope, if anything. */
function apply(t: Track, row: BurnupEventRow, untilMs: number): BurnupChange | null {
  const at = row.createdAt.getTime();
  const was = t.inScope;
  const fromPhase = t.phase;
  if (row.kind === "spec_phase_changed") {
    t.cursor += 1;
    t.phase = phaseOf(row.toValue);
    t.excluded = false;
  } else {
    const wasMember = t.member;
    t.member = row.kind === "spec_joined" || row.kind === "spec_restored";
    if (t.member && !wasMember) t.phase = phaseOnEntry(t);
  }
  t.inScope = t.member && !t.excluded;
  if (was && (!t.inScope || t.phase !== fromPhase)) closeSegment(t, at, untilMs, false);
  if (t.inScope && !t.open) t.open = { phase: t.phase, fromMs: at };

  const spec = { handle: t.handle, title: t.title };
  const base = { at: row.createdAt, spec, reason: row.reason, byName: row.actorName };
  if (row.kind === "spec_phase_changed") {
    return was || t.inScope ? { ...base, kind: "phase", fromPhase: phaseOf(row.fromValue) ?? fromPhase, toPhase: t.phase } : null;
  }
  return was !== t.inScope ? { ...base, kind: SCOPE_KIND[row.kind]!, fromPhase: null, toPhase: null } : null;
}

function countOf(tracks: Iterable<Track>): BurnupCounts {
  let inScope = 0;
  let reachedVerify = 0;
  let done = 0;
  for (const t of tracks) {
    if (!t.inScope) continue;
    inScope += 1;
    if (t.phase === "verify" || t.phase === "done") reachedVerify += 1;
    if (t.phase === "done") done += 1;
  }
  return { inScope, reachedVerify, done };
}

const deltaOf = (a: BurnupCounts, b: BurnupCounts): BurnupCounts => ({
  inScope: a.inScope - b.inScope,
  reachedVerify: a.reachedVerify - b.reachedVerify,
  done: a.done - b.done,
});

// ── pauses and time ─────────────────────────────────────────────────────────
//
// One folding rule and one time rule for the whole module: done-record.ts's pauseIntervalsOf
// (a pause opens at the first `paused` row, a re-pause opens nothing, the next `unpaused`
// ends it) and computeMilestoneTime (spec-592 t-4), fed the rows this read's one query
// returned, so the burn-up's active and paused days are the Done record's.

/** The paused intervals clipped to Start → until (as computeMilestoneTime clips them), with who and why. */
function pausesOf(rows: readonly BurnupEventRow[], startMs: number, untilMs: number): BurnupPause[] {
  const intervals = pauseIntervalsOf(rows.map((r) => ({ kind: r.kind, at: r.createdAt })));
  const rowAt = (kind: BurnupEventKind, at: Date | null) =>
    at ? rows.find((r) => r.kind === kind && r.createdAt.getTime() === at.getTime()) : undefined;
  return intervals.flatMap((p): BurnupPause[] => {
    const from = Math.max(p.start.getTime(), startMs);
    const to = Math.min(p.end?.getTime() ?? untilMs, untilMs);
    if (to <= from) return [];
    const opener = rowAt("paused", p.start);
    const closer = rowAt("unpaused", p.end);
    return [
      {
        from: new Date(from),
        to: p.end === null ? null : new Date(to),
        fromDate: dayOf(from),
        toDate: dayOf(to),
        days: toDays(to - from),
        reason: opener?.reason ?? null,
        byName: opener?.actorName ?? null,
        unpauseReason: closer?.reason ?? null,
        unpausedByName: closer?.actorName ?? null,
      },
    ];
  });
}

function timeOf(m: BurnupMilestoneRow, untilMs: number, rows: readonly BurnupEventRow[]): MilestoneBurnup["time"] {
  const moves = rows
    .filter((r) => r.kind === "stage_changed")
    .map((r) => ({ from: valueOf(r.fromValue, "stage") ?? "", to: valueOf(r.toValue, "stage") ?? "", at: r.createdAt }));
  const pauses = pauseIntervalsOf(rows.map((r) => ({ kind: r.kind, at: r.createdAt })));
  const t = computeMilestoneTime(m.startedAt, moves, new Date(untilMs), pauses);
  return { elapsedDays: t.elapsedDays, activeDays: t.activeDays, pausedDays: t.pausedDays ?? 0, reopenCount: t.reopenCount };
}

// ── the series ──────────────────────────────────────────────────────────────

function dropsOf(changes: readonly BurnupChange[]): BurnupDrop[] {
  const byDay = new Map<string, BurnupDropSpec[]>();
  for (const c of changes) {
    if (c.kind !== "left" && c.kind !== "archived") continue;
    const date = dayOf(c.at.getTime());
    const spec: BurnupDropSpec = { ...c.spec, kind: c.kind, at: c.at, reason: c.reason, byName: c.byName };
    byDay.set(date, [...(byDay.get(date) ?? []), spec]);
  }
  return [...byDay].map(([date, specs]) => ({ date, count: specs.length, specs }));
}

function timelinesOf(tracks: Iterable<Track>): BurnupSpecTimeline[] {
  return [...tracks]
    .filter((t) => t.segments.length > 0)
    .map((t) => {
      const daysByPhase: Record<string, number> = {};
      for (const s of t.segments) {
        const key = s.phase ?? "unknown";
        daysByPhase[key] = Math.round(((daysByPhase[key] ?? 0) + s.days) * 10) / 10;
      }
      return { handle: t.handle, title: t.title, inScopeNow: t.inScope, segments: t.segments, daysByPhase };
    })
    .sort((a, b) => a.handle.localeCompare(b.handle, "en", { numeric: true }));
}

/**
 * spec-599 (ac-19): the archive in force, from the rows alone (std-55 cl-6): the latest
 * `archived` row, unless a `restored` row follows it. Nothing about it is stored.
 */
function archivedOf(rows: readonly BurnupEventRow[], targetDate: string | null): BurnupArchived | null {
  const last = [...rows].reverse().find((r) => r.kind === "archived" || r.kind === "restored");
  if (!last || last.kind !== "archived") return null;
  return {
    at: last.createdAt,
    date: dayOf(last.createdAt.getTime()),
    byName: last.actorName,
    reason: last.reason,
    daysBeforeTarget: targetDate ? daysToTarget(targetDate, last.createdAt) : null,
    targetText: targetDate ? archivedAgainstTargetText(targetDate, last.createdAt) : null,
  };
}

/** The burn-up of a started milestone, from its rows (see the rules at the top). */
export function buildBurnup(input: BurnupInput): MilestoneBurnup {
  const m = input.milestone;
  const startMs = m.startedAt.getTime();
  const nowMs = input.now.getTime();
  const archived = archivedOf(ordered(input.events), m.targetDate);
  const endMs = m.stage === "done" && m.doneAt ? m.doneAt.getTime() : nowMs;
  // An archived milestone's series stops at its archive (dec-4's "Archived" line).
  const untilMs = Math.max(startMs, archived ? Math.min(endMs, archived.at.getTime()) : endMs);
  const rows = ordered(input.events).filter((r) => r.createdAt.getTime() <= untilMs);
  const inWindow = (r: BurnupEventRow) => r.createdAt.getTime() >= startMs;
  const scopeAndPhase = rows.filter((r) => inWindow(r) && (r.kind === "spec_phase_changed" || SCOPE_KIND[r.kind]));
  const tracks = buildTracks(input, scopeAndPhase);
  for (const t of tracks.byKey.values()) if (t.inScope) t.open = { phase: t.phase, fromMs: startMs };

  const points: BurnupPoint[] = [];
  const changeDays: BurnupChangeDay[] = [];
  const allChanges: BurnupChange[] = [];
  let previous = countOf(tracks.byKey.values());
  let next = 0;
  const lastDay = dayStart(untilMs);
  for (let day = dayStart(startMs); day <= lastDay; day += DAY_MS) {
    const dayEnd = Math.min(day + DAY_MS - 1, untilMs);
    const changes: BurnupChange[] = [];
    for (; next < scopeAndPhase.length && scopeAndPhase[next]!.createdAt.getTime() <= dayEnd; next += 1) {
      const row = scopeAndPhase[next]!;
      const track = tracks.byKey.get(tracks.keyOf(row) ?? "");
      const change = track ? apply(track, row, untilMs) : null;
      if (change) changes.push(change);
    }
    const counts = countOf(tracks.byKey.values());
    const point = { date: dayOf(day), ...counts };
    points.push(point);
    const isStart = points.length === 1;
    if (isStart || changes.length > 0) changeDays.push({ ...point, isStart, delta: deltaOf(counts, previous), changes });
    allChanges.push(...changes);
    previous = counts;
  }
  for (const t of tracks.byKey.values()) closeSegment(t, untilMs, untilMs, true);

  const pauses = pausesOf(rows.filter((r) => r.kind === "paused" || r.kind === "unpaused"), startMs, untilMs);
  const today = dayOf(nowMs);
  const target = m.targetDate;
  const axisEnd = m.stage === "done" ? dayOf(lastDay) : target && calendarMs(target) > dayStart(nowMs) ? target : today;
  return {
    handle: m.handle,
    stage: m.stage,
    startedAt: m.startedAt,
    doneAt: m.doneAt,
    until: new Date(untilMs),
    archived,
    range: { start: dayOf(startMs), end: axisEnd, today },
    originalPlan: { date: dayOf(startMs), specCount: m.originalPlan.specs.length, targetDate: m.originalPlan.targetDate },
    target: { date: target, daysToTarget: target ? daysToTarget(target, input.now) : null },
    points,
    current: previous,
    empty: points.every((p) => p.inScope === 0),
    changeDays,
    drops: dropsOf(allChanges),
    pauses,
    specTimelines: timelinesOf(tracks.byKey.values()),
    time: timeOf(m, untilMs, rows),
  };
}
