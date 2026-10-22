// spec-590 t-17 / t-25 — the In progress view's Scope changes (Design & UX § In progress,
// S15, ac-8): the milestone's latest history, newest first — every Spec that joined or
// left (who, when, and the reason where one was given), plus stage, rank, target, owner
// and assignee changes — with Show more paging through the history route.
//
// t-25's UI half (ac-48): a join or leave recorded without a reason can be given one
// later, through addScopeChangeReason. On success the entry shows the reason and who
// added it at once, the change is announced, focus lands on the entry (its Add reason
// button is gone), and the milestone is read again. When someone else added a reason
// first (SCOPE_REASON_EXISTS_CODE) the dialog closes, the list is read again, and the
// page says so — visibly and through the live region — adding "The list now shows
// theirs." only when the re-read brought that change back with its reason.
//
// t-31 item 29: a ruled list as in the prototype, not a boxed card: no outer border, each
// entry a row under a thin rule (ScopeChangeEntry), under t-30's section heading.

import { useEffect, useState } from 'react';
import {
  addScopeChangeReason,
  SCOPE_REASON_EXISTS_CODE,
  type MilestoneDetail,
  type MilestoneHistoryEvent,
} from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';
import { SectionHeading } from '../../SectionHeading';
import { AddReasonDialog } from './AddReasonDialog';
import { ScopeChangeEntry } from './ScopeChangeEntry';
import { useScopeHistory } from './useScopeHistory';

export interface ScopeChangesProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  onChanged: () => void;
}

const ALREADY_GIVEN = 'Someone already added a reason to that change.';
const NOW_SHOWN = 'The list now shows theirs.';

interface Adding {
  event: MilestoneHistoryEvent;
  what: string;
}

export function ScopeChanges({ milestone, canWrite, onChanged }: ScopeChangesProps) {
  const history = useScopeHistory(milestone);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [focusId, setFocusId] = useState<string | null>(null);

  // After a reason is added its button is gone, so focus goes to the entry itself.
  useEffect(() => {
    if (!focusId) return;
    document.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(focusId)}"]`)?.focus();
    setFocusId(null);
  }, [focusId]);

  const add = async ({ event, what }: Adding, reason: string) => {
    setNotice(null);
    try {
      const out = await addScopeChangeReason(milestone.handle, event.id, reason);
      history.apply(out.event);
      setAdding(null);
      setAnnouncement(`Reason added: ${what}.`);
      setFocusId(event.id);
      onChanged();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === SCOPE_REASON_EXISTS_CODE)) throw err;
      setAdding(null);
      onChanged();
      // Say the list shows their reason only when the re-read actually brought it back.
      const reread = await history.refresh(event.id);
      const said = reread?.reason ? `${ALREADY_GIVEN} ${NOW_SHOWN}` : ALREADY_GIVEN;
      setNotice(said);
      setAnnouncement(said);
    }
  };

  return (
    <section aria-labelledby="milestone-scope-heading" className="space-y-3">
      <SectionHeading
        id="milestone-scope-heading"
        helper="Every Spec that joined, left or moved, with who, when and why"
        helperTestId="milestone-scope-changes-helper"
      >
        Scope changes
      </SectionHeading>
      {notice && (
        <p role="status" data-testid="milestone-scope-changes-notice" className="text-sm text-secondary">
          {notice}
        </p>
      )}
      {history.events.length === 0 ? (
        <p data-testid="milestone-scope-changes-empty" className="text-sm text-muted">
          No changes recorded yet.
        </p>
      ) : (
        <ol
          aria-labelledby="milestone-scope-heading"
          data-testid="milestone-scope-changes"
          className="text-sm"
        >
          {history.events.map((event) => (
            <ScopeChangeEntry
              key={event.id}
              event={event}
              canWrite={canWrite}
              onAddReason={(e, what) => setAdding({ event: e, what })}
            />
          ))}
        </ol>
      )}
      {history.error && (
        <p role="alert" data-testid="milestone-scope-changes-error" className="text-sm text-status-danger-text">
          {history.error}
        </p>
      )}
      {history.hasMore && (
        <button
          type="button"
          onClick={() => void history.showMore()}
          disabled={history.loading}
          className="text-sm font-medium text-accent hover:underline disabled:opacity-40"
        >
          Show more
        </button>
      )}
      <p role="status" aria-live="polite" data-testid="milestone-scope-announcer" className="sr-only">
        {announcement}
      </p>
      {adding && (
        <AddReasonDialog
          what={adding.what}
          onClose={() => setAdding(null)}
          onAdd={(reason) => add(adding, reason)}
        />
      )}
    </section>
  );
}
