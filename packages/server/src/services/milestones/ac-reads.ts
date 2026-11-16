// spec-591 t-6 — a milestone's ACs as every stage's read shows them: acceptance, the
// exception, the covering Specs with their AC state, and the live evidence notes (dec-2,
// dec-7). One entry point, readMilestoneAcs, for reads.ts's getMilestone.
//
// spec-608 dec-2: the same statement reads the removed ACs, and they come back APART
// (`removed`), never in `acs`: every count, the Sign off view and Mark done read `acs`, the
// active ACs only, and the page shows the removed ones in their own "Removed (n)" group with
// their words, who removed them, when and why. A removed AC's covering Specs and notes are
// not read (the correlated subqueries are gated on the AC being active).
//
// COST (std-39). Inside the caller's read transaction, a FIXED number of statements however
// many ACs, covering Specs and notes there are:
//   1. the ACs, each with its covering Specs and its newest live notes, from correlated
//      subqueries inside the same statement, keyed by the AC (milestone_ac_specs' unique
//      (milestone_ac_id, spec_id), milestone_ac_evidence's milestone_ac_id index), each
//      repeating the memex_id equality;
//   2. the covering Specs' AC state, through the ONE per-Spec verification Memex already
//      computes (analytics.ts specAcVerificationForBriefs, a fixed four statements for all
//      of them, failing criteria named from the same rows). Skipped when the milestone is
//      Done: the frozen record carries its covering Specs, and the Done page shows them by
//      phase only.
// Notes are capped per AC at MILESTONE_AC_EVIDENCE_SHOWN_MAX (the newest), and the rest are
// counted, so a much-annotated AC cannot grow the page without bound (cl-4).
//
// Read-only: nothing here writes (std-8).

import { and, asc, eq, sql } from "drizzle-orm";
import { MILESTONE_AC_EVIDENCE_SHOWN_MAX, type SpecPhase } from "@memex/shared";
import type { Db } from "../../db/connection.js";
import { milestoneAcs } from "../../db/schema.js";
import { specAcVerificationForBriefs } from "../analytics.js";
import {
  NO_EVIDENCE_TEXT,
  acceptanceLabel,
  coveringSpecText,
  earlierEvidenceText,
  evidenceNoteText,
  exceptionText,
  removedAcText,
  type CoveringVerification,
  type MilestoneAcAcceptanceKind,
} from "./text.js";

// ── result shapes ───────────────────────────────────────────────────────────

/** spec-591 dec-2 / dec-7: a Spec linked as covering a milestone AC, with its AC state. */
export interface MilestoneAcCoveringSpec {
  id: string;
  handle: string;
  title: string;
  phase: SpecPhase;
  /** False once the Spec no longer carries the milestone's tag, or is archived: "left the milestone". */
  member: boolean;
  /**
   * The Spec's AC state from the per-Spec verification Memex already computes; null once it
   * has left, and on a Done milestone (not read: the record carries the covering Specs).
   */
  verification: CoveringVerification | null;
  /** "From Specs: spec-395 · Done · 14 of 14 ACs verified" (failing named) / "… · left the milestone". */
  text: string;
}

/** spec-591 dec-7: an evidence note that has not been removed (a removed one leaves the page). */
export interface MilestoneAcEvidenceNote {
  id: string;
  body: string;
  /** The author, the only person who may remove it (std-32 snapshot for the name). */
  authorUserId: string | null;
  authorName: string | null;
  createdAt: Date;
  /** "Added by <name>, <date>: <note>". */
  text: string;
}

export interface MilestoneAcView {
  id: string;
  seq: number;
  /** `ac-N`, per milestone. */
  handle: string;
  statement: string;
  status: string;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  /** The accepter's optional note. */
  note: string | null;
  /** spec-591 dec-7: set only on an AC accepted with an exception. */
  exception: string | null;
  /** spec-591: open, accepted, or accepted with an exception (from accepted_at and exception). */
  acceptance: MilestoneAcAcceptanceKind;
  /** The status pill: "Open" / "Accepted" / "Accepted with exception". */
  acceptanceLabel: string;
  /** spec-591: covering Specs, by handle. Never decides the acceptance (dec-2). */
  coveringSpecs: MilestoneAcCoveringSpec[];
  /** spec-591: the newest MILESTONE_AC_EVIDENCE_SHOWN_MAX live evidence notes, oldest first. */
  evidence: MilestoneAcEvidenceNote[];
  /** Live notes not in `evidence` (the older ones past the cap). */
  evidenceHidden: number;
  /**
   * The evidence lines as shown: covering Specs, "n earlier notes not shown" when any, then
   * the notes; or "No evidence yet. The owner accepts it."
   */
  evidenceLines: string[];
  /** "Exception: <text>", or null. */
  exceptionText: string | null;
}

