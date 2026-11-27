// spec-255 (Pulse enhancement) — pure derivations for the new Pulse graphics.
//
// These take the SAME rows the page already loads (presence rows from the
// presence plane, activity rows from activity_log) and shape them for the
// Vitals strip and the Hot Specs band. Kept pure + framework-free so they're
// unit-testable in isolation; the components just render their output.

import type { ActivityChannel, ActorKind, ActivityRow, PresentRow } from './types';
import { isNonTimelineEntity } from '@memex/shared';
import { isStateChanging } from './types';

// Activity entities that are PLUMBING, not work — role grants (doc_member),
// agent chatter (conversation_message), raw tool/query telemetry, account/token
// churn. They must never count as "what's happening on a spec" (spec-255):
// unfiltered, they drowned the real signal ("promoted wic to editor" on every
// turn). The card narrative, tempo, and heat all key off real work only.
const PLUMBING_ENTITIES: ReadonlySet<string> = new Set([
  'doc_member',
  'doc_assignee',
  'conversation_message',
  'query',
  'tool_call',
  'org',
  'org_membership',
  'org_consent',
  'user_namespace',
  'memex',
  'share_token',
  'mcp_token',
  'user_slack_token',
  'waitlist_entry',
]);

/** A real WORK event on a spec: a state-changing mutation that is neither a
 *  non-timeline entity (test telemetry, board placements) nor plumbing. The
 *  signal Pulse should surface everywhere. */
export function isMeaningfulWork(row: Pick<ActivityRow, 'action' | 'entity'>): boolean {
  if (!isStateChanging(row)) return false; // excludes read actions
  // Live-only entities (@memex/shared): test_event goes to the signal monitor and a
  // board placement is never a line. Historical test_event rows persisted before
  // the sink stopped writing them are caught here too.
  if (isNonTimelineEntity(row.entity)) return false;
  return !PLUMBING_ENTITIES.has(row.entity);
}

// ── Hot Specs: heat ranking + state (spec-255 dec-7 / dec-2) ─────────────────

/** A spec's live state on the Hot Specs band. Deliberately NO "waiting" state —
 *  the code has no signal that distinguishes a waiting agent from a departed one
 *  (dec-2 → honest floor), so we never claim it. */
export type HotState = 'hot' | 'cooling';

export interface HotSpec {
  docId: string;
  /** Time-decayed meaningful-event tempo (higher = busier lately). */
  score: number;
  /** Someone is present on this spec right now (presence plane). */
  hasPresence: boolean;
  /** Epoch ms of the most recent meaningful event, or null if none in window. */
  lastActivityMs: number | null;
  /** now - lastActivityMs, or null. */
  ageMs: number | null;
  state: HotState;
}

// spec-255 int feedback: a spec reads as ACTIVE for the first 5min of quiet,
// then COOLING from 5→10min, then drops off the band at 10min.
const HOT_MS = 5 * 60_000; // active while the last meaningful event landed < 5min ago
const BAND_MS = 10 * 60_000; // falls off the band ~10min after the last event
const TAU_MS = 10 * 60_000; // decay constant for the tempo score
const TOP_N = 5;

/** A meaningful (state-changing, non-test) activity row for `docId`. */
function isMeaningfulFor(row: ActivityRow, docId: string): boolean {
  return row.briefId === docId && isMeaningfulWork(row);
}

/** Epoch ms of the most recent meaningful event on a spec, or null. */
function lastMeaningfulMs(rows: readonly ActivityRow[], docId: string): number | null {
  let last: number | null = null;
  for (const r of rows) {
    if (!isMeaningfulFor(r, docId)) continue;
    const t = new Date(r.createdAt).getTime();
    if (last === null || t > last) last = t;
  }
  return last;
}

/**
 * Time-decayed meaningful-event tempo for a spec: sum of exp(-age/tau) over its
 * recent meaningful events. Reads the activity rows it is GIVEN (the caller
 * passes persisted activity_log rows, not the live buffer — dec-7 / spec-156).
 */
export function decayedTempo(
  rows: readonly ActivityRow[],
  docId: string,
  now: number,
  tauMs: number = TAU_MS,
): number {
  let score = 0;
  for (const r of rows) {
    if (!isMeaningfulFor(r, docId)) continue;
    const age = now - new Date(r.createdAt).getTime();
    if (age < 0) continue;
    score += Math.exp(-age / tauMs);
  }
  return score;
}

