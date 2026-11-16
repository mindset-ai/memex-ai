// spec-590 t-17 — one history event as words on the Scope changes list (ac-8): which
// Spec joined or left, or what changed from what to what. The REST history read returns
// the raw event (kind, from/to values, the std-32 actor snapshot); these words mirror
// the MCP history line (agent/handlers/milestone-reads.ts eventDetail), so people and
// agents read the same record: people by name, positions as #N, never an id.

// Stage names come from the one shared stage list (spec-591, std-50), as the stage bar's do.
import { milestoneStageLabel } from '@memex/shared';
import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { formatDate } from '../../../../../utils/format';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A `YYYY-MM-DD` target as "30 Oct 2026": a calendar date (GMT, dec-6), never shifted by a time zone. */
function calendarDate(value: string): string {
  const m = CALENDAR_DATE.exec(value);
  if (!m) return value;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : value;
}

/** A history value as words. */
function describe(value: unknown): string {
  if (value === null || value === undefined) return 'none';
  if (typeof value === 'string') return calendarDate(value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.length > 0 ? value.map(describe).join(', ') : 'nobody';
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.name === 'string') return v.name;
    if (typeof v.position === 'number') return `#${v.position}`;
    if (typeof v.stage === 'string') return milestoneStageLabel(v.stage);
  }
  return '—';
}

type ChangedKind = 'stage_changed' | 'rank_changed' | 'target_changed' | 'owner_changed' | 'assignees_changed';

const CHANGED: Record<ChangedKind, string> = {
  stage_changed: 'Stage',
  rank_changed: 'Rank',
  target_changed: 'Target',
  owner_changed: 'Owner',
  assignees_changed: 'Assignees',
};

/** "Target changed from 30 Oct 2026 to 14 Nov 2026". */
function changedText(kind: ChangedKind, e: MilestoneHistoryEvent): string {
  return `${CHANGED[kind]} changed from ${describe(e.fromValue)} to ${describe(e.toValue)}`;
}

/** The milestone AC an acceptance row names ("ac-3"), from the values it holds. */
function acOf(value: unknown): string {
  const ac = (value as { ac?: unknown } | null)?.ac;
  return typeof ac === 'string' ? ac : 'a milestone AC';
}

/**
 * spec-608 dec-2: the AC an ac_removed row names — its to_value (`{ ac, seq, status }`), or
 * the from_value it keeps of the AC as it stood.
 */
export function removedAcOf(e: MilestoneHistoryEvent): string {
  const to = (e.toValue as { ac?: unknown } | null)?.ac;
  return typeof to === 'string' ? to : acOf(e.fromValue);
}

/** spec-608 dec-4: the need section a need_edited row names (`{ sectionId, title, action }`). */
function needSectionOf(e: MilestoneHistoryEvent): string {
  const title = (e.toValue as { title?: unknown } | null)?.title;
  return typeof title === 'string' && title.trim().length > 0 ? title : 'a section';
}

/** An ac_accepted row: "Milestone AC ac-3 accepted", and its exception when it has one. */
function acceptedText(e: MilestoneHistoryEvent): string {
  const exception = (e.toValue as { exception?: unknown } | null)?.exception;
  const withException = typeof exception === 'string' && exception.length > 0 ? ` with an exception: ${exception}` : '';
  return `Milestone AC ${acOf(e.toValue)} accepted${withException}`;
}

/**
 * What an issue_settled row says the issue became (settle-issue.ts's Settlement), and what
 * of a new Spec did not happen (dec-12, std-53): "won't fix", "→ t-7", "→ spec-9 in ms-3".
 * The won't-fix reason is the row's own `reason`, on the entry's Reason line.
 */
function settledOutcome(value: unknown): string {
  const v = (value ?? {}) as { action?: unknown; task?: unknown; spec?: unknown; milestone?: unknown; tagged?: unknown; linked?: unknown };
  if (v.action === 'task') return `→ ${typeof v.task === 'string' ? v.task : 'a task'}`;
  if (v.action !== 'spec') return "won't fix";
  const spec = typeof v.spec === 'string' ? v.spec : 'a new Spec';
  const milestone = typeof v.milestone === 'string' ? v.milestone : null;
  const where = milestone === null ? '' : v.tagged === false ? ` (not tagged to ${milestone})` : ` in ${milestone}`;
  const unlinked = v.linked === false ? ' (issue not linked)' : '';
  return `→ ${spec}${where}${unlinked}`;
}

/** "issue-2 on spec-4 settled: → t-7". */
function settledText(e: MilestoneHistoryEvent): string {
  const issue = (e.toValue as { issue?: unknown } | null)?.issue;
  const on = e.specHandle ? ` on ${e.specHandle}` : '';
  return `${typeof issue === 'string' ? issue : 'An issue'}${on} settled: ${settledOutcome(e.toValue)}`;
}

/** How a spec_archived row's archive was made: 'wont_do' at sign-off, else the generic archive. */
function archivedVia(e: MilestoneHistoryEvent): string | null {
  const to = e.toValue as { via?: unknown } | null;
  return typeof to?.via === 'string' ? to.via : null;
}

