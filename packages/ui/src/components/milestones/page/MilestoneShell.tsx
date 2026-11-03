// spec-590 t-16 — the milestone page's shell: the header, the stage bar, and the stage's
// view. Plan → the Plan view (t-16). In progress → the In progress view,
// `progress/MilestoneProgressView` — the seam t-17 filled by replacing that one file.
//
// spec-591 t-10: four stages. Sign off → `signoff/MilestoneSignOffView` (t-11), fed
// `milestone.signOff`; Done → `done/MilestoneDoneView` (t-13), fed `milestone.done`. A
// read that lacks the stage's view (it should never) gets a note with Try again, never
// another stage's view. The "How
// milestones work" button sits beside the stage bar and opens the guide only when pressed
// (dec-3).
//
// No Assistant tab (dec-7, ac-20): the milestone assistant is a later Spec.
//
// t-30 items 13 and 14: the page wears the Spec page's doc-page chrome (AppShell hides
// the sidebar and shows the doc header bar with "← All milestones"), so the content
// follows the Spec page's width and alignment (`px-6 py-4`, no centred column), and
// "Open on board" is a neutral secondary button in that header bar, through the header
// slot. It stays a link: it navigates to the ordinary filtered board, and Back is the
// browser's. The document title is the milestone's own, as PageHeader set it before.
//
// spec-608 t-6 (dec-3): the shell holds the VIEWED stage, apart from the milestone's own.
// It opens on the current stage, the stage bar opens any stage already reached, and a
// change of the milestone's stage (a move made here or elsewhere) brings the view back to
// the current one. Opening a stage never moves the milestone. Every view keeps the one
// `canWrite` switch it had: there is no per-stage edit rule here, because whether an edit
// needs a reason is the server's call (dec-4). spec-599's archived page renders through
// this same shell with `canWrite` off.
//
// A Done milestone's read carries no Sign off view (the server drops it at Done), and its
// acts (Mark done, Back to In progress) belong to a milestone in Sign off. So Sign off,
// opened from Done, points to the Done view, which holds the record of what was signed
// off, rather than rendering a load error or acts that no longer apply (the owner's call,
// 2026-11-02).
//
// spec-599 t-4 (dec-4; ac-9): an ARCHIVED milestone is the normal page at its stage with
// editing off: every view and the header get `canWrite` false, whatever the visitor's
// access, and the Archived banner sits above the header with Restore (offered on the
// visitor's own access). The stage bar is unchanged, so it still opens every stage reached.
// No Open on board while archived (dec-1).
// After an archive from the header the banner takes focus when it appears.

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { MilestoneDetail, MilestoneStage } from '../../../api/milestones';
import { useDocumentTitle } from '../../../hooks/useDocumentTitle';
import { useHeaderSlot } from '../../HeaderSlot';
import { ArchivedBanner } from '../archive/ArchivedBanner';
import { MilestoneHeader } from './MilestoneHeader';
import { MilestoneStageBar, STAGE_PANEL_ID, stageTabId } from './MilestoneStageBar';
import { MilestoneDoneView } from './done/MilestoneDoneView';
import { MilestoneGuideButton } from './guide/MilestoneGuideButton';
import { boardUrlForTag } from './milestoneLinks';
import { MilestonePlanView } from './plan/MilestonePlanView';
import type { NewNeedSection } from './plan/need/NeedSections';
import { MilestoneProgressView } from './progress/MilestoneProgressView';
import { MilestoneSignOffView } from './signoff/MilestoneSignOffView';

export interface MilestoneShellProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  /** Reload the milestone after a write. */
  onChanged: () => void;
  /** Pause live refetches; returns the release (for the In progress view's drags). */
  hold: () => () => void;
  /** Writes a new need section; the Plan view's chips show only when it is given. */
  onAddSection?: (section: NewNeedSection) => Promise<void>;
  /** A background refetch failed; the milestone shown is the last one loaded. */
  refreshError?: string | null;
}

/**
 * Button's secondary variant at the default size, on a link (it navigates). Copied from
 * components/ui/Button.tsx: its base classes, the `secondary` entry of `variantClasses` and
 * the `md` entry of `sizeClasses`. Keep the three in step if Button's change.
 */
const SECONDARY_BUTTON =
  'inline-flex items-center rounded-lg bg-btn-secondary px-3 py-1.5 text-sm font-medium text-primary transition-colors hover:bg-btn-secondary-hover';

/**
 * spec-599 t-4 (dec-1): none while archived. An archived tag is offered as a board filter
 * only from Manage Tags' Archived section, so the archived page has no Open on board.
 */
function useOpenOnBoard(milestone: MilestoneDetail) {
  const href = boardUrlForTag(milestone.tag);
  const archived = Boolean(milestone.archived);
  // Memoised on the href: the header slot re-renders its sink for every new element.
  const action = useMemo(
    () =>
      archived ? null : (
        <Link to={href} data-testid="milestone-open-on-board" className={SECONDARY_BUTTON}>
          Open on board
        </Link>
      ),
    [href, archived],
  );
  useHeaderSlot(action);
}

/** The stage's view did not come with the read: say so, and offer a fresh read. */
function StageViewMissing({ onChanged }: { onChanged: () => void }) {
  return (
    <div
      role="status"
      data-testid="milestone-stage-view-missing"
      className="flex items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-xs text-secondary"
    >
      <span>Couldn't load this stage of the milestone.</span>
      <button type="button" onClick={onChanged} className="flex-none font-medium text-accent hover:underline">
        Try again
      </button>
    </div>
  );
}

