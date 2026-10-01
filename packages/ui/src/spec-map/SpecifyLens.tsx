// spec-578 t-7 — the specify lens (also draft's): the narrative read at full width, no map.
//
// Each section is today's SectionCard, as the tabbed Narrative renders it: the same
// sanitised markdown path, the same comment surface beside the section (an anchored
// comment at its passage, a section-level one at the section's top — spec-100 / spec-325),
// the same "Focus chat on this section", composer and gates (canWrite comments, canEdit
// edits). Reusing it is what keeps the two pages from drifting; the outline rail is left
// out so the narrative takes the full reading width.
//
// While decisions are still open, a callout names them and opens each on the map. It
// counts "open" exactly as the gate line does (countUnresolvedDecisions), so the two
// never disagree. Comments on decisions and tasks live on the map's items; a line says
// how many are open and takes the reader there.
import { useState } from 'react';
import { countUnresolvedDecisions } from '@memex/shared';
import { SectionCard } from '../components/SectionCard';
import type { SpecViewModel } from './specViewModel';

interface Props {
  model: SpecViewModel;
  canWrite: boolean;
  canEdit: boolean;
  /** A comment was added, resolved or deleted: re-read the Spec. */
  onCommentsChange: () => void;
  /** Open the build lens, with this item selected when an id is given. */
  onOpenOnMap: (itemId?: string) => void;
}

export function SpecifyLens({ model, canWrite, canEdit, onCommentsChange, onOpenOnMap }: Props) {
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const openDecisions = model.decisions.filter((d) => d.status === 'open');
  const sectionIds = new Set(model.sections.map((s) => s.id));
  const otherOpenComments = [...model.commentsByItemId.entries()]
    .filter(([id]) => !sectionIds.has(id))
    .reduce((n, [, list]) => n + list.filter((c) => !c.resolvedAt).length, 0);

  return (
    <div data-testid="specify-lens" className="mt-3 space-y-3">
      {countUnresolvedDecisions(model.decisions) > 0 && (
        <div
          data-testid="open-decisions-callout"
          className="rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm"
        >
          <p className="text-primary">
            {openDecisions.length === 1 ? '1 decision is still open' : `${openDecisions.length} decisions are still open`} — see
            {openDecisions.length === 1 ? ' it' : ' them'} on the map:
          </p>
          <ul className="mt-1 flex flex-wrap gap-2">
            {openDecisions.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => onOpenOnMap(d.id)}
                  className="rounded-sm text-left text-secondary underline-offset-2 hover:text-heading hover:underline"
                >
                  <span className="font-mono text-xs">dec-{d.seq}</span> {d.title}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {otherOpenComments > 0 && (
        <button
          type="button"
          data-testid="other-item-comments"
          onClick={() => onOpenOnMap()}
          className="text-xs text-secondary underline-offset-2 hover:text-heading hover:underline"
        >
          {otherOpenComments === 1 ? '1 open comment' : `${otherOpenComments} open comments`} on decisions and tasks — on the map
        </button>
      )}

      {model.sections.map((section, index) => (
        <SectionCard
          key={section.id}
          section={section}
          sectionNumber={index + 1}
          isSelected={section.id === selectedSectionId}
          commentCount={(model.commentsByItemId.get(section.id) ?? []).filter((c) => !c.resolvedAt).length}
          comments={model.commentsByItemId.get(section.id) ?? []}
          onCommentsChange={onCommentsChange}
          onSelect={setSelectedSectionId}
          canWrite={canWrite}
          canEdit={canEdit}
        />
      ))}
    </div>
  );
}
