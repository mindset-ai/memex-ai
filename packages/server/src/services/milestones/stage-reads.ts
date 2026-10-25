// spec-591 t-6 — the parts of a milestone read that sign-off and Done add (s-3 § Reads and
// cost), for reads.ts's getMilestone, which is their one caller. A file of its own only to
// keep reads.ts within its size; it holds no entry point of its own (std-51).
//
// WHAT IT READS, beside spec-590's six statements, all in the same transaction:
//   Sign off — the descoped Specs (done-record.ts's readDescoped: the SAME derivation the
//     Done record's won't do / moved / removed / archived-elsewhere buckets use, so the Out of scope
//     list and the record can never disagree), the issue_settled rows, and ONE query for
//     the issues on members in Build, Verify or Done (open ones, plus the ones this
//     milestone settled); and the stage moves, for its time.
//   Done — the stage moves (time, the reopen reasons), and ONE "Since Done" query over
//     member reopens and issues created strictly after done_at. The record itself is the
//     milestones row (one row, dec-10), read with the head.
// and, AFTER the transaction, the latest pause of each paused member (spec-589's
// latestPauseByDoc, one query, only when a member is paused; in every stage, for the
// Spec rows' Paused pill (t-22) and a Sign off leftover's pause line, dec-11). The ACs, their
// covering Specs and those Specs' AC state are ac-reads.ts's.
//
// Read-only, like reads.ts: nothing here writes (std-8).

import { sql } from "drizzle-orm";
import type { DoneRecord, SpecPhase } from "@memex/shared";
import { latestPauseByDoc, type PauseInfo } from "../spec-pause.js";
import {
  computeMilestoneTime,
  readDescoped,
  readIssuesOnSpecs,
  readSettledRows,
  readStageMovesAndPauses,
  stillSettled,
  type Descoped,
  type IssueOnSpec,
  type PauseInterval,
  type SettledIssue,
  type StageMove,
} from "./done-record.js";
import {
  ALL_SPECS_DONE_TEXT,
  DONE_WHAT_HAPPENS_NOW_TEXT,
  WAITING_ON_VERIFY_TEXT,
  doneHeadline,
  doneRecordRows,
  doneSubline,
  issueDetailText,
  issueStateText,
  markDoneBlockers,
  milestoneTimeText,
  outOfScopeText,
  pauseLine,
  signOffCallout,
  signOffDeliveredLine,
  sinceDoneText,
  type DoneRecordRows,
  type OutOfScopeKind,
  type SignOffIssueState,
} from "./text.js";
import type { Tx } from "./write-context.js";

/** The most "Since Done" changes a read names; the rest are counted (std-39 cl-4). */
const SINCE_DONE_NAMED_MAX = 20;

/**
 * Phases whose issues sign-off lists and settles (a Spec not started is moved or dropped).
 * Shared with Mark done's confirm read (stage.ts), so its warning matches the callout.
 */
export const ISSUE_PHASES: readonly string[] = ["build", "verify", "done"];

// ── result shapes ───────────────────────────────────────────────────────────

/**
 * dec-9: elapsed (Start → now, or the current Done), active (less time spent Done and,
 * spec-592 dec-3, time paused; an overlap once), the paused days and reopens.
 */
export interface MilestoneTimeView {
  elapsedDays: number;
  activeDays: number;
  reopenCount: number;
  /** spec-592 dec-3: whole days paused (also left out of active); absent when none. */
  pausedDays?: number;
  /** "14 days, 11 active · reopened once" ("· paused 3 days" before the reopens when paused). */
  text: string;
}

/** A member Spec not Done, as "Specs left" lists it, in board order. */
export interface MilestoneLeftoverSpec {
  id: string;
  handle: string;
  title: string;
  phase: SpecPhase;
  boardKey: string;
  /** dec-11: the Spec's latest pause while it is paused; null when it is not. */
  paused: { byName: string | null; at: Date; reason: string; text: string } | null;
  /** "Waiting on verify" for a Spec in Verify; null otherwise. */
  detail: string | null;
}