/** Classify a spec into exactly one live state. Presence keeps it hot. */
export function specState(hasPresence: boolean, ageMs: number | null): HotState {
  if (hasPresence) return 'hot';
  if (ageMs === null) return 'cooling';
  if (ageMs <= HOT_MS) return 'hot'; // active for the first 5min of quiet
  return 'cooling'; // 5→10min; the band (BAND_MS) drops it at 10min
}

/** The honest-floor cooling label: "cooling Nm". Never "waiting"/"awaiting go". */
export function coolingLabel(ageMs: number): string {
  const mins = Math.max(1, Math.floor(ageMs / 60_000));
  return `cooling ${mins}m`;
}

export interface RankHotOpts {
  now: number;
  topN?: number;
}

/**
 * Rank the specs being worked on right now (spec-255 dec-7): presence-first,
 * then by time-decayed meaningful-event tempo, capped at the top N (default 5).
 * A spec is in the band if someone is present OR it had a meaningful event in
 * the last ~10min; it falls off ~10min after its last event.
 */
export function rankHotSpecs(
  present: readonly PresentRow[],
  activity: readonly ActivityRow[],
  opts: RankHotOpts,
): HotSpec[] {
  const { now } = opts;
  const topN = opts.topN ?? TOP_N;

  const presentDocs = new Set(present.map((p) => p.docId));
  const docIds = new Set<string>(presentDocs);
  for (const r of activity) {
    if (r.briefId && isMeaningfulFor(r, r.briefId)) docIds.add(r.briefId);
  }

  const specs: HotSpec[] = [];
  for (const docId of docIds) {
    const hasPresence = presentDocs.has(docId);
    const lastActivityMs = lastMeaningfulMs(activity, docId);
    const ageMs = lastActivityMs === null ? null : now - lastActivityMs;
    const inBand = hasPresence || (ageMs !== null && ageMs <= BAND_MS);
    if (!inBand) continue;
    specs.push({
      docId,
      score: decayedTempo(activity, docId, now),
      hasPresence,
      lastActivityMs,
      ageMs,
      state: specState(hasPresence, ageMs),
    });
  }

  specs.sort((a, b) => {
    if (a.hasPresence !== b.hasPresence) return a.hasPresence ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return (b.lastActivityMs ?? 0) - (a.lastActivityMs ?? 0);
  });
  return specs.slice(0, topN);
}

// ── Vitals tempo (spec-255 dec-5 / ac-11) ────────────────────────────────────

/**
 * Per-minute counts of meaningful events over the last `windowMin` minutes,
 * AGGREGATED across every spec into ONE series (dec-5: a single line, not one
 * series per spec). Index 0 = oldest minute, last index = the current minute.
 * Reads the activity rows it is given (persisted history, not the live buffer).
 */
export function tempoSeries(
  rows: readonly ActivityRow[],
  now: number,
  windowMin = 30,
  docId?: string,
): number[] {
  const buckets = new Array<number>(windowMin).fill(0);
  const start = now - windowMin * 60_000;
  for (const r of rows) {
    if (docId !== undefined && r.briefId !== docId) continue;
    if (!isMeaningfulWork(r)) continue;
    const t = new Date(r.createdAt).getTime();
    if (t < start || t > now) continue;
    const idx = Math.min(windowMin - 1, Math.floor((t - start) / 60_000));
    buckets[idx] += 1;
  }
  return buckets;
}

// ── Working Now / involved actors (spec-255 int feedback) ────────────────────
//
// Presence is a 30s "is a heartbeat firing right now" signal. Working Now and
// the card avatars should instead reflect who has been INVOLVED over the window
// a spec stays hot — driven by recent ACTIVITY too — so reading a long spec (or
// a cooling spec) still shows who was on it. We union presence with recent
// meaningful activity, retain for 5min, and grade freshness (live vs idle).

export type WorkerFreshness = 'live' | 'idle';

