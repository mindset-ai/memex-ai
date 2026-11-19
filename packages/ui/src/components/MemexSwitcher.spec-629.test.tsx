import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SessionPayload } from '../api/client';
import { computeDefaultLanding } from './AuthContext';
import { MemexSwitcher } from './MemexSwitcher';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-629/acs/ac-${n}`;

let session: SessionPayload;
vi.mock('./AuthContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./AuthContext')>()),
  useAuth: () => ({ session }),
}));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));

const orgRow = {
  memexId: 'm1',
  memexName: 'Main',
  slug: 'acme',
  memexSlug: 'main',
  name: 'Acme',
  kind: 'team',
  role: 'administrator',
  source: 'org',
  accessLevel: 'write',
} as SessionPayload['memberships'][number];
const personalRow = {
  ...orgRow,
  memexId: 'p1',
  memexName: 'Personal Memex',
  name: 'Personal Memex',
  slug: 'sam',
  memexSlug: 'personal',
  kind: 'personal',
} as SessionPayload['memberships'][number];

function makeSession(experience: 'new' | null, memberships: SessionPayload['memberships']) {
  return {
    user: { id: 'u', email: 'sam@example.com', name: 'Sam', status: 'active', emailVerified: true, experience },
    memberships,
    currentMemexId: null,
    currentRole: null,
    needsOnboarding: false,
    hiddenFeatures: [],
    featuredDemoHidden: experience !== null,
  } as unknown as SessionPayload;
}

function openSwitcher() {
  render(
    <MemoryRouter>
      <MemexSwitcher />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByTitle('Switch Memex'));
}

describe('MemexSwitcher', () => {
  it('shows a new user their org Memex and never mentions a personal one', () => {
    tagAc(AC(3));
    tagAc(AC(12));
    session = makeSession('new', [orgRow]);
    openSwitcher();
    expect(screen.getByTestId('memex-switcher-menu').textContent).not.toMatch(/personal/i);
    expect(document.body.textContent).toContain('Main');
    expect(computeDefaultLanding(session)).toBe('/acme/main/home');
  });

  it('keeps the personal row for an existing user', () => {
    tagAc(AC(6));
    tagAc(AC(17));
    session = makeSession(null, [personalRow, orgRow]);
    openSwitcher();
    expect(screen.getByText('Your personal Memex')).toBeInTheDocument();
    expect(computeDefaultLanding(session)).toBe('/sam/personal/home');
  });
});
