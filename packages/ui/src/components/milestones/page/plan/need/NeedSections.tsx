// spec-590 t-16 — the need's sections, rendered as on a Spec, and the chips that start
// a new one (Design & UX § Plan, dec-3).
//
// Each section is the Spec page's own <SectionCard>, so a milestone's need reads exactly
// like a Spec's narrative. Comments on a milestone's sections are not part of this Spec,
// so the card's comment composer is off (canWrite false on the card), and so is its
// "Focus chat" control: the milestone page has no assistant (dec-7).
//
// The chips offer the suggested sections not used yet, then "+ Your own section".
// Choosing one opens a small form (title, content) and hands the new section to
// `onAddSection`. The chips show only when the page has a write path to give them
// (`onAddSection`) and the visitor can write; nothing ever nags about a missing section.
//
// t-30 items 17 and 18: with no sections, the prototype's line "Nothing written yet.",
// plus "Start with a suggested section, or add your own." for someone who can. The chips
// read as optional adds: dashed, with a "+ " the accessible name leaves out, so each
// chip is still named for its section.
//
// spec-608 t-8 (dec-4): each section is edited in place, one at a time, at every stage
// before Done. "Edit <title>" opens NeedSectionEditor where the card was; Save goes
// through the generic section write (updateSectionContent), then the page reloads
// through `onChanged`, so Scope changes and the reasons banner show what the server
// recorded. Nothing here decides whether an edit needs a reason: t-4's milestone hook
// does.
//
// Until the reload brings the saved text, the section shows it; the overlay lifts once
// the section's text moves off what it was before the save (our text arrived, or someone
// else's newer one did), so the old text never flashes back. If the section being edited
// disappears (deleted or split elsewhere), the editor closes and Edit comes back for the
// rest.
//
// Done is read-only (dec-4 narrows spec-591 dec-9): no Edit and no chips, and a visitor
// who cannot write gets neither either. Today an archived milestone never reaches this
// view (useMilestoneDetail reads it as not found); spec-599 t-4 will show it through the
// shell with canWrite off, which this already honours. The server refuses Done and
// archived edits on every route regardless.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { MilestoneStage } from '@memex/shared';
import { updateSectionContent } from '../../../../../api/docs';
import type { MilestoneSection, NewMilestoneSection } from '../../../../../api/milestones';
import type { DocSection } from '../../../../../api/types';
import { SectionCard } from '../../../../SectionCard';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';
import { NeedSectionEditor } from './NeedSectionEditor';
import { OWN_SECTION_TYPE, unusedSuggestions, type SuggestedSection } from './suggestedSections';

export type NewNeedSection = NewMilestoneSection;

export interface NeedSectionsProps {
  sections: readonly MilestoneSection[];
  canWrite: boolean;
  /** The milestone's stage: on Done the need is read-only. */
  stage: MilestoneStage;
  /** Reload the milestone after an edit, so Scope changes and the banner catch up. */
  onChanged: () => void;
  /** Writes a new section on the milestone. Absent → no chips. */
  onAddSection?: (section: NewNeedSection) => Promise<void>;
}

/** Text just saved, shown until the reload moves the section off `before`. */
interface SavedText {
  id: string;
  content: string;
  before: string;
}

function asDocSection(s: MilestoneSection): DocSection {
  return { id: s.id, sectionType: s.sectionType, title: s.title, content: s.content, seq: s.seq, createdAt: '', updatedAt: '' };
}

const sectionTitle = (s: MilestoneSection) => s.title || s.sectionType;

