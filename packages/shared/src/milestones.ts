// spec-590 — the milestone values the server enforces and the UI states or maps (std-50:
// a value one component depends on and another owns is read, never re-typed). The
// server's milestone module validates against these and the UI client re-exports them,
// so a cap or a code cannot drift between the two.

/** dec-5's four reference kinds. */
export const MILESTONE_REFERENCE_KINDS = ['claude_artifact', 'markdown_file', 'document', 'link'] as const;
export type MilestoneReferenceKind = (typeof MILESTONE_REFERENCE_KINDS)[number];

/** The caps on a milestone's references: label, note and url lengths, and how many. */
export const MILESTONE_REFERENCE_LIMITS = { label: 200, note: 1000, url: 2048, count: 50 } as const;

/** The longest milestone title (one line of plain text). */
export const MILESTONE_TITLE_MAX = 500;

/** The most assignees one create / update may name. */
export const MILESTONE_ASSIGNEES_MAX = 100;

/** A target date's year bounds: every accepted `YYYY-MM-DD` is one Postgres stores. */
export const MILESTONE_TARGET_YEAR_MIN = 1970;
export const MILESTONE_TARGET_YEAR_MAX = 9999;

/** The most Specs one `order` call may name; a milestone's not-Done list is far shorter. */
export const MILESTONE_ORDER_MAX = 500;

/**
 * The largest page of a milestone's history read (REST `?pageSize=`, the MCP `history`
 * view); a larger pageSize is capped to it. The milestone page sizes its re-reads by it.
 */
export const MILESTONE_HISTORY_PAGE_SIZE_MAX = 50;

/** The longest reason a scope change ("Move here") may carry. */
export const MILESTONE_MOVE_REASON_MAX = 500;

/**
 * The code on the tag service's refusal to delete a tag a milestone is bound to, or to
 * rename it out of the milestone tag group (spec-590 t-37). The Manage-tags page stops
 * offering the action on this code only; any other failure stays retryable.
 */
export const TAG_MILESTONE_BOUND_CODE = 'TAG_MILESTONE_BOUND';

/**
 * spec-599 dec-1 / ac-8: the code the tag service refuses to delete a tag that Specs still
 * carry with (Archive it instead). Distinct from TAG_MILESTONE_BOUND_CODE: a tag with no
 * milestone can be carried, and a milestone's tag is refused with that code first.
 */
export const TAG_CARRIED_BY_SPECS_CODE = 'TAG_CARRIED_BY_SPECS';

/**
 * spec-599: the code creating, renaming or picking a tag is refused with when its name
 * matches an archived tag's (case-insensitively, as the catalogue's identity is). The name
 * stays reserved by the archived tag (`tags_memex_scope_value_ci_unique` is unchanged);
 * restore that tag instead.
 */
export const TAG_ARCHIVED_NAME_RESERVED_CODE = 'TAG_ARCHIVED_NAME_RESERVED';

/** The code on every milestone surface's refusal while the switch is off (a 404). */
export const MILESTONES_DISABLED_CODE = 'milestones_disabled';

/**
 * The one sentence every milestone surface shows while the switch is off: the MCP and
 * REST refusals, and the web app's switched-off page (ac-38, std-34). One copy, so the
 * page and the server can never word it differently.
 */
export const MILESTONES_DISABLED_MESSAGE =
  'Milestones is not enabled for this Memex. An org admin can turn it on in Memex settings.';

/** The code "Move here" without a non-blank reason is refused with (a 400, dec-15). */
export const MOVE_NEEDS_REASON_CODE = 'move_needs_reason';

/** The code adding a reason later is refused with when the scope change already has one (a 409, t-25). */
export const SCOPE_REASON_EXISTS_CODE = 'scope_reason_exists';

/** The code a Milestones settings change refused while a clash remains carries (a 409). */
export const MILESTONE_SETTINGS_CLASH_CODE = 'milestone_settings_clash';

/** The code the generic document archive / restore refuse a milestone with (a 400, c-29). */
export const MILESTONE_ARCHIVE_ROUTE_CODE = 'milestone_archive_route';

/** spec-608 dec-4: the code a document-version cut or rollback refuses a milestone with (a 400). */
export const MILESTONE_NO_VERSIONS_CODE = 'milestone_no_versions';

/** The longest milestone AC statement (plain text, several lines allowed). */
export const MILESTONE_AC_STATEMENT_MAX = 2000;

