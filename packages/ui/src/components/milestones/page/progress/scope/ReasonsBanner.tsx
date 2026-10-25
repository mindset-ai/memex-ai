// spec-593 (dec-4, dec-6; Design & UX § Milestone page banner) — the one banner at the top
// of the In progress and Sign off views while changes still need a reason: the count, that
// it stays until someone says why, and "Show them", which takes the reader to the Scope
// changes list with its "Needs a reason" filter on. One banner: no list, no per-change
// actions, and nothing asked at the moment of a change. The count is the milestone read's
// `pendingReasonCount`, so the banner goes as soon as the page's live refetch (std-8) reads
// zero. role="status", the existing status-warning tokens, plain words (std-34).
//
// `useShowPending` carries "Show them" from the banner to the list: the view requests, and
// ScopeChanges answers (scrolls, focuses its heading, turns the filter on) and clears it —
// in Sign off the list may only mount once the view has opened its summary.

import { useState, type MouseEvent } from 'react';
import type { MilestoneStage } from '../../../../../api/milestones';
import { SCOPE_CHANGES_HEADING_ID } from './ScopeChanges';

/** The stages that keep asking for reasons (dec-4): Plan has not started; Done has stopped. */
const ASKING: readonly MilestoneStage[] = ['in_progress', 'sign_off'];

export interface ReasonsBannerProps {
  count: number;
  stage: MilestoneStage;
  /** "Show them": scroll to Scope changes, focus it, turn on its filter. */
  onShow: () => void;
}

/** "1 change needs a reason." / "N changes need a reason." */
function countText(count: number): string {
  return count === 1 ? '1 change needs a reason.' : `${count} changes need a reason.`;
}

export function ReasonsBanner({ count, stage, onShow }: ReasonsBannerProps) {
  if (count <= 0 || !ASKING.includes(stage)) return null;
  const show = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    onShow();
  };
  return (
    <div
      role="status"
      data-testid="milestone-reasons-banner"
      className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
    >
      <p data-testid="milestone-reasons-banner-text">
        {countText(count)} This stays here, and on the Milestones list, until someone says why.
      </p>
      <a href={`#${SCOPE_CHANGES_HEADING_ID}`} onClick={show} className="font-medium underline hover:no-underline">
        Show them
      </a>
    </div>
  );
}

/** A "Show them" request, from the banner to the Scope changes list. */
export function useShowPending() {
  const [requested, setRequested] = useState(false);
  return { requested, request: () => setRequested(true), done: () => setRequested(false) };
}