export function NeedSections({ sections, canWrite, stage, onChanged, onAddSection }: NeedSectionsProps) {
  const [choice, setChoice] = useState<SuggestedSection | 'own' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedText | null>(null);
  const editable = canWrite && stage !== 'done';
  const showChips = editable && onAddSection !== undefined;
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const returnFocusTo = useRef<string | null>(null);
  // The open editor belongs to a section still on the page, or to none.
  const openId = editable && sections.some((s) => s.id === editingId) ? editingId : null;

  // The overlay lifts once the section's text is no longer what it was before the save.
  useEffect(() => {
    if (saved === null) return;
    const now = sections.find((s) => s.id === saved.id);
    if (now === undefined || now.content !== saved.before) setSaved(null);
  }, [sections, saved]);

  // An editor whose section went away (or whose milestone went Done) is closed for good,
  // so the section coming back later does not reopen it.
  useEffect(() => {
    if (editingId !== null && openId === null) setEditingId(null);
  }, [editingId, openId]);

  // After Cancel or Save, focus goes back to the section's Edit.
  useEffect(() => {
    if (openId !== null || returnFocusTo.current === null) return;
    editButtons.current.get(returnFocusTo.current)?.focus();
    returnFocusTo.current = null;
  }, [openId]);

  const close = (id: string) => {
    returnFocusTo.current = id;
    setEditingId(null);
  };

  const save = async (s: MilestoneSection, content: string) => {
    await updateSectionContent(s.id, content);
    setSaved({ id: s.id, content, before: s.content });
    close(s.id);
    onChanged();
  };

  return (
    <div className="space-y-3" data-testid="milestone-need-sections">
      {sections.length === 0 && (
        <p className="text-sm text-secondary">
          {showChips ? 'Nothing written yet. Start with a suggested section, or add your own.' : 'Nothing written yet.'}
        </p>
      )}
      {sections.map((s, i) => {
        const shown = saved?.id === s.id ? { ...s, content: saved.content } : s;
        const title = sectionTitle(s);
        return (
          <div key={s.id} data-testid={`milestone-need-section-${s.id}`}>
            {openId === s.id ? (
              <NeedSectionEditor
                sectionId={s.id}
                title={title}
                content={shown.content}
                onSave={(content) => save(s, content)}
                onCancel={() => close(s.id)}
              />
            ) : (
              <>
                <SectionCard
                  section={asDocSection(shown)}
                  sectionNumber={i + 1}
                  canWrite={false}
                  canEdit={false}
                  chatFocus={false}
                />
                {editable && openId === null && (
                  <div className="flex justify-end px-5">
                    <button
                      type="button"
                      ref={(el) => {
                        if (el) editButtons.current.set(s.id, el);
                        else editButtons.current.delete(s.id);
                      }}
                      aria-label={`Edit ${title}`}
                      onClick={() => setEditingId(s.id)}
                      className="rounded-sm px-1 text-xs font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Edit
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
      {showChips && choice === null && <SectionChips sections={sections} onChoose={setChoice} />}
      {showChips && choice !== null && (
        <NewSectionForm choice={choice} onAdd={onAddSection} onDone={() => setChoice(null)} />
      )}
    </div>
  );
}

function SectionChips({
  sections,
  onChoose,
}: {
  sections: readonly MilestoneSection[];
  onChoose: (choice: SuggestedSection | 'own') => void;
}) {
  const chip =
    'rounded-full border border-dashed border-edge-strong px-2.5 py-1 text-xs font-semibold text-secondary hover:border-accent hover:text-heading';
  return (
    <div className="flex flex-wrap gap-2" data-testid="milestone-section-chips" aria-label="Add a section">
      {unusedSuggestions(sections).map((s) => (
        <button key={s.sectionType} type="button" className={chip} onClick={() => onChoose(s)}>
          <span aria-hidden="true">+ </span>
          {s.title}
        </button>
      ))}
      <button type="button" className={chip} onClick={() => onChoose('own')}>
        + Your own section
      </button>
    </div>
  );
}

function NewSectionForm({
  choice,
  onAdd,
  onDone,
}: {
  choice: SuggestedSection | 'own';
  onAdd: (section: NewNeedSection) => Promise<void>;
  onDone: () => void;
}) {
  const own = choice === 'own';
  const [title, setTitle] = useState(own ? '' : choice.title);
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const name = own ? 'New section' : `New section: ${choice.title}`;
  const input =
    'w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (title.trim().length === 0) {
      setError('Give the section a title.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onAdd({ sectionType: own ? OWN_SECTION_TYPE : choice.sectionType, title: title.trim(), content });
      onDone();
    } catch (err) {
      setError(messageOf(err, 'Could not add the section.'));
      setSaving(false);
    }
  };

  return (
    <form aria-label={name} onSubmit={submit} className="space-y-2 rounded-lg border border-edge-subtle p-3" noValidate>
      {own && (
        <div className="space-y-1">
          <label htmlFor="milestone-new-section-title" className="block text-xs font-medium text-secondary">
            Title
          </label>
          <input
            id="milestone-new-section-title"
            className={input}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
          />
        </div>
      )}
      {!own && <p className="text-sm font-semibold text-heading">{choice.title}</p>}
      <div className="space-y-1">
        <label htmlFor="milestone-new-section-content" className="block text-xs font-medium text-secondary">
          Content
        </label>
        <textarea
          id="milestone-new-section-content"
          className={`${input} min-h-24`}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          autoFocus={!own}
        />
      </div>
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          Add section
        </Button>
      </div>
    </form>
  );
}
