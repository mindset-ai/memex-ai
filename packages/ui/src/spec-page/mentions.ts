// spec-page redesign — who each comment mentions or is assigned to (spec-320), read once
// for the whole page and again whenever the Spec's comments change (one request, not
// one per comment).
import { useEffect, useState } from 'react';
import { fetchCommentMentions, type CommentMentionView } from '../api/comments';
import type { SpecViewModel } from '../spec-map/specViewModel';

export function useCommentMentions(model: SpecViewModel): Record<string, CommentMentionView[]> {
  const [mentions, setMentions] = useState<Record<string, CommentMentionView[]>>({});
  const key = [...model.commentsByItemId.values()]
    .flat()
    .map((c) => `${c.id}:${c.assigneeUserId ?? ''}`)
    .sort()
    .join(',');
  useEffect(() => {
    const ids = key ? key.split(',').map((k) => k.split(':')[0]) : [];
    if (ids.length === 0) {
      setMentions({});
      return;
    }
    let live = true;
    fetchCommentMentions(ids)
      .then((m) => live && setMentions(m))
      .catch((err) => console.error('[spec-page] could not read comment mentions', err));
    return () => {
      live = false;
    };
  }, [key]);
  return mentions;
}
