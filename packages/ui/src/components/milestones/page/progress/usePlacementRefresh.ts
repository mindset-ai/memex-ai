// spec-590 t-17 — keeps Order of work live when Specs are reordered ELSEWHERE: a drag on
// the Specs board, `spec place`, another milestone page. Those writes are one Memex-wide
// `spec_placement` event (spec-455 dec-3, no docId), so the milestone's own stream never
// sees them. On one, the milestone is read again (std-8 SSE, never a poll), at most
// about once a second and once per burst (std-39 cl-5/cl-6). A reconnect, where what
// changed is unknown, counts as one.
//
// Only the progress-specific event is here. The milestone's own events, and member Specs'
// document events (a phase change), are the shell's to refetch (useMilestoneDetail).
//
// HOLD. While an Order of work move is in flight, refetches here are held and the shell's
// hold is taken too (`hold`), so a read taken mid-write never lands over the optimistic
// order; a release catches up on anything missed. A move reads the milestone again
// itself when it settles (`reload`), which also counts as catching up, so its own
// placement event is not read twice.

import { useCallback, useEffect, useRef } from 'react';
import { useDocChangeStream, type DocChange } from '../../../../hooks/useDocChangeStream';

/** The most often a placement elsewhere refetches the milestone. */
const PLACEMENT_REFETCH_MS = 1000;

function placementChanged(changes: DocChange[] | null): boolean {
  return changes === null || changes.some((c) => c.entity === 'spec_placement');
}

export interface PlacementRefresh {
  /** Hold refetches while a move is in flight (it takes the shell's hold too); returns the release. */
  hold: () => () => void;
  /** Read the milestone again now; anything missed while held is covered by it. */
  reload: () => void;
}

export function usePlacementRefresh(onChanged: () => void, shellHold?: () => () => void): PlacementRefresh {
  const lastAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holds = useRef(0);
  const missed = useRef(false);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const refetch = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    missed.current = false;
    lastAt.current = Date.now();
    onChangedRef.current();
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  useDocChangeStream(null, (changes) => {
    if (!placementChanged(changes)) return;
    if (holds.current > 0) {
      missed.current = true;
    } else if (!timer.current) {
      timer.current = setTimeout(refetch, Math.max(0, lastAt.current + PLACEMENT_REFETCH_MS - Date.now()));
    }
  });

  const hold = useCallback(() => {
    const releaseShell = shellHold?.();
    holds.current += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holds.current -= 1;
      releaseShell?.();
      if (holds.current === 0 && missed.current) refetch();
    };
  }, [shellHold, refetch]);

  return { hold, reload: refetch };
}
