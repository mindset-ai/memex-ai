// spec-355 dry-2: the canonical ordered phase array — single source of truth.
import { PHASE_ORDER } from '@memex/shared';

// Per dec-3 of doc-10 the Spec rename (`review`→`specify`, `implementation`→`build`,
// plus new `verify`) applies to docType='spec' rows only. The legacy `review` and
// `implementation` values stay in the union because Standards / Documents / Execution
// plans still carry them. `'approved'` continues to be the Execution-plan terminal
// state. Use `SPEC_STATUSES` when constraining to the Spec kanban + dropdown.
// (spec-181: the second phase value is now `specify`, not `plan` — the server
// emits/accepts `specify` end-to-end.)
export const DOC_STATUSES = [
  'draft',
  'review',
  'implementation',
  'done',
  'approved',
  'specify',
  'build',
  'verify',
] as const;
export type DocStatus = typeof DOC_STATUSES[number];

// Spec-only lifecycle (dec-3, dec-4): five-step flow rendered by the Spec
// kanban and offered by the Spec header dropdown. spec-355 dry-2: the ordered
// list is the canonical PHASE_ORDER from @memex/shared, re-exported here as
// SPEC_STATUSES so existing call sites are untouched.
export const SPEC_STATUSES = PHASE_ORDER;
export type SpecStatus = typeof SPEC_STATUSES[number];

// spec-136: a coined tag in a Memex. The wire shape mirrors the server `Tag`
// (db/schema.ts `tags`): `scope` is the part before `::` (NULL for a flat tag
// like `bug`), `value` is the part after (or the whole flat tag). `memexId` and
// `createdAt` ride along on the wire — kept here so fetchDoc/fetchDocs return the
// exact server payload, but `id`/`scope`/`value` are the load-bearing fields the
// UI renders. The bridge's `added_by` attribution is NOT projected into this
// shape (server contract). Tag text is USER INPUT — always render it escaped
// (React does this by default; never dangerouslySetInnerHTML a tag).
export interface Tag {
  id: string;
  memexId: string;
  /** Part before `::` (`priority` in `priority::high`). NULL = a flat tag (`bug`). */
  scope: string | null;
  /** Part after `::`, or the whole tag for a flat one. Never empty. */
  value: string;
  createdAt: string;
}

// Minimal parent projection populated by listDocs whenever parentDocId is set
// (t-20 W-F). Lets cards render "Promoted from <title> (<docType>)" without a
// second fetch — works even when the parent isn't a spec and so isn't in
// the same fetchDocs('spec') result.
export interface DocSummaryParent {
  id: string;
  handle: string;
  title: string;
  docType: string;
}

// Per migration 0036: minimal creator projection on each doc. Either field can
// be null (LEFT JOIN — legacy docs, deleted users); the whole object is null
// when documents.created_by_user_id is null. Card UI falls back to "Unknown".
export interface DocSummaryCreator {
  name: string | null;
  email: string | null;
}

