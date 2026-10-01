// spec-578 t-7 — the specify lens (also draft's): the narrative read at full width, no map.
//
// Each section is today's SectionCard, as the tabbed Narrative renders it: the same
// sanitised markdown path, the same comment surface beside the section (an anchored
// comment at its passage, a section-level one at the section's top — spec-100 / spec-325),
// the same "Focus chat on this section", composer and gates (canWrite comments, canEdit
// edits). Reusing it is what keeps the two pages from drifting; the outline rail is left
// out so the narrative takes the full reading width.
//
// While decisions are still open, a callout names them and opens each on the map. The
// condition, the count and the list come from one filter — `open`, the predicate the
// gate line counts with (countUnresolvedDecisions), and the tests pin that the two agree.
// Comments on decisions and tasks are read in the map's item detail; each item that has
// open ones is listed and opens the map at that item.
import { useState } from 'react';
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
  /** A ?comment=c-N link to a section comment: its SectionCard pins it (spec-325). */
  deepLinkCommentSeq?: number | null;
}

export function SpecifyLens({ model, canWrite, canEdit, onCommentsChange, onOpenOnMap, deepLinkCommentSeq = null }: Props) {
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const openDecisions = model.decisions.filter((d) => d.status === 'open');
  const openCount = (id: string) => (model.commentsByItemId.get(id) ?? []).filter((c) => !c.resolvedAt).length;
  const commented = [
    ...model.decisions.map((d) => ({ id: d.id, handle: `dec-${d.seq}`, n: openCount(d.id) })),
    ...model.tasks.map((t) => ({ id: t.id, handle: `t-${t.seq}`, n: openCount(t.id) })),
  ].filter((i) => i.n > 0);

  return (
    <div data-testid="specify-lens" className="mt-3 space-y-3">
      {openDecisions.length > 0 && (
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

      {commented.length > 0 && (
        <p data-testid="other-item-comments" className="flex flex-wrap items-center gap-x-2 text-xs text-secondary">
          <span>Open comments on the map:</span>
          {commented.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => onOpenOnMap(i.id)}
              className="underline-offset-2 hover:text-heading hover:underline"
            >
              <span className="font-mono">{i.handle}</span> ({i.n})
            </button>
          ))}
        </p>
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
          deepLinkCommentSeq={deepLinkCommentSeq}
        />
      ))}
    </div>
  );
}
