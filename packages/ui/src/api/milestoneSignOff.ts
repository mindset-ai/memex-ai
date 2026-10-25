// spec-591 t-8 — the sign-off and Done shapes of the milestone REST client: the read
// views the milestone page shows in Sign off and Done (mirroring
// services/milestones/list-reads.ts, ac-reads.ts and stage-reads.ts), and what each
// sign-off act answers (stage.ts, acceptance.ts, evidence.ts, leftovers.ts,
// settle-issue.ts). Types only; dates arrive as ISO strings. Pages import them from
// ./milestones, which re-exports every one beside the calls that return them; they live
// here so that client stays one readable file.

import type { DoneRecord, MilestoneStage, SpecPhase } from '@memex/shared';

// ── read views ──────────────────────────────────────────────────────────────

/** spec-591 (dec-10): a Done milestone's row on the Done tab, read from its done_record. */
export interface MilestoneDoneSummary {
  /** "24 Oct 2026". */
  doneDateText: string;
  planned: number;
  delivered: number;
  wontDo: number;
  moved: number;
  /** dec-15: planned Specs removed by a plain tag removal. */
  removed: number;
  archivedElsewhere: number;
  /** Milestone ACs accepted with an exception. */
  exceptions: number;
  reopenCount: number;
  elapsedDays: number;
  activeDays: number;
  /** spec-592 dec-3: whole days paused, from the frozen record; 0 for a record without them. */
  pausedDays: number;
  /** Whole days from the done date to the target: positive early, negative late. */
  daysEarly: number;
  /** "3 days early" / "2 days late" / "On target". */
  targetText: string;
  /** The row's target line, from the frozen record: "Target 30 Oct 2026 · 2 days late" / "No target date". */
  targetLine: string;
  /** "Planned n · delivered n · n won't do · n moved" (" · n removed", " · n archived elsewhere" when any). */
  summaryText: string;
  /** "2 exceptions", or null. */
  exceptionsText: string | null;
  /** "reopened once" / "reopened 2×", or null. */
  reopenedText: string | null;
  /**
   * dec-9 (t-25): the Done record's time line, word for word: "14 days, 11 active", then
   * "· paused 3 days" and "· reopened once" only when there are any.
   */
  timeText: string;
}

export type MilestoneAcAcceptanceKind = 'open' | 'accepted' | 'accepted_with_exception';

/** A covering Spec's AC state, from the per-Spec verification Memex already computes. */
export interface CoveringVerification {
  total: number;
  verified: number;
  failing: number;
  untested: number;
  /** The failing criteria, `ac-N`. */
  failingAcs: string[];
}

/** spec-591 dec-2 / dec-7: a Spec linked as covering a milestone AC. */
export interface MilestoneAcCoveringSpec {
  id: string;
  handle: string;
  title: string;
  phase: SpecPhase;
  /** False once the Spec has left the milestone (its tag removed, or archived). */
  member: boolean;
  /** Null once it has left, and on a Done milestone. */
  verification: CoveringVerification | null;
  /** "From Specs: spec-395 · Done · 14 of 14 ACs verified" / "… · left the milestone". */
  text: string;
}

/** spec-591 dec-7: a live evidence note. Only its author may remove it. */
export interface MilestoneAcEvidenceNote {
  id: string;
  body: string;
  authorUserId: string | null;
  authorName: string | null;
  createdAt: string;
  /** "Added by <name>, <date>: <note>". */
  text: string;
}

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
  paused: { byName: string | null; at: string; reason: string; text: string } | null;
  /** "Waiting on verify" for a Spec in Verify; null otherwise. */
  detail: string | null;
}

/** A Spec under "Out of scope": won't do, archived elsewhere, moved, or removed by a plain tag removal (dec-15). */
export interface MilestoneOutOfScopeSpec {
  id: string;
  handle: string;
  title: string;
  kind: 'wont_do' | 'archived' | 'moved' | 'removed';
  reason: string | null;
  /** Who archived or removed it; null for a move. */
  by: string | null;
  /** The milestone a moved Spec went to (`ms-N`); null otherwise. */
  toMilestone: string | null;
  /** "Won't do: <reason>" / "Archived by <name>: <reason>" / "Moved to ms-N: <reason>" / "Removed: <reason>". */
  text: string;
}

