// spec-591 t-12 — the quiet Withdraw beside an accepted AC's pill (Design & UX §
// Milestone acceptance; dec-7, dec-9; ac-4). It withdraws the acceptance in one write
// (`withdrawMilestoneAcAcceptance`): the server copies what it clears into the history
// row first, so nothing is lost, and the AC can be accepted again. A refusal is the
// server's words, handed to the row (`onResult`) to show, because one that means the page
// is behind (not accepted any more, or the milestone is Done) also reloads it, and this
// button may then be gone. It stays disabled after a success until the reload replaces it.

import { useState } from 'react';
import { withdrawMilestoneAcAcceptance } from '../../../../api/milestones';
import { refusalOf } from './acceptanceText';

export interface WithdrawButtonProps {
  milestoneHandle: string;
  acHandle: string;
  onChanged: () => void;
  /** The refusal to show, or null when a withdrawal starts. */
  onResult: (error: string | null) => void;
}

export function WithdrawButton({ milestoneHandle, acHandle, onChanged, onResult }: WithdrawButtonProps) {
  const [busy, setBusy] = useState(false);

  const withdraw = async () => {
    if (busy) return;
    setBusy(true);
    onResult(null);
    try {
      await withdrawMilestoneAcAcceptance(milestoneHandle, acHandle);
    } catch (err) {
      const refusal = refusalOf(err, 'Could not withdraw the acceptance.');
      onResult(refusal.message);
      setBusy(false);
      if (refusal.stale) onChanged();
      return;
    }
    onChanged();
  };

  return (
    <button
      type="button"
      onClick={() => void withdraw()}
      disabled={busy}
      aria-label={`Withdraw the acceptance of ${acHandle}`}
      className="text-xs text-muted hover:text-primary focus-visible:text-primary disabled:opacity-40"
    >
      Withdraw
    </button>
  );
}
