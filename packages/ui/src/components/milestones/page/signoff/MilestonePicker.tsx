// spec-591 t-11 — the destination picker of Move and Convert to Spec (dec-12): milestones in
// this Memex that aren't Done or archived, each with its stage and `ms-N`.
//
// The list is the Priorities read (fetchMilestoneList with no stage): every live milestone
// not Done, which is exactly the set the server accepts as a destination. Move leaves this
// milestone out (a Spec can't move to where it is); Convert to Spec keeps it and defaults
// to it visibly, so it is shown before the list arrives. The server refuses a destination
// that went Done or was archived meanwhile, and the dialog shows that refusal as sent.

import { useEffect, useState } from 'react';
import { milestoneStageLabel } from '@memex/shared';
import { fetchMilestoneList, type MilestoneStage, type MilestoneTagRef } from '../../../../api/milestones';
import { messageOf } from '../messageOf';
import { FIELD } from './SignOffBits';

export interface Destination {
  handle: string;
  title: string;
  stage: MilestoneStage;
  tag: MilestoneTagRef;
}

export function destinationLabel(d: Destination): string {
  return `${d.title} · ${milestoneStageLabel(d.stage)} · ${d.handle}`;
}

interface Destinations {
  options: Destination[];
  error: string | null;
}

/** The destinations, with `current` first while the list loads (when it is included). */
export function useDestinations(current: Destination, includeCurrent: boolean): Destinations {
  const [loaded, setLoaded] = useState<Destination[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchMilestoneList()
      .then((list) => {
        if (live) setLoaded(list.items.filter((m) => m.stage !== 'done'));
      })
      .catch((err: unknown) => {
        if (live) setError(messageOf(err, 'Could not load the milestones.'));
      });
    return () => {
      live = false;
    };
  }, []);

  const others = (loaded ?? []).filter((m) => m.handle !== current.handle);
  return { options: includeCurrent ? [current, ...others] : others, error };
}

export interface MilestonePickerProps {
  id: string;
  label: string;
  value: string;
  onChange: (handle: string) => void;
  destinations: Destinations;
  /** A first, empty choice (Move: nothing is chosen until the person picks). */
  placeholder?: string;
  error?: string | null;
  autoFocus?: boolean;
}

export function MilestonePicker({
  id,
  label,
  value,
  onChange,
  destinations,
  placeholder,
  error = null,
  autoFocus = false,
}: MilestonePickerProps) {
  const errorId = `${id}-error`;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-secondary">
        {label}
      </label>
      <select
        id={id}
        data-autofocus={autoFocus ? true : undefined}
        className={FIELD}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {destinations.options.map((d) => (
          <option key={d.handle} value={d.handle}>
            {destinationLabel(d)}
          </option>
        ))}
      </select>
      {error && (
        <p id={errorId} role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      {destinations.error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {destinations.error}
        </p>
      )}
    </div>
  );
}
