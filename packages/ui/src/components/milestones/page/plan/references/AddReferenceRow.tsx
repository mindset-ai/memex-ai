// spec-590 t-33 — add a reference by pasting a link, inline (Will, 2026-10-22; replaces
// t-16's four-field dialog).
//
// One row at the end of the References list: a single "Paste a link" field, focused.
// Once there is a link, the row shows the kind it inferred as a chip (a real button that
// opens a menu of dec-5's four kinds) and a label derived from the URL, editable in
// place. Both defaults are visible before saving (std-50), and once a person picks a
// kind or edits the label, a later change to the link leaves that choice alone. "+ Add a
// note" expands a one-line note. Enter saves, Esc discards (Esc inside the kind menu only
// closes the menu). Nothing is checked here: the server's validation is the one rule set
// (ac-17), and its refusal shows inline on the row with what was typed kept.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  MILESTONE_REFERENCE_KINDS,
  type MilestoneReference,
  type MilestoneReferenceKind,
} from '../../../../../api/milestones';
import { Button } from '../../../../ui/Button';
import { Input } from '../../../../ui/Input';
import { messageOf } from '../../messageOf';
import { REFERENCE_KIND_LABELS, deriveReferenceLabel, inferReferenceKind } from './referenceLink';

export interface AddReferenceRowProps {
  /** A reference write is in flight: Add is held back until it lands. */
  busy: boolean;
  /** Writes the reference; rejects with the server's refusal. */
  onSave: (reference: MilestoneReference) => Promise<void>;
  onCancel: () => void;
}

const ERROR_ID = 'milestone-reference-new-error';

export function AddReferenceRow({ busy, onSave, onCancel }: AddReferenceRowProps) {
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [labelEdited, setLabelEdited] = useState(false);
  const [kind, setKind] = useState<MilestoneReferenceKind>('link');
  const [kindChosen, setKindChosen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const hasLink = url.trim().length > 0;

  const changeUrl = (next: string) => {
    setUrl(next);
    if (!labelEdited) setLabel(deriveReferenceLabel(next));
    if (!kindChosen) setKind(inferReferenceKind(next));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !hasLink) return;
    setError(null);
    const trimmedNote = note.trim();
    try {
      await onSave({
        kind,
        label: label.trim(),
        url: url.trim(),
        ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
      });
    } catch (err) {
      setError(messageOf(err, 'Could not add the reference.'));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    onCancel();
  };

  const invalid = error ? { 'aria-invalid': true, 'aria-describedby': ERROR_ID } : {};

  return (
    <li data-testid="milestone-reference-new" className="py-1.5 text-sm">
      <form
        noValidate
        aria-label="New reference"
        onSubmit={submit}
        onKeyDown={onKeyDown}
        className="grid grid-cols-1 gap-x-2.5 gap-y-1.5 sm:grid-cols-[100px_minmax(0,1fr)_auto] sm:items-start"
      >
        {/* The kind's column: empty, and on narrow screens absent, until there is a link. */}
        <span className={hasLink ? 'sm:pt-1.5' : 'hidden sm:block'}>
          {hasLink && (
            <KindChip
              kind={kind}
              onPick={(k) => {
                setKind(k);
                setKindChosen(true);
              }}
            />
          )}
        </span>
        <div className="min-w-0 space-y-1.5">
          <label htmlFor="milestone-reference-new-url" className="sr-only">
            Link
          </label>
          <Input
            id="milestone-reference-new-url"
            type="url"
            inputMode="url"
            placeholder="Paste a link"
            value={url}
            onChange={(e) => changeUrl(e.target.value)}
            autoFocus
            {...invalid}
          />
          {hasLink && (
            <>
              <label htmlFor="milestone-reference-new-label" className="sr-only">
                Label
              </label>
              <Input
                id="milestone-reference-new-label"
                value={label}
                onChange={(e) => {
                  setLabel(e.target.value);
                  setLabelEdited(true);
                }}
                {...invalid}
              />
              {noteOpen ? (
                <>
                  <label htmlFor="milestone-reference-new-note" className="sr-only">
                    Note
                  </label>
                  <Input
                    id="milestone-reference-new-note"
                    placeholder="A note (optional)"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    autoFocus
                    {...invalid}
                  />
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setNoteOpen(true)}
                  className="text-xs font-semibold text-accent hover:underline"
                >
                  + Add a note
                </button>
              )}
            </>
          )}
          {error && (
            <p id={ERROR_ID} role="alert" className="text-xs text-status-danger-text">
              {error}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !hasLink}>
            Add
          </Button>
        </div>
      </form>
    </li>
  );
}

/** "document", "link" …, but "Claude artifact" keeps its capital: it is a name. */
const kindPhrase = (kind: MilestoneReferenceKind) =>
  kind === 'claude_artifact' ? REFERENCE_KIND_LABELS[kind] : REFERENCE_KIND_LABELS[kind].toLowerCase();

/**
 * The kind as a chip: a real button that opens a menu of the four kinds, built for the
 * keyboard as the ⋯ re-order menu is (ac-45): focus starts on the current kind; Arrow
 * keys, Home and End move; Enter or a click picks; Esc or Tab closes; focus returns to
 * the chip.
 */
function KindChip({ kind, onPick }: { kind: MilestoneReferenceKind; onPick: (kind: MilestoneReferenceKind) => void }) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (open) itemRefs.current[MILESTONE_REFERENCE_KINDS.indexOf(kind)]?.focus();
    // Only on opening: the kind cannot change while the menu is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A pointer press anywhere else closes it, like any menu.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    chipRef.current?.focus();
  };

  const focusItem = (index: number) => {
    const n = MILESTONE_REFERENCE_KINDS.length;
    itemRefs.current[((index % n) + n) % n]?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLSpanElement>) => {
    const at = itemRefs.current.findIndex((el) => el === document.activeElement);
    if (e.key === 'ArrowDown') focusItem(at + 1);
    else if (e.key === 'ArrowUp') focusItem(at - 1);
    else if (e.key === 'Home') focusItem(0);
    else if (e.key === 'End') focusItem(MILESTONE_REFERENCE_KINDS.length - 1);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') {
      // Leave the menu as if it had never opened: focus moves on from the chip.
      setOpen(false);
      chipRef.current?.focus();
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <span ref={wrapRef} className="relative inline-block">
      <button
        ref={chipRef}
        type="button"
        aria-label={`Kind: ${kindPhrase(kind)}, change`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-full border border-edge px-2 py-0.5 text-[11px] font-semibold text-accent hover:bg-overlay focus-visible:outline-2 focus-visible:outline-accent"
      >
        {REFERENCE_KIND_LABELS[kind]}
        <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path d="M5.5 7.5 10 12l4.5-4.5h-9z" />
        </svg>
      </button>
      {open && (
        <span
          role="menu"
          aria-label="Kind"
          onKeyDown={onMenuKey}
          className="absolute left-0 top-full z-30 mt-1 block w-40 rounded-lg border border-edge bg-panel py-1 shadow-xl"
        >
          {MILESTONE_REFERENCE_KINDS.map((k, i) => (
            <button
              key={k}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={k === kind}
              tabIndex={-1}
              onClick={() => {
                onPick(k);
                close();
              }}
              className="block w-full px-3 py-1.5 text-left text-sm text-secondary hover:bg-overlay hover:text-primary focus:bg-overlay focus:text-primary focus:outline-hidden"
            >
              {REFERENCE_KIND_LABELS[k]}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
