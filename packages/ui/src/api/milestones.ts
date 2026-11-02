// spec-590 t-13 — the typed client for the milestone REST routes
// (packages/server/src/routes/milestones.ts, mounted at /api/<ns>/<mx>/milestones), plus
// the Memex-settings calls for the Milestones switch and tag group (t-10).
//
// Lives in api/, never under hooks/: the spec-582 vocabulary guard bans the bare word
// "milestone" there (it means the onboarding journey's milestones in that directory).
//
// ERRORS. Every call throws the api/ error classes. A 404 whose code is
// `milestones_disabled` becomes a MilestonesDisabledError, so a page can show the
// switched-off message (std-34) rather than a bare not-found; any other 404 is a
// NotFoundError (absent, archived for a write, another Memex's, or unreadable — std-7
// makes them one answer); 400s are ApiErrors carrying the server's actionable message
// and, where it sends one, its code (e.g. `move_needs_reason`).
//
// SIGN-OFF AND DONE (spec-591 t-8). One function per sign-off route, beside spec-590's.
// Their refusals arrive as ApiErrors carrying the shared code (MILESTONE_DONE_CODE,
// REOPEN_NEEDS_REASON_CODE, …), so a dialog maps them by code and shows the server's
// words through messageOf. A reply's `warnings` (std-53: the act stands, a later step did
// not) and `notes` are server words, shown as sent.
//
// REFERENCES come back as plain fields. Render label and note as text and the url as an
// <a href> opened in a new tab with rel="noopener noreferrer" — never as markdown (c-30).

import {
  AC_ALREADY_ACCEPTED_CODE,
  AC_ALREADY_REMOVED_CODE,
  AC_NOT_ACCEPTED_CODE,
  AC_REMOVAL_NEEDS_REASON_CODE,
  ARCHIVE_REASON_MAX_LENGTH,
  COVERS_NOT_MEMBER_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  ISSUE_RESOLUTION_REASON_MAX,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  MILESTONE_DONE_CODE,
  MILESTONE_NOT_READY_CODE,
  REOPEN_NEEDS_REASON_CODE,
  SPEC_REOPEN_NEEDS_REASON_CODE,
  MILESTONE_AC_STATEMENT_MAX,
  MILESTONE_MOVE_REASON_MAX,
  MILESTONE_OWN_SECTION_TYPE,
  MILESTONE_SUGGESTED_SECTIONS,
  MILESTONE_ORDER_MAX,
  MILESTONE_REFERENCE_KINDS,
  MILESTONE_REFERENCE_LIMITS,
  MILESTONE_SETTINGS_CLASH_CODE,
  MILESTONE_STAGES,
  MILESTONES_DISABLED_CODE,
  MILESTONE_STALE_REVISION_CODE,
  MOVE_NEEDS_REASON_CODE,
  SCOPE_REASON_EXISTS_CODE,
  type DoneRecord,
  type MilestoneReferenceKind,
  type MilestoneStage,
  type SpecPhase,
} from '@memex/shared';
import { ApiError, NotFoundError } from './errors';
import { fetchJson } from './fetchJson';
import { fetchOnce, fetchWithRetry } from './http';
import { tBase } from './internal';
import type { MemexVisibilityDto } from './memex';
import type { MilestoneBurnup } from './milestoneBurnup';
import type {
  LeftoverSpecAct,
  LeftoverSpecSettled,
  MarkDoneCheck,
  MilestoneAcAcceptance,
  MilestoneAcAcceptInput,
  MilestoneAcAcceptanceKind,
  MilestoneAcCoveringSpec,
  MilestoneAcEvidenceEdited,
  MilestoneAcEvidenceNote,
  MilestoneDoneSummary,
  MilestoneDoneView,
  MilestoneIssueAct,
  MilestoneIssueRef,
  MilestoneIssueSettled,
  MilestoneSignOffView,
  MilestoneStageChanged,
  MilestoneTimeView,
} from './milestoneSignOff';

// spec-591: the sign-off and Done shapes, one import with the calls below.
export type * from './milestoneSignOff';
// spec-592 t-7: the burn-up's shape, beside fetchMilestoneBurnup.
export type * from './milestoneBurnup';

// The caps the server enforces and the codes it refuses with come from @memex/shared,
// the same values the server checks (std-50); re-exported so a page imports one client.
export {
  // spec-591: the sign-off caps and the codes its refusals carry.
  AC_ALREADY_ACCEPTED_CODE,
  AC_NOT_ACCEPTED_CODE,
  ARCHIVE_REASON_MAX_LENGTH,
  COVERS_NOT_MEMBER_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  ISSUE_RESOLUTION_REASON_MAX,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_DONE_CODE,
  MILESTONE_NOT_READY_CODE,
  REOPEN_NEEDS_REASON_CODE,
  SPEC_REOPEN_NEEDS_REASON_CODE,
  // spec-608 t-5: removing a milestone AC, its reason cap and its refusals' codes.
  AC_ALREADY_REMOVED_CODE,
  AC_REMOVAL_NEEDS_REASON_CODE,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  type DoneRecord,
  MILESTONE_AC_STATEMENT_MAX,
  MILESTONE_MOVE_REASON_MAX,
  MILESTONE_OWN_SECTION_TYPE,
  MILESTONE_SUGGESTED_SECTIONS,
  MILESTONE_ORDER_MAX,
  MILESTONE_REFERENCE_KINDS,
  MILESTONE_REFERENCE_LIMITS,
  MILESTONE_SETTINGS_CLASH_CODE,
  MILESTONES_DISABLED_CODE,
  MOVE_NEEDS_REASON_CODE,
  SCOPE_REASON_EXISTS_CODE,
  type MilestoneReferenceKind,
};

