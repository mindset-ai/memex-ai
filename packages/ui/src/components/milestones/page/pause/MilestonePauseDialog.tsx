// spec-592 t-9 — the pause and unpause dialogs (Design & UX § Pausing a milestone; dec-5, dec-6).
//
// Pause: "Pause ms-N: <title>?", the lead, "Also pause its Specs" (every member Spec not Done
// and not paused, any phase, ticked by default — or exactly `ticked` when "Pause them" opened
// it), the reason (required, ≤ 280, counted, kept on the milestone), the two effects lines,
// Cancel · Pause milestone. Unpause: the reason, "Also unpause the Specs paused with it"
// (paused.specs, ticked), Cancel · Unpause milestone. Nothing to offer → one line instead of
// an empty list, under the same heading.
//
// The reason is checked before anything is sent (reasonProblem, the rule every milestone
// reason dialog shares); a refusal is shown in the server's words (messageOf), with what was
// typed kept. Single-shot writes (pauseMilestone / unpauseMilestone use sendOnce).
//
// On the focus-trapped TagDialogShell: focus starts in the reason, Tab stays inside, Esc and
// Cancel close it, and focus returns to the button that opened it. A pause is advisory and
// undone in one act, so the primary button and no danger colour (spec-589 c-12's rule).
// std-34: names no MCP step; Memex messages nobody, so nothing says "Ask" or "Remind".

import { useState, type FormEvent } from 'react';
import {
  pauseMilestone,
  unpauseMilestone,
  type MilestonePauseAct,
  type MilestonePauseMode,
} from '../../../../api/milestones';
import { phaseDisplayName } from '../../../../utils/phaseDisplay';
import { PAUSE_REASON_MAX_LENGTH } from '../../../PauseReasonDialog';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { messageOf } from '../messageOf';
import { reasonProblem } from '../reasonProblem';
import type { OfferedSpec } from './pauseOffer';

/** The Specs a dialog offers: ready from the page's read, or loading / failed when the row fetches it. */
export type SpecOffer =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; specs: readonly OfferedSpec[] };

interface ModeCopy {
  title: (handle: string, title: string) => string;
  lead: string | null;
  specsHeading: string;
  empty: string;
  /** Under the list when it has Specs. */
  note: string | null;
  effects: readonly string[];
  action: string;
  failed: string;
}

const COPY: Record<MilestonePauseMode, ModeCopy> = {
  pause: {
    title: (handle, title) => `Pause ${handle}: ${title}?`,
    lead: 'A paused milestone keeps its place in the list and its record. Nothing is lost.',
    specsHeading: 'Also pause its Specs',
    empty: 'Every Spec is Done or already paused.',
    note: 'Paused Specs keep their phase. Agents stop before working on them until someone unpauses them.',
    effects: ['The pause and its reason are recorded, with who and when.', 'Anyone can unpause it later, with a reason.'],
    action: 'Pause milestone',
    failed: 'Could not pause the milestone.',
  },
  unpause: {
    title: (handle, title) => `Unpause ${handle}: ${title}?`,
    lead: null,
    specsHeading: 'Also unpause the Specs paused with it',
    empty: 'None of its Specs are still paused from this pause.',
    note: null,
    effects: [],
    action: 'Unpause milestone',
    failed: 'Could not unpause the milestone.',
  },
};

const FIELD =
  'w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

export interface MilestonePauseDialogProps {
  mode: MilestonePauseMode;
  milestone: { handle: string; title: string };
  offer: SpecOffer;
  /** The Specs ticked at first (dec-6's "Pause them"); every offered Spec when absent. */
  ticked?: readonly string[];
  onClose: () => void;
  /** The act committed; the caller closes the dialog and reads the milestone again. */
  onDone: (act: MilestonePauseAct) => void;
}

