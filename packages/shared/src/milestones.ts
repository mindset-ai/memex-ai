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
