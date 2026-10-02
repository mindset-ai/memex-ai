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
import { useEffect, useRef, useState } from 'react';
import { SectionCard } from '../components/SectionCard';
import { CommentMarkdown } from '../components/CommentTray';
import { useAuth } from '../components/AuthContext';
import type { Comment } from '../api/types';
import { deleteComment, resolveComment } from '../api/client';
import { buildCommentLink } from '../utils/commentDeepLink';
import { buildAnchorRange } from '../utils/anchorHighlight';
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
  // t-14: the rail is the one place a section comment is read. Hovering a card
  // highlights its passage; a comment link (?comment=c-N) lands on its card.
  const [hovered, setHovered] = useState<number | null>(null);
  const linked = deepLinkCommentSeq;
  // The lens owns the one passage highlight (#766 review M1): the hovered card's
  // comment, else the linked one. Painting it here — not per section — means a
  // section that is not involved can never wipe it, and leaving a hovered card
  // hands the highlight straight back to the linked passage.
  const painted = hovered ?? linked ?? null;
  useEffect(() => {
    if (painted == null) return;
    const registry = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
    if (!registry || typeof Highlight === 'undefined') return;
    const end = document.getElementById(`marker-c-${painted}`);
    const range = end ? buildAnchorRange(end, document.getElementById(`marker-c-${painted}-start`)) : null;
    if (!range) return;
    registry.set('geo-anchor', new Highlight(range));
    return () => {
      registry.delete('geo-anchor');
    };
  }, [painted, model.sections, model.commentsByItemId]);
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
              highlightSeq={highlightIn(open, hovered, linked)}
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
                open.map((c) => (
                  <RailComment
                    key={c.id}
                    comment={c}
                    docId={model.doc.id}
                    canWrite={canWrite}
                    linked={c.seq != null && c.seq === linked}
                    onHover={(on) => setHovered(on && c.seq != null ? c.seq : null)}
                    onChanged={onCommentsChange}
                  />
                ))
              )}
            </aside>
          </div>
        );
      })}
    </div>
  );
}

/** The comment whose passage a section highlights: the hovered card's, else the linked one's. */
function highlightIn(open: Comment[], hovered: number | null, linked: number | null | undefined): number | null {
  const owns = (seq: number | null | undefined) => seq != null && open.some((c) => c.seq === seq);
  if (owns(hovered)) return hovered;
  return owns(linked) ? (linked as number) : null;
}

const PREVIEW = 280;

/** One open comment in a section's rail: who, what kind, when, its text, and — for a
 *  writer — what the pop-up used to offer: done, copy a link, delete their own. */
function RailComment({
  comment,
  docId,
  canWrite,
  linked,
  onHover,
  onChanged,
}: {
  comment: Comment;
  docId: string;
  canWrite: boolean;
  linked: boolean;
  onHover: (on: boolean) => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (linked) ref.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [linked]);
  const long = comment.content.length > PREVIEW;
  const text = long && !expanded ? `${comment.content.slice(0, PREVIEW).trimEnd()}…` : comment.content;
  const act = async (call: () => Promise<unknown>) => {
    try {
      await call();
      onChanged();
    } catch (err) {
      console.error('Comment action failed:', err);
    }
  };
  const copy = () => {
    if (comment.seq == null) return;
    void navigator.clipboard?.writeText(buildCommentLink(window.location.href, comment.seq));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div
      ref={ref}
      data-testid="rail-comment"
      aria-current={linked ? 'true' : undefined}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      className="specify-rail-card"
    >
      <p className="flex flex-wrap gap-2 font-mono text-[11.5px] text-muted">
        <span>{comment.authorName}</span>
        {comment.commentType && <span>{comment.commentType}</span>}
        <span>open</span>
        <span>{comment.createdAt.slice(0, 10)}</span>
      </p>
      <CommentMarkdown content={text} parentDocId={docId} className="mt-1.5 text-[13px] leading-normal text-primary wrap-break-word" />
      {long && (
        <button type="button" onClick={() => setExpanded((v) => !v)} className="mt-1 text-[11px] text-accent hover:underline">
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
      {canWrite && (
        <div className="mt-2 flex items-center gap-3 border-t border-edge-subtle pt-2 text-[11px]">
          <button type="button" onClick={() => void act(() => resolveComment(comment.id))} className="text-secondary hover:text-status-success-text">
            ✓ Done
          </button>
          {comment.seq != null && (
            <button type="button" aria-label="Copy link to this comment" title="Copy link to this comment" onClick={copy} className="text-secondary hover:text-accent">
              {copied ? 'Copied' : 'Copy link'}
            </button>
          )}
          {comment.authorUserId && comment.authorUserId === user?.id &&
            (confirmDelete ? (
              <span className="ml-auto inline-flex items-center gap-2">
                <button type="button" aria-label="Delete forever" onClick={() => void act(() => deleteComment(comment.id))} className="font-medium text-status-danger-text hover:underline">
                  Delete forever
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)} className="text-secondary hover:text-primary">
                  Cancel
                </button>
              </span>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="ml-auto text-secondary hover:text-status-danger-text">
                Delete
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
