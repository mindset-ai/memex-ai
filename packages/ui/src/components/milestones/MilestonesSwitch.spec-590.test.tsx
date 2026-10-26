import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

// spec-590 t-14 — the per-tenant Milestones switch provider. It must never serve one
// Memex's switch to another: a read or an admin's apply that lands after a Memex switch
// is dropped, and the new Memex still reaches `ready` with its own settings (ac-1).

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

type Settings = { memexId: string; milestonesEnabled: boolean; milestoneTagGroup: string };

const { reads } = vi.hoisted(() => ({
  reads: new Map<string, { resolve: (s: Settings) => void; reject: (e: Error) => void }>(),
}));
vi.mock('../../api/milestonesSwitch', () => ({
  fetchMilestonesSwitch: (ns: string, mx: string) =>
    new Promise<Settings>((resolve, reject) => {
      reads.set(`${ns}/${mx}`, { resolve, reject });
    }),
}));

import { MilestonesSwitchProvider, useMilestonesSwitch, type MilestonesSwitchValue } from './MilestonesSwitch';

const captured: { value: MilestonesSwitchValue | null } = { value: null };

function Probe() {
  const value = useMilestonesSwitch();
  captured.value = value;
  return (
    <div
      data-testid="probe"
      data-status={value.status}
      data-enabled={String(value.enabled)}
      data-group={value.tagGroup ?? ''}
    />
  );
}

function tree(memex: string) {
  return (
    <MilestonesSwitchProvider namespace="acme" memex={memex}>
      <Probe />
    </MilestonesSwitchProvider>
  );
}

const probe = () => screen.getByTestId('probe');

async function resolveRead(tenant: string, enabled: boolean, group: string) {
  await waitFor(() => expect(reads.has(tenant)).toBe(true));
  await act(async () => {
    reads.get(tenant)?.resolve({ memexId: tenant, milestonesEnabled: enabled, milestoneTagGroup: group });
  });
}

beforeEach(() => {
  reads.clear();
  captured.value = null;
});

describe('spec-590 t-14: MilestonesSwitchProvider never serves another Memex its switch', () => {
  it('loading until the read lands, then ready with the settings', async () => {
    tagAc(AC(1));
    render(tree('a'));
    expect(probe().dataset.status).toBe('loading');
    await resolveRead('acme/a', true, 'milestone');
    expect(probe().dataset.status).toBe('ready');
    expect(probe().dataset.enabled).toBe('true');
  });

  it('a stale update from the previous Memex is ignored after a switch; B stays ready with its own state', async () => {
    tagAc(AC(1));
    const { rerender } = render(tree('a'));
    await resolveRead('acme/a', true, 'milestone');
    const staleUpdate = captured.value?.update;

    rerender(tree('b'));
    await resolveRead('acme/b', false, 'release');
    expect(probe().dataset.status).toBe('ready');

    // A's apply (switch off) finishes now, after the admin moved to B. t-36 review L3:
    // update says it was dropped, so the caller tracks nothing for it either.
    let staleApplied: boolean | undefined;
    act(() => {
      staleApplied = staleUpdate?.({ milestonesEnabled: false, milestoneTagGroup: 'milestone' });
    });
    expect(staleApplied).toBe(false);
    expect(probe().dataset.status).toBe('ready');
    expect(probe().dataset.enabled).toBe('false');
    expect(probe().dataset.group).toBe('release');

    // B's own update still lands, and says so.
    let applied: boolean | undefined;
    act(() => {
      applied = captured.value?.update({ milestonesEnabled: true, milestoneTagGroup: 'release' });
    });
    expect(applied).toBe(true);
    expect(probe().dataset.enabled).toBe('true');
  });

  it('a Memex switch re-reads, and the previous Memex read landing late is ignored', async () => {
    tagAc(AC(1));
    const { rerender } = render(tree('a'));
    await waitFor(() => expect(reads.has('acme/a')).toBe(true));

    rerender(tree('b'));
    expect(probe().dataset.status).toBe('loading');
    await waitFor(() => expect(reads.has('acme/b')).toBe(true));

    // A's read lands late: B must not show A's switch.
    await act(async () => {
      reads.get('acme/a')?.resolve({ memexId: 'a', milestonesEnabled: true, milestoneTagGroup: 'milestone' });
    });
    expect(probe().dataset.status).toBe('loading');

    await resolveRead('acme/b', false, 'release');
    expect(probe().dataset.status).toBe('ready');
    expect(probe().dataset.enabled).toBe('false');
    expect(probe().dataset.group).toBe('release');
  });

  it('a failed read is unavailable (reads as off)', async () => {
    tagAc(AC(1));
    render(tree('a'));
    await waitFor(() => expect(reads.has('acme/a')).toBe(true));
    await act(async () => {
      reads.get('acme/a')?.reject(new Error('boom'));
    });
    expect(probe().dataset.status).toBe('unavailable');
    expect(probe().dataset.enabled).toBe('false');
  });
});