/**
 * dec-3 — the need's suggested sections, in this order, as ONE constant: the page offers
 * the unused ones as chips, and the REST section route accepts exactly these type keys
 * plus MILESTONE_OWN_SECTION_TYPE. A later Spec can make the list configurable per Memex
 * or Org without a migration.
 */
export const MILESTONE_SUGGESTED_SECTIONS = [
  { sectionType: 'problem', title: 'Problem space' },
  { sectionType: 'who', title: 'Who it\u2019s for' },
  { sectionType: 'goals', title: 'Design goals' },
  { sectionType: 'use-cases', title: 'Use cases' },
  { sectionType: 'out-of-scope', title: 'Out of scope' },
  { sectionType: 'open-questions', title: 'Open questions' },
] as const;

/** The type key "+ Your own section" sends; the server numbers repeats (custom-2, …). */
export const MILESTONE_OWN_SECTION_TYPE = 'custom';

/** The longest title a need section may carry (one line of plain text). */
export const MILESTONE_SECTION_TITLE_MAX = 200;

// ── spec-591: sign-off and Done ───────────────────────────────────────────────

/**
 * The milestone's stages, in order, with their display labels: the ONE stage list
 * (spec-591; spec-590 t-28 had kept it in the UI client). The schema's stage CHECK, the
 * server's MCP reads, the UI's stage bar, list pips and history words all derive from it,
 * so a stage or a label changes here, once (std-50). No move ever returns to Plan (dec-9).
 */
export const MILESTONE_STAGES = [
  { key: 'plan', label: 'Plan' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'sign_off', label: 'Sign off' },
  { key: 'done', label: 'Done' },
] as const;
export type MilestoneStage = (typeof MILESTONE_STAGES)[number]['key'];

/** A stage's label from the list; an unknown key (an older or newer row) reads as itself. */
export function milestoneStageLabel(stage: string): string {
  return MILESTONE_STAGES.find((s) => s.key === stage)?.label ?? stage;
}

/** dec-7: the longest exception or acceptance note on an accepted milestone AC. */
export const MILESTONE_AC_EXCEPTION_MAX = 1000;

/** dec-7: the longest evidence note on a milestone AC (the database CHECKs the same cap). */
export const MILESTONE_AC_EVIDENCE_MAX = 2000;

/**
 * spec-591 t-6: the most live evidence notes a milestone read returns per AC, the newest;
 * the rest are counted ("n earlier notes not shown"), so one read stays bounded (std-39).
 */
export const MILESTONE_AC_EVIDENCE_SHOWN_MAX = 20;

/**
 * dec-7: the most covering Specs one milestone AC's `covers` may list. A milestone has a
 * handful of Specs; the cap bounds one request's list (std-39), and the MCP schema states it.
 */
export const MILESTONE_AC_COVERS_MAX = 100;

/**
 * dec-12: the longest won't-fix reason (`issues.resolution_reason`). A one-line "why",
 * the same kind of text as a stage-move or "Move here" reason, so the same size.
 */
export const ISSUE_RESOLUTION_REASON_MAX = MILESTONE_MOVE_REASON_MAX;

/**
 * The longest reason a Spec's archive may carry (spec-521; documents.archive_reason).
 * Hoisted here by spec-591 from its server and UI copies, because won't-do at sign-off
 * is an archive and its dialog states the same cap (std-50).
 */
export const ARCHIVE_REASON_MAX_LENGTH = 280;

/** dec-9: the code a write a Done milestone must not take is refused with (a 409). */
export const MILESTONE_DONE_CODE = 'milestone_done';

/**
 * spec-603 dec-1: the code a milestone update built on an older revision is refused with
 * (a 409). The caller re-reads the milestone and re-applies its change.
 */
export const MILESTONE_STALE_REVISION_CODE = 'milestone_stale_revision';

/**
 * spec-592 dec-5: the most member Specs one milestone pause or unpause may name in `specs`
 * (a milestone has a handful; the cap bounds one request, std-39). The server refuses more
 * with MILESTONE_PAUSE_SPECS_CODE; the MCP schema and the page read the same number.
 */
export const MILESTONE_PAUSE_SPECS_MAX = 100;

/** spec-592 dec-3: the code a blank, non-text or over-long pause / unpause reason is refused with (a 400). */
export const MILESTONE_PAUSE_REASON_CODE = 'milestone_pause_reason';

/**
 * spec-592 dec-5: the code a pause's or unpause's `specs` is refused with (a 400): not a list
 * of spec-N handles, over MILESTONE_PAUSE_SPECS_MAX, or naming a Spec that is not a live
 * member or is Done. The refusal's words name each one.
 */
export const MILESTONE_PAUSE_SPECS_CODE = 'milestone_pause_specs';

