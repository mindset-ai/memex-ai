// spec-590 t-15, t-28 — the New milestone dialog's tag: one field showing the tag as its
// pill (`milestone::value`) followed by "· will be created" or "· existing tag"
// (t-28 item 12, Will 2026-10-22; replaces the New / Existing radios).
//
// Opening the field mirrors TagPicker's "filter or add", limited to the milestone tag
// group: the group prefix is fixed, the field below it edits only the value, typing
// filters the group's free tags (choosing one binds it), and a new value offers to
// create it. The value itself lives in the form (newMilestoneForm.ts), which defaults it
// to a slug of the Name and binds a free tag the value names exactly.
//
// Nothing is defaulted in silence (std-50): the value always shows as the pill. When the
// tag group could not be read, the field says so, offers no existing tags (it cannot
// know which are in the group), and says the duplicate check is the server's. When the
// catalogue could not be read, the list says that, rather than "no tag is free".

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { Tag } from '../../api/types';
import { useDropdownDismiss } from '../../hooks/useDropdownDismiss';
import { TagChip } from '../TagChip';
import { formatTagString } from '../TagDialogShell';
import type { TagResolution } from './newMilestoneForm';

export type Loadable<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

export interface NewMilestoneTagChoiceProps {
  /** The milestone tag group, or null when it could not be read. */
  group: string | null;
  /** The tag's value in the group. */
  value: string;
  /** What the value names: a tag to create, a free tag, or one another milestone holds. */
  resolution: TagResolution;
  /** The catalogue's unbound tags in the group (empty while loading or on error). */
  freeTags: readonly Tag[];
  catalogue: Loadable<unknown>;
  /** False while the value is still the slug defaulted from the Name. */
  edited: boolean;
  /** The person typed or chose a value. */
  onValue: (value: string) => void;
  error: ReactNode;
  describedBy: string | undefined;
}

const STATUS: Record<Exclude<TagResolution['kind'], 'unknown'>, { text: string; className: string }> = {
  new: { text: '· will be created', className: 'text-muted' },
  existing: { text: '· existing tag', className: 'text-muted' },
  held: { text: '· already on another milestone', className: 'text-status-danger-text' },
};

/** What the pill may say. With the group's tags unknown it claims nothing (std-50). */
function statusOf(resolution: TagResolution, catalogue: Loadable<unknown>, group: string | null) {
  if (resolution.kind !== 'unknown') return STATUS[resolution.kind];
  const checking = group !== null && catalogue.status === 'loading';
  return { text: checking ? '· checking…' : '· checked when you create it', className: 'text-muted' };
}

/** Arrow keys move between the value field and the list's options. */
function moveFocus(e: KeyboardEvent<HTMLElement>, list: HTMLElement | null, field: HTMLElement | null) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const options = Array.from(list?.querySelectorAll<HTMLElement>('button') ?? []);
  const at = options.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'ArrowDown' ? (options[at + 1] ?? options[at]) : at <= 0 ? field : options[at - 1];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

const OPTION_CLASS =
  'flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs text-secondary hover:bg-overlay focus:bg-overlay focus:outline-hidden';

/** The pill for the current value: the matched tag as stored, else the group and the value. */
function ValuePill({ group, value, resolution }: Pick<NewMilestoneTagChoiceProps, 'group' | 'value' | 'resolution'>) {
  if (value.trim() === '') return <span className="text-muted">No tag yet</span>;
  if (resolution.kind === 'existing' || resolution.kind === 'held') return <TagChip tag={resolution.tag} />;
  if (group === null) return <span className="text-primary">{value.trim()}</span>;
  return <TagChip tag={{ scope: group, value: value.trim() }} />;
}

interface TagListProps extends NewMilestoneTagChoiceProps {
  group: string;
  onChoose: (value: string) => void;
  listRef: RefObject<HTMLDivElement | null>;
  onListKey: (e: KeyboardEvent<HTMLElement>) => void;
}

/**
 * The group's free tags matching the value, then "Create" for a value no tag has. While
 * the value is still the defaulted slug, every free tag is listed: the person has typed
 * nothing to filter by yet.
 */