export interface DocSummary {
  id: string;
  handle: string;
  title: string;
  docType: string;
  status: DocStatus;
  /**
   * Parent spec lineage (per dec-11). When set, this doc was promoted
   * from the referenced doc — used to display "Promoted from <parent>" on
   * Spec cards. Null for any doc without lineage (the common case).
   */
  parentDocId: string | null;
  /**
   * Minimal parent projection. Populated by the server whenever `parentDocId`
   * is set, regardless of the parent's docType — this is how SpecList
   * cards display "Promoted from <title> (<docType>)" for non-spec
   * parents (t-20 W-F). Undefined if the server didn't return it.
   */
  parent?: DocSummaryParent | null;
  /**
   * User who created this doc (migration 0036). Null when no creator was
   * recorded — pre-migration rows and rows whose creator was later removed
   * (FK is ON DELETE SET NULL). UI shows "Unknown" in that case.
   */
  creator?: DocSummaryCreator | null;
  createdAt: string;
  statusChangedAt: string;
  sectionCount: number;
  /**
   * Set if the doc has been archived (doc-12 t-1). NULL = active. The server
   * filters archived rows out of /api/docs by default, so in normal responses
   * this is null — included for parity with the server type and for any
   * future opt-in archive view.
   */
  archivedAt: string | null;
  // spec-521 (ac-5): WHY it was archived and WHO archived it. Powers the archive
  // view's load-bearing Reason column — "absorbed into spec-510" versus a blank row
  // is the difference between an archive and a black hole. `archivedByName` is the
  // std-32 denormalised snapshot stamped at write, not a read-time join.
  archiveReason?: string | null;
  archivedByName?: string | null;
  // spec-521 dec-5 (ac-14): the supersession pointer, so the Spec page can render its
  // banner and the board can mark a replaced Spec. Display-only on the web — nothing
  // in the UI writes these (dec-4).
  supersededByDocId?: string | null;
  supersededAt?: string | null;
  supersessionNote?: string | null;
  /**
   * spec-409 (ac-1): the standalone code-grounded flag + provenance, projected on
   * every board summary so the card can render the compact "Code-grounded" marker.
   * `groundedStale` is derived server-side at read time (dec-4) for grounded specs
   * only; absent/false means "not stale". Absent `groundedInCode` means not grounded.
   */
  groundedInCode?: boolean;
  groundedAt?: string | null;
  groundedByName?: string | null;
  groundedStale?: boolean;
  /**
   * spec-455 t-5: the Spec's place in the Memex's one board order — a fractional
   * key, ordered by key then id (`compareBoardOrder` in @memex/shared). Null for
   * non-Spec docs. Never shown to a person: the order IS the position (no rank
   * numbers on cards), and placement is always relative (`placeSpecs`).
   */
  boardKey?: string | null;
  /**
   * spec-589 t-7 (dec-2, dec-4) — the pause, for the board card's "Paused" pill and
   * its tooltip. `pausedAt` (ISO-8601) is set while the Spec is paused: the start of
   * the open pause, which a re-pause keeps. `pausedByName`, `pauseReason` and
   * `pausedLatestAt` (ISO-8601) come from the LATEST pause record, looked up
   * server-side for paused rows only; all four are null when the Spec is not paused.
   * Render "Paused by {pausedByName} on {pausedLatestAt}: {pauseReason}" — the date the
   * agent header line shows (dec-5). The reason is user text: render it as text.
   * Optional so fixtures building a bare summary keep type-checking; absent = not paused.
   */
  pausedAt?: string | null;
  pausedByName?: string | null;
  pauseReason?: string | null;
  pausedLatestAt?: string | null;
  /**
   * spec-664 (dec-1) — the Draft flag beside the phase: `draftAt` (ISO-8601) is set while
   * the Spec is marked as draft, `draftByName` names who marked it. Both null when it is
   * not a draft. A label only (dec-3): nothing reads it to decide anything.
   */
  draftAt?: string | null;
  draftByName?: string | null;
  /** Set when fetchDocs is called with `{ include: ['driftCount'] }` — open drift
   *  comment count for the doc. Undefined when not requested. (t-19 W2) */
  driftCount?: number;
  /** spec-669: rides `include: ['driftCount']`. Open proposed rule changes on a
   *  Standard — a separate number from `driftCount`. Undefined when not requested. */
  proposedChangeCount?: number;
  /** spec-669: a Standard's short name and one plain-language sentence. Null until
   *  written — show the title in place of the name, and no sentence. */
  shortName?: string | null;
  plainSummary?: string | null;
  /** spec-669: under `include: ['disciplines']`, every discipline a Standard has a
   *  tagged clause in, most clauses first. `[]` = no discipline yet. Undefined when
   *  not requested or not a Standard. */
  disciplines?: Array<{ key: string; name: string; clauseCount: number }>;
  /** Set when fetchDocs is called with `{ include: ['acHealth'] }` — per-Spec
   *  Acceptance-Criteria health roll-up. Undefined when not requested or when
   *  the doc has no active ACs at all (treat absence as "no commitments — render
   *  the card as today"). The six counts must be derived server-side via the
   *  same `deriveVerificationState` helper the AC tab calls, so card-state and
   *  tab-state never disagree for the same Spec. (b-66) */
  acHealth?: AcHealth;
  /** spec-529: per-Spec task roll-up, populated only under `include: ['taskProgress']`.
   *  Read by the reference CARD, which spells the split out; the pill face carries
   *  only the handle and a phase chip. Absent when the Spec has no tasks — absence
   *  is the signal (same restraint as `acHealth`). */
  taskProgress?: TaskProgress;
  /** spec-529: the Spec's most recent logged activity, under `include: ['lastActivity']`.
   *  Absent when nothing has been logged — the card omits the line rather than
   *  inventing one. `at` is ISO-8601 on the wire. */
  lastActivity?: LastActivity;
  /** spec-647: open decisions that are not retired, under `include: ['openDecisions']`. Absent at zero. */
  openDecisions?: number;
  /** spec-647: true when the Spec has a QA report, under `include: ['qaReport']`. Absent otherwise. */
  hasQaReport?: boolean;
  /** Set when fetchDocs is called with `{ include: ['assignees'] }` (spec-118
   *  ac-18) — the Spec's current assignee(s), rendered on the board card more
   *  prominently than the creator. Undefined/absent means "Unassigned".
   *  Independent of role: an assignee is not necessarily an editor. */
  assignees?: DocSummaryAssignee[];
  /**
   * The doc's current tags (spec-136 t-4), ordered scope-then-value. Populated
   * ONLY when fetchDocs is called with `include: ['tags']` — develop attaches
   * tags in one batched round-trip per the `?include=tags` convention (differs
   * from the pre-develop unconditional attach). Undefined/absent means the
   * request didn't ask for tags; an included-but-untagged doc gets `[]`.
   */
  tags?: Tag[];
  /** spec-634: a Standard Memex seeded (no person created it). The Standards views show it
   *  as "Memex default" in place of "unattributed". Absent from older payloads. */
  memexDefault?: boolean;
}

