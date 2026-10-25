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
//   - A Spec's phase at an instant is its last recorded spec_phase_changed row's `to`; before
//     its first row, that row's `from`; with no row, its current status (for a Spec since
//     hard-deleted, the status its spec_left row kept).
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
//   - Time (dec-3, dec-9): elapsed is Start → until; active is elapsed less the UNION of the
//     Done-to-reopen intervals and the paused intervals, so a day both Done and paused counts
//     once; whole days, floored, as computeMilestoneTime counts them.
//
// Bounded (std-39): the series is one point per elapsed day (a year is 366), and the work is
// O(days × Specs + rows) in memory.

import type { MilestoneOriginalPlan, MilestoneStage } from "../../db/schema.js";
import type { PhaseValue } from "./phase-history.js";
import { daysToTarget } from "./text.js";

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

export interface MilestoneBurnup {
  readonly handle: string;
  readonly stage: MilestoneStage;
  readonly startedAt: Date;
  readonly doneAt: Date | null;
  /** The instant the last point is read at: done_at for a Done milestone, else now. */
  readonly until: Date;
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
  readonly time: { readonly elapsedDays: number; readonly activeDays: number; readonly pausedDays: number };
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

/** Total length of the union of [from, to) intervals. */
function unionMs(intervals: ReadonlyArray<readonly [number, number]>): number {
  const sorted = intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of sorted) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

// ── per-Spec tracks ─────────────────────────────────────────────────────────

interface Track {
  readonly handle: string;
  readonly title: string | null;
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
  const memberAtStart = inPlan || (first ? first.kind === "spec_left" || first.kind === "spec_archived" : spec?.member === true);
  const hasPhases = phaseRows.length > 0;
  const phase = hasPhases ? phaseOf(phaseRows[0]!.fromValue) : (spec?.status ?? valueOf(left?.fromValue, "status"));
  // Left out of the original plan while a member at Start ⇒ Done before Start: out until it
  // moves. With no recorded move, the SQL predicate decides (as the progress meters do).
  const excluded = hasPhases ? memberAtStart && !inPlan : !inPlan && spec?.doneBeforeStart === true;
  const handle = spec?.handle ?? plan.find((s) => s.id === key)?.handle ?? own[0]?.specHandle ?? key;
  const title = spec?.title ?? valueOf(left?.fromValue, "title");
  return { handle, title, member: memberAtStart, phase, excluded, inScope: memberAtStart && !excluded, open: null, segments: [] };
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
    t.phase = phaseOf(row.toValue);
    t.excluded = false;
  } else {
    t.member = row.kind === "spec_joined" || row.kind === "spec_restored";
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

function pausesOf(rows: readonly BurnupEventRow[], startMs: number, untilMs: number): BurnupPause[] {
  const out: BurnupPause[] = [];
  let open: { fromMs: number; reason: string | null; byName: string | null } | null = null;
  const push = (toMs: number | null, closer: BurnupEventRow | null) => {
    if (!open) return;
    const from = Math.max(open.fromMs, startMs);
    const to = Math.min(toMs ?? untilMs, untilMs);
    if (to < from || (toMs !== null && to === from)) return;
    out.push({
      from: new Date(from),
      to: toMs === null ? null : new Date(to),
      fromDate: dayOf(from),
      toDate: dayOf(to),
      days: toDays(to - from),
      reason: open.reason,
      byName: open.byName,
      unpauseReason: closer?.reason ?? null,
      unpausedByName: closer?.actorName ?? null,
    });
  };
  for (const row of rows) {
    // A re-pause while paused keeps the pause that opened it (dec-3); history shows the rest.
    if (row.kind === "paused" && !open) open = { fromMs: row.createdAt.getTime(), reason: row.reason, byName: row.actorName };
    if (row.kind === "unpaused" && open) {
      push(row.createdAt.getTime(), row);
      open = null;
    }
  }
  push(null, null);
  return out;
}

function doneIntervals(rows: readonly BurnupEventRow[], untilMs: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let since: number | null = null;
  for (const row of rows) {
    const at = row.createdAt.getTime();
    if (valueOf(row.toValue, "stage") === "done") since = at;
    else if (valueOf(row.fromValue, "stage") === "done" && since !== null) {
      out.push([since, at]);
      since = null;
    }
  }
  if (since !== null) out.push([since, untilMs]);
  return out;
}

function timeOf(startMs: number, untilMs: number, stageRows: readonly BurnupEventRow[], pauses: readonly BurnupPause[]) {
  const paused = pauses.map((p) => [p.from.getTime(), p.to?.getTime() ?? untilMs] as [number, number]);
  const elapsedMs = Math.max(0, untilMs - startMs);
  const deadMs = unionMs([...doneIntervals(stageRows, untilMs), ...paused]);
  return {
    elapsedDays: Math.floor(elapsedMs / DAY_MS),
    activeDays: Math.floor(Math.max(0, elapsedMs - deadMs) / DAY_MS),
    pausedDays: Math.floor(unionMs(paused) / DAY_MS),
  };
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

/** The burn-up of a started milestone, from its rows (see the rules at the top). */
export function buildBurnup(input: BurnupInput): MilestoneBurnup {
  const m = input.milestone;
  const startMs = m.startedAt.getTime();
  const nowMs = input.now.getTime();
  const untilMs = Math.max(startMs, m.stage === "done" && m.doneAt ? m.doneAt.getTime() : nowMs);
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
    time: timeOf(startMs, untilMs, rows.filter((r) => inWindow(r) && r.kind === "stage_changed"), pauses),
  };
}
