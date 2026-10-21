// spec-590 t-15 — one re-rank on the Milestones page, by drag or by a row's ⋯ menu:
// the same write either way, milestone rank (ac-45).
//
// The row moves at once (an optimistic order), the server is asked, and once the latest
// move settles the list is read again (the server's order is the truth). Live refetches
// are held while a move is in flight, so a list read mid-write never puts the old order
// back over the optimistic one. A refusal of the latest move puts the order back; a
// refusal of a move a later one has overtaken leaves the later order alone. Either way
// the server's message is shown as sent.
//
// After a move that changed the order, the page says that only the milestone moved and
// its Specs keep their places on the boards (Design & UX, ac-7; the follow-up prompt
// that brings them into line is spec-592's), and announces it in a polite live region.
// A rank that changed nothing (from === to) reports nothing.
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
  /** The server's refusal of a move, as sent. */
  error: string | null;
}

interface Args {
  items: readonly MilestoneListItem[];
  replaceItems: (items: MilestoneListItem[]) => void;
  reload: () => void;
  /** Hold live refetches while a move is in flight; returns the release. */
  hold: () => () => void;
}

function movedNote(handle: string): string {
  return `Only ${handle} moved. Its Specs keep their places on the boards.`;
}

export function useMilestoneRanking({ items, replaceItems, reload, hold }: Args): MilestoneRanking {
  const { track } = useTelemetry(true);
  const [note, setNote] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const move = async (item: MilestoneListItem, target: MilestoneRankTarget) => {
    const n = ++latest.current;
    const isLatest = () => n === latest.current;
    const before = [...items];
    const release = hold();
    track('milestones.rerank_drag');
    setError(null);
    setNote(null);
    replaceItems(placeLocally(items, item.handle, target));
    try {
      const ranked = await rankMilestone(item.handle, target);
      if (isLatest() && ranked.from !== ranked.to) {
        setNote(movedNote(ranked.handle));
        setAnnouncement(`${ranked.handle} moved to position ${ranked.to}.`);
      }
    } catch (err) {
      if (isLatest()) replaceItems(before);
      setError(err instanceof Error ? err.message : `Could not move ${item.handle}.`);
    } finally {
      if (isLatest()) reload();
      release();
    }
  };

  return { move, note, dismissNote: () => setNote(null), announcement, error };
}
