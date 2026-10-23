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
// - Milestone acceptance, spec-590's MilestoneAcs (t-12 owns its internals).
// Every count and line is the server's (signOff.*), shown as sent.
//
// The five settle dialogs and Mark done open one at a time, from here, so a row that goes
// away under a reload never takes its open dialog with it. Every act is for a visitor who
// may write (std-4; dec-5: write access, nothing else), and goes through the REST client,
// which never retries a write (c-27). After a settle the dialog closes, the milestone is
// read again (onChanged), the change is announced politely, and focus lands on the
// section it happened in: its row may be gone, so the button that opened the dialog may
// be too. Cancel and Esc return focus to that button (TagDialogShell).

import { useEffect, useRef, useState } from 'react';
import type {
  MilestoneDetail,
  MilestoneLeftoverSpec,
  MilestoneSignOffIssue,
  MilestoneSignOffView as SignOffData,
} from '../../../../api/milestones';
import { MilestoneAcs } from '../plan/acs/MilestoneAcs';
import { ConvertToTaskDialog } from './ConvertToTaskDialog';
import { ConvertToSpecDialog, WontFixDialog } from './IssueDialogs';
import { MoveSpecDialog, WontDoDialog } from './LeftoverDialogs';
import { MarkDoneDialog } from './MarkDoneDialog';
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
  /** Pause the page's live refetches; returns the release. Nothing in Sign off drags. */
  hold: () => () => void;
}

type OpenDialog =
  | { kind: 'leftover'; act: LeftoverAct; spec: MilestoneLeftoverSpec }
  | { kind: 'issue'; act: IssueAct; issue: MilestoneSignOffIssue }
  | { kind: 'markDone' };

function destinationOf(m: MilestoneDetail): Destination {
  return { handle: m.handle, title: m.title, stage: m.stage, tag: m.tag };
}

/**
 * After a settle, focus the section it happened in. The effect runs in the commit that
 * unmounts the dialog, after TagDialogShell's cleanup has handed focus back to its
 * trigger, so this lands last.
 */
function useFocusAfterSettle() {
  const specsRef = useRef<HTMLElement>(null);
  const issuesRef = useRef<HTMLElement>(null);
  const [target, setTarget] = useState<SettleFocus | null>(null);
  useEffect(() => {
    if (!target) return;
    const section = target === 'issues' ? (issuesRef.current ?? specsRef.current) : specsRef.current;
    section?.focus();
    setTarget(null);
  }, [target]);
  return { specsRef, issuesRef, focus: setTarget };
}

export function MilestoneSignOffView({ milestone, signOff, canWrite, onChanged }: MilestoneSignOffViewProps) {
  const [open, setOpen] = useState<OpenDialog | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [notice, setNotice] = useState<Settled | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const focusAfter = useFocusAfterSettle();
  const here = destinationOf(milestone);
  const close = () => setOpen(null);

  const onSettled = (s: Settled) => {
    setOpen(null);
    setNotice(s);
    setAnnouncement(s.announce);
    focusAfter.focus(s.focus);
    onChanged();
  };

  /** dec-11: the pause of an issue's Spec, while it is a paused leftover. */
  const pauseOf = (specHandle: string) => signOff.leftovers.find((l) => l.handle === specHandle)?.paused?.reason ?? null;

  return (
    <div data-testid="milestone-signoff-view" className="space-y-6">
      <SignOffCallout
        milestone={milestone}
        signOff={signOff}
        canWrite={canWrite}
        onChanged={onChanged}
        scopeOpen={scopeOpen}
        onToggleScope={() => setScopeOpen((v) => !v)}
        onMarkDone={() => setOpen({ kind: 'markDone' })}
      />
      {scopeOpen && <SignOffScope milestone={milestone} signOff={signOff} canWrite={canWrite} onChanged={onChanged} />}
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
      <MilestoneAcs handle={milestone.handle} acs={milestone.acs} canWrite={canWrite} onChanged={onChanged} />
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
        <MarkDoneDialog milestone={milestone} signOff={signOff} onClose={close} onDone={onChanged} />
      )}
    </div>
  );
}