export interface Worker {
  /** Identity key: actorUserId + actorKind (a human and their agent are distinct lines). */
  key: string;
  actorUserId: string;
  actorName: string | null;
  actorKind: ActorKind;
  channel: ActivityChannel;
  clientId: string | null;
  /** The spec doc id they were most recently on, or null. */
  docId: string | null;
  /** Epoch ms of their most recent signal (presence beat or meaningful activity). */
  lastSeenMs: number;
  /** 'live' = pulsing (a live heartbeat or active within ~2min); 'idle' = static dot. */
  freshness: WorkerFreshness;
}

const WORKING_RETAIN_MS = 5 * 60_000; // stay listed for 5min after last involvement
const WORKING_LIVE_MS = 2 * 60_000; // pulsing while active within 2min, else idle

interface WorkerSignal {
  actorUserId: string;
  actorName: string | null;
  actorKind: ActorKind;
  channel: ActivityChannel;
  clientId: string | null;
  docId: string | null;
  ms: number;
  present: boolean; // from a live presence heartbeat (vs derived from activity)
}

function workerKey(actorUserId: string, actorKind: ActorKind): string {
  return `${actorUserId}\u0000${actorKind}`;
}

function collectSignals(
  present: readonly PresentRow[],
  activity: readonly ActivityRow[],
  now: number,
): WorkerSignal[] {
  const sigs: WorkerSignal[] = [];
  for (const p of present) {
    if (p.actorKind === 'system') continue;
    sigs.push({
      actorUserId: p.actorUserId,
      actorName: p.actorName,
      actorKind: p.actorKind,
      channel: p.channel,
      clientId: p.clientId,
      docId: p.docId,
      ms: new Date(p.lastSeenAt).getTime(),
      present: true,
    });
  }
  for (const r of activity) {
    if (!r.actorUserId || r.actorKind === 'system') continue;
    if (!isMeaningfulWork(r)) continue;
    const ms = new Date(r.createdAt).getTime();
    if (now - ms > WORKING_RETAIN_MS) continue;
    sigs.push({
      actorUserId: r.actorUserId,
      actorName: r.actorName,
      actorKind: r.actorKind,
      channel: r.channel,
      clientId: r.clientId,
      docId: r.briefId,
      ms,
      present: false,
    });
  }
  return sigs;
}

function buildWorkers(sigs: readonly WorkerSignal[], now: number): Worker[] {
  const byKey = new Map<
    string,
    { best: WorkerSignal; present: boolean; name: string | null; nameMs: number }
  >();
  for (const s of sigs) {
    const key = workerKey(s.actorUserId, s.actorKind);
    const cur = byKey.get(key);
    if (!cur) {
      byKey.set(key, { best: s, present: s.present, name: s.actorName, nameMs: s.actorName ? s.ms : -Infinity });
      continue;
    }
    if (s.ms > cur.best.ms) cur.best = s;
    if (s.present) cur.present = true;
    // Prefer the most-recent RESOLVED name across ALL of this worker's signals.
    // The presence floor resolves "<user>'s Claude Code", but some MCP activity
    // rows land with a null actor_name — taking the latest signal blindly would
    // regress an agent to the bare "MCP · <id>" fallback. (spec-255 int feedback)
    if (s.actorName && s.ms > cur.nameMs) {
      cur.name = s.actorName;
      cur.nameMs = s.ms;
    }
  }
  const workers: Worker[] = [];
  for (const [key, { best, present, name }] of byKey) {
    if (!present && now - best.ms > WORKING_RETAIN_MS) continue;
    const live = present || now - best.ms <= WORKING_LIVE_MS;
    workers.push({
      key,
      actorUserId: best.actorUserId,
      actorName: name ?? best.actorName,
      actorKind: best.actorKind,
      channel: best.channel,
      clientId: best.clientId,
      docId: best.docId,
      lastSeenMs: best.ms,
      freshness: live ? 'live' : 'idle',
    });
  }
  workers.sort((a, b) => b.lastSeenMs - a.lastSeenMs);
  return workers;
}

/** Everyone involved with ONE spec in the last ~5min — for the card avatars, so
 *  even a cooling spec (no live presence) still shows who was on it. */
export function involvedOnSpec(
  present: readonly PresentRow[],
  activity: readonly ActivityRow[],
  docId: string,
  now: number,
): Worker[] {
  const sigs = collectSignals(present, activity, now).filter((s) => s.docId === docId);
  return buildWorkers(sigs, now);
}
