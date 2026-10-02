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
import { CommentMarkdown } from '../components/CommentTray';
import type { Comment } from '../api/types';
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
    <div data-testid="specify-lens" className="mt-1 space-y-4">
      <p className="max-w-xl text-[13px] text-muted">
        The narrative, with each section&apos;s comments beside it. The map of decisions, ACs, tasks and issues is under
        the Build level.
      </p>
      {openDecisions.length > 0 && (
        <div data-testid="open-decisions-callout" className="verify-before-done">
          <p>
            <b>{openDecisions.length === 1 ? '1 decision to settle' : `${openDecisions.length} decisions to settle`}</b> —
            resolving {openDecisions.length === 1 ? 'it' : 'them'} is what closes this phase.
          </p>
          <div className="flex flex-wrap gap-2">
            {openDecisions.map((d) => (
              <button key={d.id} type="button" onClick={() => onOpenOnMap(d.id)} className="verify-chip">
                dec-{d.seq} · {d.title.length > 40 ? `${d.title.slice(0, 39).trimEnd()}…` : d.title}
              </button>
            ))}
          </div>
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

      {model.sections.map((section, index) => {
        const comments = model.commentsByItemId.get(section.id) ?? [];
        const open = comments.filter((c) => !c.resolvedAt);
        return (
          // t-14: the prototype's reading row — the passage, and its comments beside it.
          <div key={section.id} className="specify-row">
            <SectionCard
              section={section}
              sectionNumber={index + 1}
              variant="reading"
              isSelected={section.id === selectedSectionId}
              commentCount={open.length}
              comments={comments}
              onCommentsChange={onCommentsChange}
              onSelect={setSelectedSectionId}
              canWrite={canWrite}
              canEdit={canEdit}
              deepLinkCommentSeq={deepLinkCommentSeq}
            />
            <aside aria-label={`Comments on ${section.title}`} className="specify-rail">
              <h4 className="map-colhead font-game">Comments · {open.length}</h4>
              {open.length === 0 ? (
                <p className="text-xs text-muted">No comments on this section.</p>
              ) : (
                open.map((c) => <RailComment key={c.id} comment={c} docId={model.doc.id} />)
              )}
            </aside>
          </div>
        );
      })}
    </div>
  );
}

/** One open comment in a section's rail: who, what kind, when, then its text. */
function RailComment({ comment, docId }: { comment: Comment; docId: string }) {
  return (
    <div data-testid="rail-comment" className="specify-rail-card">
      <p className="flex flex-wrap gap-2 font-mono text-[11.5px] text-muted">
        <span>{comment.authorName}</span>
        {comment.commentType && <span>{comment.commentType}</span>}
        <span>open</span>
        <span>{comment.createdAt.slice(0, 10)}</span>
      </p>
      <CommentMarkdown content={comment.content} parentDocId={docId} className="mt-1.5 text-[13px] leading-normal text-primary wrap-break-word" />
    </div>
  );
}