function SpecChoices({
  copy,
  offer,
  selected,
  onToggle,
}: {
  copy: ModeCopy;
  offer: SpecOffer;
  selected: ReadonlySet<string>;
  onToggle: (handle: string) => void;
}) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-medium text-secondary">{copy.specsHeading}</legend>
      {offer.status === 'loading' && (
        <p data-testid="milestone-pause-specs-loading" className="text-sm text-muted">
          Loading its Specs…
        </p>
      )}
      {offer.status === 'error' && (
        <p role="alert" className="text-sm text-status-danger-text">
          {offer.message}
        </p>
      )}
      {offer.status === 'ready' && offer.specs.length === 0 && (
        <p data-testid="milestone-pause-specs-empty" className="text-sm text-muted">
          {copy.empty}
        </p>
      )}
      {offer.status === 'ready' && offer.specs.length > 0 && (
        <>
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {offer.specs.map((spec) => (
              <li key={spec.handle} data-testid="milestone-pause-spec" data-handle={spec.handle}>
                <label className="flex items-start gap-2 text-sm text-primary">
                  <input
                    type="checkbox"
                    checked={selected.has(spec.handle)}
                    onChange={() => onToggle(spec.handle)}
                    className="mt-0.5"
                  />
                  <span className="flex-none font-mono text-xs text-muted">{spec.handle}</span>
                  {spec.title && <span className="min-w-0 flex-1 wrap-break-word">{spec.title}</span>}
                  {spec.phase && <span className="ml-auto flex-none text-xs text-secondary">{phaseDisplayName(spec.phase)}</span>}
                </label>
              </li>
            ))}
          </ul>
          {copy.note && (
            <p data-testid="milestone-pause-specs-note" className="text-xs text-muted">
              {copy.note}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

/** The ticked handles: the person's choice once they have made one, else the defaults. */
function useSelection(offer: SpecOffer, ticked: readonly string[] | undefined) {
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const defaults = new Set(offer.status === 'ready' ? (ticked ?? offer.specs.map((s) => s.handle)) : []);
  const selected = chosen ?? defaults;
  const toggle = (handle: string) => {
    const next = new Set(selected);
    if (next.has(handle)) next.delete(handle);
    else next.add(handle);
    setChosen(next);
  };
  // In the offer's order; a `ticked` handle the offer does not hold is never sent.
  const picked = offer.status === 'ready' ? offer.specs.filter((s) => selected.has(s.handle)).map((s) => s.handle) : [];
  return { selected, toggle, picked };
}

export function MilestonePauseDialog({ mode, milestone, offer, ticked, onClose, onDone }: MilestonePauseDialogProps) {
  const copy = COPY[mode];
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { selected, toggle, picked } = useSelection(offer, ticked);
  const formId = `milestone-${mode}-form`;
  const fieldId = `milestone-${mode}-reason`;
  const errorId = `${fieldId}-error`;
  const countId = `${fieldId}-count`;
  const hintId = `${fieldId}-hint`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || offer.status !== 'ready') return;
    const trimmed = reason.trim();
    const problem = reasonProblem(trimmed, PAUSE_REASON_MAX_LENGTH);
    setServerError(null);
    setFieldError(problem);
    if (problem) {
      document.getElementById(fieldId)?.focus();
      return;
    }
    setSaving(true);
    try {
      const act = await (mode === 'pause' ? pauseMilestone : unpauseMilestone)(milestone.handle, { reason: trimmed, specs: picked });
      onDone(act);
    } catch (err) {
      setServerError(messageOf(err, copy.failed));
      setSaving(false);
    }
  };

  return (
    <TagDialogShell
      title={copy.title(milestone.handle, milestone.title)}
      testId={`milestone-${mode}-dialog`}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving || offer.status !== 'ready'}>
            {copy.action}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        {copy.lead && <p className="text-sm text-secondary">{copy.lead}</p>}
        <SpecChoices copy={copy} offer={offer} selected={selected} onToggle={toggle} />
        <div className="space-y-1">
          <label htmlFor={fieldId} className="block text-xs font-medium text-secondary">
            Reason
          </label>
          <textarea
            id={fieldId}
            data-autofocus
            required
            className={FIELD}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? `${errorId} ${hintId} ${countId}` : `${hintId} ${countId}`}
          />
          <p className="flex justify-between gap-3 text-xs text-muted">
            <span id={hintId} data-testid="milestone-pause-reason-hint">
              kept on the milestone
            </span>
            <span id={countId} data-testid="milestone-pause-reason-count" className="tabular-nums">
              {reason.length}/{PAUSE_REASON_MAX_LENGTH}
            </span>
          </p>
          {fieldError && (
            <p id={errorId} role="alert" className="text-xs text-status-danger-text">
              {fieldError}
            </p>
          )}
        </div>
        {copy.effects.length > 0 && (
          <ul data-testid="milestone-pause-effects" className="list-disc space-y-0.5 pl-5 text-xs text-secondary">
            {copy.effects.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {serverError && (
          <p role="alert" data-testid="milestone-pause-error" className="text-sm text-status-danger-text">
            {serverError}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
