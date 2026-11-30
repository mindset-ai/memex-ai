// Found spot-testing int (2026-11-30): in an org Memex's settings, the Members tab's
// "Organisation" link went to the flat /org, which lost the Memex and opened the
// Organisation page for the Personal Memex ("doesn't belong to an organisation").
// It must stay in the Memex the person is in.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('../../api/org', () => ({ listTeamMembersApi: vi.fn().mockResolvedValue([]) }));
vi.mock('../InviteMembersDialog', () => ({ InviteMembersDialog: () => null }));

import { MembersSettings } from './MembersSettings';

beforeEach(() => {
  window.history.pushState({}, '', '/acme/main/settings?tab=members');
});

describe('MembersSettings Organisation link', () => {
  it("points at the current Memex's Organisation page, not the flat /org", () => {
    render(
      <MemoryRouter initialEntries={['/acme/main/settings?tab=members']}>
        <MembersSettings
          membership={{ kind: 'team', role: 'administrator', name: 'Acme' } as never}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Organisation' }).getAttribute('href')).toBe('/acme/main/org');
  });
});
