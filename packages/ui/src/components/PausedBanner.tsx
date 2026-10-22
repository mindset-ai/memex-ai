// spec-589 t-9 (dec-2) — the paused banner, near the title on both Spec pages via
// SpecTitleBanners.
//
// Markup follows SensitiveBanner: the same near-title slot and the warning tokens.
// `role="status"` (not `alert`: a pause is advisory, dec-1, and interrupts nobody) sits
// on the TEXT only; the Unpause… button is its sibling, so the live region never reads
// a control's label as part of the state. The word "Paused" is in the text, so the
// meaning survives without the colour.
//
// The line itself comes from `pauseSummary`, the one formatter the board card's
// tooltip shares, so the two never disagree: the latest pause's name, date and
// reason ("Which date shows"), with the reason IN FULL here — the card truncates, and
// this banner is where the whole reason lives. It renders as text, never HTML.
//
// Visible to EVERY reader; only Unpause… is gated on write access (spec-596). After a
// page-initiated pause this banner replaces Pause…, so its Unpause… takes the focus
// hand-off (pauseHandoff). std-34: a human surface, so the copy names no MCP tool.

import { useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { pauseSummary } from '../utils/pause-summary';
import { PauseReasonDialog } from './PauseReasonDialog';
import { notePauseAct, usePauseFocusOnMount } from './pauseHandoff';

export interface PausedBannerProps {
  docId: string;
  /** The Spec's title, for the reason dialog's question. */
  title: string;
  pausedByName: string | null;
  /** ISO time of the latest pause — the date shown. */
  pausedLatestAt: string | null;
  /** ISO start of the open pause — the date shown only when the latest is unknown. */
  pausedAt: string | null;
  pauseReason: string | null;
  /** Called after a successful unpause, so the page refetches. */
  onChange?: () => void;
}

const LEAD = 'Paused';

export function PausedBanner({ docId, title, onChange, ...pause }: PausedBannerProps) {
  const { canWrite } = useMemexAccess(useLocation().pathname);
  const [dialogOpen, setDialogOpen] = useState(false);
  const unpauseRef = useRef<HTMLButtonElement>(null);
  usePauseFocusOnMount(docId, 'paused', unpauseRef);
  const summary = pauseSummary(pause);
  // The summary always opens with "Paused"; that word is set in the heading colour.
  const rest = summary.startsWith(LEAD) ? summary.slice(LEAD.length) : null;

  return (
    <div
      data-testid="spec-paused-banner"
      className="mb-4 rounded-lg border border-status-warning-border bg-status-warning-bg px-4 py-3 flex items-start gap-3"
    >
      {/* U+FE0E: text presentation, so the glyph takes the warning colour rather than
          rendering as a platform emoji. */}
      {/* The glyph shares the text's type scale (text-sm / leading-5), so its line box and
          the text's first line are the same height and their centres meet. At the
          inherited base size it sat a few pixels below the text. */}
      <span
        aria-hidden="true"
        data-testid="spec-paused-glyph"
        className="text-sm leading-5 text-status-warning-text shrink-0"
      >
        {'⏸︎'}
      </span>
      <p role="status" className="text-sm leading-5 text-primary flex-1 min-w-0 break-words">
        {rest === null ? (
          summary
        ) : (
          <>
            <span className="font-medium text-heading">{LEAD}</span>
            {rest}
          </>
        )}
      </p>
      {canWrite && (
        <button
          ref={unpauseRef}
          type="button"
          onClick={() => setDialogOpen(true)}
          // -my-0.5 centres the 24px pill on the 20px first line instead of 2px below it.
          className="shrink-0 -my-0.5 inline-flex h-6 items-center px-2 rounded-full border border-status-warning-border text-[11px] font-medium leading-none text-status-warning-text hover:opacity-80"
        >
          Unpause…
        </button>
      )}
      {dialogOpen && (
        <PauseReasonDialog
          mode="unpause"
          docId={docId}
          title={title}
          onDone={() => {
            notePauseAct(docId, 'unpaused');
            onChange?.();
          }}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </div>
  );
}
