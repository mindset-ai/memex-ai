import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ThemeProvider } from './ThemeContext';

// spec-634: three onboarding fixes to the sidebar and the account menu.
//   issue-9 (ac-17): nobody sees the Getting started card and none of its events fire.
//                   It supersedes issue-1 (ac-2), which hid the card only in the new experience.
//   issue-6 (ac-3): nothing in the app offers the desktop download, for anyone.
//   issue-7 (ac-4): the account menu has "Docs" (memex.ai/docs, new tab) and no intro video.
const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

const { track, auth } = vi.hoisted(() => ({
  track: vi.fn(),
  auth: { newExperience: false },
}));

const TEAM_ADMIN = {
  memexId: 'm1',
  slug: 'acme',
  memexSlug: 'team',
  name: 'Acme Inc',
  memexName: 'Team',
  kind: 'team' as const,
  role: 'administrator' as const,
};

vi.mock('./AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Tester', email: 't@acme.test' },
    session: {
      user: { id: 'u1', name: 'Tester', email: 't@acme.test' },
      memberships: [TEAM_ADMIN],
      currentMemexId: 'm1',
      newExperience: auth.newExperience,
    },
    logout: vi.fn(),
  }),
}));

vi.mock('./whats-new/WhatsNewContext', () => ({
  useWhatsNew: () => ({
    available: true,
    hasUnseen: false,
    openPopup: vi.fn(),
    registerMenuAnchor: vi.fn(),
  }),
}));

vi.mock('./MemexSwitcher', () => ({ MemexSwitcher: () => <div data-testid="memex-switcher" /> }));
vi.mock('./InviteMembersDialog', () => ({ InviteMembersDialog: () => <div data-testid="invite-dialog" /> }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ isAuthenticated: true, isVisitedReadOnly: false }),
}));
vi.mock('../hooks/useDriftInboxCount', () => ({ useDriftInboxCount: () => 0 }));
vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track, optedOut: false, setOptOut: vi.fn() }),
}));

import { AppShell } from './AppShell';

function renderShell(path = '/acme/team/specs') {
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppShell>
          <div data-testid="page-content">page</div>
        </AppShell>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

function openMenu() {
  fireEvent.click(screen.getByText('Tester'));
}

const gettingStartedEvents = () =>
  track.mock.calls.filter((c) => String(c[0]).startsWith('getting_started.'));

beforeEach(() => {
  auth.newExperience = false;
  localStorage.clear();
  sessionStorage.clear();
  track.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('spec-634 issue-9: no Getting started card, for anyone', () => {
  // issue-9 supersedes issue-1 (ac-2), which only hid the card in the new experience.
  for (const newExperience of [false, true]) {
    it(`never shows the card on any page, and no card event fires (newExperience=${newExperience})`, () => {
      tagAc(AC(17));
      auth.newExperience = newExperience;
      for (const path of ['/acme/team/specs', '/acme/team/home', '/acme/team/standards', '/settings/integrations']) {
        renderShell(path);
        expect(screen.queryByTestId('getting-started-card')).not.toBeInTheDocument();
        expect(screen.queryByText(/^Getting started$/)).not.toBeInTheDocument();
        cleanup();
      }
      expect(gettingStartedEvents()).toEqual([]);
    });
  }
});

describe('spec-634 issue-6: no desktop download offered anywhere in the app', () => {
  for (const newExperience of [false, true]) {
    it(`offers no desktop download (newExperience=${newExperience})`, () => {
      tagAc(AC(3));
      auth.newExperience = newExperience;
      renderShell();
      openMenu();
      expect(screen.queryByTestId('user-menu-download-app')).not.toBeInTheDocument();
      expect(screen.queryByTestId('getting-started-app-row')).not.toBeInTheDocument();
      expect(screen.queryByText(/desktop app/i)).not.toBeInTheDocument();
      expect(document.querySelector('a[href*="memex.ai/download"]')).toBeNull();
      // Book a call is not part of this change and stays in the menu.
      expect(screen.getByTestId('user-menu-book-a-call')).toBeInTheDocument();
    });
  }
});

describe('spec-634 issue-7: Docs replaces the intro video in the account menu', () => {
  for (const newExperience of [false, true]) {
    it(`shows Docs opening memex.ai/docs in a new tab, and no intro video (newExperience=${newExperience})`, () => {
      tagAc(AC(4));
      auth.newExperience = newExperience;
      renderShell();
      openMenu();
      expect(screen.queryByTestId('user-menu-watch-video')).not.toBeInTheDocument();
      expect(screen.queryByText(/intro video/i)).not.toBeInTheDocument();
      expect(document.querySelector('a[href="/welcome"]')).toBeNull();

      const docs = screen.getByTestId('user-menu-docs');
      expect(docs).toHaveTextContent(/^Docs$/);
      expect(docs).toHaveAttribute('href', 'https://memex.ai/docs');
      expect(docs).toHaveAttribute('target', '_blank');
      expect(docs).toHaveAttribute('rel', 'noopener noreferrer');
      expect(docs.querySelector('svg')).not.toBeNull();
    });
  }
});
