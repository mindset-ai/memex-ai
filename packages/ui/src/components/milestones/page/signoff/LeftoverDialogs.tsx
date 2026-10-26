// spec-591 t-11 — the two leftover dialogs (Design & UX § Sign-off dialogs; dec-12): Won't
// do, and Move to another milestone. Both settle a Spec of "Specs left" through the REST
// client (settleLeftoverSpec), paused or not (dec-11: pausing changes nothing here).
//
// - Won't do: the warning (the Spec is archived), a required reason at most the archive's
//   own cap (ARCHIVE_REASON_MAX_LENGTH), and the warning-style "Mark won't do".
// - Move: a destination among the milestones not Done or archived (this one left out), a
//   required reason at most MILESTONE_MOVE_REASON_MAX, what the move does, and the primary
//   "Move Spec" (no warning: the Spec keeps everything), disabled until a destination is
//   chosen (t-23; the "Choose a milestone." refusal remains as the fallback).
// Caps are the shared ones the server checks (std-50); a blank or overlong reason is
// stopped before any request (reasonProblem). On TagDialogShell: Esc and Cancel close,
// focus returns to the row's button.

import { useState, type FormEvent } from 'react';
import {
  ARCHIVE_REASON_MAX_LENGTH,
  MILESTONE_MOVE_REASON_MAX,
  settleLeftoverSpec,
  type MilestoneLeftoverSpec,
} from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { milestoneTagText } from '../milestoneLinks';
import { MilestonePicker, useDestinations, type Destination } from './MilestonePicker';
import { ReasonField, ServerError, SignOffWarning } from './SignOffBits';
import { settled, type Settled } from './settled';
import { useReason } from './useReason';
import { useSending } from './useSending';

export interface LeftoverDialogProps {
  /** The milestone being signed off. */
  milestone: Destination;
  spec: MilestoneLeftoverSpec;
  onClose: () => void;
  onSettled: (s: Settled) => void;
}

export function WontDoDialog({ milestone, spec, onClose, onSettled }: LeftoverDialogProps) {
  const reason = useReason(ARCHIVE_REASON_MAX_LENGTH);
  const sending = useSending();
  const formId = 'signoff-wont-do-form';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending.saving) return;
    sending.clearError();
    const why = reason.check();
    if (why === null) return;
    const out = await sending.send(
      () => settleLeftoverSpec(milestone.handle, spec.handle, { wontDo: { reason: why } }),
      `Could not mark ${spec.handle} won't do.`,
    );
    if (out) onSettled(settled('wont_do', `${spec.handle} is marked won't do.`, out));
  };

  return (
    <TagDialogShell
      title={`Won't do: ${spec.handle}`}
      testId="signoff-wont-do-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="warning" disabled={sending.saving}>
            Mark won't do
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <p className="text-sm text-primary">{spec.title}</p>
        <SignOffWarning>
          The Spec is archived. It leaves this milestone's work and shows struck through under Out of scope, with your
          reason. It can be restored later.
        </SignOffWarning>
        <ReasonField
          ref={reason.ref}
          id="signoff-wont-do-reason"
          label="Reason"
          value={reason.value}
          onChange={reason.setValue}
          error={reason.error}
          autoFocus
        />
        <ServerError message={sending.serverError} />
      </form>
    </TagDialogShell>
  );
}

export function MoveSpecDialog({ milestone, spec, onClose, onSettled }: LeftoverDialogProps) {
  const destinations = useDestinations(milestone, false);
  const [to, setTo] = useState('');
  const [toError, setToError] = useState<string | null>(null);
  const reason = useReason(MILESTONE_MOVE_REASON_MAX);
  const sending = useSending();
  const formId = 'signoff-move-form';
  const chosen = destinations.options.find((d) => d.handle === to) ?? null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending.saving) return;
    sending.clearError();
    if (!chosen) {
      setToError('Choose a milestone.');
      return;
    }
    setToError(null);
    const why = reason.check();
    if (why === null) return;
    const out = await sending.send(
      () => settleLeftoverSpec(milestone.handle, spec.handle, { moveTo: { milestone: chosen.handle, reason: why } }),
      `Could not move ${spec.handle}.`,
    );
    if (out) onSettled(settled('move', `${spec.handle} is moved to ${chosen.handle}.`, out));
  };

  return (
    <TagDialogShell
      title={`Move ${spec.handle} to another milestone`}
      testId="signoff-move-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={sending.saving || !chosen}>
            Move Spec
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <p className="text-sm text-primary">{spec.title}</p>
        <p className="text-sm text-secondary">
          It keeps its phase, its assignee, its place on the board and its open issues.
        </p>
        <MilestonePicker
          id="signoff-move-destination"
          label="Destination"
          value={to}
          onChange={(handle) => {
            setTo(handle);
            setToError(null);
          }}
          destinations={destinations}
          error={toError}
          autoFocus
        />
        <ReasonField
          ref={reason.ref}
          id="signoff-move-reason"
          label="Reason"
          value={reason.value}
          onChange={reason.setValue}
          error={reason.error}
        />
        {chosen && (
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-secondary" data-testid="signoff-move-effects">
            <li>{`Its tag changes to ${milestoneTagText(chosen.tag)}.`}</li>
            <li>Both milestones record the move.</li>
            <li>Its issues travel with it.</li>
          </ul>
        )}
        <ServerError message={sending.serverError} />
      </form>
    </TagDialogShell>
  );
}
