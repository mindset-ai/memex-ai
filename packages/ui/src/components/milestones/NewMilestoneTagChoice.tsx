// spec-590 t-15 — the New milestone dialog's tag choice: a new tag in the milestone tag
// group ("will be created"), or an existing tag in the group that no milestone holds.
//
// Nothing is defaulted in silence (std-50). When the tag group could not be read, the
// dialog says so, Existing is disabled (it cannot know which tags are in the group), and
// a new tag says its duplicate check is the server's. When the catalogue could not be
// read, Existing says that, rather than "no tag is free".

import type { ReactNode } from 'react';
import type { Tag } from '../../api/types';
import { formatTagString } from '../TagDialogShell';
import type { FormValues, TagMode } from './newMilestoneForm';

export type Loadable<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

export interface NewMilestoneTagChoiceProps {
  /** The milestone tag group, or null when it could not be read. */
  group: string | null;
  values: FormValues;
  /** The catalogue's unbound tags in the group (empty while loading or on error). */
  freeTags: readonly Tag[];
  catalogue: Loadable<unknown>;
  onMode: (mode: TagMode) => void;
  onNewTag: (value: string) => void;
  onExisting: (tagId: string) => void;
  error: ReactNode;
  describedBy: string | undefined;
  inputClass: string;
}

function ExistingTags({ group, values, freeTags, catalogue, onExisting, describedBy, inputClass }: NewMilestoneTagChoiceProps) {
  if (catalogue.status === 'error') {
    return <p className="text-xs text-status-danger-text">{`Could not load tags: ${catalogue.message}`}</p>;
  }
  if (catalogue.status === 'loading') return <p className="text-xs text-muted">Loading tags…</p>;
  if (freeTags.length === 0) return <p className="text-xs text-muted">{`No tag in ${group} is free to bind.`}</p>;
  return (
    <select
      aria-label={`Existing tag in ${group}`}
      data-testid="new-milestone-existing-tag"
      className={inputClass}
      value={values.existingTagId}
      onChange={(e) => onExisting(e.target.value)}
      aria-describedby={describedBy}
    >
      <option value="">Choose a tag…</option>
      {freeTags.map((t) => (
        <option key={t.id} value={t.id}>
          {formatTagString(t)}
        </option>
      ))}
    </select>
  );
}

export function NewMilestoneTagChoice(props: NewMilestoneTagChoiceProps) {
  const { group, values, onMode, onNewTag, error, describedBy, inputClass } = props;
  const shownGroup = group ?? 'the milestone tag group';
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium text-secondary">Tag</legend>
      <p className="text-xs text-muted">A Spec is in this milestone when it carries this tag.</p>
      {group === null && (
        <p className="text-xs text-status-danger-text" data-testid="new-milestone-group-unread">
          The milestone tag group could not be read.
        </p>
      )}
      <label className="flex items-center gap-2 text-sm text-primary">
        <input type="radio" name="new-milestone-tag-mode" checked={values.tagMode === 'new'} onChange={() => onMode('new')} />
        New tag
      </label>
      {values.tagMode === 'new' && (
        <div className="pl-6 space-y-1">
          <div className="flex items-center gap-1 text-sm">
            {group !== null && (
              <span className="text-muted" aria-hidden="true">
                {`${group}::`}
              </span>
            )}
            <input
              aria-label={`New tag in ${shownGroup}`}
              data-testid="new-milestone-new-tag"
              className={inputClass}
              value={values.newTag}
              onChange={(e) => onNewTag(e.target.value)}
              aria-describedby={describedBy}
            />
          </div>
          <p className="text-xs text-muted">The tag will be created.</p>
          {group === null && (
            <p className="text-xs text-muted">Whether this tag already exists is checked when you create the milestone.</p>
          )}
        </div>
      )}
      <label className="flex items-center gap-2 text-sm text-primary">
        <input
          type="radio"
          name="new-milestone-tag-mode"
          checked={values.tagMode === 'existing'}
          disabled={group === null}
          onChange={() => onMode('existing')}
        />
        Existing tag
      </label>
      {values.tagMode === 'existing' && group !== null && (
        <div className="pl-6 space-y-1">
          <ExistingTags {...props} />
        </div>
      )}
      {error}
    </fieldset>
  );
}
