// spec-590 t-17 / t-25 — one entry on the Scope changes list: what happened, who and
// when (the std-32 actor snapshot), and the reason where there is one. A reason added
// later says by whom and when (dec-16: `reasonAddedByName`, `reasonAddedAt`); the "by"
// line stays the scope change's own actor. A reason-less join or leave offers
// "Add reason" to writers (dec-15). Reasons are plain text, never markdown.
//
// t-31 item 29: a ruled row as in the prototype's ledger: the date in a narrow left
// column, the sentence beside it with who, the reason and Add reason under it. A joining
// or leaving Spec's handle is set in mono; the words are still eventText's, unchanged.

import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { eventText, needsReason, speaksForItself, whenText } from './historyText';

export interface ScopeChangeEntryProps {
  event: MilestoneHistoryEvent;
  canWrite: boolean;
  onAddReason: (event: MilestoneHistoryEvent, what: string) => void;
}

/** eventText's words, with a joining or leaving Spec's handle (which leads them) in mono. */
function What({ event, text }: { event: MilestoneHistoryEvent; text: string }) {
  const handle = event.kind === 'spec_joined' || event.kind === 'spec_left' ? event.specHandle : null;
  if (!handle || !text.startsWith(handle)) return <>{text}</>;
  return (
    <>
      <span className="font-mono">{handle}</span>
      {text.slice(handle.length)}
    </>
  );
}

export function ScopeChangeEntry({ event, canWrite, onAddReason }: ScopeChangeEntryProps) {
  const what = eventText(event);
  // spec-592 t-9: a pause line already names who and why ("Paused by …: <reason>"), so
  // neither is repeated under it.
  const ownLine = speaksForItself(event);
  return (
    <li
      data-testid="milestone-scope-change"
      data-kind={event.kind}
      data-event-id={event.id}
      tabIndex={-1}
      className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 py-2 border-b border-edge-subtle focus:outline-2 focus:outline-accent"
    >
      <span data-testid="milestone-scope-change-date" className="pt-0.5 text-xs text-muted tabular-nums">
        <time dateTime={event.createdAt}>{whenText(event.createdAt)}</time>
      </span>
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span data-testid="milestone-scope-change-what" className="text-sm text-primary">
            <What event={event} text={what} />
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
        {!ownLine && <p className="text-xs text-muted">by {event.actorName ?? 'someone'}</p>}
        {event.reason && !ownLine && (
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
      </div>
    </li>
  );
}
