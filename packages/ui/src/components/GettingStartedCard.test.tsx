import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-460/acs/ac-${n}`;
const AC_634_NO_DESKTOP = 'mindset-prod/memex-building-itself/specs/spec-634/acs/ac-3';

// spec-634 issue-6 removed the "Get the desktop app" row and, with it, the journey-state
// read that retired the row once MCP was connected. spec-460 ac-10 / ac-11 described that
// row and are superseded; their tests went with it. What remains is the book-a-call row.

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track, optedOut: false, setOptOut: vi.fn() }),
}));

import { GettingStartedCard } from './GettingStartedCard';

const USER = 'user-1';

beforeEach(() => {
  track.mockClear();
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('spec-460: GettingStartedCard', () => {
  it('renders the book-a-call row, and no desktop-app row, with nothing dismissed', () => {
    tagAc(AC_634_NO_DESKTOP);
    render(<GettingStartedCard userId={USER} />);

    expect(screen.getByTestId('getting-started-card')).toBeInTheDocument();
    expect(screen.getByTestId('getting-started-call-row')).toBeInTheDocument();
    expect(screen.queryByTestId('getting-started-app-row')).not.toBeInTheDocument();
    expect(screen.queryByText(/desktop app/i)).not.toBeInTheDocument();
    // ac-20: the booking row uses the neutral alias + src=sidebar-card, new tab, noopener.
    tagAc(AC(20));
    const callLink = screen.getByTestId('getting-started-call-row').querySelector('a')!;
    expect(callLink).toHaveAttribute('href', 'https://www.memex.ai/book-a-call?src=sidebar-card');
    expect(callLink).toHaveAttribute('target', '_blank');
    expect(callLink).toHaveAttribute('rel', 'noopener noreferrer');
    // The shown signal fires once; the retired desktop-row events never do.
    expect(track.mock.calls.filter((c) => c[0] === 'getting_started.card_shown')).toHaveLength(1);
    expect(track.mock.calls.filter((c) => String(c[0]).startsWith('getting_started.app_row'))).toEqual([]);
  });

  it('unmounts the whole card once its row is dismissed (ac-12)', () => {
    tagAc(AC(12));
    localStorage.setItem(`memex.gettingStarted.callDismissed:${USER}`, '1');
    render(<GettingStartedCard userId={USER} />);

    expect(screen.queryByTestId('getting-started-card')).not.toBeInTheDocument();
  });

  it('dismisses the call row on × (ac-13)', () => {
    tagAc(AC(13));
    render(<GettingStartedCard userId={USER} />);

    expect(screen.getByTestId('getting-started-call-row')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('getting-started-dismiss-call'));

    expect(screen.queryByTestId('getting-started-call-row')).not.toBeInTheDocument();
    expect(track.mock.calls.filter((c) => c[0] === 'getting_started.call_row_dismissed')).toHaveLength(1);
  });

  it('persists dismissal across a remount via user-scoped localStorage, and syncs cross-tab (ac-14)', () => {
    tagAc(AC(14));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // Dismiss the call row, then remount (simulates a reload): it stays gone.
    const r1 = render(<GettingStartedCard userId={USER} />);
    fireEvent.click(within(r1.container).getByTestId('getting-started-dismiss-call'));
    expect(localStorage.getItem(`memex.gettingStarted.callDismissed:${USER}`)).toBe('1');
    r1.unmount();

    const r2 = render(<GettingStartedCard userId={USER} />);
    expect(within(r2.container).queryByTestId('getting-started-call-row')).not.toBeInTheDocument();
    r2.unmount();

    // A DIFFERENT user on the same device is unaffected (scoped key).
    const r3 = render(<GettingStartedCard userId="other-user" />);
    expect(within(r3.container).getByTestId('getting-started-call-row')).toBeInTheDocument();
    r3.unmount();

    // Cross-tab: another tab dismisses the whole card → storage event unmounts it here.
    const r4 = render(<GettingStartedCard userId="third-user" />);
    expect(within(r4.container).getByTestId('getting-started-card')).toBeInTheDocument();
    act(() => {
      localStorage.setItem('memex.gettingStarted.cardDismissed:third-user', '1');
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'memex.gettingStarted.cardDismissed:third-user' }),
      );
    });
    expect(within(r4.container).queryByTestId('getting-started-card')).not.toBeInTheDocument();

    // Dismissing never touches the network.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
