// spec-page redesign — the blocks the Spec reads as, top to bottom: each narrative
// section, each decision, each criterion and each task. Every block is one row of the
// page grid: the document column and, beside it, the comment margin.
//
// The page does not change the Spec: the coding agent does, over MCP, from the prompts
// in the job panel above the sheet. The sheet stays a document: the only control on it
// is Comment. Select text in a section to comment on that passage, as before (spec-100):
// the comment is anchored to the selected range.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { addCommentMentions, createComment } from '../api/comments';
import type { AcWithVerification } from '../api/acs';
import type { Decision, DocSection, Issue, Task } from '../api/types';
import { MemoizedMarkdown, withRenderedMarkers } from '../components/SectionCard';
import { DecisionMarkdown } from '../components/DecisionMarkdown';
import { MarkdownText } from '../components/chat/MarkdownText';
import { SelectionToolbar } from '../components/SelectionToolbar';
import { CommentComposerPopover } from '../components/CommentComposerPopover';
import { computeAnchorFromRange } from '../utils/sectionSelection';
import { Margin } from './Margin';
import { DetailsPanel, DetailsToggle } from './ItemDetails';
import { InfoButton } from '../components/info/InfoButton';
import type { InfoTopic } from '../components/info/infoNotes';
import { useSpecPage } from './pageContext';
import { agentNotes, criterionResult, isOpenDecision } from './job';
import { timeAgo } from './live';
import { CommentIcon, CheckIcon } from './icons';

/** One row of the page: the document column and its margin. */
export function Row({ children, margin, id }: { children: ReactNode; margin?: ReactNode; id?: string }) {
  return (
    <div id={id} className="spec-item grid scroll-mt-24 items-start gap-x-10 gap-y-3 xl:grid-cols-[minmax(0,720px)_minmax(240px,280px)]">
      <div className="min-w-0 max-w-[720px]">{children}</div>
      {margin && <div className="min-w-0 max-w-[720px]">{margin}</div>}
    </div>
  );
}

/** A heading in the Spec's working record: the title, the eye that explains it, its
 *  count, and on the right the prompt that works on it. */
export function SectionHead({ title, info, count, children }: { title: string; info?: InfoTopic; count?: ReactNode; children?: ReactNode }) {
  return (
    <div className="spec-rule mb-4 flex flex-wrap items-center justify-between gap-3 border-b pb-2.5">
      <span className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 text-[22px] font-semibold tracking-[-0.01em] text-heading">{title}</h2>
        {info && <InfoButton topic={info} />}
        {count && <span className="inline-flex items-center gap-2 text-[13px] tabular-nums text-muted">{count}</span>}
      </span>
      {children && <span className="flex flex-wrap items-center gap-2">{children}</span>}
    </div>
  );
}

/** Items the page keeps but nobody needs to act on (rejected decisions, retired
 *  criteria, closed issues): folded at the end of their section, behind a count, so a
 *  link to one still lands (scrollToId opens the fold). */
