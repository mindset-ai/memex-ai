import { useId, useState, type FormEvent } from 'react';
import { updateStandardPlainTerms, type StandardPlainTerms as PlainTerms } from '../../api/standards';
import { Button, Input } from '../../components/ui';

/**
 * A Standard's short name and its plain-language sentence, on the Standard's own page
 * (spec-669 dec-1). The coding agent that writes a Standard writes these; a person can
 * change them here. Someone who cannot write (an anonymous reader of a public Memex)
 * sees the words and no control.
 *
 * The limits are the server's: it owns them and refuses a longer value. They are
 * repeated here only so the boxes stop a person before the refusal does.
 */
const SHORT_NAME_MAX = 60;
const PLAIN_SUMMARY_MAX = 240;

export interface StandardPlainTermsProps {
  docId: string;
  shortName: string | null;
  plainSummary: string | null;
  canEdit: boolean;
  onSaved: (saved: PlainTerms) => void;
}

export function StandardPlainTerms({ docId, shortName, plainSummary, canEdit, onSaved }: StandardPlainTermsProps) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [sentence, setSentence] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const sentenceId = useId();

  const open = () => {
    setName(shortName ?? '');
    setSentence(plainSummary ?? '');
    setError(null);
    setEditing(true);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      onSaved(await updateStandardPlainTerms(docId, { shortName: name, plainSummary: sentence }));
      setEditing(false);
    } catch (err) {
      // What the person typed stays in the boxes.
      setError(err instanceof Error ? err.message : 'The change was not saved.');
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form
        onSubmit={save}
        className="mt-3 flex max-w-xl flex-col gap-3 rounded-lg border border-edge-subtle bg-panel p-4"
        data-testid="standard-plain-terms-form"
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={nameId} className="text-xs font-medium text-secondary">
            Short name
          </label>
          <Input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={SHORT_NAME_MAX}
            placeholder="A few words, as you would say it"
            autoFocus
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={sentenceId} className="text-xs font-medium text-secondary">
            In plain language
          </label>
          <Input
            id={sentenceId}
            value={sentence}
            onChange={(e) => setSentence(e.target.value)}
            maxLength={PLAIN_SUMMARY_MAX}
            placeholder="One sentence on what this rule asks for"
            aria-describedby={`${sentenceId}-help`}
          />
          <p id={`${sentenceId}-help`} className="text-xs text-muted">
            Shown on the Standards page in place of the full rule. Leave a box empty to clear it.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-status-danger-text">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)} disabled={saving}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }

  if (!shortName && !plainSummary && !canEdit) return null;

  // The page's title is the Standard's own; the sentence opens it in plain words. The
  // short name is what the Standards page shows on the card, so here it stands in only
  // while there is no sentence (and is always in the edit form).
  const lead = plainSummary ?? shortName;

  if (!lead) {
    return (
      <div className="mt-4 flex max-w-2xl flex-wrap items-baseline gap-x-3 gap-y-1" data-testid="standard-plain-terms">
        <p className="text-sm text-muted">No plain-language summary yet.</p>
        {canEdit && (
          <button
            type="button"
            onClick={open}
            className="text-sm font-medium text-accent hover:underline"
            data-testid="standard-plain-terms-edit"
          >
            Add one
            <span className="sr-only"> the short name and plain-language sentence</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="mt-4 max-w-2xl" data-testid="standard-plain-terms">
      <p className="text-base text-secondary leading-relaxed">
        {lead}
        {canEdit && (
          <button
            type="button"
            onClick={open}
            aria-label="Edit the short name and plain-language sentence"
            title="Edit the short name and plain-language sentence"
            className="ml-2 inline-flex align-baseline text-muted hover:text-accent"
            data-testid="standard-plain-terms-edit"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </p>
    </div>
  );
}
