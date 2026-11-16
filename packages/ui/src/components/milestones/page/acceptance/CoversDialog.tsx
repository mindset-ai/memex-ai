// spec-591 t-12 — "Covered by · Edit": pick the Specs that cover a milestone AC (Design &
// UX § Milestone acceptance; dec-2, dec-7; ac-30). The picker offers the milestone's own
// Specs, plus any covering Spec that has since left the milestone (shown "left the
// milestone", so it can be kept or dropped). Saving replaces the AC's set
// (`setMilestoneAcCovers`) and the row then shows the server's diff ("+spec-12,
// −spec-9"), so what a replace dropped is never silent. A covering Spec's state informs
// the owner; it never accepts the AC (dec-2).
//
// At most the shared MILESTONE_AC_COVERS_MAX (std-50), checked before sending. The server
// refuses a Spec that doesn't carry the milestone's tag (COVERS_NOT_MEMBER_CODE); that and
// any other refusal is shown as it said it. On the focus-trapped TagDialogShell: Esc and
// Cancel close it, focus returns to the trigger. No warning, so a primary Save.

import { useState, type FormEvent } from 'react';
import {
  MILESTONE_AC_COVERS_MAX,
  setMilestoneAcCovers,
  type MilestoneAcEvidenceEdited,
  type MilestoneAcView,
} from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { refusalOf } from './acceptanceText';

/** A Spec the picker can offer: the milestone's Specs as the page read them. */
export interface CoverableSpec {
  handle: string;
  title: string;
}

export interface CoversDialogProps {
  milestoneHandle: string;
  ac: MilestoneAcView;
  specs: readonly CoverableSpec[];
  onClose: () => void;
  /** Reload the page on a refusal that says it is behind (the milestone went Done). */
  onStale: () => void;
  /** The set was saved; `diff` is the line to show ("Covering Specs saved: +spec-12, −spec-9"). */
  onSaved: (diff: string) => void;
}

interface Option {
  handle: string;
  label: string;
}

function optionsOf(ac: MilestoneAcView, specs: readonly CoverableSpec[]): Option[] {
  const members = specs.map((s) => ({ handle: s.handle, label: `${s.handle} · ${s.title}` }));
  const known = new Set(specs.map((s) => s.handle));
  const leavers = ac.coveringSpecs
    .filter((c) => !known.has(c.handle))
    .map((c) => ({ handle: c.handle, label: `${c.handle} · ${c.title} · left the milestone` }));
  return [...members, ...leavers];
}

/** The server's diff as the row shows it: additions then removals, as sent. */
export function coversDiffText(covers: MilestoneAcEvidenceEdited['covers']): string {
  const changes = [...(covers?.added ?? []).map((h) => `+${h}`), ...(covers?.removed ?? []).map((h) => `−${h}`)];
  return `Covering Specs saved: ${changes.length > 0 ? changes.join(', ') : 'no change'}`;
}

export function CoversDialog({ milestoneHandle, ac, specs, onClose, onStale, onSaved }: CoversDialogProps) {
  const options = optionsOf(ac, specs);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(ac.coveringSpecs.map((c) => c.handle)));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const formId = `milestone-ac-covers-${ac.handle}-form`;

  const toggle = (handle: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(handle)) next.delete(handle);
      else next.add(handle);
      return next;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const chosen = options.filter((o) => picked.has(o.handle)).map((o) => o.handle);
    if (chosen.length > MILESTONE_AC_COVERS_MAX) {
      setError(`An AC can have at most ${MILESTONE_AC_COVERS_MAX} covering Specs.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await setMilestoneAcCovers(milestoneHandle, ac.handle, chosen);
      onSaved(coversDiffText(result.covers));
    } catch (err) {
      const refusal = refusalOf(err, 'Could not save the covering Specs.');
      setError(refusal.message);
      setSaving(false);
      if (refusal.stale) onStale();
    }
  };

  return (
    <TagDialogShell
      title={`Specs covering ${ac.handle}`}
      testId="milestone-ac-covers-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving}>
            Save
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-2">
        <p className="whitespace-pre-wrap text-sm text-primary">{ac.statement}</p>
        <fieldset className="space-y-1">
          <legend className="text-xs text-muted">
            Only this milestone&apos;s Specs. What they show informs the owner; it never accepts the AC.
          </legend>
          {options.length === 0 && <p className="text-sm text-secondary">This milestone has no Specs yet.</p>}
          {options.map((o, i) => (
            <label key={o.handle} className="flex items-start gap-2 text-sm text-primary">
              <input
                type="checkbox"
                className="mt-1"
                checked={picked.has(o.handle)}
                onChange={() => toggle(o.handle)}
                data-autofocus={i === 0 ? true : undefined}
              />
              <span className="min-w-0 break-words">{o.label}</span>
            </label>
          ))}
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-status-danger-text">
            {error}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
