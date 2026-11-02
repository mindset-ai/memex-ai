// spec-608 t-1 (issue-1, dec-1) — a milestone AC is accepted, and its acceptance withdrawn,
// in In progress as well as Sign off, from the AC's own ⋯ menu.
//
//   ac-19  issue-1 no longer reproduces: an AC on an In progress milestone can be accepted.
//   ac-9   Accept / Withdraw acceptance are on the AC's menu in In progress and Sign off,
//          never in Plan, and Done has no menu at all.
//
// The server already allows both stages (acceptance.ts gates on Done only, and on the
// person-only rest_ui channel); the page offered them in Sign off alone.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneAcView, MilestoneStage } from '../../../../../api/milestones';
import { memberSpec } from '../../../../../test/milestoneFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  addMilestoneAc: vi.fn(),
  editMilestoneAc: vi.fn(),
  acceptMilestoneAc: vi.fn(),
  withdrawMilestoneAcAcceptance: vi.fn(),
  setMilestoneAcCovers: vi.fn(),
  addMilestoneAcEvidence: vi.fn(),
  removeMilestoneAcEvidence: vi.fn(),
  removeMilestoneAc: vi.fn(),
}));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestoneAcs } from './MilestoneAcs';

function mac(seq: number, overrides: Partial<MilestoneAcView> = {}): MilestoneAcView {
  return {
    id: `mac-${seq}`,
    seq,
    handle: `ac-${seq}`,
    statement: `Statement ${seq}`,
    status: 'active',
    acceptedBy: null,
    acceptedAt: null,
    note: null,
    exception: null,
    acceptance: 'open',
    acceptanceLabel: 'Open',
    coveringSpecs: [],
    evidence: [],
    evidenceHidden: 0,
    evidenceLines: ['No evidence yet. The owner accepts it.'],
    exceptionText: null,
    ...overrides,
  };
}

const accepted = mac(2, {
  acceptedAt: '2026-10-22T10:00:00.000Z',
  acceptedBy: 'Pat Example',
  acceptance: 'accepted',
  acceptanceLabel: 'Accepted',
});

function renderAcs(acs: MilestoneAcView[], stage: MilestoneStage) {
  const onChanged = vi.fn();
  const view = render(
    <MilestoneAcs
      handle="ms-4"
      acs={acs}
      canWrite
      onChanged={onChanged}
      stage={stage}
      specs={[memberSpec(11, 'build')]}
      currentUserId="u-me"
    />,
  );
  return { ...view, onChanged };
}

const rowOf = (handle: string) =>
  screen.getAllByTestId('milestone-ac').find((row) => within(row).queryByText(handle) !== null) as HTMLElement;

async function openMenu(user: ReturnType<typeof userEvent.setup>, handle: string) {
  await user.click(screen.getByRole('button', { name: `Actions for ${handle}` }));
  return screen.getByRole('menu');
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('issue-1: accepting a milestone AC in In progress', () => {
  it('accepts an open AC on an In progress milestone from its menu (ac-19, ac-9)', async () => {
    tagAc(AC(19));
    tagAc(AC(9));
    api.acceptMilestoneAc.mockResolvedValue({ acceptance: { by: 'Pat Example' } });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([mac(1)], 'in_progress');

    const menu = await openMenu(user, 'ac-1');
    await user.click(within(menu).getByRole('menuitem', { name: 'Accept' }));
    const dialog = screen.getByTestId('milestone-ac-accept-dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Accept' }));

    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledWith('ms-4', 'ac-1', {}));
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByTestId('milestone-ac-accept-dialog')).toBeNull();
  });

  it('withdraws an acceptance on an In progress milestone from its menu (ac-19, ac-9)', async () => {
    tagAc(AC(19));
    tagAc(AC(9));
    api.withdrawMilestoneAcAcceptance.mockResolvedValue({ acceptance: null });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([accepted], 'in_progress');

    const menu = await openMenu(user, 'ac-2');
    expect(within(menu).queryByRole('menuitem', { name: 'Accept' })).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: 'Withdraw acceptance' }));

    await waitFor(() => expect(api.withdrawMilestoneAcAcceptance).toHaveBeenCalledWith('ms-4', 'ac-2'));
    expect(onChanged).toHaveBeenCalled();
  });
});

describe('Accept and Withdraw acceptance on the AC menu, by stage (ac-9)', () => {
  it('offers Accept on an open AC and Withdraw acceptance on an accepted one in Sign off', async () => {
    tagAc(AC(9));
    api.acceptMilestoneAc.mockResolvedValue({ acceptance: { by: 'Pat Example' } });
    const user = userEvent.setup();
    renderAcs([mac(1), accepted], 'sign_off');

    let menu = await openMenu(user, 'ac-2');
    expect(within(menu).getByRole('menuitem', { name: 'Withdraw acceptance' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();

    menu = await openMenu(user, 'ac-1');
    await user.click(within(menu).getByRole('menuitem', { name: 'Accept' }));
    await user.click(within(screen.getByTestId('milestone-ac-accept-dialog')).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledWith('ms-4', 'ac-1', {}));
  });

  it('offers neither in Plan, where the menu still has Edit', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    renderAcs([mac(1), accepted], 'plan');
    for (const handle of ['ac-1', 'ac-2']) {
      const menu = await openMenu(user, handle);
      expect(within(menu).getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
      expect(within(menu).queryByRole('menuitem', { name: /Accept|Withdraw/ })).toBeNull();
      await user.keyboard('{Escape}');
    }
  });

  it('shows no menu on a Done milestone', () => {
    tagAc(AC(9));
    renderAcs([mac(1), accepted], 'done');
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
    expect(within(rowOf('ac-2')).getByTestId('milestone-ac-accepted')).toHaveTextContent('Accepted');
  });
});
