// spec-608 t-8 (dec-4) — one need section, edited in place: its text in a box, Cancel and
// Save. It replaces the section's card while open, so the edit happens where the section
// is read. Escape cancels, as Cancel does.
//
// Save sends the text through `onSave` (the generic section write) and nothing else: no
// reason is asked for here, whatever the stage. Whether the edit needs one is the
// server's call (t-4's milestone hook), and Scope changes asks for it after the reload.
// A save that changed nothing is not offered, so an unchanged section never records an
// edit. A refusal (a Done or archived milestone, or any other failure) is shown in the
// editor in the server's words, and what was typed stays.
//
// SOMEONE ELSE'S EDIT. The editor keeps the text it opened with. If the section's text
// changes underneath it (another person or an agent saved, and the page reloaded), it
// says so and offers "Use the new text"; otherwise the person's own text stays, and a
// Save replaces the newer text knowingly rather than silently.

import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';

interface NeedSectionEditorProps {
  sectionId: string;
  title: string;
  /** The section's text as the page has it now. */
  content: string;
  /** Writes the new text; rejects with the server's refusal. */
  onSave: (content: string) => Promise<void>;
  onCancel: () => void;
}

export function NeedSectionEditor({ sectionId, title, content, onSave, onCancel }: NeedSectionEditorProps) {
  const [openedWith, setOpenedWith] = useState(content);
  const [text, setText] = useState(content);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const boxId = `milestone-need-edit-${sectionId}`;
  const changedElsewhere = content !== openedWith;
  const unchanged = text === content;

  const takeNewText = () => {
    setOpenedWith(content);
    setText(content);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || unchanged) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(text);
    } catch (err) {
      setError(messageOf(err, 'Could not save the section.'));
      setSaving(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    onCancel();
  };

  return (
    <form
      aria-label={`Edit ${title}`}
      onSubmit={submit}
      onKeyDown={onKeyDown}
      className="space-y-2 rounded-lg border border-edge-subtle p-3"
      noValidate
    >
      <label htmlFor={boxId} className="block text-sm font-semibold text-heading">
        {title}
      </label>
      <textarea
        id={boxId}
        className="min-h-32 w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent"
        value={text}
        onChange={(e) => setText(e.target.value)}
        autoFocus
      />
      {changedElsewhere && (
        <p role="status" className="flex flex-wrap items-baseline gap-x-2 text-xs text-secondary">
          <span>This section changed since you opened it.</span>
          <button type="button" onClick={takeNewText} className="font-medium text-accent hover:underline">
            Use the new text
          </button>
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving || unchanged}>
          Save
        </Button>
      </div>
    </form>
  );
}