/**
 * A Spec under "Out of scope": won't do, archived elsewhere, moved to another milestone, or
 * removed from this one by a plain tag removal (dec-15).
 */
export interface MilestoneOutOfScopeSpec {
  id: string;
  handle: string;
  title: string;
  kind: OutOfScopeKind;
  reason: string | null;
  /** Who archived it (won't do, archived elsewhere) or removed it; null for a move. */
  by: string | null;
  /** The milestone a moved Spec went to (`ms-N`); null otherwise. */
  toMilestone: string | null;
  /** "Won't do: <reason>" / "Archived by <name>: <reason>" / "Moved to ms-N: <reason>" / "Removed: <reason>". */
  text: string;
}

/** An issue on a member Spec in Build, Verify or Done: open, or settled at this sign-off. */
export interface MilestoneSignOffIssue {
  /** The issue's id; null when its row is no longer on a member Spec (a settled one that moved on). */
  id: string | null;
  /** `issue-N`, numbered per Spec. */
  issue: string;
  title: string | null;
  type: string | null;
  onSpec: string;
  onSpecPhase: SpecPhase | null;
  state: SignOffIssueState;
  /** The won't-fix reason. */
  reason: string | null;
  /** The task it became (`t-N`). */
  task: string | null;
  /** The new Spec it became (`spec-N`), and the milestone that Spec was put in. */
  spec: string | null;
  toMilestone: string | null;
  /** "on spec-N · bug". */
  detail: string;
  /** "Open" / "Won't fix: <reason>" / "→ t-3 on spec-4" / "→ spec-9 in ms-2". */
  stateText: string;
}

/** The Sign off stage's view (s-2 "Sign off"). */
export interface MilestoneSignOffView {
  leftovers: MilestoneLeftoverSpec[];
  /** Won't do, then moved, then removed, then archived elsewhere (the Done record's order). */
  outOfScope: MilestoneOutOfScopeSpec[];
  /** Spec then issue order; only Specs in Build, Verify or Done (ac-1). */
  issues: MilestoneSignOffIssue[];
  /** "All Specs are Done." when nothing is left; null otherwise. */
  nothingLeftText: string | null;
  /** dec-6: the two blocking counts, the advisory issue count, one line per missing condition. */
  markDone: { ready: boolean; specsNotDone: number; acsNotAccepted: number; openIssues: number; blockers: string[] };
  /** "Delivered n · n won't do · n moved" (" · n removed", " · n archived elsewhere" when any). */
  deliveredText: string;
  /** The callout at the top: title (bold), body (the blocking counts), advisory (the issues, quieter). */
  callout: { title: string; body: string; advisory: string | null };
}

/** dec-9: what changed on a Done milestone's Specs since done_at. Never blocks anything. */
export interface MilestoneSinceDone {
  reopened: Array<{ spec: string; at: Date; reason: string | null; byName: string | null }>;
  raised: Array<{ issue: string; onSpec: string; title: string; at: Date }>;
  /** Every change since done_at; the newest SINCE_DONE_NAMED_MAX are listed above, oldest first. */
  total: number;
  /** "Since Done: spec-436 reopened · issue-9 raised on spec-430"; null when nothing changed. */
  text: string | null;
}

/** The Done stage's view: the frozen record (dec-10) and the record page's words. */
export interface MilestoneDoneView {
  doneAt: Date;
  record: DoneRecord;
  /** "<name> delivered <date>, N days before target". */
  headline: string;
  /** "Original plan n · added n · delivered n · n won't do · n moved" (" · n removed", " · n archived elsewhere" when any). */
  subline: string;
  rows: DoneRecordRows;
  whatHappensNow: string;
  sinceDone: MilestoneSinceDone;
}

// ── the reads, inside getMilestone's transaction ─────────────────────────────