/** Sign off, opened from a Done milestone: the record is on the Done view. Open Done moves
 *  focus to the Done tab, so it never falls back to the page when this note goes away. */
function SignOffAfterDone({ onOpenDone }: { onOpenDone: () => void }) {
  const open = () => {
    onOpenDone();
    document.getElementById(stageTabId('done'))?.focus();
  };
  return (
    <div
      data-testid="milestone-signoff-after-done"
      className="flex items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-xs text-secondary"
    >
      <p>This milestone is Done. What was signed off is in its record on the Done view.</p>
      <button type="button" onClick={open} className="flex-none font-medium text-accent hover:underline">
        Open Done
      </button>
    </div>
  );
}

type StageViewProps = Pick<MilestoneShellProps, 'milestone' | 'canWrite' | 'onChanged' | 'hold' | 'onAddSection'> & {
  /**
   * The stage to show: the milestone's own, or an earlier one it has reached. Named `stage`
   * so the switch below reads as a milestone stage (the phase-vocab guard's sense anchor).
   */
  stage: MilestoneStage;
  onView: (stage: MilestoneStage) => void;
};

/** One view per stage: the viewed one. */
function StageView({ milestone, stage, onView, canWrite, onChanged, hold, onAddSection }: StageViewProps) {
  switch (stage) {
    case 'plan':
      return (
        <MilestonePlanView milestone={milestone} canWrite={canWrite} onChanged={onChanged} onAddSection={onAddSection} />
      );
    case 'in_progress':
      return <MilestoneProgressView milestone={milestone} canWrite={canWrite} onChanged={onChanged} hold={hold} />;
    case 'sign_off':
      if (milestone.stage === 'done') return <SignOffAfterDone onOpenDone={() => onView('done')} />;
      return milestone.signOff ? (
        <MilestoneSignOffView
          milestone={milestone}
          signOff={milestone.signOff}
          canWrite={canWrite}
          onChanged={onChanged}
          hold={hold}
        />
      ) : (
        <StageViewMissing onChanged={onChanged} />
      );
    case 'done':
      return milestone.done ? (
        <MilestoneDoneView milestone={milestone} done={milestone.done} canWrite={canWrite} onChanged={onChanged} />
      ) : (
        <StageViewMissing onChanged={onChanged} />
      );
  }
}

export function MilestoneShell({
  milestone,
  canWrite,
  onChanged,
  hold,
  onAddSection,
  refreshError = null,
}: MilestoneShellProps) {
  useDocumentTitle({ kind: 'page', title: milestone.title });
  useOpenOnBoard(milestone);
  // The viewed stage. Any change of the milestone's stage clears the choice, so the view is
  // the current stage again, even when the stage later comes back (A → B → A). The seen
  // stage is state, adjusted while rendering (React's pattern for a prop change; no effect).
  const [seen, setSeen] = useState<MilestoneStage>(milestone.stage);
  const [choice, setChoice] = useState<MilestoneStage | null>(null);
  if (seen !== milestone.stage) {
    setSeen(milestone.stage);
    setChoice(null);
  }
  const viewed = seen === milestone.stage && choice ? choice : milestone.stage;
  const onView = (stage: MilestoneStage) => setChoice(stage);
  // spec-599: archived → read-only. After an archive made here, the banner takes focus once
  // the next read lands, and only if that read shows the milestone archived; any read clears
  // the request, so an archive made elsewhere later never steals focus.
  const editable = canWrite && !milestone.archived;
  const [archivedFrom, setArchivedFrom] = useState<MilestoneDetail | null>(null);
  const [focusBanner, setFocusBanner] = useState(false);
  if (archivedFrom && archivedFrom !== milestone) {
    setArchivedFrom(null);
    setFocusBanner(Boolean(milestone.archived));
  }

  return (
    <div className="space-y-5 px-6 py-4" data-testid="milestone-page">
      {refreshError && (
        <div
          role="status"
          data-testid="milestone-refresh-error"
          className="flex items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-xs text-secondary"
        >
          <span>{`Couldn't refresh this milestone, so it may be out of date. ${refreshError}`}</span>
          <button type="button" onClick={onChanged} className="flex-none font-medium text-accent hover:underline">
            Try again
          </button>
        </div>
      )}
      {milestone.archived && (
        <ArchivedBanner
          milestone={milestone}
          archive={milestone.archived}
          canRestore={canWrite}
          onChanged={onChanged}
          focusOnMount={focusBanner}
          onFocused={() => setFocusBanner(false)}
        />
      )}
      <MilestoneHeader
        milestone={milestone}
        canWrite={editable}
        canUnpauseArchived={canWrite}
        onChanged={onChanged}
        onArchived={() => setArchivedFrom(milestone)}
      />
      <div data-testid="milestone-stage-row" className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <MilestoneStageBar stage={milestone.stage} viewed={viewed} onView={onView} />
        <MilestoneGuideButton stage={milestone.stage} />
      </div>
      <div id={STAGE_PANEL_ID} role="tabpanel" aria-labelledby={stageTabId(viewed)} tabIndex={0}>
        <StageView
          milestone={milestone}
          stage={viewed}
          onView={onView}
          canWrite={editable}
          onChanged={onChanged}
          hold={hold}
          onAddSection={onAddSection}
        />
      </div>
    </div>
  );
}