// ── shapes (mirroring services/milestones/reads.ts; dates arrive as ISO strings) ──

/**
 * The stages in order, with their display labels — Plan, In progress, Sign off, Done: the
 * ONE list (spec-591 moved it to @memex/shared, std-50) that the milestone page's stage
 * bar, the Milestones list's stage pips, the history words and the server's reads and
 * schema CHECK all read. Re-exported, never copied.
 */
export { MILESTONE_STAGES, type MilestoneStage };

export interface MilestoneReference {
  kind: MilestoneReferenceKind;
  label: string;
  url: string;
  note?: string;
}

export interface MilestonePerson {
  userId: string;
  name: string | null;
  avatarLabel: string | null;
  avatarColor: string | null;
}

export interface MilestoneTagRef {
  id: string;
  scope: string | null;
  value: string;
}

export interface MilestonePhaseCounts {
  draft: number;
  specify: number;
  build: number;
  verify: number;
  done: number;
  total: number;
}

export interface MilestoneSpecsDone {
  done: number;
  total: number;
  doneEarlier: number;
}

/**
 * spec-592 dec-3: a paused milestone's pause (services/milestones/list-reads.ts
 * MilestonePause). `at` is when it began; byName and reason are its latest `paused` event's.
 */
export interface MilestonePause {
  at: string;
  byName: string | null;
  reason: string | null;
  /** "Paused 14 Oct by <name>: <reason>", server-written; always starts "Paused ". */
  text: string;
  /** Specs paused with it that are still paused: the unpause dialog's offer. */
  specs: string[];
}

export interface MilestoneListItem {
  id: string;
  handle: string;
  title: string;
  /** 1-based priority position in the ranked list. */
  position: number;
  rankKey: string;
  stage: MilestoneStage;
  /** `YYYY-MM-DD`, a calendar date in GMT (dec-6). */
  targetDate: string | null;
  /** "Due 30 Oct" / "No date". */
  targetLabel: string;
  startedAt: string | null;
  owner: MilestonePerson | null;
  assignees: MilestonePerson[];
  tag: MilestoneTagRef;
  specCounts: MilestonePhaseCounts;
  specsDone: MilestoneSpecsDone;
  /** Done: "Done 24 Oct 2026". */
  statusText: string;
  /** spec-591: the current completion while Done; null otherwise. */
  doneAt: string | null;
  /** spec-591: the Done tab row's counts and words while Done; null otherwise. */
  done: MilestoneDoneSummary | null;
  /** spec-592 dec-3: the pause while paused; null otherwise. */
  paused: MilestonePause | null;
  /** spec-592 dec-6: while paused, member Specs not Done and not paused, in board order; [] otherwise. */
  unpausedSpecs: string[];
  /** spec-593 dec-4: scope changes still needing a reason (0 until spec-593 t-1 fills it). */
  pendingReasonCount: number;
}

/** A listing by stage (dec-10), with the count of Done milestones whatever the listing. */
export interface MilestoneList {
  /** The stage asked for; null for Priorities (every milestone not Done, ranked). */
  stage: MilestoneStage | null;
  /** Priority order; for `done`, newest first. */
  items: MilestoneListItem[];
  doneCount: number;
  /** spec-599 t-4: archived milestones in the Memex, whatever the listing (the Archived tab's n). */
  archivedCount: number;
}

export interface MilestoneSection {
  id: string;
  seq: number;
  position: number;
  sectionType: string;
  title: string | null;
  description: string | null;
  content: string;
}

export interface MilestoneAcView {
  id: string;
  seq: number;
  /** `ac-N`, per milestone. */
  handle: string;
  statement: string;
  status: string;
  acceptedBy: string | null;
  acceptedAt: string | null;
  /** The accepter's optional note. */
  note: string | null;
  /** spec-591 dec-7: set only on an AC accepted with an exception. */
  exception: string | null;
  acceptance: MilestoneAcAcceptanceKind;
  /** The status pill: "Open" / "Accepted" / "Accepted with exception". */
  acceptanceLabel: string;
  /** Covering Specs, by handle. Never decides the acceptance (dec-2). */
  coveringSpecs: MilestoneAcCoveringSpec[];
  /** The newest MILESTONE_AC_EVIDENCE_SHOWN_MAX live evidence notes, oldest first. */
  evidence: MilestoneAcEvidenceNote[];
  /** Live notes not in `evidence` (the older ones past the cap). */
  evidenceHidden: number;
  /** The evidence lines as shown, server-written: covering Specs, "n earlier notes not shown", then the notes. */
  evidenceLines: string[];
  /** "Exception: <text>", or null. */
  exceptionText: string | null;
}

/**
 * spec-608 dec-2: a removed milestone AC, for the page's "Removed (n)" group (no pill, not
 * counted anywhere). Its words as they stood, and who removed it, when and why.
 */
export interface MilestoneRemovedAcView {
  id: string;
  seq: number;
  /** `ac-N`, never reused. */
  handle: string;
  statement: string;
  removedAt: string;
  removedByName: string | null;
  /** Plain text; null for a removal in Plan without one. */
  removalReason: string | null;
  /** The server's sub-line, "ac-N · Removed 2 Nov 2026 by <name>: <reason>". */
  text: string;
}