/** spec-608 dec-2: a removed milestone AC, for the page's "Removed (n)" group. No status pill. */
export interface MilestoneRemovedAcView {
  id: string;
  seq: number;
  /** `ac-N`, never reused. */
  handle: string;
  /** Its words, as they stood when it was removed. */
  statement: string;
  removedAt: Date;
  /** The remover's display name (std-32 snapshot). */
  removedByName: string | null;
  /** Plain text; null for a removal in Plan without one. */
  removalReason: string | null;
  /** "ac-N · Removed 2 Nov 2026 by <name>: <reason>". */
  text: string;
}

/** A milestone's ACs: the active ones (every count reads these) and the removed ones, apart. */
export interface MilestoneAcsRead {
  acs: MilestoneAcView[];
  removed: MilestoneRemovedAcView[];
}

// ── the read ────────────────────────────────────────────────────────────────

interface CoverRow {
  id: string;
  handle: string;
  title: string;
  phase: string;
  member: boolean;
}

interface NoteRow {
  id: string;
  body: string;
  authorUserId: string | null;
  authorName: string | null;
  createdAt: string;
}

interface AcRow {
  id: string;
  seq: number;
  statement: string;
  status: string;
  acceptedBy: string | null;
  acceptedAt: Date | null;
  note: string | null;
  exception: string | null;
  removedAt: Date | null;
  removedByName: string | null;
  removalReason: string | null;
  covers: CoverRow[] | null;
  notes: NoteRow[] | null;
  noteCount: number;
}

/** What the read needs to know about the milestone. */
export interface AcReadScope {
  readonly memexId: string;
  readonly milestoneId: string;
  /** Its bound tag: a covering Spec carrying it (and not archived) is still a member. */
  readonly tagId: string;
  readonly stage: string;
  readonly now: Date;
}

/**
 * The milestone's active ACs in seq order, each with its acceptance, covering Specs (with
 * their AC state, except while Done) and newest live notes, and its removed ACs apart, on
 * the caller's transaction, in a fixed number of statements (see the header).
 */
export async function readMilestoneAcs(tx: Db, scope: AcReadScope): Promise<MilestoneAcsRead> {
  const rows = await readAcRows(tx, scope);
  const active = rows.filter((r) => r.status !== "removed");
  const members = active.flatMap((a) => (a.covers ?? []).filter((c) => c.member).map((c) => c.id));
  const verification =
    scope.stage === "done" || members.length === 0
      ? new Map<string, CoveringVerification>()
      : await specAcVerificationForBriefs(scope.memexId, members, tx);
  return {
    acs: active.map((r) => toAcView(r, verification, scope.now)),
    removed: rows.filter((r) => r.status === "removed").map(toRemovedView),
  };
}

// The outer row's columns, qualified: Drizzle writes a one-table select's columns bare, which
// a correlated subquery joining tables of its own would read as ambiguous.
const AC_ID = sql.raw(`"milestone_acs"."id"`);
const AC_MEMEX = sql.raw(`"milestone_acs"."memex_id"`);
const AC_ACTIVE = sql.raw(`"milestone_acs"."status" = 'active'`);