/** A Spec's assignee projection (spec-118). Assigning grants nothing: anyone in the Memex can act. */
export interface DocSummaryAssignee {
  userId: string;
  name: string | null;
  email: string | null;
  /** spec-574: nominated avatar letters. Optional: absent (older server/cached payload) reads as unset. */
  avatarLabel?: string | null;
  /** spec-574: avatar palette key. Optional: absent reads as the neutral default. */
  avatarColor?: string | null;
}

/**
 * Per-Spec Acceptance-Criteria health roll-up. Returned by the server-side
 * aggregator behind `?include=acHealth` (b-66 t-2). The four "bucket" counts
 * (verified / failing / stale / untested) sum to `covered`; `totalActive` is
 * the count of active ACs on the Spec (the denominator the manager reads as
 * "what we committed to"). The split between `covered` and `totalActive` is
 * the silent-no-emit signal: an AC with zero tagged tests is `untested` and
 * NOT covered, even though it counts toward `totalActive`.
 *
 * Card-level palette collapses `stale + untested` into a single amber state
 * (b-66 dec-3); the four-way split survives one level down on the progress
 * strip via AcPill's `STATE_DOT` / `STATE_PILL` / `STATE_LABEL` maps.
 */
/**
 * spec-529: the task roll-up the reference CARD shows as its task split. Derived server-side from the same rows the Spec's own task list
 * reads, so the two can never disagree for one Spec.
 */
/** spec-529: WHEN a Spec last changed and WHAT changed. Read from the activity
 *  log, because `documents` has no general updated-at column. */
export interface LastActivity {
  at: string;
  narrative: string;
}

export interface TaskProgress {
  total: number;
  complete: number;
  inProgress: number;
  notStarted: number;
}

export interface AcHealth {
  totalActive: number;
  covered: number;
  verified: number;
  failing: number;
  stale: number;
  untested: number;
  /** spec-188 dec-1 — manually accepted. Already sent by the server; the type
   *  had simply never named it. Pure type correction, no runtime change. */
  accepted: number;
  /** spec-566 dec-2 — criteria retired by an accepted supersession. Outside
   *  `totalActive` and outside every percentage; every surface that renders a
   *  coverage figure renders this beside it (ac-11). */
  superseded: number;
  /** spec-566 dec-7 — times the done-gate was overridden on this Spec (ac-22). */
  overrides: number;
  /** spec-566 dec-9 — times this closed Spec was reopened (t-8). */
  reopens: number;
  /** spec-583 dec-5 point 7 — live criteria revised in place and not re-proven. */
  revised: number;
}