/**
 * The code every write an archived milestone must not take is refused with. spec-592 dec-5
 * introduced it for pausing (a 400; a Done milestone is MILESTONE_DONE_CODE, a 409). spec-599
 * (s-2) makes it the ONE "milestone is archived" code for every milestone write, whose
 * refusal reads "ms-N is archived. Restore it to change it." for a caller who can read the
 * Memex; a caller who can't still gets not-found (std-7).
 */
export const MILESTONE_ARCHIVED_CODE = 'milestone_archived';

/**
 * dec-6: the code Mark done is refused with while a live member Spec is not Done or a
 * milestone AC is not accepted (a 400; the refusal lists each). The confirm dialog maps it.
 */
export const MILESTONE_NOT_READY_CODE = 'milestone_not_ready';

/** dec-9: the code a backward stage move (Back to In progress, Reopen) without a non-blank reason is refused with (a 400). */
export const REOPEN_NEEDS_REASON_CODE = 'reopen_needs_reason';

/**
 * The platform's code for leaving a Done Spec without a non-blank reason (spec-566 dec-9,
 * a 400; services/spec-reopen.ts throws it). Here so the UI can map sign-off's "Reopen and
 * create task" refusal by code. Distinct from REOPEN_NEEDS_REASON_CODE, the milestone's.
 */
export const SPEC_REOPEN_NEEDS_REASON_CODE = 'REOPEN_NEEDS_REASON';

/** dec-7: the code a covering Spec that doesn't carry the milestone's tag is refused with (a 400). */
export const COVERS_NOT_MEMBER_CODE = 'covers_not_member';

/** dec-7: the code removing someone else's evidence note is refused with (a 403). */
export const EVIDENCE_NOT_AUTHOR_CODE = 'evidence_not_author';

/**
 * std-34: how an agent surface (MCP) names an act only a person may do — starting, signing
 * off, going back, settling leftovers, accepting or withdrawing, removing evidence, Mark
 * done and reopening. One copy, so the reads and the refusals word it the same way.
 */
export const MILESTONE_PEOPLE_ONLY_TEXT = 'a person does this on the milestone page';

/**
 * dec-10: the Done record's rows, in order, with their labels (s-2 "Record"). The server's
 * `doneRecordRows` keys its lines by `key`; the record page and MCP `get ms-N` label them
 * from here, so a row is renamed once (std-50).
 */
export const DONE_RECORD_ROW_LABELS = [
  { key: 'timeline', label: 'Timeline' },
  { key: 'scope', label: 'Scope' },
  { key: 'descoped', label: 'Descoped' },
  { key: 'issues', label: 'Issues' },
  { key: 'acceptance', label: 'Acceptance' },
  { key: 'people', label: 'People' },
] as const;
export type DoneRecordRowKey = (typeof DONE_RECORD_ROW_LABELS)[number]['key'];

/** dec-7: the code accepting an already-accepted milestone AC is refused with (a 409): withdraw it first. */
export const AC_ALREADY_ACCEPTED_CODE = 'ac_already_accepted';

/** dec-9: the code withdrawing the acceptance of a milestone AC that isn't accepted is refused with (a 409). */
export const AC_NOT_ACCEPTED_CODE = 'ac_not_accepted';

/**
 * spec-608 dec-2: the longest reason a milestone AC's removal may carry
 * (`milestone_acs.removal_reason`). Plain text, the same size as the exception and the
 * acceptance note it sits beside (MILESTONE_AC_EXCEPTION_MAX).
 */
export const MILESTONE_AC_REMOVAL_REASON_MAX = MILESTONE_AC_EXCEPTION_MAX;

/**
 * spec-608 dec-1: the code removing a milestone AC after Start without a non-blank reason is
 * refused with (a 400). In Plan the reason is optional.
 */
export const AC_REMOVAL_NEEDS_REASON_CODE = 'ac_removal_needs_reason';

/**
 * spec-608 dec-2: the code every write on a removed milestone AC is refused with (a 409):
 * removing it again, editing it, accepting or withdrawing it, or changing its evidence. Its
 * record keeps what it said when it was removed.
 */
export const AC_ALREADY_REMOVED_CODE = 'ac_already_removed';

/**
 * spec-608 t-1 (issue-1, dec-1): the code accepting a milestone AC, or withdrawing its
 * acceptance, is refused with (a 409) while the milestone is still in Plan. Acceptance
 * opens at Start: In progress and Sign off accept; Done is MILESTONE_DONE_CODE.
 */