/** An issue on a member Spec in Build, Verify or Done: open, or settled at this sign-off. */
export interface MilestoneSignOffIssue {
  /** Null when its row is no longer on a member Spec. */
  id: string | null;
  /** `issue-N`, numbered per Spec. */
  issue: string;
  title: string | null;
  type: string | null;
  onSpec: string;
  onSpecPhase: SpecPhase | null;
  state: 'open' | 'wont_fix' | 'task' | 'spec';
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

/** The Sign off stage's view. */
export interface MilestoneSignOffView {
  leftovers: MilestoneLeftoverSpec[];
  /** Won't do, then moved, then removed, then archived elsewhere. */
  outOfScope: MilestoneOutOfScopeSpec[];
  /** Spec then issue order; only Specs in Build, Verify or Done. */
  issues: MilestoneSignOffIssue[];
  /** "All Specs are Done." when nothing is left; null otherwise. */
  nothingLeftText: string | null;
  /** dec-6: the two blocking counts, the advisory issue count, one line per missing condition. */
  markDone: { ready: boolean; specsNotDone: number; acsNotAccepted: number; openIssues: number; blockers: string[] };
  /** "Delivered n · n won't do · n moved" (" · n removed", " · n archived elsewhere" when any). */
  deliveredText: string;
  /** The callout: title (bold), body (the blocking counts), advisory (the issues, quieter). */
  callout: { title: string; body: string; advisory: string | null };
}

/** dec-9: what changed on a Done milestone's Specs since done_at. Never blocks anything. */
export interface MilestoneSinceDone {
  reopened: Array<{ spec: string; at: string; reason: string | null; byName: string | null }>;
  raised: Array<{ issue: string; onSpec: string; title: string; at: string }>;
  total: number;
  /** "Since Done: spec-436 reopened · issue-9 raised on spec-430"; null when nothing changed. */
  text: string | null;
}

/** The Done record's rows, server-written, one line each. */
export interface DoneRecordRows {
  timeline: string[];
  scope: string[];
  descoped: string[];
  issues: string[];
  acceptance: string[];
  people: string[];
}

/** The Done stage's view: the frozen record (dec-10) and the record page's words. */
export interface MilestoneDoneView {
  doneAt: string;
  record: DoneRecord;
  /** "<name> delivered <date>, N days before target". */
  headline: string;
  /** "Original plan n · added n · delivered n · n won't do · n moved" (" · n removed", " · n archived elsewhere" when any). */
  subline: string;
  rows: DoneRecordRows;
  whatHappensNow: string;
  sinceDone: MilestoneSinceDone;
}

// ── what the sign-off acts answer ──────────────────────────────────────────

/** What a stage move answers (Sign off, Back to In progress, Mark done, Reopen). */
export interface MilestoneStageChanged {
  id: string;
  handle: string;
  from: MilestoneStage;
  to: MilestoneStage;
  /** The stored reason (always set on a backward move), or null. */
  reason: string | null;
  /** The completion date, set by Mark done; null after any other move. */
  doneAt: string | null;
  /** The frozen record Mark done wrote; null after any other move. */
  doneRecord: DoneRecord | null;
}

/** Mark done's confirm read (dec-6): what holds it, and what the dialog warns about first. */
export interface MarkDoneCheck {
  handle: string;
  stage: MilestoneStage;
  /** True when the milestone is in Sign off and nothing below holds Mark done. */
  ready: boolean;
  specsNotDone: Array<{ handle: string; title: string; status: string }>;
  acsNotAccepted: Array<{ seq: number; statement: string }>;
  /** Never block: the confirm dialog warns, naming them. */
  warnings: {
    openIssues: Array<{ issue: string; onSpec: string; title: string }>;
    noAcs: boolean;
  };
  /** The dialog's summary lines: Specs Done, ACs accepted, won't do, moved, …, settled issues. */
  summary: string[];
  /** The warning Alert's words; null when there is nothing to warn about. */
  warningText: MarkDoneWarningText | null;
  /** What holds Mark done, one line each; empty when ready. */
  heldLines: string[];
}

/** Mark done's warning Alert (dec-6): the open issues, each with its Spec, and "no ACs". */
export interface MarkDoneWarningText {
  /** "n issues are still open and will be left open:", or null with none open. */
  lead: string | null;
  /** One per open issue: "issue-K on spec-N: <title>". */
  items: string[];
  /** "They stay open and are listed on the record.", or null with none open. */
  tail: string | null;
  /** "This milestone has no ACs: nothing was accepted", or null. */
  noAcs: string | null;
}

/** A milestone AC's acceptance after an accept or a withdrawal (null once withdrawn). */
export interface MilestoneAcAcceptance {
  milestoneId: string;
  milestoneHandle: string;
  acId: string;
  seq: number;
  /** `ac-N`. */
  handle: string;
  acceptance: { by: string | null; at: string; exception: string | null; note: string | null } | null;
}

export interface MilestoneAcAcceptInput {
  /** dec-7: accepted with an exception that stays on the record. */
  exception?: string;
  /** The accepter's optional note. */
  note?: string;
}

/** A covering Spec in the AC's resulting set. */
export interface CoveringSpec {
  id: string;
  handle: string;
  title: string;
  /** False when the Spec no longer carries the milestone's tag ("left the milestone"). */
  member: boolean;
}

/** What one covering, evidence or removal edit answers: only the part it sent is set. */
export interface MilestoneAcEvidenceEdited {
  milestoneId: string;
  milestoneHandle: string;
  acId: string;
  seq: number;
  /** `ac-N`. */
  handle: string;
  /** The resulting covering set, in handle order, and the diff ("+spec-12, −spec-9"). */
  covers: { specs: CoveringSpec[]; added: string[]; removed: string[] } | null;
  added: { id: string; body: string; by: string; at: string } | null;
  removed: { id: string } | null;
}

/** Won't do (an archive, with its required reason), or a move with its required reason. */
export type LeftoverSpecAct = { wontDo: { reason: string } } | { moveTo: { milestone: string; reason: string } };

export interface LeftoverSpecSettled {
  outcome: 'wont_do' | 'move';
  /** The milestone being signed off. */
  milestone: string;
  spec: { handle: string; title: string };
  /** The destination of a move; null for won't do. */
  movedTo: string | null;
  /** std-53: the move stands, but its placement on the destination failed. Show as sent. */
  warnings?: string[];
}

/** An issue as sign-off names it: by the Spec it is on and its per-Spec handle. */
export interface MilestoneIssueRef {
  spec: string;
  issue: string;
}

/**
 * Won't fix (reason required), a task on its own Spec (a Done Spec only with `reopen`,
 * "Reopen and create task"), or a new Draft Spec in a milestone not Done or archived.
 */
export type MilestoneIssueAct =
  | { wontFix: { reason: string } }
  | { task: { title?: string; reopen?: { reason: string } } }
  | { spec: { title: string; milestone: string } };

export interface MilestoneIssueSettled {
  outcome: 'wont_fix' | 'task' | 'spec';
  milestone: string;
  issue: string;
  /** The issue's Spec as the act left it (phase after a reopen; its pause untouched). */
  onSpec: { handle: string; phase: string; paused: boolean };
  /** The task it became (t-N); null otherwise or when that step did not happen. */
  task: string | null;
  /** The task's verifying AC (ac-N). */
  ac: string | null;
  /** The new Spec it became (spec-N). */
  spec: string | null;
  /** True when "Reopen and create task" reopened the Spec. */
  reopened: boolean;
  /** Server-written facts for the dialog (the Verify note, the pause). Show as sent. */
  notes: string[];
  /** std-53: the act stands, but a step after its commit failed. Show as sent; never retry. */
  warnings?: string[];
}