export interface Doc {
  id: string;
  handle: string;
  title: string;
  docType: string;
  status: DocStatus;
  /** See DocSummary.creator — same null-cases apply. */
  creator?: DocSummaryCreator | null;
  createdAt: string;
  statusChangedAt: string;
  /**
   * Timestamp of the last narrative consolidation (doc-12 t-1 column). NULL =
   * never consolidated. Spec-only — non-spec docTypes leave it null.
   * Surfaced here so the React UI's "Refresh Spec" button (t-11) can
   * compute staleness against the existing decisions list without a second
   * round-trip.
   */
  narrativeLastConsolidatedAt?: string | null;
  /**
   * spec-409 — the code-grounded flag + provenance. `groundedInCode` is the
   * persisted boolean; `groundedAt`/`groundedByName` are the who/when stamped at
   * grounding (denormalised). `groundedStale` is computed server-side at read
   * time (a decision/AC changed since groundedAt). The CodeGroundedBadge reads
   * these to render grounded / stale / not-grounded on the Spec page.
   */
  groundedInCode?: boolean;
  groundedAt?: string | null;
  groundedByName?: string | null;
  groundedStale?: boolean;
  /**
   * spec-566 dec-7 (ac-22) — how many times this Spec's done-gate was
   * overridden. Carried on the doc payload so the four coverage surfaces that
   * render from AC ROWS can show it beside their figures; the AcHealth-shaped
   * surfaces read `acHealth.overrides` instead. Optional for payload tolerance.
   */
  gateOverrides?: number;
  /** spec-566 dec-9 (t-8) — reopens on this Spec, carried alongside
   *  `gateOverrides` for the same four row-fed coverage surfaces. */
  reopens?: number;
  /**
   * spec-535 — the sensitivity flag + who to contact. `sensitive` is the
   * persisted boolean; `sensitiveByName` is the display snapshot denormalised at
   * write (std-32), so a rename cannot rewrite it. Whoever raised the flag IS the
   * contact (dec-2) — there is no separate steward field, and no reason field
   * (dec-1: this Memex is public read-only). Two surfaces read these: the byline
   * control that sets them (write access only) and the title banner that warns
   * (everyone). Optional so pre-spec-535 fixtures building a bare `Doc` keep
   * type-checking; a missing value means not flagged.
   */
  sensitive?: boolean;
  sensitiveByName?: string | null;
  /**
   * spec-448 t-1 (document versioning): the doc's current (uncut) working
   * version — starts at 1 and is bumped by the versioning service whenever a
   * version is cut (createVersion) or restored (rollbackVersion). Optional
   * here so pre-spec-448 test fixtures that build a bare `Doc`/`DocWithGraph`
   * without this field keep type-checking; a missing value is treated as `1`
   * (never-versioned) by any UI that reads it — e.g. the version badge (ac-16).
   */
  version?: number;
  /**
   * spec-521 dec-5 (ac-14) — the supersession relationship, resolved server-side to
   * HANDLES (std-10: no UUIDs cross this boundary).
   *   supersededByHandle — the successor, when this Spec has been superseded.
   *   replacesHandles    — every Spec this one replaced; the mirror renders ONE line
   *                        however many there are. Empty is the common case.
   * Both are DISPLAY-ONLY on the web (dec-4): nothing in the UI writes them, and
   * supersession is recorded exclusively through the MCP tool.
   * Optional so pre-spec-521 fixtures building a bare `Doc` keep type-checking.
   */
  supersededByHandle?: string | null;
  replacesHandles?: string[];
  supersededAt?: string | null;
  supersessionNote?: string | null;
  sections: DocSection[];
}

export interface DocSection {
  id: string;
  sectionType: string;
  title: string | null;
  content: string;
  seq: number;
  createdAt: string;
  updatedAt: string;
  // Parent doc id — used by Standard.tsx to scope bare-handle decision/task
  // resolution per b-42 t-2. Server returns it on the GET /docs/:id response;
  // optional here for legacy payloads that pre-date the b-42 addition.
  docId?: string;
}

// Per t-1 / t-4 / t-15: comments carry a typed taxonomy (12 values, see Section 7
// of doc-10), a `source` indicating whether a human or the agent posted the comment,
// and optional cross-reference fields (`referenceType` + `referenceId`) used by
// `cross_reference` comments to point at another primitive. All four are optional in
// the React UI's view of a Comment because legacy / not-yet-migrated payloads from
// before t-1 may omit them — treat undefined as `discussion` / `human`.
export const COMMENT_TYPES = [
  'discussion',
  'plan',
  'progress',
  'issue',
  'deferred',
  'cross_reference',
  'question',
  'review',
  'readiness_check',
  'approval',
  'plan_revision',
  'drift',
] as const;
export type CommentType = typeof COMMENT_TYPES[number];

