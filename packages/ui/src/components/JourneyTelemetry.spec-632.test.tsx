import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

const { track, trackAnonymous, tenantBase } = vi.hoisted(() => ({
  track: vi.fn(),
  trackAnonymous: vi.fn(),
  tenantBase: vi.fn<() => string | null>(() => '/api/acme/main'),
}));

vi.mock('../hooks/useTelemetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useTelemetry')>()),
  useTelemetry: () => ({ track, optedOut: false, setOptOut: vi.fn() }),
  trackAnonymous,
}));
vi.mock('../api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/http')>()),
  tenantBase,
}));
vi.mock('../api/journey', () => ({
  fetchJourneyStateApi: vi.fn(async () => ({ journeyMilestones: { mcpToolCalled: false } })),
}));

import { JourneyTelemetry } from './JourneyTelemetry';
import { CreateSpecStep } from './home/CreateSpecStep';

const AC = 'mindset-prod/memex-building-itself/specs/spec-632/acs';

function mountAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <JourneyTelemetry />
    </MemoryRouter>,
  );
}

function namesSent(): string[] {
  return track.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  track.mockClear();
  trackAnonymous.mockClear();
  tenantBase.mockReturnValue('/api/acme/main');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('session and flat-page signals', () => {
  it('starts a session on arrival and records a flat page as a template', () => {
    tagAc(`${AC}/ac-15`);
    mountAt('/settings/profile');
    act(() => void vi.advanceTimersByTime(1300));
    expect(track).toHaveBeenCalledWith('app.session_started', { surface: 'flat' });
    expect(track).toHaveBeenCalledWith('nav.route_changed', { route: '/settings/profile' });
  });

  it('leaves tenant pages to the tenant route tracker', () => {
    tagAc(`${AC}/ac-15`);
    mountAt('/acme/main/specs/spec-1');
    act(() => void vi.advanceTimersByTime(1300));
    expect(track).toHaveBeenCalledWith('app.session_started', { surface: 'tenant' });
    expect(namesSent()).not.toContain('nav.route_changed');
  });

  it('does not repeat within a session, and starts again after 30 minutes away', () => {
    tagAc(`${AC}/ac-15`);
    const first = mountAt('/org');
    act(() => void vi.advanceTimersByTime(1300));
    first.unmount();
    track.mockClear();
    const second = mountAt('/org');
    act(() => void vi.advanceTimersByTime(1300));
    expect(namesSent()).not.toContain('app.session_started');
    second.unmount();
    track.mockClear();
    vi.setSystemTime(Date.now() + 31 * 60 * 1000);
    mountAt('/org');
    act(() => void vi.advanceTimersByTime(1300));
    expect(namesSent()).toContain('app.session_started');
  });

  it('uses the flat ingress when no tenant can be resolved', () => {
    tagAc(`${AC}/ac-15`);
    tenantBase.mockReturnValue(null);
    mountAt('/setup');
    act(() => void vi.advanceTimersByTime(1300));
    expect(trackAnonymous).toHaveBeenCalledWith('nav.route_changed', { route: '/setup' });
    expect(track).not.toHaveBeenCalled();
  });
});

describe('the connect step', () => {
  it('records the client, the install copy and the prompt copy, with enums only', async () => {
    tagAc(`${AC}/ac-15`);
    tagAc('mindset-prod/memex-building-itself/specs/spec-642/acs/ac-5');
    vi.useRealTimers();
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    render(<CreateSpecStep />);
    // spec-695: the agent choice is a radio (shown as a pill), named by the agent.
    fireEvent.click(await screen.findByRole('radio', { name: 'Cursor' }));
    expect(screen.getByRole('radio', { name: 'Cursor' })).toBeChecked();
    expect(track).toHaveBeenCalledWith('connect.client_selected', { client: 'cursor', surface: 'connect_step' });
    // spec-697: the shared copy-prompt button, counted once the line is on the clipboard.
    fireEvent.click(screen.getByTestId('copy-explore-prompt').querySelector('button')!);
    await waitFor(() => expect(track).toHaveBeenCalledWith('connect.prompt_copied', { client: 'cursor', surface: 'connect_step' }));
    // spec-642: the shared picker's copy action (Cursor's fallback configuration).
    fireEvent.click(screen.getByRole('button', { name: 'Copy the Cursor configuration' }));
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith('connect.install_action', {
        client: 'cursor',
        action: 'copy_command',
        surface: 'connect_step',
      }),
    );
  });
});