function TagList({ group, value, edited, resolution, freeTags, catalogue, onChoose, listRef, onListKey }: TagListProps) {
  const typed = value.trim();
  const filter = edited ? typed.toLowerCase() : '';
  const shown = freeTags.filter((t) => t.value.toLowerCase().includes(filter));
  return (
    <div ref={listRef} onKeyDown={onListKey} className="max-h-56 overflow-y-auto py-1">
      {catalogue.status === 'error' && (
        <p className="px-2 py-1.5 text-xs text-status-danger-text">{`Could not load tags: ${catalogue.message}`}</p>
      )}
      {catalogue.status === 'loading' && <p className="px-2 py-1.5 text-xs text-muted">Loading tags…</p>}
      {catalogue.status === 'ready' && freeTags.length === 0 && (
        <p className="px-2 py-1.5 text-xs text-muted">{`No tag in ${group} is free to bind.`}</p>
      )}
      {shown.length > 0 && (
        <div role="listbox" aria-label={`Free tags in ${group}`} data-testid="new-milestone-existing-tag">
          {shown.map((t) => (
            <button
              key={t.id}
              type="button"
              role="option"
              aria-selected={resolution.kind === 'existing' && resolution.tag.id === t.id}
              data-tag={formatTagString(t)}
              onClick={() => onChoose(t.value)}
              className={OPTION_CLASS}
            >
              <TagChip tag={t} />
            </button>
          ))}
        </div>
      )}
      {typed !== '' && resolution.kind === 'new' && (
        <button type="button" data-testid="new-milestone-tag-create" onClick={() => onChoose(typed)} className={OPTION_CLASS}>
          <span className="text-muted">Create</span>
          <TagChip tag={{ scope: group, value: typed }} />
        </button>
      )}
      {resolution.kind === 'held' && (
        <p className="px-2 py-1.5 text-xs text-status-danger-text">
          {`${formatTagString(resolution.tag)} is already on another milestone.`}
        </p>
      )}
    </div>
  );
}

export function NewMilestoneTagChoice(props: NewMilestoneTagChoiceProps) {
  const { group, value, resolution, onValue, error, describedBy } = props;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDropdownDismiss(open, close, rootRef, fieldRef);

  // Opening selects the value, so typing replaces a defaulted slug rather than adding to it.
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open]);

  const done = () => {
    close();
    fieldRef.current?.focus();
  };
  const choose = (chosen: string) => {
    onValue(chosen);
    done();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter keeps the typed value and closes the list; it never submits the dialog.
    if (e.key === 'Enter') {
      e.preventDefault();
      done();
      return;
    }
    moveFocus(e, listRef.current, inputRef.current);
  };
  const onListKey = (e: KeyboardEvent<HTMLElement>) => moveFocus(e, listRef.current, inputRef.current);
  const shownGroup = group ?? 'the milestone tag group';
  const status = statusOf(resolution, props.catalogue, group);

  return (
    <div ref={rootRef} role="group" aria-labelledby="new-milestone-tag-label" className="relative space-y-1">
      <span id="new-milestone-tag-label" className="block text-xs font-medium text-secondary">
        Tag <span className="font-normal text-muted">· Specs join by carrying it</span>
      </span>
      {group === null && (
        <p className="text-xs text-status-danger-text" data-testid="new-milestone-group-unread">
          The milestone tag group could not be read.
        </p>
      )}
      <button
        ref={fieldRef}
        type="button"
        data-testid="new-milestone-tag-field"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-describedby={describedBy}
        onClick={() => (open ? close() : setOpen(true))}
        className="flex w-full min-h-[2.125rem] items-center gap-1.5 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-left text-sm focus:outline-2 focus:outline-accent"
      >
        <ValuePill group={group} value={value} resolution={resolution} />
        {value.trim() !== '' && <span className={`text-xs ${status.className}`}>{status.text}</span>}
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 rounded-md border border-edge bg-panel shadow-lg">
          <div className="flex items-center gap-1 p-2 border-b border-edge-subtle">
            {group !== null && (
              <span className="text-xs text-muted" aria-hidden="true" data-testid="new-milestone-tag-prefix">
                {`${group}::`}
              </span>
            )}
            <input
              ref={inputRef}
              type="text"
              data-testid="new-milestone-new-tag"
              aria-label={`Filter or name a tag in ${shownGroup}`}
              placeholder="Filter or name a tag"
              value={value}
              onChange={(e) => onValue(e.target.value)}
              onKeyDown={onKey}
              className="min-w-0 flex-1 bg-input border border-edge text-primary placeholder-muted focus:outline-hidden focus:ring-1 focus:ring-edge-strong focus:border-edge-strong px-2 py-1 text-xs rounded-sm"
            />
          </div>
          {group === null ? (
            <p className="px-2 py-1.5 text-xs text-muted">
              Whether this tag already exists is checked when you create the milestone.
            </p>
          ) : (
            <TagList {...props} group={group} onChoose={choose} listRef={listRef} onListKey={onListKey} />
          )}
        </div>
      )}
      {error}
    </div>
  );
}
