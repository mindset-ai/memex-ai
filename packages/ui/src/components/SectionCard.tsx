import { useState, useEffect, useLayoutEffect, useRef, memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import type { DocSection, Comment } from '../api/types';
import { useChat } from './ChatContext';
import { useAuth } from './AuthContext';
import { CommentSourceAvatar } from './CommentSourceAvatar';
import { CommentMarkdown } from './CommentTray';
import { rehypeRefLinkifier } from './chat/refLinkifier';
import { specRefComponents } from './specRef/specRefAnchor';
import { rehypeSpecRefLinkifier } from './chat/specRefLinkifier';
import { createComment, resolveComment, deleteComment, addCommentMentions } from '../api/client';
import { buildCommentLink } from '../utils/commentDeepLink';
import { buildAnchorRange } from '../utils/anchorHighlight';
import { computeAnchorFromRange } from '../utils/sectionSelection';
import { SelectionToolbar } from './SelectionToolbar';
import { CommentComposerPopover } from './CommentComposerPopover';

// spec-100: render `[^c-N]` source markers as a visible inline badge so an
// anchored comment shows where it sits in the prose. The marker layer is a
// slave to the gutter filter (scope item 6): a marker shows ONLY when its
// comment is currently visible in the gutter (`visibleSeqs`). Resolved /
// filtered-out comments keep their source marker but don't display it, so the
// text isn't cluttered with markers for comments you can't see. The source
// always keeps the literal marker — resolve is not delete.
export function withRenderedMarkers(content: string, visibleSeqs: ReadonlySet<number>): string {
  // Three source forms: range start `[^c-Ns]`, range end `[^c-Ne]`, legacy point
  // `[^c-N]`. Visible comments render the start as a zero-width anchor sentinel
  // (`📍c-Ns`) and the end/point as the clickable bubble (`📍c-N`); non-visible
  // comments strip all of theirs (resolve hides, not deletes).
  return content.replace(/\[\^c-(\d+)([se]?)\]/g, (_m, n, suffix) => {
    if (!visibleSeqs.has(Number(n))) return '';
    return suffix === 's' ? `\`📍c-${n}s\`` : `\`📍c-${n}\``;
  });
}

interface SectionCardProps {
  section: DocSection;
  sectionNumber: number;
  isNew?: boolean;
  isSelected?: boolean;
  commentCount?: number;
  comments?: Comment[];
  forceShowComments?: boolean;
  onCommentsChange?: (sectionId: string, comments: Comment[]) => void;
  onSelect?: (sectionId: string) => void;
  /** spec-100: when true the comment gutter is hidden — only the inline bubble
   *  markers show. Clicking a marker asks the parent to expand again. */
  commentsCollapsed?: boolean;
  onExpandComments?: () => void;
  /**
   * spec-111 t-8: forwarded to the section's CommentTray — when false (a
   * non-member reading a public Memex) the comment composer + resolve controls
   * are hidden, but the comment list stays readable. Defaults to true.
   */
  canWrite: boolean;
  /**
   * spec-118 t-6: edit capability (org write access since spec-651 removed
   * per-Spec roles). SectionCard renders no inline
   * forward-driving edit controls today (section editing happens through chat,
   * not an in-card button), so this prop currently gates nothing here — it's
   * accepted for symmetry with the other panels and so a future in-card edit
   * affordance has the right gate to hang off. The comment composer stays on
   * `canWrite`. Defaults to true.
   */
  canEdit?: boolean;
  /**
   * spec-325 (dec-1): a comment deep-link (`?comment=c-N`) emulates a click on
   * that comment's gutter card. When this section OWNS the target comment, it
   * pins it on load — reproducing exactly what a manual click produces (span →
   * passage highlight + card; section-level → card at the section top). `null`/
   * `undefined` means no deep-link is active. The same seq is passed to every
   * section; only the owning one acts on it.
   */
  deepLinkCommentSeq?: number | null;
  /**
   * spec-578 t-14: 'reading' is the new Spec page's specify lens — the prototype's
   * titled passage: the title in the display face, no number, a visible "Focus chat"
   * link, no card chrome (its comments are listed in the lens's rail beside it).
   * Defaults to 'card', today's tabbed Narrative.
   */
  variant?: 'card' | 'reading';
  /**
   * 'reading' only: the comment of this section that the lens's rail marks (hover, or
   * a comment link), exposed as data-highlight-seq. The lens paints the passage itself;
   * the reading variant draws no indicator and no pop-up of its own.
   */
  highlightSeq?: number | null;
  /**
   * spec-590 t-16: offer "Focus chat on this section" (and add the section as a chat
   * context chip on a card click). Defaults to true — every Spec page is unchanged. The
   * milestone page passes false: it has no assistant (spec-590 dec-7), so the control
   * would focus a chat that is not there.
   */
  chatFocus?: boolean;
}

export const SectionCard = memo(function SectionCard({
  section,
  sectionNumber,
  isNew,
  isSelected,
  commentCount = 0,
  comments = [],
  onCommentsChange,
  onSelect,
  canWrite,
  commentsCollapsed = false,
  deepLinkCommentSeq,
  variant = 'card',
  highlightSeq = null,
  chatFocus = true,
}: SectionCardProps) {
  const [revealed, setRevealed] = useState(!isNew);

  useEffect(() => {
    if (isNew && !revealed) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => setRevealed(true));
      });
    }
  }, [isNew, revealed]);

  const chat = useChat();
  const { user } = useAuth();
  const title = section.title || capitalize(section.sectionType);
  const slug = `section-${sectionNumber}`;

  // spec-100 in-situ creation: select text in the body → anchor a comment to
  // that RANGE. Both selection boundaries are mapped from the rendered DOM to
  // source offsets and bracketed with `[^c-Ns]…[^c-Ne]` sentinels, so the
  // highlight later reproduces exactly what was selected (not a sentence guess).
  const bodyRef = useRef<HTMLDivElement>(null);
  // Google-Docs-style: a text selection surfaces a small floating toolbar (not
  // the composer). The composer only opens when the user clicks "Comment".
  const [toolbar, setToolbar] = useState<{ start: number; end: number; quote: string; top: number; left: number } | null>(null);
  const [anchorDraft, setAnchorDraft] = useState<{ start: number; end: number; quote: string; top: number; left: number } | null>(null);
  const [draftText, setDraftText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // spec-319 dec-1: detect the comment-anchor selection at the DOCUMENT level so
  // the affordance is independent of WHERE the gesture ends. The old wiring read
  // window.getSelection() inside an onMouseUp on the body, so any drag that
  // released outside the body (an everyday overshoot past/below the text) never
  // fired the handler — the "can't bank on it" bug. `selectionchange` fires for
  // every way a selection settles; we coalesce to one read per animation frame,
  // scope it to THIS section's body by containment, and map it with the shared
  // pure helper (which reads the normalized Range, so backward selections work
  // too). A selection that collapses or leaves this body clears the toolbar —
  // this also subsumes the old mousedown click-outside closer.
  useEffect(() => {
    if (!canWrite) return;
    let raf = 0;
    const recompute = () => {
      const body = bodyRef.current;
      const sel = window.getSelection();
      if (!body || !sel || sel.isCollapsed || sel.rangeCount === 0) { setToolbar(null); return; }
      const range = sel.getRangeAt(0);
      const anchor = computeAnchorFromRange(range, body, section.content);
      if (!anchor) { setToolbar(null); return; }
      const rect = range.getBoundingClientRect();
      setToolbar({ ...anchor, top: rect.top - 40, left: rect.left + rect.width / 2 });
    };
    const onSelectionChange = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(recompute);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [canWrite, section.content]);

  const openComposerFromToolbar = () => {
    if (!toolbar) return;
    setAnchorDraft({ start: toolbar.start, end: toolbar.end, quote: toolbar.quote, top: toolbar.top, left: toolbar.left });
    setToolbar(null);
  };

  // spec-319: the comment composer must dismiss when you click away from it (or
  // start a new selection), like the toolbar and the pinned card do. Without
  // this the draft popover lingers over the doc — you click elsewhere, even
  // highlight another passage, and the original composer stays open. Clicks
  // INSIDE the composer (typing, the send button, picking an @-mention) are
  // spared; anything else closes it and discards the in-progress draft.
  //
  // Containment is tested via composedPath(), NOT target.closest(): the mention
  // typeahead selects on mousedown and React flushes that discrete update
  // synchronously, so the clicked option is already DETACHED from the DOM by the
  // time this document-level listener runs — closest() on a detached node returns
  // null and would wrongly close the composer (spec-320 regression). composedPath
  // is snapshotted at dispatch, so it still contains the composer.
  useEffect(() => {
    if (!anchorDraft) return;
    const onDown = (e: MouseEvent) => {
      const insideComposer = e
        .composedPath()
        .some((n) => n instanceof HTMLElement && n.dataset.testid === 'comment-composer');
      if (insideComposer) return;
      setAnchorDraft(null);
      setDraftText('');
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [anchorDraft]);

  // spec-100 (redesign): comments live as light indicators at the body's right
  // edge, each aligned to its anchored line. Hover an indicator to PEEK the
  // comment; click to PIN it so its actions become reachable. One open at a
  // time. Whatever is open drives the amber span highlight on the passage.
  const cardRef = useRef<HTMLDivElement>(null);
  // Hover (peek) and click (pin) are separate concerns: hover ALWAYS peeks and
  // takes visual precedence; on mouse-leave it falls back to the pinned card. So
  // a pinned card never blocks hovering another comment.
  const [pinnedPop, setPinnedPop] = useState<{ seq: number; top: number; left: number } | null>(null);
  const [hoverPop, setHoverPop] = useState<{ seq: number; top: number; left: number } | null>(null);
  const [markerTops, setMarkerTops] = useState<Record<number, number>>({});
  const shown = hoverPop ?? pinnedPop;
  const shownIsPinned = !!pinnedPop && shown?.seq === pinnedPop.seq;
  // Stable value-key of the open comments (their seqs), so the marker-measuring
  // effect below depends on WHAT'S open, not on the `comments` array identity —
  // the `comments = []` default is a fresh array each render and would otherwise
  // re-fire the effect → setMarkerTops → re-render → infinite loop.
  const openSeqKey = comments.filter((c) => !c.resolvedAt).map((c) => c.seq).join(',');

  // Amber highlight of the anchored span, computed from the marker positions in
  // the rendered DOM (immune to inline markdown): the span between a comment's
  // start sentinel and end marker, or the marker's sentence for a point anchor.
  const highlightAnchored = (seq: number) => {
    const cssAny = CSS as unknown as { highlights?: Map<string, unknown> };
    if (!cssAny.highlights || typeof Highlight === 'undefined') return;
    cssAny.highlights.delete('geo-anchor');
    const endEl = document.getElementById(`marker-c-${seq}`);
    if (!endEl) return;
    const startEl = document.getElementById(`marker-c-${seq}-start`);
    const range = buildAnchorRange(endEl, startEl);
    if (range) cssAny.highlights.set('geo-anchor', new Highlight(range));
  };

  // The highlight follows whatever popover is open (peek or pinned) and clears
  // when none is.
  // The reading variant never touches the one global highlight: its lens owns it
  // (#766 review M1 — a section clearing it on "not mine" wiped another's).
  const reading = variant === 'reading';
  useEffect(() => {
    if (reading) return;
    const cssAny = CSS as unknown as { highlights?: Map<string, unknown> };
    if (!shown) { cssAny.highlights?.delete('geo-anchor'); return; }
    highlightAnchored(shown.seq);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, reading]);

  // Open the card to the RIGHT of the indicator (into the margin) so it never
  // covers the commented passage, clamped so it can't run off-screen.
  const POPOVER_W = 300;
  const popoverPosFor = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const left = Math.min(r.right + 10, window.innerWidth - POPOVER_W - 8);
    return { top: r.top, left };
  };
  // spec-319 (issue A): the peek is a hover-card, and a hover-card needs a bridge
  // or it dies the instant the cursor leaves the 28px indicator — you can never
  // reach the popover to read it. Keep it alive with a short close grace-delay
  // that's cancelled the moment the cursor lands on the popover. That same
  // cancel-on-enter also kills the flicker when the popover is clamped over the
  // indicator near the right edge (the mouseleave/mouseenter loop).
  const PEEK_CLOSE_DELAY_MS = 160;
  const peekCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPeekClose = () => {
    if (peekCloseTimer.current != null) {
      clearTimeout(peekCloseTimer.current);
      peekCloseTimer.current = null;
    }
  };
  const schedulePeekClose = () => {
    cancelPeekClose();
    peekCloseTimer.current = setTimeout(() => {
      setHoverPop(null);
      peekCloseTimer.current = null;
    }, PEEK_CLOSE_DELAY_MS);
  };
  // Hover peeks (always), cancelling any pending close; leaving schedules a
  // delayed close (falls back to any pinned card).
  const peekComment = (seq: number, el: HTMLElement) => {
    cancelPeekClose();
    setHoverPop({ seq, ...popoverPosFor(el) });
  };
  // Click pins the card (stable surface for resolve/delete/copy-link).
  const pinComment = (seq: number, el: HTMLElement) => {
    cancelPeekClose();
    setPinnedPop({ seq, ...popoverPosFor(el) });
    setHoverPop(null);
  };

  // Measure each open comment's marker top (relative to the card) so its edge
  // indicator sits beside the anchored line. Re-measure on content/size change.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const measure = () => {
      const cardTop = card.getBoundingClientRect().top;
      const next: Record<number, number> = {};
      for (const c of openComments) {
        if (c.seq == null) continue;
        const el = document.getElementById(`marker-c-${c.seq}`);
        if (el) next[c.seq] = el.getBoundingClientRect().top - cardTop;
      }
      setMarkerTops(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(card);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSeqKey, section.content, commentsCollapsed]);

  // Clear the highlight (and any pending peek-close timer) when this section unmounts.
  useEffect(() => () => {
    if (!reading) (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.delete('geo-anchor');
    if (peekCloseTimer.current != null) clearTimeout(peekCloseTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Collapsing comments doc-wide closes any open popover (and its highlight).
  useEffect(() => {
    if (commentsCollapsed) { cancelPeekClose(); setPinnedPop(null); setHoverPop(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentsCollapsed]);

  // A click anywhere outside a PINNED popover closes it. The popover itself is
  // interactive, so clicks inside it are ignored. An indicator click is ignored
  // ONLY when it belongs to THIS section (its own onClick moves the pin);
  // clicking an indicator in a DIFFERENT section must close this one, so the doc
  // never shows two pinned cards at once. Peeks close on mouse-leave.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('[data-testid="comment-popover"]')) return;
      const indicator = t?.closest?.('[data-indicator-seq]');
      if (indicator && cardRef.current?.contains(indicator)) return;
      setPinnedPop(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // Open comments for this section, anchored ones first (they own a marker).
  const openComments = comments
    .filter((c) => !c.resolvedAt)
    .sort((a, b) => Number(b.anchorSnippet != null) - Number(a.anchorSnippet != null));

  // Markers in the body mirror the gutter: only comments currently shown (open)
  // display their `[^c-N]` marker. Resolving a comment hides its marker (the
  // card is gone); it isn't deleted, so it returns under a resolved/all view.
  const visibleSeqs = new Set(
    openComments.map((c) => c.seq).filter((s): s is number => s != null),
  );

  // spec-325 (dec-4 / option c): a section-level comment (no `anchorSnippet`) has
  // no body `marker-c-N`, so it isn't measured into `markerTops`. It renders in
  // the SAME right-edge gutter, pinned to the TOP of the section body. Multiple
  // section-level comments stack; and where a span indicator already sits at/near
  // the top, the section-level ones stack BELOW it so the two never overlap.
  const SECTION_INDICATOR_STACK = 32; // px between stacked top-of-body indicators
  const spanIndicatorsAtTop = Object.values(markerTops).filter(
    (t) => t < SECTION_INDICATOR_STACK,
  ).length;
  const sectionLevelTops: Record<number, number> = {};
  openComments
    .filter((c) => c.anchorSnippet == null && c.seq != null)
    .forEach((c, i) => {
      sectionLevelTops[c.seq as number] = (spanIndicatorsAtTop + i) * SECTION_INDICATOR_STACK;
    });

  // The vertical position of an open comment's gutter indicator: the measured line
  // for a span comment, the stacked body-top for a section-level one. `undefined`
  // means "not placeable yet" (a span whose marker hasn't been measured) → it
  // simply doesn't render this frame.
  const indicatorTop = (c: Comment): number | undefined => {
    if (c.seq == null) return undefined;
    return c.anchorSnippet != null ? markerTops[c.seq] : sectionLevelTops[c.seq];
  };

  // spec-325 (dec-1): a comment deep-link emulates a click on this comment's
  // gutter card. If THIS section owns the target, pin it on load and scroll the
  // section into view — reproducing exactly what a manual click produces. A span
  // comment additionally gets the amber passage highlight (via the `shown`→
  // highlight effect); a section-level comment has no passage, so no highlight
  // (correct and inherent). Runs once; re-armed only if the target seq changes.
  const deepLinkPinnedSeq = useRef<number | null>(null);
  useEffect(() => {
    // The reading variant's comment links land in the lens's rail, not here.
    if (deepLinkCommentSeq == null || commentsCollapsed || reading) return;
    if (deepLinkPinnedSeq.current === deepLinkCommentSeq) return;
    if (!openComments.some((c) => c.seq === deepLinkCommentSeq)) return;
    const el = document.getElementById(`indicator-c-${deepLinkCommentSeq}`);
    if (!el) return; // indicator not placed yet (span awaiting measure) — re-run on next deps change
    deepLinkPinnedSeq.current = deepLinkCommentSeq;
    pinComment(deepLinkCommentSeq, el);
    cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkCommentSeq, openSeqKey, markerTops, commentsCollapsed]);

  // spec-100 card actions: mark done (resolve) and delete-your-own. Both drop
  // the card from the open list on success.
  const dropCard = (id: string) => onCommentsChange?.(section.id, comments.filter((x) => x.id !== id));
  const resolveCard = async (c: Comment) => { await resolveComment(c.id); dropCard(c.id); };
  const deleteCard = async (c: Comment) => { await deleteComment(c.id); dropCard(c.id); };
  // spec-100: delete is permanent, so require explicit confirmation on the card
  // before it's gone forever.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // spec-100 ac-6: copy a stable deep-link to this comment from its gutter card
  // (same affordance the Comments tab exposes). Momentary "Copied" feedback.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyCardLink = (c: Comment) => {
    if (c.seq == null) return;
    void navigator.clipboard?.writeText(buildCommentLink(window.location.href, c.seq));
    setCopiedId(c.id);
    setTimeout(() => setCopiedId((cur) => (cur === c.id ? null : cur)), 1500);
  };

  // spec-100: curb sprawl — a long comment is clamped until "Show more".
  const COMMENT_PREVIEW = 180;
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const toggleExpand = (id: string) =>
    setExpandedCards((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const [saveError, setSaveError] = useState<string | null>(null);
  const submitAnchored = async (mentionUserIds: string[] = []) => {
    if (!anchorDraft || !draftText.trim()) return;
    setSubmitting(true);
    setSaveError(null);
    // Don't let a wedged request spin "Saving…" forever — time out and let the
    // user retry (the draft is preserved on failure).
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), 12000),
    );
    try {
      const created = (await Promise.race([
        createComment(section.id, user?.name ?? 'You', draftText.trim(), { type: 'issue' }, anchorDraft.end, anchorDraft.start),
        timeout,
      ])) as Awaited<ReturnType<typeof createComment>>;
      // spec-320: attach the @-mentions to the just-created comment (adds them to
      // the discussion + notifies them by email). The comment is already saved, so
      // a mention failure must not lose it — best-effort, logged, never blocks close.
      if (mentionUserIds.length > 0) {
        await addCommentMentions(created.id, mentionUserIds).catch((err) =>
          console.error('Failed to attach @mentions to comment:', err),
        );
      }
      onCommentsChange?.(section.id, [...comments, created]);
      setAnchorDraft(null);
      setDraftText('');
    } catch {
      setSaveError("Couldn't save — check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      id={slug}
      data-testid="section-card"
      data-section-id={section.id}
      data-highlight-seq={reading && highlightSeq != null ? highlightSeq : undefined}
      className={`relative scroll-mt-4 transition-all duration-500 ease-out ${
        isNew && !revealed
          ? 'max-h-0 opacity-0 overflow-hidden'
          : 'max-h-none opacity-100'
      }`}
    >
      <div
        onClick={() => {
          onSelect?.(section.id);
          if (!chatFocus) return;
          chat.addContextChip({
            type: 'section',
            id: section.id,
            label: `Section ${sectionNumber} — ${title}`,
          });
        }}
        className={variant === 'reading' ? 'group relative py-2' : `
          group relative rounded-lg px-5 py-4 cursor-pointer
          border transition-all duration-200
          bg-page
          ${isSelected
            ? 'border-edge-strong bg-selected shadow-lg'
            : 'border-transparent hover:border-edge hover:bg-card-hover'
          }
        `}
      >
        {variant === 'reading' ? (
          <h2 className="font-game mb-3 text-2xl leading-tight text-heading">
            {title}
            {chatFocus && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                chat.addContextChip({ type: 'section', id: section.id, label: `Section ${sectionNumber} — ${title}` });
              }}
              title="Focus chat on this section"
              className="ml-2.5 align-middle font-sans text-xs font-normal text-accent hover:underline"
            >
              Focus chat
            </button>
            )}
          </h2>
        ) : (
        <div className="flex items-center gap-2 mb-3 pb-2 border-b border-edge">
          <h2 className="text-xl font-semibold flex-1 text-heading">
            <span className="text-muted mr-3 font-normal tabular-nums">{sectionNumber}</span>
            {title}
          </h2>
          {chatFocus && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              chat.addContextChip({
                type: 'section',
                id: section.id,
                label: `Section ${sectionNumber} — ${title}`,
              });
            }}
            className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded-sm hover:bg-card-hover"
            title="Focus chat on this section"
          >
            <svg className="w-3.5 h-3.5 text-secondary" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8.625 12a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H8.25m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H12m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 01-2.555-.337A5.972 5.972 0 015.41 20.97a5.969 5.969 0 01-.474-.065 4.48 4.48 0 00.978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25z" />
            </svg>
          </button>
          )}
          {commentCount > 0 && (
            // spec-319 (issue B / dec-3): a status indicator, not a control. The
            // card is clickable so the badge would otherwise inherit a pointer
            // cursor and read as a button that does nothing — cursor-default
            // removes that misleading affordance.
            <span data-testid="section-comment-count" className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs text-secondary bg-surface/50 border border-edge cursor-default">
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" />
              </svg>
              {commentCount}
            </span>
          )}
        </div>
        )}

        {/* spec-100 (redesign): full-width body. Comments are light indicators
            at the right edge (no reserved gutter); hover peeks, click pins. */}
        <div ref={cardRef} className="relative">
          <div
            ref={bodyRef}
            data-testid="section-body"
            className={reading ? 'min-w-0' : 'min-w-0 pr-8'}
          >
            <MemoizedMarkdown content={withRenderedMarkers(section.content, visibleSeqs)} />
          </div>

          {/* right-edge comment indicators, one per open comment: a span comment
              aligns to its measured anchored line; a section-level comment (spec-325)
              sits at the top of the body (stacked on collision). Generic comment
              icon for now; per-author avatars later. */}
          {!commentsCollapsed && !reading && openComments.map((c) => {
            const top = indicatorTop(c);
            return c.seq != null && top != null ? (
              <button
                key={c.id}
                id={`indicator-c-${c.seq}`}
                data-indicator-seq={c.seq}
                type="button"
                style={{ top }}
                onMouseEnter={(e) => peekComment(c.seq!, e.currentTarget)}
                onMouseLeave={schedulePeekClose}
                onClick={(e) => { e.stopPropagation(); pinComment(c.seq!, e.currentTarget); }}
                aria-label="View comment"
                title="View comment"
                className={`absolute right-0 -translate-y-0.5 inline-flex items-center justify-center w-7 h-7 rounded-full border shadow-xs transition-colors ${
                  shown?.seq === c.seq
                    ? 'bg-accent text-white border-accent'
                    : 'bg-surface text-secondary border-edge-subtle hover:text-accent hover:border-edge-strong'
                }`}
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" />
                </svg>
              </button>
            ) : null;
          })}
        </div>

        {/* peek (hover) / pinned (click) comment popover. Actions only show
            when pinned, so a peek stays read-only. */}
        {shown && !reading && (() => {
          const c = openComments.find((x) => x.seq === shown.seq);
          if (!c) return null;
          const long = c.content.length > COMMENT_PREVIEW;
          const expanded = expandedCards.has(c.id);
          const bodyText = long && !expanded ? `${c.content.slice(0, COMMENT_PREVIEW).trimEnd()}…` : c.content;
          return (
            <div
              data-testid="comment-popover"
              data-pinned={shownIsPinned}
              onClick={(e) => e.stopPropagation()}
              onMouseEnter={cancelPeekClose}
              onMouseLeave={schedulePeekClose}
              style={{ position: 'fixed', top: shown.top - 8, left: shown.left, zIndex: 50, width: POPOVER_W }}
              className="rounded-xl border border-edge-subtle bg-surface shadow-lg p-3 space-y-1"
            >
              <div className="flex items-center gap-2">
                <CommentSourceAvatar source={c.source} authorName={c.authorName} authorUserId={c.authorUserId} />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-primary truncate">{c.authorName}</div>
                  {c.createdAt && <div className="text-[10px] text-muted">{formatCommentTime(c.createdAt)}</div>}
                </div>
              </div>
              {/* spec-484 dec-2 (ac-6): the popover body renders as markdown
                  (both ref syntaxes stay linkified), matching CommentTray. The
                  truncation-aware `bodyText` is fed straight through. */}
              <CommentMarkdown content={bodyText} parentDocId={c.docId} className="text-secondary wrap-break-word" />
              {long && (
                <button type="button" data-testid={`card-showmore-${c.seq}`} onClick={(e) => { e.stopPropagation(); toggleExpand(c.id); }} className="text-[11px] text-accent hover:underline">
                  {expanded ? 'Show less' : 'Show more'}
                </button>
              )}
              {shownIsPinned && canWrite && (
                <div className="flex items-center gap-3 pt-2 mt-1 border-t border-edge-subtle">
                  <button type="button" data-testid={`card-resolve-${c.seq}`} onClick={(e) => { e.stopPropagation(); void resolveCard(c); setPinnedPop(null); setHoverPop(null); }} className="text-[11px] text-secondary hover:text-status-success-text">✓ Done</button>
                  {c.seq != null && (
                    <button type="button" data-testid={`card-copy-link-${c.seq}`} aria-label="Copy link to this comment" title="Copy link to this comment" onClick={(e) => { e.stopPropagation(); copyCardLink(c); }} className="inline-flex items-center gap-1 text-[11px] text-secondary hover:text-accent">
                      {copiedId === c.id ? 'Copied' : (
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" /></svg>
                      )}
                    </button>
                  )}
                  {c.authorUserId && c.authorUserId === user?.id && (
                    confirmDeleteId === c.id ? (
                      <span className="ml-auto inline-flex items-center gap-2">
                        <span className="text-[11px] text-muted">Delete forever?</span>
                        <button type="button" data-testid={`card-delete-confirm-${c.seq}`} onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(null); void deleteCard(c); setPinnedPop(null); setHoverPop(null); }} className="text-[11px] font-medium text-status-danger-text hover:underline">Delete</button>
                        <button type="button" data-testid={`card-delete-cancel-${c.seq}`} onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(null); }} className="text-[11px] text-secondary hover:text-primary">Cancel</button>
                      </span>
                    ) : (
                      <button type="button" data-testid={`card-delete-${c.seq}`} onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(c.id); }} className="text-[11px] text-secondary hover:text-status-danger-text ml-auto">Delete</button>
                    )
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* spec-100: selection toolbar (icon pill) → composer popover, both
            anchored at the selection. */}
        {toolbar && (
          <SelectionToolbar top={toolbar.top} left={toolbar.left} onComment={openComposerFromToolbar} />
        )}
        {anchorDraft && (
          <CommentComposerPopover
            top={anchorDraft.top}
            left={anchorDraft.left}
            value={draftText}
            submitting={submitting}
            error={saveError}
            onChange={setDraftText}
            onSubmit={submitAnchored}
            onCancel={() => { setAnchorDraft(null); setDraftText(''); setSaveError(null); }}
          />
        )}

      </div>
    </div>
  );
});

const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeHighlight, rehypeRefLinkifier, rehypeSpecRefLinkifier];

// spec-100: a `📍c-N` inline-code span (produced by withRenderedMarkers) renders
// as an interactive marker badge — clickable + locatable from the gutter via its
// `marker-c-N` id and `data-marker-seq`. Anything else stays normal code.
const markdownComponents = {
  // spec-529: a bare `spec-N` anchor becomes the live pill; every other anchor is
  // untouched.
  a: specRefComponents.a,
  code({ className, children, ...props }: { className?: string; children?: React.ReactNode }) {
    const text = Array.isArray(children) ? children.join('') : String(children ?? '');
    // Range START sentinel: a zero-width anchor the highlight uses as the left
    // edge of the amber span. It has no glyph and isn't clickable; it only marks
    // a DOM position via `marker-c-N-start`.
    const start = /^📍c-(\d+)s$/.exec(text);
    if (start) {
      return (
        <span
          id={`marker-c-${start[1]}-start`}
          data-marker-start={start[1]}
          aria-hidden="true"
          style={{ fontSize: 0, width: 0, display: 'inline' }}
        />
      );
    }
    const m = /^📍c-(\d+)$/.exec(text);
    if (m) {
      // spec-100 (redesign): the END marker is now a zero-width DOM anchor only.
      // The visible affordance moved to the right-edge indicator; this element
      // exists so the amber highlight + the indicator's vertical position can be
      // computed from its place in the rendered prose.
      return (
        <span
          id={`marker-c-${m[1]}`}
          data-marker-seq={m[1]}
          aria-hidden="true"
          style={{ fontSize: 0, width: 0, display: 'inline' }}
        />
      );
    }
    return <code className={className} {...props}>{children}</code>;
  },
};

// spec-448 t-10 (ac-27): exported so DiffOverlay can reuse the identical
// react-markdown render for both sides of a version diff, instead of
// duplicating remark/rehype plugin wiring.
export const MemoizedMarkdown = memo(function MemoizedMarkdown({
  content,
}: {
  content: string;
}) {
  return (
    <div className="prose-dark overflow-hidden">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={markdownComponents}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

// Short comment timestamp: "14:57 Today" for today, else "12 May 14:57".
function formatCommentTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `${time} Today`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

function capitalize(s: string): string {
  return s
    .replace(/[_-]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