export function Fold({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="spec-fold mt-2">
      <summary className="spec-ghost inline-flex cursor-pointer list-none">{label}</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

/** A section's heading; an untitled one still needs a name to link and label it by. */
export function sectionTitle(section: DocSection): string {
  return section.title?.trim() || `Section ${section.seq}`;
}

function CommentButton({ itemId, label, icon }: { itemId: string; label: string; icon?: boolean }) {
  const page = useSpecPage();
  if (!page.canWrite) return null;
  return (
    <button
      type="button"
      className={`spec-ghost ${icon ? 'spec-icon' : ''}`}
      aria-label={`Comment on ${label}`}
      title={icon ? 'Comment' : undefined}
      onClick={() => page.setComposingOn(itemId)}
    >
      <CommentIcon />
      {!icon && 'Comment'}
    </button>
  );
}

// ── Narrative sections ──────────────────────────────────────────────────────────

export function ProseSection({ section }: { section: DocSection }) {
  const page = useSpecPage();
  const title = sectionTitle(section);
  const anchor = `s-${section.seq}`;
  const comments = page.model.commentsByItemId.get(section.id) ?? [];
  const openSeqs = new Set(comments.filter((c) => !c.resolvedAt && c.seq != null).map((c) => c.seq as number));
  return (
    <section id={anchor} aria-labelledby={`${anchor}-h`} className="mt-14 scroll-mt-24">
      <Row margin={<Margin itemId={section.id} kind="section" label={title} />}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 spec-rule border-b pb-2.5">
          <h2 id={`${anchor}-h`} className="m-0 text-[22px] font-semibold tracking-[-0.01em] text-heading">
            {title}
          </h2>
          <span className="spec-tools flex items-center gap-1">
            <CommentButton itemId={section.id} label={title} />
          </span>
        </div>
        {section.content.trim() ? (
          <SelectableProse section={section} openSeqs={openSeqs} />
        ) : (
          <p className="text-[15px] text-muted">Nothing written yet.</p>
        )}
      </Row>
    </section>
  );
}

/** The section's text. Selecting a passage offers Comment, and the comment is anchored
 *  to exactly that range (spec-100's `[^c-Ns]…[^c-Ne]` sentinels, written server-side). */
function SelectableProse({ section, openSeqs }: { section: DocSection; openSeqs: Set<number> }) {
  const page = useSpecPage();
  const bodyRef = useRef<HTMLDivElement>(null);
  type Spot = { start: number; end: number; quote: string; top: number; left: number };
  const [toolbar, setToolbar] = useState<Spot | null>(null);
  const [draft, setDraft] = useState<Spot | null>(null);
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // spec-319 dec-1: read the selection at the document level, so a drag that ends
  // outside the text still counts; one read per frame.
  useEffect(() => {
    if (!page.canWrite) return;
    let raf = 0;
    const recompute = () => {
      const body = bodyRef.current;
      const sel = window.getSelection();
      if (!body || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setToolbar(null);
        return;
      }
      const range = clampToBody(sel.getRangeAt(0), body);
      if (!range) {
        setToolbar(null);
        return;
      }
      const spot = computeAnchorFromRange(range, body, section.content);
      if (!spot) {
        setToolbar(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      setToolbar({ ...spot, top: rect.top - 40, left: rect.left + rect.width / 2 });
    };
    const onChange = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(recompute);
    };
    document.addEventListener('selectionchange', onChange);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('selectionchange', onChange);
    };
  }, [page.canWrite, section.content]);

  // The composer closes on a click outside it (spec-319), keeping mention picks inside.
  useEffect(() => {
    if (!draft) return;
    const onDown = (e: MouseEvent) => {
      const inside = e.composedPath().some((n) => n instanceof HTMLElement && n.dataset.testid === 'comment-composer');
      if (inside) return;
      setDraft(null);
      setText('');
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [draft]);

  const submit = async (mentionUserIds: string[] = []) => {
    if (!draft || !text.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await createComment(section.id, page.authorName, text.trim(), undefined, draft.end, draft.start);
      if (mentionUserIds.length > 0) {
        await addCommentMentions(created.id, mentionUserIds).catch((err) => console.error('[spec-page] could not attach mentions', err));
      }
      setDraft(null);
      setText('');
      window.getSelection()?.removeAllRanges();
      page.reload();
      page.toast('Comment added');
    } catch (err) {
      console.error('[spec-page] could not save the anchored comment', err);
      setError('Could not save the comment. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div ref={bodyRef} className="spec-prose">
        <MemoizedMarkdown content={withRenderedMarkers(section.content, openSeqs)} />
      </div>
      {toolbar && !draft && (
        <SelectionToolbar
          top={toolbar.top}
          left={toolbar.left}
          onComment={() => {
            setDraft(toolbar);
            setToolbar(null);
          }}
        />
      )}
      {draft && (
        <CommentComposerPopover
          top={draft.top}
          left={draft.left}
          value={text}
          submitting={submitting}
          error={error}
          onChange={setText}
          onSubmit={(ids) => void submit(ids)}
          onCancel={() => {
            setDraft(null);
            setText('');
            setError(null);
          }}
        />
      )}
    </>
  );
}

/** The part of a selection inside this section's text (spec-319 dec-1). A drag that
 *  overshoots, released just below the text or into the next block, still comments
 *  on what was selected in the section; a selection that never touches it is null. */
function clampToBody(range: Range, body: HTMLElement): Range | null {
  const startIn = body.contains(range.startContainer);
  const endIn = body.contains(range.endContainer);
  if (startIn && endIn) return range;
  if (!range.intersectsNode(body)) return null;
  // Clamp to the section's first and last text, so the selection's ends are text
  // positions (the anchor mapping resolves those; an element edge past the last text
  // has nothing after it to resolve to).
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
  const first = walker.nextNode() as Text | null;
  if (!first) return null;
  let last: Text = first;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) last = n as Text;
  const r = range.cloneRange();
  if (!startIn) r.setStart(first, 0);
  if (!endIn) r.setEnd(last, last.length);
  return r.collapsed ? null : r;
}

// ── Decisions ───────────────────────────────────────────────────────────────────

// spec-666 (ac-2/3/6/7/8): status sits at the start of a meta row above the title,
// a decided item leads with what was decided and then ONE "Why", the pre-decision
// context folds under "Background", and an open item lays its options out as
// lettered cards. Colours are shipped `--ch-*` tokens via Tailwind theme classes.

/** A line that is nothing but a "Why" heading: `Why:`, `**Why:**`, `**Why**:`, `## Why`. */
const WHY_HEADING = /^\s*(?:#{1,6}\s+)?(\*\*|__)?why(?:\1)?\s*:?\s*(?:\1)?\s*$/i;
/** A line that opens with an inline "Why:" label: `Why: it keeps…`, `**Why:** it keeps…`. */
const WHY_INLINE = /^\s*(\*\*|__)?why(?:\1)?\s*:\s*(?:\1)?\s+(?=\S)/i;

/** The resolution split at its own "Why" marker, if it has one, so the card's "Why"
 *  label is never followed by the resolution's "Why:" a second time. */
function splitAtWhy(text: string): { before: string; why: string | null } {
  const lines = text.split('\n');
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fenced = !fenced;
    if (fenced) continue;
    if (WHY_HEADING.test(lines[i])) {
      return { before: lines.slice(0, i).join('\n').trim(), why: lines.slice(i + 1).join('\n').trim() || null };
    }
    const inline = lines[i].match(WHY_INLINE);
    if (inline) {
      const rest = [lines[i].slice(inline[0].length), ...lines.slice(i + 1)].join('\n').trim();
      return { before: lines.slice(0, i).join('\n').trim(), why: rest || null };
    }
  }
  return { before: text.trim(), why: null };
}

/** The lead of a resolution: its opening bold phrase (`**Postgres.** The queue is…`),
 *  else its first paragraph; `rest` is what follows it. */
function leadOf(text: string): { lead: string; rest: string } {
  const [first, ...paras] = text.split(/\n\s*\n/);
  const bold = first.match(/^\s*(\*\*|__)(.+?)\1[\s.:,;—–-]*/);
  if (bold) {
    const lead = bold[2].trim().replace(/[.:]$/, '');
    const restOfFirst = first.slice(bold[0].length).trim();
    return { lead, rest: [restOfFirst, ...paras].filter(Boolean).join('\n\n').trim() };
  }
  return { lead: first.trim(), rest: paras.join('\n\n').trim() };
}

const sameText = (a: string, b: string) => a.trim().replace(/[.:]$/, '').toLowerCase() === b.trim().replace(/[.:]$/, '').toLowerCase();

/** What a decided card shows: the outcome, any detail under it, and the reason. */
function readResolution(resolution: string | null, chosenLabel: string | undefined): { outcome: string | null; detail: string | null; why: string | null } {
  if (!resolution?.trim()) return { outcome: chosenLabel ?? null, detail: null, why: null };
  const { before, why } = splitAtWhy(resolution);
  const marked = why !== null || before !== resolution.trim();
  if (chosenLabel) {
    // The resolution may restate the chosen option as its own lead; drop the repeat.
    let body = before;
    if (sameText(body, chosenLabel)) body = '';
    else if (body) {
      const { lead, rest } = leadOf(body);
      if (/^\s*(\*\*|__)/.test(body) && sameText(lead, chosenLabel)) body = rest;
    }
    return marked ? { outcome: chosenLabel, detail: body || null, why } : { outcome: chosenLabel, detail: null, why: body || null };
  }
  if (!before) return { outcome: null, detail: null, why };
  const { lead, rest } = leadOf(before);
  return marked ? { outcome: lead, detail: rest || null, why } : { outcome: lead, detail: null, why: rest || null };
}

const DECISION_TONE = {
  decided: { rule: 'bg-status-success-border', pill: 'border-status-success-border bg-status-success-bg text-status-success-text' },
  open: { rule: 'bg-status-warning-border', pill: 'border-status-warning-border bg-status-warning-bg text-status-warning-text' },
  rejected: { rule: 'bg-edge-strong', pill: 'border-edge bg-surface text-muted' },
} as const;

function StatusGlyph({ tone }: { tone: keyof typeof DECISION_TONE }) {
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {tone === 'decided' ? <path d="M2.5 6.2 5 8.6 9.5 3.6" /> : tone === 'open' ? <circle cx="6" cy="6" r="4" /> : <path d="M3.5 3.5l5 5M8.5 3.5l-5 5" />}
    </svg>
  );
}

const SUBHEAD = 'mb-1 mt-4 text-[13px] font-semibold text-secondary';

export function DecisionCard({ decision: d }: { decision: Decision }) {
  const page = useSpecPage();
  const handle = `dec-${d.seq}`;
  const open = isOpenDecision(d.status);
  const rejected = d.status === 'rejected';
  const tone: keyof typeof DECISION_TONE = open ? 'open' : rejected ? 'rejected' : 'decided';
  const label = d.status === 'candidate' ? 'Proposed' : rejected ? 'Rejected' : open ? 'Needs a decision' : 'Decided';
  const chosen = d.chosenOptionIndex;
  const options = d.options ?? [];
  const chosenLabel = !open && chosen != null ? options[chosen]?.label : undefined;
  // Age from the decision's own timestamps; none, no age (std-50).
  const when = open ? d.createdAt : d.resolvedAt;
  const ago = when ? timeAgo(when, page.now) : '';
  const age = ago ? `${open ? 'raised' : rejected ? 'rejected' : 'decided'} ${ago}` : '';

  const resolved = !open && !rejected ? readResolution(d.resolution, chosenLabel) : null;
  // A rejected decision has no outcome; its resolution is the reason, once.
  const rejectedWhy = rejected && d.resolution?.trim() ? (({ before, why }) => [before, why].filter(Boolean).join('\n\n'))(splitAtWhy(d.resolution)) : null;
  const why = resolved?.why ?? rejectedWhy;

  return (
    <Row margin={<Margin itemId={d.id} kind="decision" label={handle} />}>
      <article id={handle} data-testid="decision-card" data-status={d.status} className="mb-9 grid scroll-mt-24 grid-cols-[3px_minmax(0,1fr)] gap-x-4">
        <span aria-hidden="true" data-testid="decision-rule" className={`rounded-sm ${DECISION_TONE[tone].rule}`} />
        <div className="min-w-0">
          <div data-testid="decision-meta" className="mb-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span
              data-testid="decision-status"
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border py-[5px] pl-[7px] pr-[9px] text-[13px] font-semibold leading-none ${DECISION_TONE[tone].pill}`}
            >
              <StatusGlyph tone={tone} />
              {label}
            </span>
            <span data-testid="decision-handle" className="text-[13px] tabular-nums text-muted">
              {handle}
              {age && ` · ${age}`}
            </span>
          </div>
          <h3 className="m-0 text-lg font-semibold leading-snug tracking-[-0.01em] text-heading">{d.title}</h3>

          {open ? (
            <>
              {d.context && (
                <div className="item-md mt-2 text-[15px] leading-relaxed text-secondary">
                  <DecisionMarkdown variant="card">{d.context}</DecisionMarkdown>
                </div>
              )}
              {options.length > 0 && (
                <>
                  <div className={SUBHEAD}>Options</div>
                  <OptionCards options={options} />
                </>
              )}
            </>
          ) : (
            <>
              {resolved?.outcome && (
                <>
                  <div className={SUBHEAD}>Decision</div>
                  <div data-testid="decision-outcome" className="text-base font-semibold text-heading [&_p]:!text-heading">
                    <DecisionMarkdown variant="card">{resolved.outcome}</DecisionMarkdown>
                  </div>
                </>
              )}
              {resolved?.detail && (
                <div className="item-md text-[15px] leading-relaxed text-primary">
                  <DecisionMarkdown variant="card">{resolved.detail}</DecisionMarkdown>
                </div>
              )}
              {why && (
                <>
                  <div className={SUBHEAD}>Why</div>
                  <div data-testid="decision-why" className="item-md text-[15px] leading-relaxed text-primary">
                    <DecisionMarkdown variant="card">{why}</DecisionMarkdown>
                  </div>
                </>
              )}
              {options.length > 0 && (
                // The options considered stay visible and compact, the chosen one marked.
                <ul aria-label="Options considered" className="m-0 mt-3 flex list-none flex-col gap-0.5 p-0">
                  {options.map((o, i) => {
                    const key = String.fromCharCode(65 + i);
                    const isChosen = chosen === i;
                    return (
                      <li key={key} className={`text-[14px] leading-normal ${isChosen ? 'text-heading' : 'text-muted'}`}>
                        <span className="mr-1.5 font-semibold">{key}.</span>
                        {o.label}
                        {isChosen && <span className="ml-2 text-xs font-semibold text-status-success-text">Chosen</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
              {d.context && (
                <details data-testid="decision-background" className="group mt-3.5 border-t border-edge pt-2.5">
                  <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-[13px] font-semibold text-secondary [&::-webkit-details-marker]:hidden">
                    <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" className="transition-transform group-open:rotate-90">
                      <path d="M3.5 2l3 3-3 3" />
                    </svg>
                    Background
                  </summary>
                  <div className="item-md mt-2 text-[15px] leading-relaxed text-secondary">
                    <DecisionMarkdown variant="card">{d.context}</DecisionMarkdown>
                  </div>
                </details>
              )}
            </>
          )}

          {page.canWrite && (
            <div className="spec-tools mt-2 flex flex-wrap items-center gap-1">
              <CommentButton itemId={d.id} label={handle} />
            </div>
          )}
        </div>
      </article>
    </Row>
  );
}

/** An open decision's options as lettered cards, each with its trade-offs. No option
 *  is marked recommended: the Decision model has no field that says which one is. */
function OptionCards({ options }: { options: NonNullable<Decision['options']> }) {
  return (
    <ol aria-label="Options" className="m-0 mt-1.5 grid list-none gap-2 p-0">
      {options.map((o, i) => {
        const key = String.fromCharCode(65 + i);
        return (
          <li key={key} data-testid="decision-option" className="grid grid-cols-[26px_minmax(0,1fr)] gap-2.5 rounded-[10px] border border-edge px-3 py-2.5">
            <span className="grid h-6 w-6 place-items-center rounded-md border border-edge-strong bg-surface text-[13px] font-semibold text-heading">{key}</span>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold leading-snug text-heading">{o.label}</div>
              {o.trade_offs && (
                <MarkdownText inline={false} className="item-md mt-0.5 block text-[14px] text-secondary">
                  {o.trade_offs}
                </MarkdownText>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ── Acceptance criteria ─────────────────────────────────────────────────────────

const PILL: Record<string, string> = {
  Passing: 'border-status-success-border bg-status-success-bg text-status-success-text',
  Failing: 'border-status-danger-border bg-status-danger-bg text-status-danger-text',
  Stale: 'border-status-warning-border bg-status-warning-bg text-status-warning-text',
  Untested: 'border-edge bg-surface text-muted',
};

export function CriterionRow({ criterion: a }: { criterion: AcWithVerification }) {
  const handle = `ac-${a.ac.seq}`;
  const result = criterionResult(a);
  const retired = a.ac.status !== 'active';
  return (
    <Row margin={<Margin itemId={a.ac.id} kind="criterion" label={handle} />}>
      <div id={handle} className="flex scroll-mt-24 flex-wrap items-start gap-x-3.5 gap-y-2 border-b border-edge-subtle py-3.5 sm:flex-nowrap">
        <span className="min-w-[40px] pt-0.5 font-mono text-[13px] text-muted">{handle}</span>
        <span className="min-w-0 flex-[1_1_calc(100%-60px)] text-[15px] leading-normal text-primary sm:flex-1">
          <MarkdownText inline={false} className="item-md">
            {a.ac.statement}
          </MarkdownText>
        </span>
        <span className="flex w-full shrink-0 flex-wrap items-center justify-start gap-1.5 pl-[54px] sm:w-auto sm:justify-end sm:pl-0">
          {retired ? (
            <span className="whitespace-nowrap rounded-full border border-edge px-2.5 py-0.5 text-xs font-semibold capitalize text-muted">{a.ac.status}</span>
          ) : (
            <span className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${PILL[result]}`}>{result}</span>
          )}
          <span className="spec-tools">
            <DetailsToggle handle={handle} />
          </span>
        </span>
      </div>
      <DetailsPanel handle={handle} ac={a} />
    </Row>
  );
}

// ── Tasks ───────────────────────────────────────────────────────────────────────

export function TaskRow({ task: t, acSeqById }: { task: Task; acSeqById: Map<string, number> }) {
  const page = useSpecPage();
  const handle = `t-${t.seq}`;
  const status = t.status === 'complete' ? 'Done' : t.status === 'in_progress' ? 'Your agent is on it' : t.blocked ? 'Blocked' : 'Not started';
  const when =
    t.status === 'complete' && t.completedAt
      ? ` ${timeAgo(t.completedAt, page.now)}`
      : t.status === 'in_progress' && t.startedAt
        ? ` · started ${timeAgo(t.startedAt, page.now)}`
        : '';
  const serves = (t.servesAcIds ?? []).map((id) => acSeqById.get(id)).filter((n): n is number => n != null);
  const note = agentNotes(page.model, t.id)[0];
  return (
    <Row margin={<Margin itemId={t.id} kind="task" label={handle} />}>
      <div id={handle} className="flex scroll-mt-24 items-start gap-x-3.5 border-b border-edge-subtle py-3.5">
        <StatusCircle status={t.status} label={status} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium leading-normal text-heading">
            <span className="mr-2 font-mono text-[13px] font-normal text-muted">{handle}</span>
            {t.title}
          </span>
          <span className={`mt-0.5 block text-[13px] ${t.status === 'in_progress' ? 'text-agent' : 'text-muted'}`}>
            {status}
            {when}
            {serves.length > 0 && (
              <span className="text-muted">
                {' · serves '}
                {serves.map((n, i) => (
                  <span key={n}>
                    {i > 0 && ', '}
                    <a href={`#ac-${n}`} className="font-mono text-accent hover:underline">
                      ac-{n}
                    </a>
                  </span>
                ))}
              </span>
            )}
          </span>
          {note && (
            <span className="mt-2 block rounded-lg border border-agent/30 bg-agent/5 px-3 py-2 text-sm text-secondary">
              <span className="mb-0.5 block text-xs font-medium text-agent">
                {note.authorName ? `${note.authorName}’s agent` : 'Your agent'} · {timeAgo(note.createdAt, page.now)}
              </span>
              <MarkdownText inline={false} className="item-md">
                {note.content}
              </MarkdownText>
            </span>
          )}
          {t.description.trim() && (
            <MarkdownText inline={false} className="item-md mt-2 block text-sm text-secondary">
              {t.description}
            </MarkdownText>
          )}
        </span>
        <span className="spec-tools flex shrink-0 items-center">
          <DetailsToggle handle={handle} />
          <CommentButton itemId={t.id} label={handle} icon />
        </span>
      </div>
      <DetailsPanel handle={handle} task={t} />
    </Row>
  );
}

/** One open issue: its handle, bug or to-do, severity, title and description. */
export function IssueRow({ issue: i }: { issue: Issue }) {
  const handle = `issue-${i.seq}`;
  const bug = i.type === 'bug';
  return (
    <Row>
      <div id={handle} className="flex scroll-mt-24 items-start gap-x-3.5 border-b border-edge-subtle py-3.5">
        <span className="min-w-[58px] pt-0.5 font-mono text-[13px] text-muted">{handle}</span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span
              className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                bug ? 'border-status-danger-border bg-status-danger-bg text-status-danger-text' : 'border-edge bg-surface text-secondary'
              }`}
            >
              {bug ? 'Bug' : 'To do'}
            </span>
            {i.severity && <span className="text-xs text-muted">{i.severity}</span>}
            <span className="text-[15px] font-medium leading-normal text-heading">{i.title}</span>
          </span>
          {i.body.trim() && (
            <MarkdownText inline={false} className="item-md mt-2 block text-sm text-secondary">
              {i.body}
            </MarkdownText>
          )}
        </span>
      </div>
    </Row>
  );
}

/** The tasks as one thin bar: done, in progress (the agent's colour), not started. */
export function TaskProgress({ tasks }: { tasks: Task[] }) {
  if (tasks.length === 0) return null;
  const done = tasks.filter((t) => t.status === 'complete').length;
  const doing = tasks.filter((t) => t.status === 'in_progress').length;
  const pct = (n: number) => `${(n / tasks.length) * 100}%`;
  return (
    <span
      role="img"
      aria-label={`${done} done, ${doing} in progress, ${tasks.length - done - doing} not started`}
      className="inline-flex h-1.5 w-24 overflow-hidden rounded-full bg-edge"
    >
      <span className="h-full bg-status-success-text transition-[width] duration-500" style={{ width: pct(done) }} />
      <span className="spec-live-bar h-full bg-agent transition-[width] duration-500" style={{ width: pct(doing) }} />
    </span>
  );
}

function StatusCircle({ status, label }: { status: Task['status']; label: string }) {
  if (status === 'complete') {
    return (
      <span role="img" aria-label={label} className="mt-px inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-status-success-text text-page">
        <CheckIcon />
      </span>
    );
  }
  if (status === 'in_progress') {
    return (
      <span role="img" aria-label={label} className="relative mt-px inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center">
        <span aria-hidden="true" className="spec-spin absolute inset-0 rounded-full border-2 border-agent/25 border-t-agent" />
        <span className="h-2 w-2 rounded-full bg-agent" />
      </span>
    );
  }
  return <span role="img" aria-label={label} className="mt-px inline-flex h-[22px] w-[22px] shrink-0 rounded-full border-2 border-edge-strong" />;
}
