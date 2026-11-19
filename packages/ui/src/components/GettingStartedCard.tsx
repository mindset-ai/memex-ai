// spec-460 dec-2: a compact "Getting Started" card at the bottom of the sidebar,
// above the user card. One row: Book a 30-min call, dismiss-only (dec-8).
// When the row or the card is dismissed the card unmounts entirely, so the sidebar
// returns to exactly its pre-feature chrome.
//
// spec-634 issue-6: the "Get the desktop app" row is gone for everyone — the app no
// longer offers the desktop download. With it went the journey-state read that
// retired that row once MCP was connected, so the card no longer waits on a fetch.
// spec-634 issue-1: AppShell never mounts the card in the new experience.
//
// Dismissal is per-device localStorage (dec-9), user-scoped so two accounts on one
// machine don't share it, with a storage-event listener for cross-tab sync. No
// network write on dismiss.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTelemetry } from '../hooks/useTelemetry';

// The booking page lives on the marketing site (spec-460 dec-6). ?src attributes the
// surface; the booking alias keeps the raw HubSpot URL out of the app (std-31).
const BOOK_A_CALL_URL = 'https://www.memex.ai/book-a-call?src=sidebar-card';

const callDismissedKey = (userId: string) => `memex.gettingStarted.callDismissed:${userId}`;
const cardDismissedKey = (userId: string) => `memex.gettingStarted.cardDismissed:${userId}`;
// Once-per-session guard for the display signal (not persisted per-device).
const SHOWN_SESSION_KEY = 'memex.gettingStarted.shown';

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    localStorage.setItem(key, '1');
  } catch {
    /* storage unavailable — non-fatal, the row just re-shows next load */
  }
}

function CalendarIcon() {
  return (
    <svg className="w-4 h-4 flex-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="16" rx="2" />
      <path strokeLinecap="round" d="M3 9.5h18M8 2.5v4M16 2.5v4" />
    </svg>
  );
}

export function GettingStartedCard({ userId }: { userId: string }) {
  const { track } = useTelemetry(true);

  const [callDismissed, setCallDismissed] = useState(() => readFlag(callDismissedKey(userId)));
  const [cardDismissed, setCardDismissed] = useState(() => readFlag(cardDismissedKey(userId)));

  const shownFiredRef = useRef(false);

  // Cross-tab dismissal sync (dec-9): re-read the flags when another tab writes them.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === callDismissedKey(userId)) setCallDismissed(readFlag(callDismissedKey(userId)));
      if (e.key === cardDismissedKey(userId)) setCardDismissed(readFlag(cardDismissedKey(userId)));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [userId]);

  const visible = !cardDismissed && !callDismissed;

  // card_shown: once per session, the first time the card is actually visible.
  useEffect(() => {
    if (!visible || shownFiredRef.current) return;
    shownFiredRef.current = true;
    try {
      if (sessionStorage.getItem(SHOWN_SESSION_KEY)) return;
      sessionStorage.setItem(SHOWN_SESSION_KEY, '1');
    } catch {
      /* ignore */
    }
    track('getting_started.card_shown', {});
  }, [visible, track]);

  const dismissCall = useCallback(() => {
    writeFlag(callDismissedKey(userId));
    setCallDismissed(true);
    track('getting_started.call_row_dismissed', {});
  }, [userId, track]);

  const dismissCard = useCallback(() => {
    writeFlag(cardDismissedKey(userId));
    setCardDismissed(true);
    track('getting_started.card_dismissed', {});
  }, [userId, track]);

  if (!visible) return null;

  return (
    <div
      data-testid="getting-started-card"
      className="rounded-lg border border-edge bg-overlay p-2"
    >
      <div className="flex items-center justify-between px-1 pb-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
          Getting started
        </span>
        <button
          data-testid="getting-started-dismiss-card"
          onClick={dismissCard}
          aria-label="Dismiss getting started"
          className="text-muted hover:text-secondary transition-colors text-xs leading-none p-0.5"
        >
          ✕
        </button>
      </div>

      <div
        data-testid="getting-started-call-row"
        className="group flex items-start gap-2.5 rounded-md p-2 hover:bg-overlay transition-colors"
      >
        <a
          href={BOOK_A_CALL_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => track('getting_started.call_row_clicked', {})}
          className="flex min-w-0 flex-1 items-start gap-2.5"
        >
          <span className="mt-0.5 text-secondary">
            <CalendarIcon />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium text-primary">Book a 30-min call</span>
            <span className="block text-xs text-muted leading-snug">
              We&apos;ll show you Memex on your own workflow. 30 minutes, or we can wrap up in 15.
            </span>
          </span>
        </a>
        <button
          data-testid="getting-started-dismiss-call"
          onClick={dismissCall}
          aria-label="Dismiss book a call"
          className="flex-none text-muted hover:text-secondary transition-colors text-xs leading-none p-0.5"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
