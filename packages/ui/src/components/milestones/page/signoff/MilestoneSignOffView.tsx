// spec-591 t-11 — the milestone page's Sign off view (Design & UX § Sign off and § Sign-off
// dialogs; dec-1, dec-6, dec-11, dec-12). It replaces t-10's placeholder in this one file,
// with the props t-10 fixed, so the shell (MilestoneShell.tsx) never changes for it.
//
// From the top:
// - the callout (SignOffCallout): what still holds Mark done, the advisory open issues on
//   a quieter line, Scope changes, Back to In progress and Mark milestone done;
// - the summary since the original plan, when Scope changes is pressed (SignOffScope);
// - what the last settle said back, as sent (SettleNotice);
// - Specs left, then Out of scope (SpecsLeft);
// - Open issues on these Specs, when there are any (SignOffIssues);
// - Milestone acceptance, spec-590's MilestoneAcs (t-12 owns its internals), given
//   stage="sign_off", the milestone's Specs and the signed-in person (t-15), so its rows
//   offer Review and accept and the evidence actions.
// Every count and line is the server's (signOff.*), shown as sent.
//
// std-35 (t-15): each committed settle is tracked as milestone.leftover_settled with its
// kind (wont_do | move | wont_fix | task | spec) and nothing else. A dialog calls
// onSettled only after its act commits, so a refusal is never counted.
//
// The five settle dialogs and Mark done open one at a time, from here, so a row that goes
// away under a reload never takes its open dialog with it. Every act is for a visitor who
// may write (std-4; dec-5: write access, nothing else), and goes through the REST client,
// which never retries a write (c-27). After a settle the dialog closes, the milestone is
// read again (onChanged), the change is announced politely, and focus lands on the
// section it happened in: its row may be gone, so the button that opened the dialog may
// be too. Cancel and Esc return focus to that button (TagDialogShell). Mark done closes
// its dialog first, then hands off to the page (markDoneHandoff.ts): the Done view
// replaces this one, so the announcement and focus must outlive it.
//
// While a dialog is open the page's live refetches are held (`hold`, as the In progress
// view holds them during a drag), so a stream echo can't re-render the lists under
// someone typing a reason; the release catches up once.

import { useEffect, useRef, useState } from 'react';
import type {
  MilestoneDetail,
  MilestoneLeftoverSpec,
  MilestoneSignOffIssue,
  MilestoneSignOffView as SignOffData,
} from '../../../../api/milestones';
import { useTelemetry } from '../../../../hooks/useTelemetry';
import { useAuth } from '../../../AuthContext';
import { MilestoneAcs } from '../plan/acs/MilestoneAcs';
import { ReasonsBanner, useShowPending } from '../progress/scope/ReasonsBanner';
import { ConvertToTaskDialog } from './ConvertToTaskDialog';
import { ConvertToSpecDialog, WontFixDialog } from './IssueDialogs';
import { MoveSpecDialog, WontDoDialog } from './LeftoverDialogs';
import { MarkDoneDialog } from './MarkDoneDialog';
import { ensureMarkDoneAnnouncer, handOffMarkedDone } from './markDoneHandoff';
import type { Destination } from './MilestonePicker';
import { SignOffCallout } from './SignOffCallout';
import { SignOffIssues, type IssueAct } from './SignOffIssues';
import { SettleNotice, SignOffScope } from './SignOffScope';
import { SpecsLeft, type LeftoverAct } from './SpecsLeft';
import type { SettleFocus, Settled } from './settled';

export interface MilestoneSignOffViewProps {
  milestone: MilestoneDetail;
  signOff: SignOffData;
  canWrite: boolean;
  onChanged: () => void;
  /** Pause the page's live refetches; returns the release. Held while a dialog is open. */
  hold: () => () => void;
}

type OpenDialog =
  | { kind: 'leftover'; act: LeftoverAct; spec: MilestoneLeftoverSpec }
  | { kind: 'issue'; act: IssueAct; issue: MilestoneSignOffIssue }
  | { kind: 'markDone' };

function destinationOf(m: MilestoneDetail): Destination {
  return { handle: m.handle, title: m.title, stage: m.stage, tag: m.tag };
}

type FocusTarget = SettleFocus | { markedDone: string };

/**
 * After a settle, focus the section it happened in; after Mark done, hand off to the page.
 * The effect runs in the commit that unmounts the dialog, after TagDialogShell's cleanup
 * has handed focus back to its trigger, so this lands last.
 */
function useFocusAfterClose() {
  const rootRef = useRef<HTMLDivElement>(null);
  const specsRef = useRef<HTMLElement>(null);
  const issuesRef = useRef<HTMLElement>(null);
  const [target, setTarget] = useState<FocusTarget | null>(null);
  // The page's Mark done announcer exists before anything is said in it.
  useEffect(() => ensureMarkDoneAnnouncer(rootRef.current), []);
  useEffect(() => {
    if (!target) return;
    if (typeof target === 'object') handOffMarkedDone(rootRef.current, target.markedDone);
    else (target === 'issues' ? (issuesRef.current ?? specsRef.current) : specsRef.current)?.focus();
    setTarget(null);
  }, [target]);
  return { rootRef, specsRef, issuesRef, focus: setTarget };
}