export const COMMENT_SOURCES = ['human', 'agent'] as const;
export type CommentSource = typeof COMMENT_SOURCES[number];

export const COMMENT_REFERENCE_TYPES = [
  'task',
  'spec',
  'decision',
  'standard',
] as const;
export type CommentReferenceType = typeof COMMENT_REFERENCE_TYPES[number];

// spec-100 (geo-comments): a system-authored action button on a comment.
export interface CommentAction {
  label: string;
  kind: string;
  prompt?: string;
}

export interface Comment {
  id: string;
  /** Per-doc sequence — mints the `c-{seq}` handle used for deep-link URLs. */
  seq?: number;
  sectionId: string | null;
  decisionId: string | null;
  taskId: string | null;
  authorName: string;
  content: string;
  resolution: string | null;
  resolvedAt: string | null;
  createdAt: string;
  /** Typed-comment taxonomy (per Section 7). Optional — legacy rows default to `discussion`. */
  commentType?: CommentType;
  /** Server-stamped at write time. Optional for legacy rows; treat undefined as `human`. */
  source?: CommentSource;
  /** Author's user id — used to gate "delete your own comment". */
  authorUserId?: string | null;
  /** Cross-reference target type (e.g. `decision`, `standard`). */
  referenceType?: CommentReferenceType | null;
  /** Cross-reference target id (UUID or handle). */
  referenceId?: string | null;
  /** Parent doc id — used by CommentTray to scope bare-handle resolution per b-42 t-2. */
  docId?: string;
  /** spec-100: snapshot of the anchored text at creation. null/undefined => floating. */
  anchorSnippet?: string | null;
  /** spec-100: reserved attention-routing audience; v0 is always 'all'. */
  audience?: 'all' | string[];
  /** spec-100: system-authored action buttons (Address/Dismiss). */
  actions?: CommentAction[] | null;
  /** spec-320 (dec-2): the single owner of this comment, if assigned. The
   *  open→resolved lifecycle is the comment's own resolved_at; resolving closes
   *  the assignment. The assignee is also a mention (assignee ⊆ mentions). */
  assigneeUserId?: string | null;
  /** spec-320: WHO assigned + WHEN (std-32), for the assignment byline. */
  assignedBy?: string | null;
  assignedAt?: string | null;
}

export type CommentTargetType = 'section' | 'decision' | 'task';

export interface SectionComments {
  section: DocSection;
  comments: Comment[];
}

export interface DecisionComments {
  decision: Decision;
  comments: Comment[];
}

export interface TaskComments {
  task: Task;
  comments: Comment[];
}

/** spec-605 t-4: comments attached to one of the Spec's acceptance criteria. */
export interface AcComments {
  ac: { id: string; seq: number; statement: string };
  comments: Comment[];
}

export interface DocCommentsResult {
  sections: SectionComments[];
  decisions: DecisionComments[];
  tasks: TaskComments[];
  /** Absent from servers that predate it, so readers default it to none. */
  acs?: AcComments[];
}

// Per t-1 / dec-8 / dec-21: decisions can carry structured `options` (JSONB
// `Array<{label, trade_offs}>`) plus a `chosenOptionIndex` set when a
// resolution picks one of those options. Status was extended in t-1 to four
// values — `candidate` and `rejected` are added on top of the original
// `open`/`resolved` pair to support the agent-extraction workflow (t-5/t-9)
// and the candidate review UI (t-16). Snake-case `trade_offs` matches the
// wire format from dec-8 — don't camelCase it.
export interface DecisionOption {
  label: string;
  trade_offs: string;
}

export type DecisionStatus = 'open' | 'resolved' | 'candidate' | 'rejected';

// Provenance of who created the decision — 'human' for direct REST/UI authoring,
// 'agent' for per-turn extraction via proposeDecision (t-9 / t-12). Persisted on
// the row from t-20 W-B / 0027_v2_deferral_fixes. Optional in this view because
// pre-migration payloads (replayed from old test fixtures) may omit it; treat
// undefined as 'human'.
export type DecisionSource = 'human' | 'agent';

