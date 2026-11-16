import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONES_DISABLED_MESSAGE } from '@memex/shared';

// spec-590 t-14 — MilestonesRouteGate, by switch status (ac-38):
//   loading     → nothing (the off page never flashes before an on Memex's page);
//   ready + on  → the page;
//   ready + off → the switched-off page;
//   unavailable → the page (its own REST call decides).

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

vi.mock('../AuthContext', () => ({
  useAuth: () => ({ session: { memberships: [] } }),
}));
vi.mock('../PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));

type Settings = { memexId: string; milestonesEnabled: boolean; milestoneTagGroup: string };
const { read } = vi.hoisted(() => ({
  read: { resolve: null as ((s: Settings) => void) | null, reject: null as ((e: Error) => void) | null },
}));
vi.mock('../../api/milestonesSwitch', () => ({
  fetchMilestonesSwitch: () =>
    new Promise<Settings>((resolve, reject) => {
      read.resolve = resolve;
      read.reject = reject;
    }),
}));

import { MilestonesSwitchProvider } from './MilestonesSwitch';
import { MilestonesRouteGate } from './MilestonesRouteGate';

function renderGate() {
  // Record every state the gate ever rendered, so a one-frame flash cannot hide.
  const seenOff: boolean[] = [];
  const observer = new MutationObserver(() => {
    seenOff.push(document.body.textContent?.includes(MILESTONES_DISABLED_MESSAGE) ?? false);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  render(
    <MemoryRouter initialEntries={['/acme/team/milestones']}>
      <MilestonesSwitchProvider namespace="acme" memex="team">
        <MilestonesRouteGate>
          <div data-testid="gated-page">page</div>
        </MilestonesRouteGate>
      </MilestonesSwitchProvider>
    </MemoryRouter>,
  );
  return { seenOff, stop: () => observer.disconnect() };
}

beforeEach(() => {
  read.resolve = null;
  read.reject = null;
});

describe('spec-590 t-14: MilestonesRouteGate by switch status', () => {
  it('loading renders nothing, and an on Memex never shows the off page first', async () => {
    tagAc(AC(38));
    const { seenOff, stop } = renderGate();
    expect(screen.queryByTestId('gated-page')).not.toBeInTheDocument();
    expect(screen.queryByText(MILESTONES_DISABLED_MESSAGE)).not.toBeInTheDocument();

    await waitFor(() => expect(read.resolve).not.toBeNull());
    await act(async () => {
      read.resolve?.({ memexId: 'm', milestonesEnabled: true, milestoneTagGroup: 'milestone' });
    });
    expect(screen.getByTestId('gated-page')).toBeInTheDocument();
    stop();
    expect(seenOff.some(Boolean)).toBe(false);
  });

  it('ready + off renders the switched-off page, not the page', async () => {
    tagAc(AC(38));
    const { stop } = renderGate();
    await waitFor(() => expect(read.resolve).not.toBeNull());
    await act(async () => {
      read.resolve?.({ memexId: 'm', milestonesEnabled: false, milestoneTagGroup: 'milestone' });
    });
    stop();
    expect(screen.getByText(MILESTONES_DISABLED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByTestId('gated-page')).not.toBeInTheDocument();
  });

  it('unavailable (the read failed) renders the page, so its own call decides', async () => {
    tagAc(AC(38));
    const { stop } = renderGate();
    await waitFor(() => expect(read.reject).not.toBeNull());
    await act(async () => {
      read.reject?.(new Error('network'));
    });
    stop();
    expect(screen.getByTestId('gated-page')).toBeInTheDocument();
    expect(screen.queryByText(MILESTONES_DISABLED_MESSAGE)).not.toBeInTheDocument();
  });
});