// One statement: the ACs, each with its covering Specs and its newest live notes (a removed
// note, removed_at set, is left out: it leaves the page and stays in the audit trail), and
// how many live notes it has. A covering Spec is a member while it carries the milestone's
// tag and is not archived; otherwise it has left the milestone, and keeps its link (dec-7).
async function readAcRows(tx: Db, scope: AcReadScope): Promise<AcRow[]> {
  // Each correlated subquery sits in a CASE on the AC being active, so a removed AC reads
  // none of them (Postgres evaluates a CASE branch's subplan only when the branch is taken).
  const covers = sql<CoverRow[] | null>`CASE WHEN ${AC_ACTIVE} THEN (
    SELECT json_agg(json_build_object(
             'id', s.id, 'handle', s.handle, 'title', s.title, 'phase', s.status,
             'member', s.archived_at IS NULL AND EXISTS (
               SELECT 1 FROM document_tags dt
                WHERE dt.memex_id = l.memex_id AND dt.document_id = s.id AND dt.tag_id = ${scope.tagId}::uuid)))
      FROM milestone_ac_specs l
      JOIN documents s ON s.id = l.spec_id AND s.memex_id = l.memex_id
     WHERE l.milestone_ac_id = ${AC_ID} AND l.memex_id = ${AC_MEMEX}) END`;
  const live = sql`e.milestone_ac_id = ${AC_ID} AND e.memex_id = ${AC_MEMEX} AND e.removed_at IS NULL`;
  const notes = sql<NoteRow[] | null>`CASE WHEN ${AC_ACTIVE} THEN (
    SELECT json_agg(json_build_object(
             'id', n.id, 'body', n.body, 'authorUserId', n.actor_user_id,
             'authorName', n.actor_name, 'createdAt', n.created_at)
           ORDER BY n.created_at, n.id)
      FROM (SELECT e.* FROM milestone_ac_evidence e WHERE ${live}
             ORDER BY e.created_at DESC, e.id DESC LIMIT ${MILESTONE_AC_EVIDENCE_SHOWN_MAX}) n) END`;
  const noteCount = sql<number>`CASE WHEN ${AC_ACTIVE} THEN (SELECT count(*)::int FROM milestone_ac_evidence e WHERE ${live}) ELSE 0 END`;
  return tx
    .select({
      id: milestoneAcs.id,
      seq: milestoneAcs.seq,
      statement: milestoneAcs.statement,
      status: milestoneAcs.status,
      acceptedBy: milestoneAcs.acceptedBy,
      acceptedAt: milestoneAcs.acceptedAt,
      note: milestoneAcs.note,
      exception: milestoneAcs.exception,
      removedAt: milestoneAcs.removedAt,
      removedByName: milestoneAcs.removedByName,
      removalReason: milestoneAcs.removalReason,
      covers,
      notes,
      noteCount,
    })
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.memexId, scope.memexId), eq(milestoneAcs.milestoneId, scope.milestoneId)))
    .orderBy(asc(milestoneAcs.seq));
}

const byHandle = (a: { handle: string }, b: { handle: string }) =>
  a.handle.localeCompare(b.handle, "en", { numeric: true });

function toAcView(r: AcRow, verification: ReadonlyMap<string, CoveringVerification>, now: Date): MilestoneAcView {
  const coveringSpecs = [...(r.covers ?? [])].sort(byHandle).map((c): MilestoneAcCoveringSpec => {
    const v = c.member ? (verification.get(c.id) ?? null) : null;
    const view = { ...c, phase: c.phase as SpecPhase, verification: v };
    return { ...view, text: coveringSpecText(view) };
  });
  const evidence = (r.notes ?? []).map((n): MilestoneAcEvidenceNote => {
    const note = { ...n, createdAt: new Date(n.createdAt) };
    return { ...note, text: evidenceNoteText(note, now) };
  });
  const evidenceHidden = Math.max(0, r.noteCount - evidence.length);
  const lines = [
    ...coveringSpecs.map((c) => c.text),
    ...(evidenceHidden > 0 ? [earlierEvidenceText(evidenceHidden)] : []),
    ...evidence.map((e) => e.text),
  ];
  const acceptance: MilestoneAcAcceptanceKind =
    r.acceptedAt === null ? "open" : r.exception ? "accepted_with_exception" : "accepted";
  const {
    covers: _covers,
    notes: _notes,
    noteCount: _count,
    removedAt: _removedAt,
    removedByName: _removedBy,
    removalReason: _reason,
    ...ac
  } = r;
  return {
    ...ac,
    handle: `ac-${r.seq}`,
    acceptance,
    acceptanceLabel: acceptanceLabel(acceptance),
    coveringSpecs,
    evidence,
    evidenceHidden,
    evidenceLines: lines.length > 0 ? lines : [NO_EVIDENCE_TEXT],
    exceptionText: exceptionText(r.exception),
  };
}

function toRemovedView(r: AcRow): MilestoneRemovedAcView {
  // milestone_acs_removal_matches_status: a removed row always carries removed_at.
  const removed = {
    seq: r.seq,
    removedAt: r.removedAt as Date,
    removedByName: r.removedByName,
    removalReason: r.removalReason,
  };
  return { id: r.id, handle: `ac-${r.seq}`, statement: r.statement, ...removed, text: removedAcText(removed) };
}
