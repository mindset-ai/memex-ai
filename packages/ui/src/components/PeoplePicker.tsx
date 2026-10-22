// spec-590 t-28 item 11 — the people picker: choose people from the org roster by
// search. Extracted from the Spec byline's assign control (BylineAssignees, spec-159)
// so the Spec byline, the New milestone dialog and the milestone page all pick people
// the same way.
//
// Presentational. The caller owns the value and every write: the picker calls
// `onChange` with the next value and the one change that made it, and never fetches or
// writes on its own. The roster is either held by the caller (with its own loading or
// error), or a loader the picker calls the first time the dropdown opens, so a reader
// who never opens it never costs a roster request.
//
//   - Each chosen person is a chip: avatar, name (the email only where no name exists)
//     and, in multi mode, × to remove them.
//   - A pill opens one dropdown: a type-to-filter field at the top (name or email,
//     case-insensitive, as TagPicker filters tags), "Assign me" first where the caller
//     asks for it, then the roster minus the people already chosen.
//   - Single mode (an owner) holds one person: picking another replaces them.
//   - A pick closes the dropdown and returns focus to the pill; so does × (spec-590
//     t-30), since the chip it sat on is about to go.
//   - Escape or a click outside closes the dropdown only, never a dialog around it.

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useDropdownDismiss } from '../hooks/useDropdownDismiss';
import { Avatar } from './ui/Avatar';

export interface PickerPerson {
  userId: string;
  name?: string | null;
  email?: string | null;
  avatarLabel?: string | null;
  avatarColor?: string | null;
}

/** A roster the caller holds, in its loading, ready or error state. */
export type PeopleRoster =
  | { status: 'loading' }
  | { status: 'ready'; people: readonly PickerPerson[] }
  | { status: 'error'; message: string };

/** The one change behind an `onChange`. `viaAssignMe` is true when "Assign me" made it. */
export type PeopleChange =
  | { kind: 'added'; person: PickerPerson; viaAssignMe: boolean }
  | { kind: 'removed'; person: PickerPerson };

interface PeoplePickerProps {
  /** 'single' holds at most one person (an owner); 'multi' holds many (assignees). */
  mode: 'single' | 'multi';
  value: readonly PickerPerson[];
  onChange: (next: PickerPerson[], change: PeopleChange) => void;
  /** The roster as the caller holds it, or a loader called the first time the dropdown opens. */
  roster: PeopleRoster | (() => Promise<readonly PickerPerson[]>);
  /** Offer "Assign me" first, for this person, while they are not chosen. */
  assignMe?: { person: PickerPerson; testId?: string };
  /** Chips only: no ×, no pill. */
  readOnly?: boolean;
  /**
   * Disables every control, e.g. while the caller's write is in flight. The pill stays
   * focusable (aria-disabled), so focus returned to it after a pick is not lost.
   */
  disabled?: boolean;
  /** The pill's text. Defaults to "+ Assign". */
  addLabel?: string;
  /** The pill's accessible name, where its short text needs context (e.g. "Change owner"). */
  addAriaLabel?: string;
  /** The × button's accessible name. Defaults to "Remove <name>". */
  removeLabel?: (name: string) => string;
  /** The id of the visible label naming this field; the picker becomes a labelled group. */
  labelledBy?: string;
  /** The id of the caller's error (or hint) for this field, set on the group. */
  describedBy?: string;
  /** True while the caller holds an error for this field. */
  invalid?: boolean;
  testId?: string;
}

function personLabel(p: Pick<PickerPerson, 'name' | 'email'>): string {
  return p.name?.trim() || p.email?.trim() || 'Unknown';
}

