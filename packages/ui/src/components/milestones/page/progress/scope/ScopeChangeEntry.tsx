// spec-590 t-17 / t-25 — one entry on the Scope changes list: what happened, who and
// when (the std-32 actor snapshot), and the reason where there is one. A reason added
// later says by whom and when (dec-16: `reasonAddedByName`, `reasonAddedAt`); the "by"
// line stays the scope change's own actor. A reason-less join or leave offers
// "Add reason" to writers (dec-15). Reasons are plain text, never markdown.
//
// t-31 item 29: a ruled row as in the prototype's ledger: the date in a narrow left
// column, the sentence beside it with who, the reason and Add reason under it. A joining
// or leaving Spec's handle is set in mono; the words are still eventText's, unchanged.
//
// spec-593 (dec-6, Design & UX § Scope changes list): the Spec handle links to the Spec's
// page (std-10 path) while the Spec is still a document in this Memex (`specLinkable`, the
// server's word), so a person can open it and undo the change by hand; plain text once it
// moved away or was deleted. "Reason needed" and Add reason show only on a change the
// server marks pending (`needsReason`). A reason given over MCP says it came from a coding
// agent, read from the reason's own channel (std-34 cl-6) — never an MCP instruction.
//
// spec-608 t-7: an AC removal leads with its ac-N in mono ("ac-11 was removed"), with who
// and the reason under it; a need edit reads "Need edited: <section>" and, while the server
// marks it pending, "Reason needed" and Add reason, as a Spec's change does.

import { Link } from 'react-router-dom';
import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { tenantPath } from '../../../../../utils/tenantUrl';
import { eventText, needsReason, removedAcOf, speaksForItself, whenText } from './historyText';

export interface ScopeChangeEntryProps {
  event: MilestoneHistoryEvent;
  canWrite: boolean;
  onAddReason: (event: MilestoneHistoryEvent, what: string) => void;
}

/** The kinds whose words lead with the Spec that changed. */
const LEADS_WITH_SPEC: ReadonlySet<MilestoneHistoryEvent['kind']> = new Set([
  'spec_joined',
  'spec_left',
  'spec_archived',
  'spec_restored',
]);

/** The Spec's handle in mono: a link to its page while it is in this Memex, else plain text. */
function SpecHandle({ handle, linkable }: { handle: string; linkable: boolean }) {
  if (!linkable) return <span className="font-mono">{handle}</span>;
  return (
    <Link to={tenantPath(`/specs/${handle}`)} className="font-mono text-accent hover:underline">
      {handle}
    </Link>
  );
}

/**
 * eventText's words, with the handle that leads them in mono: a Spec's, linked where it can
 * be; a removed milestone AC's (spec-608 t-7), plain, as it has no page of its own.
 */
function What({ event, text }: { event: MilestoneHistoryEvent; text: string }) {
  if (event.kind === 'ac_removed') {
    const ac = removedAcOf(event);
    if (!text.startsWith(ac)) return <>{text}</>;
    return (
      <>
        <span className="font-mono">{ac}</span>
        {text.slice(ac.length)}
      </>
    );
  }
  const handle = LEADS_WITH_SPEC.has(event.kind) ? event.specHandle : null;
  if (!handle || !text.startsWith(handle)) return <>{text}</>;
  return (
    <>
      <SpecHandle handle={handle} linkable={event.specLinkable} />
      {text.slice(handle.length)}
    </>
  );
}

/** ", from a coding agent" when the reason was given over MCP (std-34 cl-6); nothing otherwise. */
function viaText(event: MilestoneHistoryEvent): string {
  return event.reasonAddedChannel === 'mcp' ? ', from a coding agent' : '';
}

export function ScopeChangeEntry({ event, canWrite, onAddReason }: ScopeChangeEntryProps) {
  const what = eventText(event);
  // spec-592 t-9: a pause line already names who and why ("Paused by …: <reason>"), so
  // neither is repeated under it.
  const ownLine = speaksForItself(event);
  const asks = needsReason(event);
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
          {canWrite && asks && (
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
        {asks && (
          <p data-testid="milestone-scope-change-reason-needed" className="text-xs text-status-warning-text/70">
            Reason needed
          </p>
        )}
        {!ownLine && <p className="text-xs text-muted">by {event.actorName ?? 'someone'}</p>}
        {event.reason && !ownLine && (
          <p data-testid="milestone-scope-change-reason" className="whitespace-pre-line text-xs text-secondary">
            Reason: {event.reason}
          </p>
        )}
        {event.reason && event.reasonAddedByName && event.reasonAddedAt && (
          <p data-testid="milestone-scope-change-reason-added" className="text-xs text-muted">
            added later by {event.reasonAddedByName}
            {viaText(event)},{' '}
            <time dateTime={event.reasonAddedAt}>{whenText(event.reasonAddedAt)}</time>
          </p>
        )}
      </div>
    </li>
  );
}