/** A member Spec as getMilestone read it (live: not archived). */
export interface StageMember {
  id: string;
  handle: string;
  title: string;
  status: string;
  boardKey: string | null;
  pausedAt: Date | null;
}

interface SinceDoneRow {
  kind: "reopened" | "raised";
  spec: string;
  issue: string | null;
  title: string | null;
  reason: string | null;
  by_name: string | null;
  at: Date | string;
  total: number;
}

/** What the stage adds to the read, read in its transaction. Null parts belong to other stages. */
export interface StageParts {
  moves: StageMove[] | null;
  /** spec-592 dec-3: the milestone's pauses, for its time; read with the moves, in the same one query. */
  pauses: PauseInterval[] | null;
  signOff: { descoped: Descoped; settled: SettledIssue[]; issues: IssueOnSpec[] } | null;
  sinceDone: SinceDoneRow[] | null;
}

/** The Sign off and Done reads, by stage; nothing for Plan and In progress (spec-590's read stands). */
export async function readStageParts(
  tx: Tx,
  memexId: string,
  m: { id: string; tagId: string; stage: string },
  members: readonly StageMember[],
): Promise<StageParts> {
  if (m.stage !== "sign_off" && m.stage !== "done") return { moves: null, pauses: null, signOff: null, sinceDone: null };
  const { moves, pauses } = await readStageMovesAndPauses(tx, m.id);
  if (m.stage === "done") return { moves, pauses, signOff: null, sinceDone: await readSinceDone(tx, memexId, m) };
  const descoped = await readDescoped(tx, memexId, m);
  const settled = await readSettledRows(tx, m.id);
  const issueSpecs = members.filter((s) => ISSUE_PHASES.includes(s.status));
  const issues = await readIssuesOnSpecs(tx, memexId, issueSpecs, settled);
  return { moves, pauses, signOff: { descoped, settled, issues }, sinceDone: null };
}

// Member reopens and issues raised on member Specs, strictly after done_at (t-2 sets done_at
// to the done row's created_at, so `>` leaves out everything Mark done itself saw). done_at
// is compared in SQL, at full precision. Bounded (std-39 cl-4): the NEWEST
// SINCE_DONE_NAMED_MAX changes are read (what a person deciding whether to reopen needs),
// shown in the order they happened, and the window counts every one, so the flag can say
// "and n more".
async function readSinceDone(tx: Tx, memexId: string, m: { id: string; tagId: string }): Promise<SinceDoneRow[]> {
  const doneAt = sql`(SELECT ms.done_at FROM milestones ms WHERE ms.document_id = ${m.id}::uuid AND ms.memex_id = ${memexId}::uuid)`;
  const members = sql`(SELECT dt.document_id FROM document_tags dt WHERE dt.memex_id = ${memexId}::uuid AND dt.tag_id = ${m.tagId}::uuid)`;
  return (await tx.execute(sql`
    SELECT x.*, count(*) OVER ()::int AS total FROM (
      SELECT 'reopened' AS kind, d.handle AS spec, NULL::text AS issue, NULL::text AS title,
             e.reason, e.actor_name AS by_name, e.created_at AS at
        FROM spec_lifecycle_events e
        JOIN documents d ON d.id = e.brief_id AND d.memex_id = e.memex_id
       WHERE e.memex_id = ${memexId}::uuid AND e.kind = 'spec_reopened'
         AND e.created_at > ${doneAt} AND e.brief_id IN ${members}
      UNION ALL
      SELECT 'raised', d.handle, 'issue-' || i.seq, i.title, NULL, NULL, i.created_at
        FROM issues i
        JOIN documents d ON d.id = i.doc_id AND d.memex_id = i.memex_id
       WHERE i.memex_id = ${memexId}::uuid AND i.retired_at_version IS NULL
         AND i.created_at > ${doneAt} AND i.doc_id IN ${members}
    ) x
    ORDER BY x.at DESC, x.kind DESC, x.spec DESC
    LIMIT ${SINCE_DONE_NAMED_MAX}`)) as unknown as SinceDoneRow[];
}