function matches(p: PickerPerson, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return [p.name, p.email].some((field) => field?.toLowerCase().includes(q));
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Request failed');

/** The roster to show: the caller's, or the loader's result, loaded on first open. */
function useRoster(source: PeoplePickerProps['roster'], open: boolean): PeopleRoster {
  const [loaded, setLoaded] = useState<PeopleRoster>({ status: 'loading' });
  const requested = useRef(false);
  const loader = typeof source === 'function' ? source : null;
  useEffect(() => {
    if (!open || !loader || requested.current) return;
    requested.current = true;
    setLoaded({ status: 'loading' });
    loader().then(
      (people) => setLoaded({ status: 'ready', people }),
      (err: unknown) => {
        requested.current = false; // a failed load is retried the next time it opens
        setLoaded({ status: 'error', message: messageOf(err) });
      },
    );
  }, [open, loader]);
  return typeof source === 'function' ? loaded : source;
}

/** Arrow keys move between the filter field and the options. */
function moveFocus(e: KeyboardEvent<HTMLElement>, list: HTMLElement | null, filter: HTMLElement | null) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const options = Array.from(list?.querySelectorAll<HTMLElement>('[role="option"]:not([disabled])') ?? []);
  const at = options.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'ArrowDown' ? options[at + 1] ?? options[at] : at <= 0 ? filter : options[at - 1];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

const OPTION_CLASS =
  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-heading hover:bg-overlay focus:bg-overlay focus:outline-hidden disabled:opacity-50';

export function PeoplePicker({
  mode,
  value,
  onChange,
  roster,
  assignMe,
  readOnly = false,
  disabled = false,
  addLabel = '+ Assign',
  addAriaLabel,
  removeLabel = (name) => `Remove ${name}`,
  labelledBy,
  describedBy,
  invalid = false,
  testId,
}: PeoplePickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
  }, []);
  useDropdownDismiss(open, close, rootRef, triggerRef);
  const state = useRoster(roster, open);

  useEffect(() => {
    if (open) filterRef.current?.focus();
  }, [open]);

  const chosen = new Set(value.map((p) => p.userId));
  const available = state.status === 'ready' ? state.people.filter((p) => !chosen.has(p.userId) && matches(p, query)) : [];
  const offerMe = assignMe !== undefined && !chosen.has(assignMe.person.userId) && query.trim() === '';

  // A pick closes the dropdown, as the byline's always did, and focus returns to the pill.
  const pick = (person: PickerPerson, viaAssignMe: boolean) => {
    onChange(mode === 'single' ? [person] : [...value, person], { kind: 'added', person, viaAssignMe });
    close();
    triggerRef.current?.focus();
  };
  const remove = (person: PickerPerson) => {
    onChange(
      value.filter((p) => p.userId !== person.userId),
      { kind: 'removed', person },
    );
    triggerRef.current?.focus();
  };

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (query.trim() !== '' && available[0]) pick(available[0], false);
      return;
    }
    moveFocus(e, listRef.current, filterRef.current);
  };

  const emptyText =
    state.status === 'loading'
      ? 'Loading…'
      : state.status === 'error'
        ? `Could not load people: ${state.message}`
        : query.trim() !== ''
          ? 'No one matches'
          : 'Everyone is assigned';

  return (
    <div
      ref={rootRef}
      role={labelledBy ? 'group' : undefined}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      data-testid={testId}
      className="inline-flex flex-wrap items-center gap-1.5"
    >
      {value.map((p) => {
        const label = personLabel(p);
        return (
          <span
            key={p.userId}
            className="inline-flex h-6 items-center gap-1 pl-1 pr-1.5 rounded-full bg-overlay border border-edge text-[11px] leading-none text-heading"
            title={label}
          >
            <Avatar person={p} size="xs" decorative />
            {label}
            {!readOnly && mode === 'multi' && (
              <button
                type="button"
                onClick={() => remove(p)}
                disabled={disabled}
                aria-label={removeLabel(label)}
                className="text-muted hover:text-primary disabled:opacity-50"
              >
                ×
              </button>
            )}
          </span>
        );
      })}

      {!readOnly && (
        <span className="relative">
          <button
            ref={triggerRef}
            type="button"
            onClick={() => {
              if (disabled) return;
              if (open) close();
              else setOpen(true);
            }}
            aria-disabled={disabled || undefined}
            aria-label={addAriaLabel}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            className="inline-flex h-6 items-center px-2 rounded-full border border-edge text-[11px] font-medium leading-none text-secondary hover:text-primary hover:bg-overlay aria-disabled:opacity-50"
          >
            {addLabel}
          </button>
          {open && (
            <div className="absolute left-0 top-full z-50 mt-1 w-64 rounded-md border border-edge bg-panel shadow-lg">
              <div className="p-2 border-b border-edge-subtle">
                <input
                  ref={filterRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onFilterKey}
                  placeholder="Filter people"
                  aria-label="Filter people"
                  className="w-full bg-input border border-edge text-primary placeholder-muted focus:outline-hidden focus:ring-1 focus:ring-edge-strong focus:border-edge-strong px-2 py-1 text-xs rounded-sm"
                />
              </div>
              <div
                ref={listRef}
                id={listId}
                role="listbox"
                aria-label="People"
                onKeyDown={(e) => moveFocus(e, listRef.current, filterRef.current)}
                className="max-h-60 overflow-y-auto py-1"
              >
                {offerMe && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    onClick={() => pick(assignMe.person, true)}
                    disabled={disabled}
                    data-testid={assignMe.testId}
                    className={`${OPTION_CLASS} mb-1 border-b border-edge`}
                  >
                    Assign me
                  </button>
                )}
                {available.map((p) => (
                  <button
                    key={p.userId}
                    type="button"
                    role="option"
                    aria-selected={false}
                    onClick={() => pick(p, false)}
                    disabled={disabled}
                    className={OPTION_CLASS}
                  >
                    <Avatar person={p} size="xs" decorative />
                    <span className="truncate">{personLabel(p)}</span>
                  </button>
                ))}
              </div>
              {/* Loading, an error or no match: a status, outside the listbox, so it is announced. */}
              <div role="status" className={available.length === 0 ? 'px-3 pb-2 text-xs text-muted/70 italic' : 'sr-only'}>
                {available.length === 0 ? emptyText : ''}
              </div>
            </div>
          )}
        </span>
      )}
    </div>
  );
}