export interface MilestoneSpecView {
  id: string;
  handle: string;
  title: string;
  phase: SpecPhase;
  boardKey: string;
  doneBeforeStart: boolean;
  /** "Done before this milestone started, not counted", or null. */
  note: string | null;
  /** spec-589: when the Spec's own pause began; null when not paused. */
  pausedAt: string | null;
  /**
   * spec-591 t-22: the Spec's own latest pause (who, when, why) while it is paused, for the
   * row's Paused pill and its tooltip; null when not paused. Not the milestone's own pause.
   */
  pause: MilestoneSpecPause | null;
}

/** A member Spec's latest pause, as the read sends it (spec-589's latestPauseByDoc). */
export interface MilestoneSpecPause {
  byName: string | null;
  /** When the latest `paused` row was written (ISO-8601). */
  at: string;
  reason: string;
}

export interface MilestoneOriginalPlan {
  targetDate: string;
  specs: Array<{ id: string; handle: string }>;
  acs: Array<{ id: string; statement: string }>;
  recordedAt: string;
  specCount: number;
  acCount: number;
  /** "Original plan · recorded <date>, when the milestone started · N Specs · N ACs · target <date>". */
  text: string;
}

export interface MilestoneProgressFacts {
  specsDone: MilestoneSpecsDone & {
    inVerify: number;
    inBuild: number;
    notStarted: number;
    text: string;
    breakdown: string;
  };
  acsAccepted: { accepted: number; total: number; text: string };
  /** Null until Start. */
  scope: { specCount: number; joined: number; left: number; text: string } | null;
  target: { targetDate: string | null; daysToTarget: number | null; daysText: string | null; label: string };
}

/**
 * Whether the target has passed, by the server's own day count (ac-19): never a date sum
 * in the client. The one rule the header's status pill and the Target fact tile share.
 */
export function isTargetOverdue(target: Pick<MilestoneProgressFacts['target'], 'daysToTarget'>): boolean {
  return target.daysToTarget !== null && target.daysToTarget < 0;
}

export type MilestoneEventKind =
  | 'created'
  | 'started'
  | 'stage_changed'
  | 'spec_joined'
  | 'spec_left'
  | 'rank_changed'
  | 'target_changed'
  | 'owner_changed'
  | 'assignees_changed'
  | 'archived'
  // spec-591 dec-8: acceptance, its withdrawal, a member Spec's archive / restore, and an
  // issue settled at sign-off.
  | 'ac_accepted'
  | 'ac_acceptance_withdrawn'
  | 'spec_archived'
  | 'spec_restored'
  | 'issue_settled'
  // spec-592 dec-3, dec-4: a milestone paused / unpaused (always with a reason), and a member
  // Spec's phase change (read by the burn-up only; the history reads leave it out, spec-592 t-6).
  | 'paused'
  | 'unpaused'
  | 'spec_phase_changed'
  // spec-608 dec-2 / dec-4 and spec-599 (migration 0178): a milestone AC removed, a need section
  // edited after Start, and an archived milestone restored.
  | 'ac_removed'
  | 'need_edited'
  | 'restored';

export interface MilestoneHistoryEvent {
  id: string;
  kind: MilestoneEventKind;
  milestoneHandle: string;
  specId: string | null;
  specHandle: string | null;
  fromValue: unknown;
  toValue: unknown;
  reason: string | null;
  actorUserId: string | null;
  actorName: string | null;
  channel: string;
  createdAt: string;
  /**
   * t-25 (dec-16): who gave a reason-less scope change its reason later, and when. Null
   * when the reason came with the change, or there is none. The actor fields above stay
   * the scope change's own.
   */
  reasonAddedByName: string | null;
  reasonAddedAt: string | null;
  /** spec-593 dec-5: how that reason was added ('rest_ui' page, 'mcp' coding agent); null before 0176 or none. */
  reasonAddedChannel: string | null;
  /** spec-593 dec-4: this change still needs a reason (false until spec-593 t-3). */
  pending: boolean;
  /** spec-593: the Spec is still in this Memex, so the entry may link to it (false until spec-593 t-3). */
  specLinkable: boolean;
}

export interface MilestoneDetail extends Omit<MilestoneListItem, 'position' | 'specCounts' | 'specsDone' | 'done'> {
  archivedAt: string | null;
  /**
   * spec-599 dec-4: while archived, who archived it, when and why, and the banner's line
   * (services/milestones/reads.ts); null while live. The rest of the read is the page at the
   * stage it was archived in, which the page shows read-only.
   */
  archived: MilestoneArchive | null;
  sections: MilestoneSection[];
  references: MilestoneReference[];
  /** spec-603 dec-1: what an update built on this read sends as expectedRevision. */
  revision: number;
  /** The active ACs: every count (ACs accepted, Mark done) reads these. */
  acs: MilestoneAcView[];
  /** spec-608 dec-2: the removed ACs, apart, in seq order. */
  removedAcs: MilestoneRemovedAcView[];
  /** Board order. */
  specs: MilestoneSpecView[];
  originalPlan: MilestoneOriginalPlan | null;
  facts: MilestoneProgressFacts;
  /** dec-2: Specs already in Build or Verify while in Plan. */
  planWarning: { count: number; text: string } | null;
  /** What Start still needs, one line each, Spec first. */
  startBlockers: string[];
  /** The latest 10 events, with the count of the rest. */
  history: { events: MilestoneHistoryEvent[]; total: number; remaining: number };
  /** spec-591 dec-9: elapsed and active time and reopens, in Sign off and Done; null before. */
  time: MilestoneTimeView | null;
  /** spec-591: the Sign off view, in Sign off only. */
  signOff: MilestoneSignOffView | null;
  /** spec-591 dec-10: the frozen record and its words, in Done only. */
  done: MilestoneDoneView | null;
}