/** The handles a pause row's to_value names (`{ specs: [...] }`); [] for anything else. */
function pausedSpecsOf(value: unknown): string[] {
  const specs = (value as { specs?: unknown } | null)?.specs;
  return Array.isArray(specs) ? specs.filter((s): s is string => typeof s === 'string') : [];
}

/**
 * "Paused by Mira: <reason> · with spec-433, spec-434" / "Unpaused by Rowan: <reason>". The
 * person is named whether they acted on the page or through their coding agent, as every
 * other line here; the channel is recorded on the row (std-32), never shown. A pause row
 * always has a reason (the 0175 CHECK); the Specs part appears only when some were acted on.
 */
function pauseText(kind: 'paused' | 'unpaused', e: MilestoneHistoryEvent): string {
  const verb = kind === 'paused' ? 'Paused' : 'Unpaused';
  const why = e.reason ? `: ${e.reason}` : '';
  const specs = pausedSpecsOf(e.toValue);
  const withSpecs = specs.length > 0 ? ` · with ${specs.join(', ')}` : '';
  return `${verb} by ${e.actorName ?? 'someone'}${why}${withSpecs}`;
}

/**
 * spec-592 t-9: an entry whose words already name who acted and why (a pause or unpause),
 * so the ledger entry shows no separate "by" and "Reason" lines under it.
 */
export function speaksForItself(e: MilestoneHistoryEvent): boolean {
  return e.kind === 'paused' || e.kind === 'unpaused';
}

/** What happened: "spec-12 joined the milestone", "Target changed from 30 Oct 2026 to 14 Nov 2026", … */
export function eventText(e: MilestoneHistoryEvent): string {
  switch (e.kind) {
    case 'created': {
      // As the MCP history line words it (milestone-reads.ts eventDetail): the title and tag.
      const to = (e.toValue ?? {}) as { title?: unknown; tag?: unknown };
      return typeof to.title === 'string'
        ? `Milestone created "${to.title}", tag ${describe(to.tag)}`
        : 'Milestone created';
    }
    case 'started':
      return 'Milestone started; the original plan was recorded';
    case 'archived':
      return 'Milestone archived';
    case 'spec_joined':
    case 'spec_left':
      return `${e.specHandle ?? 'A deleted Spec'} ${e.kind === 'spec_joined' ? 'joined' : 'left'} the milestone`;
    // spec-591 dec-8: a member Spec archived by any route (won't do at sign-off is an archive
    // marked so), or restored, which makes it a member again. The reason shows beside it.
    case 'spec_archived':
      return `${e.specHandle ?? 'A deleted Spec'} archived${archivedVia(e) === 'wont_do' ? " (won't do)" : ''}`;
    case 'spec_restored':
      return `${e.specHandle ?? 'A deleted Spec'} restored, a member again`;
    case 'stage_changed':
    case 'rank_changed':
    case 'target_changed':
    case 'owner_changed':
    case 'assignees_changed':
      return changedText(e.kind, e);
    // spec-591 dec-8: acceptance, its withdrawal (from_value keeps what it cleared), and an
    // issue settled at sign-off, as the MCP history line words them.
    case 'ac_accepted':
      return acceptedText(e);
    case 'ac_acceptance_withdrawn':
      return `Milestone AC ${acOf(e.fromValue)} acceptance withdrawn`;
    case 'issue_settled':
      return settledText(e);
    // spec-592 t-9 (Design & UX § Pausing a milestone, "History"; ac-26): one line naming who,
    // why and the Specs acted on with it. spec_phase_changed rows never reach the page (the
    // history reads leave them out, spec-592 t-2); its words keep this switch exhaustive.
    case 'paused':
    case 'unpaused':
      return pauseText(e.kind, e);
    case 'spec_phase_changed':
      return `${e.specHandle ?? 'A deleted Spec'} changed phase`;
    // spec-608 t-7 (dec-1, dec-4; the owner's words): "ac-11 was removed", who and the reason
    // on the entry's own lines; "Need edited: Who it's for" (the section, never its text).
    case 'ac_removed':
      return `${removedAcOf(e)} was removed`;
    case 'need_edited':
      return `Need edited: ${needSectionOf(e)}`;
    // spec-599 dec-5: restored in the stage it was archived in (to_value.stage); the reason
    // shows on the entry's own line.
    case 'restored':
      return `Milestone restored in ${describe(e.toValue)}`;
    default: {
      // Every kind has a case above (tsc refuses a new one without); a kind the server adds
      // before this client knows it reads as its own words, never as a change of nothing.
      const unknown: never = e.kind;
      return String(unknown).replace(/_/g, ' ');
    }
  }
}

/** When it happened, as a date. */
export function whenText(iso: string): string {
  return formatDate(iso);
}

/**
 * A change that still needs a reason: the server says so (`pending`, spec-593 dec-4), and no
 * reason has reached this copy since. This replaces spec-590's rule (every reason-less join
 * or leave): a change before Start, a leave cancelled by a rejoin and the join side of a move
 * are reason-less but ask for nothing, and only the server can tell them apart.
 */
export function needsReason(e: MilestoneHistoryEvent): boolean {
  return e.pending && !e.reason;
}
