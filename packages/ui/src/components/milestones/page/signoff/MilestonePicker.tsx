// spec-591 t-11 — the destination picker of Move and Convert to Spec (dec-12): milestones in
// this Memex that aren't Done or archived, each with its stage and `ms-N`.
//
// The list is the Priorities read (fetchMilestoneList with no stage): every live milestone
// not Done, which is exactly the set the server accepts as a destination. Move leaves this
// milestone out (a Spec can't move to where it is); Convert to Spec keeps it and defaults
// to it visibly, so it is shown before the list arrives. The server refuses a destination
// that went Done or was archived meanwhile, and the dialog shows that refusal as sent.
//
// spec-591 t-21 (issue-3) — a search field rather than a native <select>, after the page's
// own "Search Specs to add…" (plan/specs/SpecSearch.tsx). It is a combobox over a listbox:
// typing filters the destinations already loaded (by handle, name or stage), each match
// reads `ms-N · name · stage`, the arrows move through the matches and Enter (or a click)
// picks one. Opening the list highlights nothing, so an Enter before any typing or arrow
// falls through to the dialog's form and never swaps the choice. Typing clears the current
// choice, so the field never shows text the dialog would not send; each dialog refuses a
// confirm with nothing chosen. The list is a popover over the dialog, out of its flow, so
// opening and closing it never moves the footer under a click. Escape stays the dialog's
// (useDialogFocusTrap closes it from the capture phase, wherever focus is).

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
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

/** `ms-N · name · stage`: the handle leads (issue-3). */
function destinationLabel(d: Destination): string {
  return `${d.handle} · ${d.title} · ${milestoneStageLabel(d.stage)}`;
}

interface Destinations {
  options: Destination[];
  /** The list has neither arrived nor failed yet. */
  loading: boolean;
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
  return { options: includeCurrent ? [current, ...others] : others, loading: loaded === null && error === null, error };
}

function matches(d: Destination, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q.length === 0 || destinationLabel(d).toLowerCase().includes(q);
}

export interface MilestonePickerProps {
  id: string;
  label: string;
  /** The chosen handle; '' when nothing is chosen. */
  value: string;
  onChange: (handle: string) => void;
  destinations: Destinations;
  error?: string | null;
  autoFocus?: boolean;
}

export function MilestonePicker({ id, label, value, onChange, destinations, error = null, autoFocus = false }: MilestonePickerProps) {
  // What the person has typed since the last choice; null shows the choice itself.
  const [typed, setTyped] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // The highlighted match; -1 is none (the list just opened, nothing typed or arrowed).
  const [active, setActive] = useState(-1);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = `${id}-listbox`;
  const errorId = `${id}-error`;
  const optionId = (handle: string) => `${id}-option-${handle}`;

  const chosen = destinations.options.find((d) => d.handle === value) ?? null;
  const matched = destinations.options.filter((d) => matches(d, typed ?? ''));
  const activeIndex = Math.min(active, matched.length - 1);
  const activeOption = open && activeIndex >= 0 ? matched[activeIndex] : null;
  const activeId = activeOption ? optionId(activeOption.handle) : null;

  // Keep the highlighted match in view as the arrows walk a list longer than the popover.
  useEffect(() => {
    if (activeId) listRef.current?.querySelector(`[id="${activeId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  const openList = () => {
    if (open) return;
    setActive(-1);
    setOpen(true);
  };

  const choose = (d: Destination) => {
    onChange(d.handle);
    setTyped(null);
    setOpen(false);
  };

  const type = (text: string) => {
    setTyped(text);
    setActive(0);
    setOpen(true);
    if (value !== '') onChange('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openList();
        return;
      }
      const next = activeIndex + (e.key === 'ArrowDown' ? 1 : -1);
      setActive(Math.max(0, Math.min(matched.length - 1, next)));
    } else if (e.key === 'Enter' && activeOption) {
      // Enter picks the highlighted match; it does not submit the dialog's form.
      e.preventDefault();
      choose(activeOption);
    }
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-secondary">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={activeId ?? undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          data-autofocus={autoFocus ? true : undefined}
          placeholder="Search milestones…"
          className={FIELD}
          value={typed ?? (chosen ? destinationLabel(chosen) : '')}
          onChange={(e) => type(e.target.value)}
          onFocus={openList}
          onClick={openList}
          onBlur={() => {
            setOpen(false);
            setTyped(null);
          }}
          onKeyDown={onKeyDown}
        />
        {open && (
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            className="absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded-md border border-edge bg-panel py-1 shadow-xl"
          >
            {matched.map((d) => (
              <li
                key={d.handle}
                id={optionId(d.handle)}
                role="option"
                aria-selected={d.handle === value}
                // Keep focus in the field, so the click lands before its blur closes the list.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(d)}
                className={`cursor-pointer px-2.5 py-1.5 text-sm wrap-break-word ${
                  d === activeOption ? 'bg-overlay text-primary' : 'text-secondary hover:bg-overlay hover:text-primary'
                }`}
              >
                <span className="font-mono text-xs text-primary">{d.handle}</span>
                {' · '}
                {d.title}
                {' · '}
                <span className="text-xs text-muted">{milestoneStageLabel(d.stage)}</span>
              </li>
            ))}
            {matched.length === 0 && (
              <li role="presentation" className="px-2.5 py-1.5 text-xs text-muted">
                {destinations.loading ? 'Loading milestones…' : 'No milestones found.'}
              </li>
            )}
          </ul>
        )}
      </div>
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
