// spec-591 t-10 — In progress: the way into Sign off (Design & UX § In progress). The
// advance strip above the fact tiles: when to move on, that sign-off is the owner's check,
// and Move to Sign off.
//
// A forward move, so no reason is asked. Anyone with write access can press it (dec-5:
// the owner is responsible, nothing enforces it; history records who did it). It moves
// the stage through the REST client and reloads the page; a refusal is shown as the
// server said it (messageOf), announced with role="alert". A read-only visitor sees the
// words but no button.

import { useState } from 'react';
import { changeMilestoneStage } from '../../../../api/milestones';
import { Button } from '../../../ui/Button';
import { messageOf } from '../messageOf';

export interface MoveToSignOffStripProps {
  handle: string;
  canWrite: boolean;
  /** Reload the milestone after the move. */
  onChanged: () => void;
}

export function MoveToSignOffStrip({ handle, canWrite, onChanged }: MoveToSignOffStripProps) {
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const move = async () => {
    if (moving) return;
    setMoving(true);
    setError(null);
    try {
      await changeMilestoneStage(handle, 'sign_off');
    } catch (err) {
      setError(messageOf(err, 'Could not move the milestone to Sign off.'));
      setMoving(false);
      return;
    }
    // Moved: stay disabled until the page reloads into Sign off (and this strip goes), so
    // a second click can't send a second POST — as StartBox does.
    onChanged();
  };

  return (
    <div
      data-testid="milestone-advance-strip"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-edge-subtle px-3.5 py-2.5"
    >
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm text-secondary">
          In progress. When the work is nearly finished, move the milestone to Sign off to check it is really done.
        </p>
        <p className="text-xs text-muted">Sign-off is the owner's check that the milestone is really finished.</p>
        {error && (
          <p role="alert" className="text-sm text-status-danger-text">
            {error}
          </p>
        )}
      </div>
      {canWrite && (
        <Button type="button" onClick={move} disabled={moving} data-testid="milestone-move-to-sign-off">
          Move to Sign off
        </Button>
      )}
    </div>
  );
}