export const MILESTONE_NOT_STARTED_CODE = 'milestone_not_started';

/** A Spec as the Done record names it: id, handle and title, as they stood at Mark done. */
export interface DoneRecordSpec {
  id: string;
  handle: string;
  title: string;
}

/**
 * dec-10: the snapshot Mark done writes to `milestones.done_record`, once, and reopen
 * clears (earlier completions survive in their `stage_changed` history rows, dec-9). It
 * holds exactly what dec-10 names, so the Done view, the Done tab and MCP `get ms-N` read
 * one row. People are display snapshots (std-32), never ids; times are ISO strings and
 * dates `YYYY-MM-DD` in GMT (dec-6). Every field is always present; one that has no value
 * is `null`, never left out.
 */
export interface DoneRecord {
  /** The completion this record is for (equals `milestones.done_at`). */
  doneAt: string;
  /** The original plan as Start wrote it (spec-590 dec-9). */
  originalPlan: {
    targetDate: string;
    specs: Array<{ id: string; handle: string }>;
    acs: Array<{ id: string; statement: string }>;
  };
  /** Member Specs Done at Mark done, and counted: Done during the milestone (spec-590 dec-2). */
  delivered: DoneRecordSpec[];
  /**
   * Member Specs that were Done before the milestone started (spec-590 dec-2): shown, never
   * counted. Never in `delivered`, the descoped buckets or "added"; the original plan already
   * leaves them out.
   */
  doneBeforeStart: DoneRecordSpec[];
  /** Specs marked won't do at sign-off (archived there, with the reason it requires, dec-12). */
  wontDo: Array<DoneRecordSpec & { reason: string; by: string | null }>;
  /** Specs moved to another milestone, with the move's reason. */
  moved: Array<DoneRecordSpec & { toMilestone: string; reason: string | null }>;
  /**
   * dec-15: Specs in scope since Start (in the original plan, or added after Start) taken
   * out by a plain tag removal after Start: their latest scope row here is a `spec_left`
   * with no `spec_joined` elsewhere in the same write (so not a move). One archived as well
   * (before or after the removal) is still here: the removal took it out. `reason` and
   * `by` are that `spec_left` row's. A Spec removed and then added back before Mark done
   * is not here.
   */
  removed: Array<DoneRecordSpec & { reason: string | null; by: string | null }>;
  /** Member Specs archived by another route (dec-8), with the archive's reason. */
  archivedElsewhere: Array<DoneRecordSpec & { reason: string | null; by: string | null }>;
  /**
   * Issue outcomes on member Specs (dec-12), and any left open (dec-6). Handles only. Named
   * as dec-8's `issue_settled` row names them: `onSpec` is the Spec the issue is on, `task`
   * the task it became, `spec` the new Spec it became and `milestone` the milestone that
   * new Spec was put in (s-2: "→ spec-M in ms-N"; null for won't fix and a task); `reason`
   * is the won't-fix reason.
   */
  issues: {
    settled: Array<{
      issue: string;
      onSpec: string;
      action: 'wont_fix' | 'task' | 'spec';
      reason: string | null;
      task: string | null;
      spec: string | null;
      milestone: string | null;
    }>;
    open: Array<{ issue: string; onSpec: string }>;
  };
  /** Each milestone AC: how it was accepted (with the accepter's note), any exception, who, and its evidence summary. */
  acs: Array<{
    seq: number;
    statement: string;
    acceptedBy: string | null;
    acceptedAt: string;
    note: string | null;
    exception: string | null;
    coveringSpecs: string[];
    evidenceNotes: number;
  }>;
  /**
   * spec-608 dec-2: the milestone ACs removed before Mark done, in seq order, with their words,
   * who removed them, when and why; Done's Acceptance row says "n removed". `acs` above holds
   * the active ACs only. Absent from a record frozen before spec-608, which reads as none.
   */
  removedAcs?: Array<{
    seq: number;
    statement: string;
    removedAt: string;
    removedBy: string | null;
    reason: string | null;
  }>;
  owner: string | null;
  assignees: string[];
  /** The target at Mark done, read against `doneAt` for "N days early / late". */
  targetDate: string;
  /**
   * dec-9: Start → this Done, less every Done → reopen interval, and how many reopens.
   * spec-592 dec-3: active also leaves out paused time (the union of the two, an overlap
   * once), and `pausedDays` is the whole days paused. Absent when there were none, so a
   * record frozen before spec-592 (which has no such key) reads as never paused.
   */
  time: { elapsedDays: number; activeDays: number; reopenCount: number; pausedDays?: number };
}