/** Hold the page's live refetches while a dialog is open (L4). */
function useHoldWhile(open: boolean, hold: () => () => void) {
  const holdRef = useRef(hold);
  useEffect(() => {
    holdRef.current = hold;
  });
  useEffect(() => (open ? holdRef.current() : undefined), [open]);
}

export function MilestoneSignOffView({ milestone, signOff, canWrite, onChanged, hold }: MilestoneSignOffViewProps) {
  const [open, setOpen] = useState<OpenDialog | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [notice, setNotice] = useState<Settled | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const focusAfter = useFocusAfterClose();
  const { user } = useAuth();
  const { track } = useTelemetry(true);
  useHoldWhile(open !== null, hold);
  // spec-593 t-5: the banner's "Show them" opens the Scope changes summary, then the list
  // (mounted by it) scrolls, focuses its heading and turns on its filter.
  const show = useShowPending();
  const showPending = () => {
    setScopeOpen(true);
    show.request();
  };
  const here = destinationOf(milestone);
  const close = () => setOpen(null);

  const onSettled = (s: Settled) => {
    track('milestone.leftover_settled', { kind: s.kind });
    setOpen(null);
    setNotice(s);
    setAnnouncement(s.announce);
    focusAfter.focus(s.focus);
    onChanged();
  };

  const onMarkedDone = () => {
    setOpen(null);
    focusAfter.focus({ markedDone: milestone.handle });
    onChanged();
  };

  /** dec-11: the pause of an issue's Spec, while it is a paused leftover. */
  const pauseOf = (specHandle: string) => signOff.leftovers.find((l) => l.handle === specHandle)?.paused?.reason ?? null;

  return (
    <div ref={focusAfter.rootRef} data-testid="milestone-signoff-view" className="space-y-6">
      {/* spec-599 t-4 (std-34): nothing to act on while archived. */}
      {!milestone.archived && (
        <ReasonsBanner count={milestone.pendingReasonCount} stage={milestone.stage} onShow={showPending} />
      )}
      <SignOffCallout
        milestone={milestone}
        signOff={signOff}
        canWrite={canWrite}
        onChanged={onChanged}
        scopeOpen={scopeOpen}
        onToggleScope={() => setScopeOpen((v) => !v)}
        onMarkDone={() => setOpen({ kind: 'markDone' })}
      />
      {scopeOpen && (
        <SignOffScope
          milestone={milestone}
          signOff={signOff}
          canWrite={canWrite}
          onChanged={onChanged}
          showPending={show.requested}
          onPendingShown={show.done}
        />
      )}
      {notice && <SettleNotice notice={notice} onDismiss={() => setNotice(null)} />}
      <SpecsLeft
        leftovers={signOff.leftovers}
        outOfScope={signOff.outOfScope}
        nothingLeftText={signOff.nothingLeftText}
        canWrite={canWrite}
        onAct={(act, spec) => setOpen({ kind: 'leftover', act, spec })}
        sectionRef={focusAfter.specsRef}
      />
      <SignOffIssues
        issues={signOff.issues}
        canWrite={canWrite}
        onAct={(act, issue) => setOpen({ kind: 'issue', act, issue })}
        sectionRef={focusAfter.issuesRef}
      />
      <MilestoneAcs
        handle={milestone.handle}
        acs={milestone.acs}
        removedAcs={milestone.removedAcs}
        canWrite={canWrite}
        onChanged={onChanged}
        stage="sign_off"
        specs={milestone.specs}
        currentUserId={user?.id ?? null}
      />
      <p role="status" aria-live="polite" data-testid="signoff-announcer" className="sr-only">
        {announcement}
      </p>
      {open?.kind === 'leftover' && open.act === 'wontDo' && (
        <WontDoDialog milestone={here} spec={open.spec} onClose={close} onSettled={onSettled} />
      )}
      {open?.kind === 'leftover' && open.act === 'move' && (
        <MoveSpecDialog milestone={here} spec={open.spec} onClose={close} onSettled={onSettled} />
      )}
      {open?.kind === 'issue' && open.act === 'wontFix' && (
        <WontFixDialog milestone={here} issue={open.issue} onClose={close} onSettled={onSettled} />
      )}
      {open?.kind === 'issue' && open.act === 'task' && (
        <ConvertToTaskDialog
          milestone={here}
          issue={open.issue}
          pauseReason={pauseOf(open.issue.onSpec)}
          onClose={close}
          onSettled={onSettled}
          onConvertToSpec={() => setOpen({ kind: 'issue', act: 'spec', issue: open.issue })}
        />
      )}
      {open?.kind === 'issue' && open.act === 'spec' && (
        <ConvertToSpecDialog milestone={here} issue={open.issue} onClose={close} onSettled={onSettled} />
      )}
      {open?.kind === 'markDone' && (
        <MarkDoneDialog milestone={milestone} onClose={close} onDone={onMarkedDone} />
      )}
    </div>
  );
}
