// spec-589 t-9 (dec-2) — the paused banner, near the title on both Spec pages via
// SpecTitleBanners.
//
// Markup follows SensitiveBanner: the same near-title slot, the warning tokens, and
// `role="status"` rather than `alert`, because a pause is advisory (dec-1) and
// interrupts nobody. The word "Paused" is in the TEXT, so the meaning survives
// without the colour.
//
// "Which date shows" (Design & UX): name, date and reason all come from the LATEST
// pause (`pausedLatestAt`), so the line always describes one act. `pausedAt` is the
// start of the open pause, which only history uses. The reason is shown IN FULL —
// the card tooltip truncates, and this banner is where the whole reason lives. It
// renders as text, never HTML: it is user-typed.
//
// Visible to EVERY reader; only the Unpause… control is gated on write access
// (spec-596). std-34: a human surface, so the copy names no MCP tool.

import { useState } from 'react';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { PauseReasonDialog } from './PauseReasonDialog';

export interface PausedBannerProps {
  docId: string;
  /** The Spec's title, for the reason dialog's question. */
  title: string;
  pausedByName: string | null;
  /** ISO time of the latest pause. */
  pausedLatestAt: string | null;
  pauseReason: string | null;
  /** Called after a successful unpause, so the page refetches. */
  onChange?: () => void;
}

// Same rendering as the supersession banner's date, so the stacked banners agree.
function formatWhen(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function PausedBanner({
  docId,
  title,
  pausedByName,
  pausedLatestAt,
  pauseReason,
  onChange,
}: PausedBannerProps) {
  const { canWrite } = useMemexAccess();
  const [dialogOpen, setDialogOpen] = useState(false);
  const when = formatWhen(pausedLatestAt);
  // An unattributed write can leave no name. Say so, and never name nobody as if it
  // were somebody (the SensitiveBanner rule).
  const who = pausedByName?.trim() || '(no name recorded)';

  return (
    <div
      role="status"
      data-testid="spec-paused-banner"
      className="mb-4 rounded-lg border border-status-warning-border bg-status-warning-bg px-4 py-3 flex items-start gap-3"
    >
      <span aria-hidden="true" className="text-status-warning-text mt-0.5 shrink-0">
        ⏸
      </span>
      <p className="text-sm text-primary flex-1 min-w-0 break-words">
        <span className="font-medium text-heading">Paused</span> by {who}
        {when ? <> on {when}</> : null}
        {pauseReason ? <>: {pauseReason}</> : null}
      </p>
      {canWrite && (
        <button
          type="button"
          onClick={() => setDialogOpen(true)}
          className="shrink-0 inline-flex h-6 items-center px-2 rounded-full border border-status-warning-border text-[11px] font-medium leading-none text-status-warning-text hover:opacity-80"
        >
          Unpause…
        </button>
      )}
      {dialogOpen && (
        <PauseReasonDialog
          mode="unpause"
          docId={docId}
          title={title}
          onDone={() => onChange?.()}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </div>
  );
}
