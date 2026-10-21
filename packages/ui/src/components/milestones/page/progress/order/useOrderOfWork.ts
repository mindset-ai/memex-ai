// spec-590 t-17 — one reorder in Order of work, by drag or by a row's ⋯ menu: the same
// write either way, milestone order with the full new list (ac-5, ac-45).
//
// OPTIMISTIC. The new order shows at once and stays shown until the milestone is read
// again AFTER the write settles: a live reload that lands mid-write (the page's stream,
// a member Spec's change) carries the old board order and must not put it back. Once the
// write has settled, the next milestone read is the truth and replaces it.
//
// REFUSAL. A refusal of the latest move puts the server's order back and shows the
// server's message as sent; for a list that is not exactly the members (ac-34) that
// message names what is wrong and carries the current order. The milestone is then read
// again, so the page re-syncs with whatever changed. A refusal of a move a later one has
// overtaken leaves the later order alone.
//
// HOLD. While a move is in flight, live refetches are held (`hold`, the shell's and the
// view's own), so no read taken mid-write lands over the optimistic order; each move
// releases its hold when it settles, and a release catches up on anything missed.
//
// milestone.order_drag is tracked for both paths, with no props, as its registry entry
// says (t-11, usage-events-registry.ts): never a position, key or handle (std-35).

import { useEffect, useRef, useState } from 'react';
import {
  orderMilestoneSpecs,
  type MilestoneDetail,
  type MilestoneSpecView,
} from '../../../../../api/milestones';
import { useTelemetry } from '../../../../../hooks/useTelemetry';
import { messageOf } from '../../messageOf';

export interface OrderOfWorkState {
  /** The rows to show: the optimistic order while one is held, else the server's. */
  rows: MilestoneSpecView[];
  /** Send `handles` (the full new list) as the order; `handle` is the Spec that moved. */
  move: (handle: string, handles: string[]) => Promise<void>;
  /** The server's refusal of the latest move, as sent. */
  error: string | null;
  /** The live region's text for the last move. */
  announcement: string;
}

interface Held {
  handles: string[];
  settled: boolean;
}

/** The milestone's not-Done Specs, in the board order the server returned. */
function notDone(milestone: MilestoneDetail): MilestoneSpecView[] {
  return milestone.specs.filter((s) => s.phase !== 'done');
}

/** `handles`' order over the server's rows; rows it does not name keep their place after them. */
function arrange(rows: readonly MilestoneSpecView[], handles: readonly string[]): MilestoneSpecView[] {
  const byHandle = new Map(rows.map((r) => [r.handle, r]));
  const named = handles.flatMap((h) => byHandle.get(h) ?? []);
  const rest = rows.filter((r) => !handles.includes(r.handle));
  return [...named, ...rest];
}

export function useOrderOfWork(
  milestone: MilestoneDetail,
  onChanged: () => void,
  hold: () => () => void,
): OrderOfWorkState {
  const { track } = useTelemetry(true);
  const [held, setHeld] = useState<Held | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const latest = useRef(0);

  // A read that lands after the write settled replaces the optimistic order.
  useEffect(() => {
    setHeld((h) => (h?.settled ? null : h));
  }, [milestone]);

  const serverRows = notDone(milestone);
  const rows = held ? arrange(serverRows, held.handles) : serverRows;

  const move = async (handle: string, handles: string[]) => {
    const n = ++latest.current;
    const isLatest = () => n === latest.current;
    const release = hold();
    track('milestone.order_drag');
    setError(null);
    setHeld({ handles, settled: false });
    try {
      await orderMilestoneSpecs(milestone.handle, handles);
      if (isLatest()) {
        setHeld({ handles, settled: true });
        setAnnouncement(
          `${handle} moved to position ${handles.indexOf(handle) + 1} of ${handles.length} in the order of work.`,
        );
      }
    } catch (err) {
      if (isLatest()) {
        setHeld(null);
        setError(messageOf(err, `Could not move ${handle}.`));
      }
    } finally {
      if (isLatest()) onChanged();
      release();
    }
  };

  return { rows, move, error, announcement };
}
