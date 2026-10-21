// spec-590 t-15 — one re-rank on the Milestones page, by drag or by a row's ⋯ menu:
// the same write either way, milestone rank (ac-45).
//
// The row moves at once (an optimistic order), the server is asked, and the list is then
// read again, because the milestone.ranked bus event does not reach the page's stream
// (see the t-15 report: the SSE "mutations" allow-list carries only created / updated /
// deleted). A refusal puts the order back and shows the server's message as sent.
//
// After a move the page says that only the milestone moved and its Specs keep their
// places on the boards (Design & UX, ac-7); the follow-up prompt that brings them into
// line is spec-592's. The move is also announced in a polite live region.
//
// milestones.rerank_drag is tracked for both paths, with no props, as its registry entry
// says (t-11, usage-events-registry.ts): never a position, key or handle (std-35).

import { useRef, useState } from 'react';
import { rankMilestone, type MilestoneListItem, type MilestoneRankTarget } from '../../../api/milestones';
import { useTelemetry } from '../../../hooks/useTelemetry';
import { placeLocally } from './rankMoves';

export interface MilestoneRanking {
  move: (item: MilestoneListItem, target: MilestoneRankTarget) => Promise<void>;
  /** "Only ms-N moved. Its Specs keep their places on the boards.", after a move. */
  note: string | null;
  dismissNote: () => void;
  /** The live region's text for the last move. */
  announcement: string;
  /** The server's refusal of the last move, as sent. */
  error: string | null;
}

interface Args {
  items: readonly MilestoneListItem[];
  replaceItems: (items: MilestoneListItem[]) => void;
  reload: () => void;
}

function movedNote(handle: string): string {
  return `Only ${handle} moved. Its Specs keep their places on the boards.`;
}

export function useMilestoneRanking({ items, replaceItems, reload }: Args): MilestoneRanking {
  const { track } = useTelemetry(true);
  const [note, setNote] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const move = async (item: MilestoneListItem, target: MilestoneRankTarget) => {
    const n = ++latest.current;
    const before = [...items];
    track('milestones.rerank_drag');
    setError(null);
    setNote(null);
    replaceItems(placeLocally(items, item.handle, target));
    try {
      const ranked = await rankMilestone(item.handle, target);
      if (n !== latest.current) return;
      setNote(movedNote(ranked.handle));
      setAnnouncement(`${ranked.handle} moved to position ${ranked.to}.`);
    } catch (err) {
      if (n !== latest.current) return;
      replaceItems(before);
      setError(err instanceof Error ? err.message : `Could not move ${item.handle}.`);
    } finally {
      if (n === latest.current) reload();
    }
  };

  return { move, note, dismissNote: () => setNote(null), announcement, error };
}