export interface Decision {
  id: string;
  docId: string;
  seq: number;
  title: string;
  context: string | null;
  status: DecisionStatus;
  resolution: string | null;
  resolvedAt: string | null;
  createdAt: string;
  options: DecisionOption[] | null;
  chosenOptionIndex: number | null;
  source?: DecisionSource;
  /** spec-423 (dec-7): the facet keys this decision's ballot marked true, rendered
   *  as pills. Optional — legacy / partial payloads omit it; defaults to []. */
  facetKeys?: string[];
}

export interface AcceptanceCriterion {
  description: string;
  done: boolean;
}

export interface Task {
  id: string;
  docId: string;
  seq: number;
  title: string;
  description: string;
  acceptanceCriteria: AcceptanceCriterion[];
  sectionRef: string | null;
  status: 'not_started' | 'in_progress' | 'complete';
  blocked: boolean;
  blockedByDecisions: Decision[];
  blockedByTasks: Task[];
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  /** Set when the task has a linked execution plan document. Used by t-19 W4
   *  graph view to mark such nodes visually. Optional because legacy / partial
   *  payloads may omit it. */
  executionPlanDocId?: string | null;
  /** spec-423 (dec-7): the facet keys this task's ballot marked true, rendered as
   *  pills. Optional — legacy / partial payloads omit it; defaults to []. */
  facetKeys?: string[];
  /** spec-579: the Spec's ACs this task is recorded as serving (task_satisfies_ac), and their seqs. */
  servesAcIds: string[];
  servesAcSeqs: number[];
  /** spec-578 t-5: EVERY task this one depends on, finished or not (blockedByTasks keeps
   *  only the unfinished ones). */
  dependsOnTaskIds: string[];
}

// ── Issues (spec-112) ──
// An Issue is a bug or a todo raised against a Spec as a whole — any phase, no
// anchor (ac-1). Mirrors the server `Issue` row (db/schema.ts). The per-Spec
// handle is `issue-N` (seq); the issue-N space is independent of ac/task/decision seqs.
export type IssueType = 'bug' | 'todo';
export type IssueStatus = 'open' | 'converted' | 'resolved' | 'wont_fix';
export type IssueSource = 'human' | 'agent';

