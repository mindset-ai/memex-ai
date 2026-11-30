// spec-page redesign — the comment margin beside each block of the Spec, like a shared
// doc. Open comments sit next to what they are about; the job panel's "Settle what's
// open" prompt hands them all to your coding agent to answer and resolve. A resolved
// one folds to "Resolved · show". Hovering a comment anchored to a passage highlights
// that passage. On a narrow screen the margin drops in under the item.
//
// People still comment and reply here: that is for the people you work with. Resolving
// is the agent's job, after it has replied or changed the Spec with you.
import { useState } from 'react';
import { addCommentMentions, assignComment, createComment, createDecisionComment, createTaskComment, type CommentMentionView } from '../api/comments';
import { MentionComposer, type MentionSubmit } from '../components/MentionComposer';
import type { Comment } from '../api/types';
import { CommentMarkdown } from '../components/CommentTray';
import { buildAnchorRange } from '../utils/anchorHighlight';
import { useSpecPage } from './pageContext';
import { isAgentNote } from './job';
import { quote } from './prompts';

export type CommentTargetKind = 'section' | 'decision' | 'task' | 'criterion';

export function Margin({ itemId, kind, label }: { itemId: string; kind: CommentTargetKind; label: string }) {
  const page = useSpecPage();
  // A task's agent notes show under the task itself (TaskRow), not here.
  const comments = (page.model.commentsByItemId.get(itemId) ?? []).filter((c) => !isAgentNote(c));
  const composing = page.composingOn === itemId;
  if (comments.length === 0 && !composing) return null;
  return (
    <aside aria-label={`Comments on ${label}`} className="flex min-w-0 flex-col gap-2.5 xl:pt-1">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted xl:hidden">Comments</span>
      {comments.map((c) => (
        <CommentCard key={c.id} comment={c} itemId={itemId} canReply={kind !== 'criterion'} />
      ))}
      {composing && kind !== 'criterion' && <Composer itemId={itemId} kind={kind} label={label} />}
    </aside>
  );
}

function paintAnchor(seq: number | null | undefined) {
  const registry = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  if (!registry || typeof Highlight === 'undefined') return;
  registry.delete('geo-anchor');
  if (seq == null) return;
  const end = document.getElementById(`marker-c-${seq}`);
  const range = end ? buildAnchorRange(end, document.getElementById(`marker-c-${seq}-start`)) : null;
  if (range) registry.set('geo-anchor', new Highlight(range));
}

function CommentCard({ comment, itemId, canReply }: { comment: Comment; itemId: string; canReply: boolean }) {
  const page = useSpecPage();
  const linked = page.linkedCommentId === comment.id;
  const [shown, setShown] = useState(linked);
  const id = `comment-${comment.id}`;
  const mentions = page.mentions[comment.id] ?? [];
  const assignee = comment.assigneeUserId ? mentions.find((m) => m.userId === comment.assigneeUserId) : undefined;
  if (comment.resolvedAt && !shown) {
    return (
      <button
        type="button"
        id={id}
        onClick={() => setShown(true)}
        className="scroll-mt-24 self-start rounded-full border border-dashed border-edge-strong px-3 py-1 text-[13px] text-muted hover:text-heading"
      >
        Resolved · <span className="font-medium text-accent">show</span>
      </button>
    );
  }
  const agent = comment.source === 'agent';
  return (
    <div
      id={id}
      data-testid="margin-comment"
      aria-current={linked ? 'true' : undefined}
      onMouseEnter={() => paintAnchor(comment.seq)}
      onMouseLeave={() => paintAnchor(null)}
      className={`scroll-mt-24 flex flex-col gap-2 rounded-[10px] border bg-panel px-3.5 py-3 text-sm leading-normal ${linked ? 'border-accent' : 'border-edge'} ${comment.resolvedAt ? 'opacity-75' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          aria-hidden="true"
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-on-accent ${agent ? 'bg-agent' : 'bg-accent'}`}
        >
          {(comment.authorName.trim().charAt(0) || '?').toUpperCase()}
        </span>
        <span className="font-semibold text-heading">{comment.authorName || 'Someone'}</span>
        <span className="text-xs text-muted">{shortWhen(comment.createdAt)}</span>
      </div>
      {comment.anchorSnippet && <p className="m-0 border-l-2 border-edge-strong pl-2 text-[13px] italic text-muted">{quote(comment.anchorSnippet, 120)}</p>}
      <CommentMarkdown content={comment.content} parentDocId={page.model.doc.id} className="text-secondary wrap-break-word" />
      {(mentions.length > 0 || assignee) && (
        <div className="flex flex-wrap items-center gap-1" data-testid="comment-mentions">
          {assignee && (
            <span data-testid="comment-assignee" data-user-id={assignee.userId} className="inline-flex h-5 items-center rounded-full bg-accent/15 px-2 text-[11px] font-medium text-accent">
              Assigned to {personName(assignee)}
            </span>
          )}
          {mentions
            .filter((m) => m.userId !== comment.assigneeUserId)
            .map((m) => (
              <span key={m.userId} data-testid="comment-mention-chip" data-user-id={m.userId} className="inline-flex h-5 items-center rounded-full bg-surface px-2 text-[11px] text-muted">
                @{personName(m)}
              </span>
            ))}
        </div>
      )}
      {comment.resolvedAt ? (
        <div className="-ml-2 flex items-center gap-1">
          <span className="px-2 text-xs text-muted">Resolved</span>
          <button type="button" className="spec-ghost" onClick={() => setShown(false)}>
            Hide
          </button>
        </div>
      ) : (
        page.canWrite && (
          <div className="flex flex-wrap items-center gap-1">
            {canReply && (
              <button type="button" className="spec-ghost" onClick={() => page.setComposingOn(itemId)}>
                Reply
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
}

/** A new comment on an item (or a reply, which Memex records as a comment on the same
 *  item): the @-mention composer (spec-320), so a person can mention or assign a
 *  colleague, who is then emailed. */
function Composer({ itemId, kind, label }: { itemId: string; kind: CommentTargetKind; label: string }) {
  const page = useSpecPage();
  const [busy, setBusy] = useState(false);
  const post = async ({ content, mentionUserIds, assigneeUserId }: MentionSubmit) => {
    if (!content.trim()) return;
    setBusy(true);
    try {
      const created =
        kind === 'decision'
          ? await createDecisionComment(itemId, page.authorName, content)
          : kind === 'task'
            ? await createTaskComment(itemId, page.authorName, content)
            : await createComment(itemId, page.authorName, content);
      if (mentionUserIds.length > 0) await addCommentMentions(created.id, mentionUserIds);
      if (assigneeUserId) await assignComment(created.id, assigneeUserId);
      page.setComposingOn(null);
      page.reload();
    } catch (err) {
      console.error('[spec-page] could not post the comment', err);
      page.toast('Could not post the comment. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the composer; the controls inside stay reachable
    <div
      className="flex flex-col gap-2 rounded-[10px] border border-accent/50 bg-surface p-3"
      onKeyDown={(e) => {
        if (e.key === 'Escape') page.setComposingOn(null);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted">Comment on {label}</span>
        <button type="button" className="spec-ghost" onClick={() => page.setComposingOn(null)}>
          Cancel
        </button>
      </div>
      <MentionComposer placeholder="Write a comment. Type @ to mention someone." submitting={busy} onSubmit={post} />
    </div>
  );
}

function personName(m: CommentMentionView): string {
  return m.name?.trim() || m.email?.trim() || 'Unknown';
}

function shortWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (now.getTime() - d.getTime() < 60_000) return 'Just now';
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