export interface MilestoneHistoryPage {
  events: MilestoneHistoryEvent[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  hasMore: boolean;
}

/** The tag a new milestone binds: a new value in the group, or an existing tag in it. */
export type MilestoneTagChoice = { kind: 'new'; value: string } | { kind: 'existing'; tagId: string };

export interface CreateMilestoneInput {
  title: string;
  ownerUserId: string;
  assigneeUserIds?: string[];
  /** `YYYY-MM-DD`; optional until Start. */
  targetDate?: string | null;
  tag: MilestoneTagChoice;
}

export interface CreatedMilestone {
  id: string;
  memexId: string;
  handle: string;
  title: string;
  tag: { id: string; scope: string; value: string };
  rankKey: string;
  joinedSpecHandles: string[];
}

/** Any of these; assignees and references replace the whole list. A null target clears it (refused once started). */
export interface MilestoneUpdate {
  title?: string;
  ownerUserId?: string;
  assigneeUserIds?: string[];
  targetDate?: string | null;
  references?: MilestoneReference[];
  /** spec-603 dec-1: the revision this update was built on; a stale one is a 409. */
  expectedRevision?: number;
}

export interface MilestoneUpdated {
  id: string;
  handle: string;
  title: string;
  changed: Array<'title' | 'owner' | 'assignees' | 'target' | 'references'>;
  /** The milestone's revision after the update. */
  revision: number;
}

export interface MilestoneAcWritten {
  id: string;
  milestoneId: string;
  seq: number;
  handle: string;
  statement: string;
}

export interface MilestoneStarted {
  id: string;
  handle: string;
  startedAt: string;
  originalPlan: { targetDate: string; specs: Array<{ id: string; handle: string }>; acs: Array<{ id: string; statement: string }> };
}

export interface MilestoneOrdered {
  id: string;
  handle: string;
  order: string[];
  moved: string[];
}

/** Where a milestone goes: the top, or directly before / after another (by handle). */
export type MilestoneRankTarget = { top: true } | { before: string } | { after: string };

export interface MilestoneRanked {
  id: string;
  handle: string;
  rankKey: string;
  from: number;
  to: number;
}

export interface MilestoneArchived {
  id: string;
  handle: string;
  archivedAt: string;
}

/** spec-599 dec-4: who archived a milestone, when and why; `text` is the row's / banner's line. */
export interface MilestoneArchive {
  at: string;
  byName: string | null;
  reason: string | null;
  /** "Archived 14 Oct by <name>: <reason>". */
  text: string;
}

/** spec-599 dec-4: a row of the Archived tab (services/milestones/list-reads.ts ArchivedMilestoneItem). */
export interface ArchivedMilestoneItem {
  id: string;
  handle: string;
  title: string;
  /** The stage it was archived in, drawn with the Priorities list's stage pips. */
  stage: MilestoneStage;
  owner: MilestonePerson | null;
  tag: MilestoneTagRef;
  /** Live Specs carrying its tag. */
  specCount: number;
  archive: MilestoneArchive;
}

/** spec-599 dec-5: what a restore answers: its stage, and its place at the bottom of the ranking. */
export interface MilestoneRestored {
  id: string;
  handle: string;
  stage: MilestoneStage;
  rankKey: string;
  /** 1-based place in Priorities (the bottom); null for a Done milestone. */
  position: number | null;
  tagId: string;
}

export interface MilestoneSpecJoined {
  spec: { handle: string; title: string };
  milestone: string;
  /** False when the Spec was already in this milestone. */
  joined: boolean;
  /** The milestone it moved from, for a "Move here". */
  movedFrom: string | null;
  /** Non-blocking: the join stands, but placing it after the milestone's last Spec failed. */
  warnings?: string[];
}

export interface MilestoneSpecSearchResult {
  handle: string;
  title: string;
  phase: SpecPhase;
  /**
   * The milestone the Spec is in now ("in <milestone>"), or null. An archived milestone
   * still holds its Specs (dec-12), so a move from it still needs a reason; `archived`
   * lets the page say so.
   */
  milestone: { handle: string; title: string; archived: boolean } | null;
  /** add · move ("Move here", needs a reason) · none (already in this milestone). */
  action: 'add' | 'move' | 'none';
}

// ── errors ──────────────────────────────────────────────────────────────────

/** Milestones is switched off for this Memex; `message` is the sentence to show. */
export class MilestonesDisabledError extends NotFoundError {
  readonly code = MILESTONES_DISABLED_CODE;
}

export function isMilestonesDisabled(err: unknown): err is MilestonesDisabledError {
  return err instanceof MilestonesDisabledError;
}

function milestoneError(status: number, body: unknown): Error {
  const b = (body ?? {}) as { error?: string; message?: string; code?: string };
  const message = b.error ?? b.message ?? `Request failed: ${status}`;
  if (status === 404) {
    return b.code === MILESTONES_DISABLED_CODE ? new MilestonesDisabledError(message) : new NotFoundError(message);
  }
  return new ApiError(status, message, b.code);
}

// ── transport ───────────────────────────────────────────────────────────────

const base = () => `${tBase()}/milestones`;
const one = (handle: string) => `${base()}/${encodeURIComponent(handle)}`;

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

function requestInit(method: Method, body?: unknown): RequestInit {
  return body === undefined
    ? { method }
    : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function send<T>(url: string, method: Method, body?: unknown): Promise<T> {
  return fetchJson<T>(fetchWithRetry, url, requestInit(method, body), { errorFactory: milestoneError });
}

/**
 * spec-591: single-shot (fetchOnce), deliberately NOT fetchWithRetry, for the sign-off
 * writes. A retry after a 502/503 the server had in fact committed would add a second
 * evidence note, or turn a committed move into a confusing 409. A failure surfaces in the
 * dialog instead, and the person decides to try again (as docs.ts's pause acts do).
 */
function sendOnce<T>(url: string, method: Exclude<Method, 'GET'>, body?: unknown): Promise<T> {
  return fetchJson<T>(fetchOnce, url, requestInit(method, body), { errorFactory: milestoneError });
}

// ── reads ───────────────────────────────────────────────────────────────────

/**
 * spec-591 (dec-10): one stage of the Memex's live milestones, with the Done count —
 * `done` for the Done tab (newest first), none for Priorities (every milestone not Done).
 */
export async function fetchMilestoneList(stage?: MilestoneStage): Promise<MilestoneList> {
  const url = stage ? `${base()}?${new URLSearchParams({ stage })}` : base();
  const out = await send<{
    milestones: MilestoneListItem[];
    stage: MilestoneStage | null;
    doneCount: number;
    archivedCount: number;
  }>(url, 'GET');
  return { stage: out.stage, items: out.milestones, doneCount: out.doneCount, archivedCount: out.archivedCount };
}

/** spec-599 dec-4: the Archived tab: the Memex's archived milestones, newest first. */
export async function fetchArchivedMilestones(): Promise<ArchivedMilestoneItem[]> {
  const out = await send<{ milestones: ArchivedMilestoneItem[] }>(`${base()}/archived`, 'GET');
  return out.milestones;
}

/**
 * One milestone by handle (`ms-N`). spec-599 t-3: an archived one reads too, with its
 * `archived` block, so its read-only page opens; another Memex's is a 404 (std-7).
 */
export function fetchMilestone(handle: string): Promise<MilestoneDetail> {
  return send<MilestoneDetail>(one(handle), 'GET');
}

/**
 * A page of a milestone's history, newest first. pageSize is capped at 50 by the server.
 * spec-593: `needsReason` reads only the changes still needing a reason, paged the same way.
 */
export function fetchMilestoneHistory(
  handle: string,
  paging: { page?: number; pageSize?: number; needsReason?: boolean } = {},
): Promise<MilestoneHistoryPage> {
  const params = new URLSearchParams();
  if (paging.page !== undefined) params.set('page', String(paging.page));
  if (paging.pageSize !== undefined) params.set('pageSize', String(paging.pageSize));
  if (paging.needsReason) params.set('needsReason', 'true');
  const qs = params.toString();
  return send<MilestoneHistoryPage>(`${one(handle)}/history${qs ? `?${qs}` : ''}`, 'GET');
}

/** The milestone page's Spec search: this Memex's live Specs, each with what can be done. */
export async function searchSpecsForMilestone(
  handle: string,
  query: string,
  limit?: number,
): Promise<MilestoneSpecSearchResult[]> {
  const params = new URLSearchParams({ q: query });
  if (limit !== undefined) params.set('limit', String(limit));
  const out = await send<{ results: MilestoneSpecSearchResult[] }>(`${one(handle)}/specs/search?${params}`, 'GET');
  return out.results;
}

/**
 * spec-592 t-7 (dec-4): a started milestone's burn-up, derived on read. Only the In
 * progress view asks for it (ac-15); a Plan milestone is the server's 400. Single-shot
 * (fetchOnce), deliberately NOT fetchWithRetry: the chart is supplementary to the page,
 * so a failure shows its own Try again and the next bus event reads it afresh, rather
 * than stalling on the retry backoff (http.ts's reasoning for fetchOnce).
 */
export function fetchMilestoneBurnup(handle: string): Promise<MilestoneBurnup> {
  return fetchJson<MilestoneBurnup>(fetchOnce, `${one(handle)}/burnup`, requestInit('GET'), {
    errorFactory: milestoneError,
  });
}

// ── writes ──────────────────────────────────────────────────────────────────

export function createMilestone(input: CreateMilestoneInput): Promise<CreatedMilestone> {
  return send<CreatedMilestone>(base(), 'POST', input);
}

export function updateMilestone(handle: string, patch: MilestoneUpdate): Promise<MilestoneUpdated> {
  return send<MilestoneUpdated>(one(handle), 'PATCH', patch);
}

/** spec-603 dec-1: the update was built on an older revision; nothing was written. */
export function isStaleRevision(err: unknown): boolean {
  return err instanceof ApiError && err.code === MILESTONE_STALE_REVISION_CODE;
}

export function addMilestoneAc(handle: string, statement: string): Promise<MilestoneAcWritten> {
  return send<MilestoneAcWritten>(`${one(handle)}/acs`, 'POST', { statement });
}

/** An edited milestone AC: true when new words withdrew its acceptance (spec-591 dec-14). */
export interface MilestoneAcEdited extends MilestoneAcWritten {
  acceptanceWithdrawn: boolean;
}

/** Edit milestone AC `acHandle` (`ac-N`) of milestone `handle`. */
export function editMilestoneAc(handle: string, acHandle: string, statement: string): Promise<MilestoneAcEdited> {
  return send<MilestoneAcEdited>(`${one(handle)}/acs/${encodeURIComponent(acHandle)}`, 'PATCH', { statement });
}

/** Start milestone (people only). Refused with each missing condition named. */
export function startMilestone(handle: string): Promise<MilestoneStarted> {
  return send<MilestoneStarted>(`${one(handle)}/start`, 'POST');
}

/** The milestone's not-Done Specs, by handle, in their new order — exactly that list. */
export function orderMilestoneSpecs(handle: string, specHandles: readonly string[]): Promise<MilestoneOrdered> {
  return send<MilestoneOrdered>(`${one(handle)}/order`, 'POST', { specs: specHandles });
}

export function rankMilestone(handle: string, target: MilestoneRankTarget): Promise<MilestoneRanked> {
  return send<MilestoneRanked>(`${one(handle)}/rank`, 'POST', target);
}

/** Archive milestone `handle` with its tag. spec-599 dec-4: the reason is required (a 400 without one). */
export function archiveMilestone(handle: string, reason: string): Promise<MilestoneArchived> {
  return sendOnce<MilestoneArchived>(`${one(handle)}/archive`, 'POST', { reason });
}

/**
 * spec-599 dec-5: restore archived milestone `handle`, with a reason (a 400 without one): it
 * comes back in its stage, at the bottom of the ranking, with its tag. A live, unknown or
 * other-Memex handle is a 404.
 */
export function restoreMilestone(handle: string, reason: string): Promise<MilestoneRestored> {
  return sendOnce<MilestoneRestored>(`${one(handle)}/restore`, 'POST', { reason });
}

/** Add a Spec not in any milestone. A Spec in another milestone needs moveSpecToMilestone. */
export function addSpecToMilestone(handle: string, specHandle: string): Promise<MilestoneSpecJoined> {
  return send<MilestoneSpecJoined>(`${one(handle)}/specs`, 'POST', { spec: specHandle });
}

/** "Move here": a Spec in another milestone joins this one, with the reason the server requires. */
export function moveSpecToMilestone(handle: string, specHandle: string, reason: string): Promise<MilestoneSpecJoined> {
  return send<MilestoneSpecJoined>(`${one(handle)}/specs`, 'POST', { spec: specHandle, reason });
}

/** A new need section: a suggested type key (or `custom`), its title and its content. */
export interface NewMilestoneSection {
  sectionType: string;
  title: string;
  content: string;
}

/**
 * t-16 (ac-15): add a section to the milestone's need — a chip's suggested section, or
 * "+ Your own section" (`custom`; the server numbers repeats). The server refuses a type
 * outside the suggested keys, a suggestion already in use, and empty content.
 */
export function addMilestoneSection(handle: string, section: NewMilestoneSection): Promise<MilestoneSection> {
  return send<MilestoneSection>(`${one(handle)}/sections`, 'POST', section);
}

/** What adding a reason later returns: the milestone and the event as the history reads it. */
export interface ScopeChangeReasonAdded {
  milestone: { id: string; handle: string };
  event: MilestoneHistoryEvent;
}

/**
 * t-25: give a spec_joined / spec_left that was recorded without a reason its reason,
 * from the Scope changes list. `eventId` is the history event's `id`. Refused with a 409
 * ApiError carrying SCOPE_REASON_EXISTS_CODE when it already has one, a 400 for another kind or a blank reason, and a plain
 * NotFoundError for an event that is not this milestone's.
 */
export function addScopeChangeReason(handle: string, eventId: string, reason: string): Promise<ScopeChangeReasonAdded> {
  return send<ScopeChangeReasonAdded>(`${one(handle)}/history/${encodeURIComponent(eventId)}/reason`, 'POST', { reason });
}

// ── pausing a milestone (spec-592 t-9; the routes are t-3's) ─────────────────
//
// POST /:handle/pause and /:handle/unpause, body `{ reason, specs? }`. Any member with
// write access (std-4). The reply mirrors services/milestones/pause.ts MilestonePauseAct.
// Refusals arrive as ApiErrors carrying the shared code (MILESTONE_PAUSE_REASON_CODE,
// MILESTONE_PAUSE_SPECS_CODE, MILESTONE_ARCHIVED_CODE, MILESTONE_DONE_CODE); a dialog shows
// the server's words (messageOf). Single-shot, as the sign-off writes: a retry after a 502
// the server had committed would write a second `paused` row.

/** What a pause or unpause takes: the reason (required, ≤ 280) and member Specs to act on with it. */
export interface MilestonePauseInput {
  reason: string;
  /** Member Specs (spec-N) to pause or unpause with the milestone; none when empty. */
  specs?: readonly string[];
}

/** The milestone_events row a pause or unpause wrote. */
export interface MilestonePauseEvent {
  id: string;
  kind: 'paused' | 'unpaused';
  at: string;
  reason: string;
  /** Its to_value.specs: the Specs paused (or unpaused) with it, in handle order. */
  specs: string[];
}

/** What a pause or unpause did (services/milestones/pause.ts MilestonePauseAct). */
export interface MilestonePauseAct {
  id: string;
  handle: string;
  /** The open pause's start after the act; null when not paused. */
  pausedAt: string | null;
  /** Null when the milestone itself did not change (an unpause of one not paused). */
  event: MilestonePauseEvent | null;
  /** The Specs this act paused (or unpaused), in handle order. */
  specs: string[];
  /** Named Specs left as they were: already paused (on pause) or not paused (on unpause). */
  skipped: string[];
  /** While still paused: member Specs not Done and not paused, in board order (dec-6). */
  unpausedSpecs: string[];
}

export type MilestonePauseMode = 'pause' | 'unpause';

/** Pause milestone `handle` with a reason, and the member Specs named (dec-5). */
export function pauseMilestone(handle: string, input: MilestonePauseInput): Promise<MilestonePauseAct> {
  return sendOnce<MilestonePauseAct>(`${one(handle)}/pause`, 'POST', input);
}

/** End milestone `handle`'s pause with a reason, and unpause the Specs named. Never refused for its state. */
export function unpauseMilestone(handle: string, input: MilestonePauseInput): Promise<MilestonePauseAct> {
  return sendOnce<MilestonePauseAct>(`${one(handle)}/unpause`, 'POST', input);
}

// ── sign-off and Done (spec-591 t-8) ───────────────────────────────────────
//
// People only: these routes are the acts' one path (no MCP verb). Any member with write
// access takes every one of them (dec-5). The reply shapes mirror the services'
// (services/milestones/stage.ts, acceptance.ts, evidence.ts, leftovers.ts,
// settle-issue.ts); dates arrive as ISO strings.

const acPath = (handle: string, acHandle: string) => `${one(handle)}/acs/${encodeURIComponent(acHandle)}`;

/**
 * Move milestone `handle` to `to`: Sign off (from In progress), Back to In progress and
 * Reopen (each refused without a reason, code REOPEN_NEEDS_REASON_CODE), or Mark done
 * (refused while held, MILESTONE_NOT_READY_CODE; already Done, MILESTONE_DONE_CODE).
 */
export function changeMilestoneStage(handle: string, to: MilestoneStage, reason?: string): Promise<MilestoneStageChanged> {
  return sendOnce<MilestoneStageChanged>(`${one(handle)}/stage`, 'POST', reason === undefined ? { to } : { to, reason });
}

/** Mark done's confirm step: what holds it, and the open-issue and no-AC warnings. */
export function fetchMarkDoneCheck(handle: string): Promise<MarkDoneCheck> {
  return send<MarkDoneCheck>(`${one(handle)}/mark-done-check`, 'GET');
}

/** Accept milestone AC `acHandle` (`ac-N`), with an optional exception and note. */
export function acceptMilestoneAc(
  handle: string,
  acHandle: string,
  input: MilestoneAcAcceptInput = {},
): Promise<MilestoneAcAcceptance> {
  const body = {
    ...(input.exception === undefined ? {} : { exception: input.exception }),
    ...(input.note === undefined ? {} : { note: input.note }),
  };
  return sendOnce<MilestoneAcAcceptance>(`${acPath(handle, acHandle)}/acceptance`, 'POST', body);
}

/** Withdraw milestone AC `acHandle`'s acceptance (refused while Done, or when not accepted). */
export function withdrawMilestoneAcAcceptance(handle: string, acHandle: string): Promise<MilestoneAcAcceptance> {
  return sendOnce<MilestoneAcAcceptance>(`${acPath(handle, acHandle)}/acceptance`, 'DELETE');
}

/** spec-608 dec-2: a removed milestone AC, as the removal wrote it (services/milestones/remove-ac.ts). */
export interface MilestoneAcRemoved {
  milestoneId: string;
  milestoneHandle: string;
  acId: string;
  seq: number;
  /** `ac-N`. */
  handle: string;
  statement: string;
  removedAt: string;
  removedByName: string | null;
  removalReason: string | null;
  /** True when the AC was accepted: its acceptance, note and exception went with it. */
  acceptanceCleared: boolean;
}

/**
 * spec-608 dec-1: remove milestone AC `acHandle` (`ac-N`). The reason is optional in Plan
 * and required after Start (400, AC_REMOVAL_NEEDS_REASON_CODE); a removed AC is 409
 * AC_ALREADY_REMOVED_CODE and a Done milestone 409 MILESTONE_DONE_CODE. A blank reason is
 * sent as none. The record keeps what the AC said; nothing is deleted.
 */
export function removeMilestoneAc(handle: string, acHandle: string, reason?: string): Promise<MilestoneAcRemoved> {
  const why = reason?.trim();
  return sendOnce<MilestoneAcRemoved>(`${acPath(handle, acHandle)}/removal`, 'POST', why ? { reason: why } : {});
}

/** Replace the AC's covering Specs (handles); each must carry the milestone's tag (COVERS_NOT_MEMBER_CODE). */
export function setMilestoneAcCovers(handle: string, acHandle: string, specHandles: readonly string[]): Promise<MilestoneAcEvidenceEdited> {
  return sendOnce<MilestoneAcEvidenceEdited>(`${acPath(handle, acHandle)}/covers`, 'PUT', { specs: specHandles });
}

/** Add one evidence note to the AC (plain text; links are linkified on the page). */
export function addMilestoneAcEvidence(handle: string, acHandle: string, body: string): Promise<MilestoneAcEvidenceEdited> {
  return sendOnce<MilestoneAcEvidenceEdited>(`${acPath(handle, acHandle)}/evidence`, 'POST', { body });
}

/** Remove an evidence note by its id: its author only (403, EVIDENCE_NOT_AUTHOR_CODE). */
export function removeMilestoneAcEvidence(handle: string, acHandle: string, noteId: string): Promise<MilestoneAcEvidenceEdited> {
  return sendOnce<MilestoneAcEvidenceEdited>(`${acPath(handle, acHandle)}/evidence/${encodeURIComponent(noteId)}`, 'DELETE');
}

/** Settle leftover Spec `specHandle` of milestone `handle`, in Sign off: won't do, or move. */
export function settleLeftoverSpec(handle: string, specHandle: string, act: LeftoverSpecAct): Promise<LeftoverSpecSettled> {
  return sendOnce<LeftoverSpecSettled>(`${one(handle)}/leftovers/${encodeURIComponent(specHandle)}`, 'POST', act);
}

/** Settle an open issue on a member Spec of milestone `handle`, in Sign off. */
export function settleMilestoneIssue(
  handle: string,
  ref: MilestoneIssueRef,
  act: MilestoneIssueAct,
): Promise<MilestoneIssueSettled> {
  const path = `${one(handle)}/issues/${encodeURIComponent(ref.spec)}/${encodeURIComponent(ref.issue)}`;
  return sendOnce<MilestoneIssueSettled>(path, 'POST', act);
}

// ── Memex settings: the Milestones switch and tag group (t-10) ──────────────
//
// t-10's routes (server routes/memexes.ts, org admins only): PATCH /memexes/:id takes
// exactly one field per request, snake_case on the wire, and answers { memex, check };
// POST /memexes/:id/milestone-settings/check is the dry run and always answers 200
// { check } (check.ok says whether the change would go through). The check mirrors the
// service's MilestoneSettingsCheck (services/memexes.ts) verbatim.
//
// A refused apply is a 409 with code `milestone_settings_clash` and the check that
// refused it; it surfaces as MilestoneSettingsClashError carrying that check, so the
// dialog lists "Update these first" from the same answer, without a second round trip.
// A 409 `conflict` (a tag changed mid-apply: "Try again") stays a plain ApiError.

export const MILESTONE_SETTINGS_CHECK_PATH = 'milestone-settings/check';

/** One settings change: switch Milestones on or off, or move the tag group. */
export type MilestoneSettingsChange = { milestonesEnabled: boolean } | { milestoneTagGroup: string };

export interface MilestoneSettingTag {
  id: string;
  /** The tag as written, `group::value`. */
  label: string;
  /** The handle of the milestone the tag is bound to, or null. */
  milestone: string | null;
}

/** A document a clash names: usually a live Spec, but two_tags also lists archived and non-Spec ones (after the live Specs). */
export interface MilestoneSettingSpec {
  id: string;
  handle: string;
  title: string;
  /** The document's type ('spec', 'document', …). */
  docType: string;
  archived: boolean;
}

export interface MilestoneSettingClash {
  /** name_taken: a bound tag's new name already exists. two_tags: a document would carry two tags from the group. */
  kind: 'name_taken' | 'two_tags';
  message: string;
  /** name_taken: [the bound tag, the existing tag]. two_tags: the group's tags on that document. */
  tags: MilestoneSettingTag[];
  /** name_taken: documents carrying the existing tag (capped at 20). two_tags: [the document]. */
  specs: MilestoneSettingSpec[];
  specCount: number;
}

export interface MilestoneSettingsCheck {
  kind: 'group_change' | 'switch_on' | 'switch_off';
  ok: boolean;
  /** "Renames N tags (used on M Specs)" · "Ready" · "Update these first". */
  summary: string;
  /** The new group, or the current group when switching. */
  group: string;
  /** 0/0 unless a group change. */
  renames: { tags: number; specs: number };
  /** Capped at 50; clashCount is the full count. */
  clashes: MilestoneSettingClash[];
  clashCount: number;
}

/** The Memex as routes/memexes.ts returns it, Milestones settings included. */
export interface MemexWithMilestoneSettings extends MemexVisibilityDto {
  milestonesEnabled: boolean;
  milestoneTagGroup: string;
}

export interface MilestoneSettingsApplied {
  memex: MemexWithMilestoneSettings;
  check: MilestoneSettingsCheck;
}

/** The change was refused while a clash remains; `check` lists what to update first. */
export class MilestoneSettingsClashError extends ApiError {
  constructor(
    message: string,
    readonly check: MilestoneSettingsCheck,
  ) {
    super(409, message, MILESTONE_SETTINGS_CLASH_CODE);
  }
}

export function isMilestoneSettingsClash(err: unknown): err is MilestoneSettingsClashError {
  return err instanceof MilestoneSettingsClashError;
}

function settingsError(status: number, body: unknown): Error {
  const b = (body ?? {}) as { error?: string; message?: string; code?: string; check?: MilestoneSettingsCheck };
  const message = b.error ?? b.message ?? `Request failed: ${status}`;
  if (status === 409 && b.code === MILESTONE_SETTINGS_CLASH_CODE && b.check) {
    return new MilestoneSettingsClashError(message, b.check);
  }
  if (status === 404) return new NotFoundError(message);
  return new ApiError(status, message, b.code);
}

/** The wire body: the one snake_case field the route takes. */
function settingsBody(change: MilestoneSettingsChange): Record<string, boolean | string> {
  return 'milestonesEnabled' in change
    ? { milestones_enabled: change.milestonesEnabled }
    : { milestone_tag_group: change.milestoneTagGroup };
}

const memexBase = (memexId: string) => `${tBase()}/memexes/${encodeURIComponent(memexId)}`;

function sendSettings<T>(url: string, method: 'POST' | 'PATCH', change: MilestoneSettingsChange): Promise<T> {
  return fetchJson<T>(
    fetchWithRetry,
    url,
    { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settingsBody(change)) },
    { errorFactory: settingsError },
  );
}

/** Dry run: what the change would do, or what must be fixed first (check.ok). Writes nothing. */
export async function checkMilestoneSettings(
  memexId: string,
  change: MilestoneSettingsChange,
): Promise<MilestoneSettingsCheck> {
  const out = await sendSettings<{ check: MilestoneSettingsCheck }>(
    `${memexBase(memexId)}/${MILESTONE_SETTINGS_CHECK_PATH}`,
    'POST',
    change,
  );
  return out.check;
}

/**
 * Apply: all or nothing. Throws MilestoneSettingsClashError (with the check) while a
 * clash remains, and a plain 409 ApiError (code `conflict`) if a tag changed mid-apply.
 */
export function applyMilestoneSettings(
  memexId: string,
  change: MilestoneSettingsChange,
): Promise<MilestoneSettingsApplied> {
  return sendSettings<MilestoneSettingsApplied>(memexBase(memexId), 'PATCH', change);
}
