// spec-590 t-17 / t-25 — one entry on the Scope changes list: what happened, who and
// when (the std-32 actor snapshot), and the reason where there is one. A reason added
// later says by whom and when (dec-16: `reasonAddedByName`, `reasonAddedAt`); the "by"
// line stays the scope change's own actor. A reason-less join or leave offers
// "Add reason" to writers (dec-15). Reasons are plain text, never markdown.

import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { eventText, needsReason, whenText } from './historyText';

export interface ScopeChangeEntryProps {
  event: MilestoneHistoryEvent;
  canWrite: boolean;
  onAddReason: (event: MilestoneHistoryEvent, what: string) => void;
}

export function ScopeChangeEntry({ event, canWrite, onAddReason }: ScopeChangeEntryProps) {
  const what = eventText(event);
  return (
    <li
      data-testid="milestone-scope-change"
      data-kind={event.kind}
      data-event-id={event.id}
      tabIndex={-1}
      className="px-3 py-2 border-b border-edge-subtle last:border-b-0 space-y-0.5 focus:outline-2 focus:outline-accent"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span data-testid="milestone-scope-change-what" className="text-sm text-primary">
          {what}
        </span>
        {canWrite && needsReason(event) && (
          <button
            type="button"
            aria-label={`Add reason: ${what}`}
            onClick={() => onAddReason(event, what)}
            className="text-xs font-medium text-accent hover:underline"
          >
            Add reason
          </button>
        )}
      </div>
      <p className="text-xs text-muted">
        by {event.actorName ?? 'someone'} · <time dateTime={event.createdAt}>{whenText(event.createdAt)}</time>
      </p>
      {event.reason && (
        <p data-testid="milestone-scope-change-reason" className="whitespace-pre-line text-xs text-secondary">
          Reason: {event.reason}
        </p>
      )}
      {event.reason && event.reasonAddedByName && event.reasonAddedAt && (
        <p data-testid="milestone-scope-change-reason-added" className="text-xs text-muted">
          added later by {event.reasonAddedByName},{' '}
          <time dateTime={event.reasonAddedAt}>{whenText(event.reasonAddedAt)}</time>
        </p>
      )}
    </li>
  );
}
