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
// spec-608 t-7 (dec-4): the helper reads "Every change since Start, with who, when and why":
// the list now carries AC removals and need edits as well as Specs.
//
// t-31 item 29: a ruled list as in the prototype, not a boxed card: no outer border, each
// entry a row under a thin rule (ScopeChangeEntry), under t-30's section heading.
//
// spec-593 (dec-6; Design & UX § Scope changes list): beside the heading, a toggle "All
// changes" / "Needs a reason (N)" — N is the milestone read's pendingReasonCount, so it
// stays live with the page's refetch (std-8) — hidden while nothing is pending. On, the
// list reads only pending changes (useScopeHistory). A show request (the banner's "Show
// them", `showPending`) scrolls here, focuses the heading and turns the filter on. When the
// count reaches zero with the filter on, the list falls back to all changes, focus stays
// on the entry just explained, and the live region says so (ac-29).

import { useEffect, useRef, useState } from 'react';
import {
  addScopeChangeReason,
  SCOPE_REASON_EXISTS_CODE,
  type MilestoneDetail,
  type MilestoneHistoryEvent,
} from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';
import { filterChipClassName } from '../../../../ui/filterChip';
import { SectionHeading } from '../../SectionHeading';
import { AddReasonDialog } from './AddReasonDialog';
import { ScopeChangeEntry } from './ScopeChangeEntry';
import { useScopeHistory, type ScopeHistory } from './useScopeHistory';

export interface ScopeChangesProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  onChanged: () => void;
  /** spec-593: show the changes needing a reason (the banner's "Show them"); cleared through onPendingShown. */
  showPending?: boolean;
  onPendingShown?: () => void;
}

/** The section heading's id: the banner's "Show them" lands here. */
export const SCOPE_CHANGES_HEADING_ID = 'milestone-scope-heading';

const ALREADY_GIVEN = 'Someone already added a reason to that change.';
const NOW_SHOWN = 'The list now shows theirs.';
const ALL_EXPLAINED = 'Every change now has a reason. Showing all changes.';

interface Adding {
  event: MilestoneHistoryEvent;
  what: string;
}

/** Scroll to the section and focus its heading (made focusable for it, as a skip target). */
function focusHeading() {
  const heading = document.getElementById(SCOPE_CHANGES_HEADING_ID);
  if (!heading) return;
  heading.setAttribute('tabindex', '-1');
  heading.scrollIntoView?.({ block: 'start' });
  heading.focus();
}

/** "All changes" / "Needs a reason (N)", beside the heading. */
function FilterToggle({ history, count }: { history: ScopeHistory; count: number }) {
  const options = [
    { value: 'all', label: 'All changes' },
    { value: 'pending', label: `Needs a reason (${count})` },
  ] as const;
  return (
    <div role="group" aria-label="Show" data-testid="milestone-scope-filter" className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={history.filter === o.value}
          onClick={() => history.setFilter(o.value)}
          className={filterChipClassName(history.filter === o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The filter's two moments (spec-593): a show request turns it on, and the count reaching
 * zero while it is on falls back to all changes (`fellBack` says so and places focus).
 */
function usePendingFilter(
  history: ScopeHistory,
  count: number,
  request: { showPending: boolean; onPendingShown?: () => void },
  fellBack: () => void,
) {
  const { showPending, onPendingShown } = request;
  const latest = useRef({ history, count, onPendingShown, fellBack });
  useEffect(() => {
    latest.current = { history, count, onPendingShown, fellBack };
  });

  useEffect(() => {
    if (!showPending) return;
    const now = latest.current;
    now.onPendingShown?.();
    if (now.count > 0) now.history.setFilter('pending');
    focusHeading();
  }, [showPending]);

  useEffect(() => {
    if (history.filter !== 'pending' || count > 0) return;
    latest.current.history.setFilter('all');
    latest.current.fellBack();
  }, [history.filter, count]);
}

export function ScopeChanges({ milestone, canWrite, onChanged, showPending = false, onPendingShown }: ScopeChangesProps) {
  const history = useScopeHistory(milestone);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [focusId, setFocusId] = useState<string | null>(null);
  const explainedRef = useRef<string | null>(null);
  const count = milestone.pendingReasonCount;

  usePendingFilter(history, count, { showPending, onPendingShown }, () => {
    setAnnouncement(ALL_EXPLAINED);
    // Focus stays on the entry just explained, now shown among all changes.
    if (explainedRef.current) setFocusId(explainedRef.current);
  });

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
      explainedRef.current = event.id;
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
    <section aria-labelledby={SCOPE_CHANGES_HEADING_ID} className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <SectionHeading
          id={SCOPE_CHANGES_HEADING_ID}
          helper="Every change since Start, with who, when and why"
          helperTestId="milestone-scope-changes-helper"
        >
          Scope changes
        </SectionHeading>
        {count > 0 && <FilterToggle history={history} count={count} />}
      </div>
      {notice && (
        <p role="status" data-testid="milestone-scope-changes-notice" className="text-sm text-secondary">
          {notice}
        </p>
      )}
      {history.events.length === 0 ? (
        <p data-testid="milestone-scope-changes-empty" className="text-sm text-muted">
          {history.filter === 'all' ? 'No changes recorded yet.' : history.loading ? 'Loading…' : 'No changes need a reason.'}
        </p>
      ) : (
        <ol
          aria-labelledby={SCOPE_CHANGES_HEADING_ID}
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
