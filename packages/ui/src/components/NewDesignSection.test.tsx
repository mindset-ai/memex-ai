import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tagAc } from '@memex-ai-ac/vitest';
import { USAGE_EVENT_REGISTRY } from '@memex/shared';

// spec-578 t-1 — the "New design" section on the personal settings page (dec-12),
// and the usage event it emits (dec-11, std-35 Recipe A).
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';
const EVENT = 'new_design.toggled';

const track = vi.fn();
vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track, optedOut: false, setOptOut: vi.fn() }),
}));
vi.mock('./AuthContext', () => ({
  useAuth: () => ({
    token: 'test-token',
    user: { id: 'u1', name: 'Test User', email: 'user@example.test', picture: '' },
    updateSession: vi.fn(),
  }),
}));
vi.mock('../api/client', () => ({ updateProfileApi: vi.fn(), updateAvatarApi: vi.fn() }));

import { NewDesignSection } from './NewDesignSection';
import { SettingsProfile } from '../pages/SettingsProfile';
import { isNewDesignOn } from '../design/newDesign';

beforeEach(() => {
  localStorage.clear();
  track.mockClear();
});

function toggle() {
  return screen.getByRole('switch', { name: /new design/i });
}

describe('spec-578 ac-38: a "New design" section on the personal settings page', () => {
  it('is mounted on /settings/profile, which every signed-in user reaches', () => {
    tagAc(`${AC}/ac-38`);
    render(
      <MemoryRouter initialEntries={['/settings/profile']}>
        <SettingsProfile />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: /new design/i })).toBeInTheDocument();
    expect(toggle()).toBeInTheDocument();
  });

  it('says it changes Memex only for you, in this browser', () => {
    tagAc(`${AC}/ac-38`);
    render(<NewDesignSection />);
    expect(screen.getByText(/only for you, in this browser/i)).toBeInTheDocument();
  });

  it('reflects and changes the stored choice, with no server write', () => {
    tagAc(`${AC}/ac-38`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<NewDesignSection />);
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-checked', 'true');
    expect(isNewDesignOn()).toBe(true);
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    expect(isNewDesignOn()).toBe(false);
    // track() is mocked, so any fetch here would be a write of the choice itself.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('spec-578 ac-35 / ac-12: every change emits one usage event', () => {
  it('emits the new state and the surface, and nothing else', () => {
    tagAc(`${AC}/ac-35`);
    tagAc(`${AC}/ac-12`);
    render(<NewDesignSection />);
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(track.mock.calls).toEqual([
      [EVENT, { state: 'on', surface: 'profile' }],
      [EVENT, { state: 'off', surface: 'profile' }],
    ]);
  });

  it('is a registered front-end event, documented in EVENT-STANDARD.md', () => {
    tagAc(`${AC}/ac-35`);
    const def = USAGE_EVENT_REGISTRY.find((e) => e.name === EVENT);
    expect(def?.source).toBe('frontend');
    const standard = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../../shared/EVENT-STANDARD.md'),
      'utf8',
    );
    expect(standard).toMatch(new RegExp(`^- \`${EVENT.replace('.', '\\.')}\``, 'm'));
  });
});