// ── the reads after the transaction ──────────────────────────────────────────

/**
 * The latest pause of each paused member, in every stage: the Spec rows' Paused pill and its
 * tooltip (t-22, issue-4) and, at Sign off, a leftover's "paused by …" line (dec-11). One
 * batched query for any number of paused members; none when no member is paused (std-39).
 */
export async function readMemberPauses(
  memexId: string,
  members: readonly StageMember[],
): Promise<Map<string, PauseInfo>> {
  const paused = members.filter((s) => s.pausedAt !== null).map((s) => s.id);
  return paused.length > 0 ? latestPauseByDoc(memexId, paused) : new Map();
}

// ── the views ───────────────────────────────────────────────────────────────

/** dec-9's time, from the stage moves and (spec-592 dec-3) the pauses; null outside Sign off and Done. */
export function timeView(
  startedAt: Date | null,
  moves: StageMove[] | null,
  now: Date,
  pauses: readonly PauseInterval[] | null,
): MilestoneTimeView | null {
  if (!moves || !startedAt) return null;
  const t = computeMilestoneTime(startedAt, moves, now, pauses ?? []);
  return { ...t, text: milestoneTimeText(t) };
}

function leftoverView(s: StageMember, pause: PauseInfo | undefined, now: Date): MilestoneLeftoverSpec {
  return {
    id: s.id,
    handle: s.handle,
    title: s.title,
    phase: s.status as SpecPhase,
    // documents_spec_has_board_key makes every Spec's key non-null.
    boardKey: s.boardKey ?? "",
    paused: s.pausedAt && pause ? { ...pause, text: pauseLine(pause, now) } : null,
    detail: s.status === "verify" ? WAITING_ON_VERIFY_TEXT : null,
  };
}

function outOfScopeViews(d: Descoped): MilestoneOutOfScopeSpec[] {
  const view = (
    s: { id: string; handle: string; title: string },
    o: { kind: OutOfScopeKind; reason: string | null; by: string | null; toMilestone: string | null },
  ): MilestoneOutOfScopeSpec => ({ id: s.id, handle: s.handle, title: s.title, ...o, text: outOfScopeText(o) });
  return [
    ...d.wontDo.map((s) => view(s, { kind: "wont_do", reason: s.reason, by: s.by, toMilestone: null })),
    ...d.moved.map((s) => view(s, { kind: "moved", reason: s.reason, by: null, toMilestone: s.toMilestone })),
    ...d.removed.map((s) => view(s, { kind: "removed", reason: s.reason, by: s.by, toMilestone: null })),
    ...d.archivedElsewhere.map((s) => view(s, { kind: "archived", reason: s.reason, by: s.by, toMilestone: null })),
  ];
}

function issueViews(
  parts: NonNullable<StageParts["signOff"]>,
  members: readonly StageMember[],
): MilestoneSignOffIssue[] {
  const phaseOf = new Map(members.map((s) => [s.handle, s.status as SpecPhase]));
  const key = (i: { onSpec: string; issue: string }) => `${i.onSpec}/${i.issue}`;
  const rowOf = new Map(parts.issues.map((i) => [key(i), i]));
  const open = parts.issues.filter((i) => i.status === "open");
  const view = (i: { issue: string; onSpec: string }, s: Omit<Parameters<typeof issueStateText>[0], "onSpec">) => {
    const row = rowOf.get(key(i));
    return {
      id: row?.id ?? null,
      issue: i.issue,
      title: row?.title ?? null,
      type: row?.type ?? null,
      onSpec: i.onSpec,
      onSpecPhase: phaseOf.get(i.onSpec) ?? null,
      ...s,
      detail: issueDetailText(i.onSpec, row?.type ?? null),
      stateText: issueStateText({ ...s, onSpec: i.onSpec }),
    };
  };
  const none = { reason: null, task: null, spec: null, toMilestone: null };
  return [
    ...open.map((i) => view(i, { state: "open", ...none })),
    ...stillSettled(parts.settled, open).map((s) =>
      view(s, { state: s.action, reason: s.reason, task: s.task, spec: s.spec, toMilestone: s.milestone }),
    ),
  ].sort(
    (a, b) =>
      a.onSpec.localeCompare(b.onSpec, "en", { numeric: true }) || a.issue.localeCompare(b.issue, "en", { numeric: true }),
  );
}