export interface Issue {
  id: string;
  docId: string;
  seq: number;
  title: string;
  body: string;
  type: IssueType;
  severity: string | null;
  status: IssueStatus;
  source: IssueSource;
  satisfyingTaskId: string | null;
  promotedDocId: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── Memex-level Issues feed (spec-158 t-3/t-4) ──
// One flat row from GET /api/<ns>/<mx>/issues-list: the open issue's own fields
// plus its parent Spec's metadata, enough for the Issues page to group under the
// Spec without a second lookup. Mirrors the server `MemexIssueRow` (services/
// issues-list.ts) — `createdAt` arrives as an ISO string over the wire. The
// canonical `issue-N` handle is derived client-side from `seq`.
export interface MemexIssue {
  id: string;
  seq: number;
  type: IssueType;
  title: string;
  status: string;
  createdAt: string;
  spec: {
    docId: string;
    handle: string;
    title: string;
    status: string;
  };
}

/**
 * spec-448 t-5 (ac-39): the viewer's catch-up state for THIS doc, attached to
 * the GET /docs/:id payload. `hasCatchUp` is true only when a `doc_views` row
 * exists AND its `lastViewedVersion` is behind the doc's current `version` —
 * computed server-side BEFORE that same call advances the marker (see
 * routes/documents.ts), so it reflects what the viewer was behind on, not the
 * just-stamped state. A first-time viewer (no row) and an already-current
 * viewer both resolve to `hasCatchUp: false` (ac-41).
 */
export interface CatchUpInfo {
  hasCatchUp: boolean;
  /** The version the viewer last saw, set only when hasCatchUp is true. */
  fromVersion: number | null;
  /** The raw marker value regardless of hasCatchUp, or null if never viewed. */
  lastViewedVersion: number | null;
}

export interface DocWithGraph extends Doc {
  decisions: Decision[];
  tasks: Task[];
  /**
   * The doc's current tags (spec-136 t-4), ordered scope-then-value by the
   * server. GET /api/docs/:id returns this unconditionally alongside
   * decisions/tasks. Optional only for forward/backward payload tolerance.
   */
  tags?: Tag[];
  /** spec-634: see DocSummary.memexDefault. */
  memexDefault?: boolean;
  /** spec-669: a Standard's short name and plain-language sentence; null until written. */
  shortName?: string | null;
  plainSummary?: string | null;
  /**
   * spec-448 t-5 (ac-39): the viewer's catch-up state. Optional so
   * pre-spec-448 test fixtures that build a bare `DocWithGraph` keep
   * type-checking; the CatchUpDialog gate treats a missing/absent value the
   * same as `hasCatchUp: false`.
   */
  catchUp?: CatchUpInfo;
  /**
   * spec-589 t-7 (dec-2, dec-4) — the pause, for the Spec page's paused banner
   * ("Paused by {pausedByName} on {pausedLatestAt}: {pauseReason}"). Same meaning as
   * on `DocSummary`: `pausedAt` (ISO-8601) is the start of the open pause;
   * `pausedByName`, `pauseReason` and `pausedLatestAt` are the latest pause record's,
   * resolved server-side only while the Spec is paused; all null otherwise. The
   * reason is user text: render it as text. Optional so fixtures building a bare
   * `DocWithGraph` keep type-checking.
   */
  pausedAt?: string | null;
  pausedByName?: string | null;
  pauseReason?: string | null;
  pausedLatestAt?: string | null;
  /**
   * spec-664 (dec-1) — the Draft flag beside the phase, as on `DocSummary`: `draftAt`
   * (ISO-8601) while marked as draft, and who marked it. Null when not a draft.
   * GET /docs/:id spreads the whole row, so both ride along. Optional for fixtures.
   */
  draftAt?: string | null;
  draftByName?: string | null;
  /**
   * spec-589 t-9 — the archive column, which rides along on the row `getDoc` spreads.
   * GET /docs/:id 404s an archived doc today, so a Spec page sees null in practice;
   * declared so the page's Pause… gate (the server refuses to pause an archived Spec)
   * holds if a page ever opts in to reading archived docs. Optional for fixtures.
   */
  archivedAt?: string | null;
}

// Mirrors PlanReadinessEntry from the server (services/execution_plans.ts).
// Returned by POST /api/execution-plans/readiness; consumed by TaskPanel to
// derive the per-task plan badge via derivePlanBadgeState (ExecutionPlanModal).
export interface PlanReadinessEntry {
  taskId: string;
  executionPlanDocId: string | null;
  planStatus: string | null;
  readinessContent: string | null;
}

// ── Chat types ──

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool_status' | 'ui_tool';
  id: string;
  content: string;
  toolName?: string;
  toolId?: string;
  toolInput?: Record<string, unknown>;
  timestamp: Date;
}

export interface ContextChip {
  // spec-112 c-1 (ratified): clicking an Issue row sets a minimal
  // {type:'issue', id, label:'issue-N — title'} chip. The agent fetches detail via
  // get_issue — NO richer payload travels through the chip (it reuses the same
  // [Focus: <label>] prefix + ChatContext store as every other chip kind).
  // spec-143 dec-3: clicking a Drift Inbox row sets a minimal
  // {type:'drift_item', id:<commentId>, label:'Drift on std-N …'} chip — the
  // same affordance as a section click, focusing the drift agent on that item.
  type: 'section' | 'decision' | 'task' | 'ac' | 'issue' | 'drift_item';
  id: string;
  label: string;
}

export type AgentEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'tool_start'; toolName: string; toolId: string }
  | { type: 'tool_result'; toolId: string; result: string }
  | { type: 'ui_tool'; toolName: string; toolId: string; input: Record<string, unknown> }
  | { type: 'error'; message: string }
  | { type: 'done'; conversationId?: string };

// Kind-aware home payload from GET /api/namespaces/:namespaceId/home (doc-19 t-4).
export type NamespaceHomeResponse =
  | {
      kind: 'org';
      org: { id: string; name: string; slug: string };
      memexes: Array<{ id: string; slug: string; name: string; lastActivityAt: string }>;
      memberCount: number;
      currentRole: 'member' | 'administrator';
    }
  | {
      kind: 'personal';
      memex: { id: string; slug: string; name: string } | null;
    };

export interface MemexDto {
  id: string;
  namespaceId: string;
  slug: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}
