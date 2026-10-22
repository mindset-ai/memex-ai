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

const CHANGED: Partial<Record<MilestoneHistoryEvent['kind'], string>> = {
  stage_changed: 'Stage',
  rank_changed: 'Rank',
  target_changed: 'Target',
  owner_changed: 'Owner',
  assignees_changed: 'Assignees',
};

/** How a spec_archived row's archive was made: 'wont_do' at sign-off, else the generic archive. */
function archivedVia(e: MilestoneHistoryEvent): string | null {
  const to = e.toValue as { via?: unknown } | null;
  return typeof to?.via === 'string' ? to.via : null;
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
    default: {
      const what = CHANGED[e.kind] ?? e.kind.replace(/_/g, ' ');
      return `${what} changed from ${describe(e.fromValue)} to ${describe(e.toValue)}`;
    }
  }
}

/** When it happened, as a date. */
export function whenText(iso: string): string {
  return formatDate(iso);
}

/** A Spec joining or leaving, recorded without a reason: one that can be given one later (dec-15). */
export function needsReason(e: MilestoneHistoryEvent): boolean {
  return (e.kind === 'spec_joined' || e.kind === 'spec_left') && !e.reason;
}