/** The Sign off view: what is left, what left, the issues and what holds Mark done (s-2). */
export function signOffView(
  parts: StageParts,
  members: readonly StageMember[],
  acs: ReadonlyArray<{ acceptedAt: Date | null }>,
  pauses: ReadonlyMap<string, PauseInfo>,
  now: Date,
): MilestoneSignOffView | null {
  if (!parts.signOff) return null;
  const leftovers = members.filter((s) => s.status !== "done").map((s) => leftoverView(s, pauses.get(s.id), now));
  const issues = issueViews(parts.signOff, members);
  const d = parts.signOff.descoped;
  const counts = {
    specsNotDone: leftovers.length,
    acsNotAccepted: acs.filter((a) => a.acceptedAt === null).length,
    openIssues: issues.filter((i) => i.state === "open").length,
  };
  return {
    leftovers,
    outOfScope: outOfScopeViews(parts.signOff.descoped),
    issues,
    nothingLeftText: leftovers.length === 0 ? ALL_SPECS_DONE_TEXT : null,
    markDone: {
      ready: counts.specsNotDone === 0 && counts.acsNotAccepted === 0,
      ...counts,
      blockers: markDoneBlockers(counts.specsNotDone, counts.acsNotAccepted),
    },
    // Delivered counts as the Done record will: live members Done, a Spec Done before
    // Start never counted (spec-590 dec-2).
    deliveredText: signOffDeliveredLine({
      delivered: d.live.filter((s) => s.status === "done" && !s.doneBeforeStart).length,
      wontDo: d.wontDo.length,
      moved: d.moved.length,
      removed: d.removed.length,
      archivedElsewhere: d.archivedElsewhere.length,
    }),
    callout: signOffCallout(counts),
  };
}

function sinceDoneView(newestFirst: readonly SinceDoneRow[]): MilestoneSinceDone {
  const at = (v: Date | string) => new Date(v);
  const rows = [...newestFirst].reverse();
  const total = rows[0]?.total ?? 0;
  return {
    reopened: rows
      .filter((r) => r.kind === "reopened")
      .map((r) => ({ spec: r.spec, at: at(r.at), reason: r.reason, byName: r.by_name })),
    raised: rows
      .filter((r) => r.kind === "raised")
      .map((r) => ({ issue: r.issue as string, onSpec: r.spec, title: r.title ?? "", at: at(r.at) })),
    total,
    text: sinceDoneText(
      rows.map((r) => (r.kind === "reopened" ? { kind: "reopened", spec: r.spec } : { kind: "raised", spec: r.spec, issue: r.issue as string })),
      total,
    ),
  };
}

/** The Done view: the frozen record as read (one row), with the record page's words. */
export function doneView(
  head: { title: string; startedAt: Date | null; doneAt: Date | null; doneRecord: DoneRecord | null },
  parts: StageParts,
): MilestoneDoneView | null {
  if (!head.doneAt || !head.doneRecord || !parts.sinceDone) return null;
  const record = head.doneRecord;
  return {
    doneAt: head.doneAt,
    record,
    headline: doneHeadline(head.title, head.doneAt, record.targetDate),
    subline: doneSubline(record),
    rows: doneRecordRows(record, { startedAt: head.startedAt ?? head.doneAt, moves: parts.moves ?? [] }),
    whatHappensNow: DONE_WHAT_HAPPENS_NOW_TEXT,
    sinceDone: sinceDoneView(parts.sinceDone),
  };
}
