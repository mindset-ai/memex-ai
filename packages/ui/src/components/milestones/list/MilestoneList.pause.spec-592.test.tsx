// spec-592 t-9 — pausing from a Milestones row's ⋯ menu (Design & UX § Pausing a milestone):
//   ac-3   "Pause milestone" in each row's ⋯ menu, "Unpause" while paused; none for a
//          read-only visitor.
//   ac-18  opened from the row, the dialog fetches the milestone detail for its Spec list:
//          every member Spec not Done and not paused, ticked; unpause offers paused.specs.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../test/milestoneFixtures';
import type { MilestoneListItem, MilestonePause } from '../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

const fetchMilestone = vi.fn();
const pauseMilestone = vi.fn();
const unpauseMilestone = vi.fn();
vi.mock('../../../api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/milestones')>()),
  fetchMilestone: (...args: unknown[]) => fetchMilestone(...args),
  pauseMilestone: (...args: unknown[]) => pauseMilestone(...args),
  unpauseMilestone: (...args: unknown[]) => unpauseMilestone(...args),
}));

import { MilestoneList } from './MilestoneList';

// Made-up people (std-31).
const PAUSE: MilestonePause = {
  at: '2026-10-14T09:30:00.000Z',
  byName: 'Mira Holt',
  reason: 'Waiting',
  text: 'Paused 14 Oct by Mira Holt: Waiting',
  specs: ['spec-12'],
};

function item(n: number, overrides: Partial<MilestoneListItem> = {}): MilestoneListItem {
  return {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title: `Milestone ${n}`,
    position: n,
    rankKey: `a${n}`,
    stage: 'in_progress',
    targetDate: '2026-10-30',
    targetLabel: 'Due 30 Oct',
    startedAt: '2026-10-10T09:00:00.000Z',
    owner: null,
    assignees: [],
    tag: { id: `tag-${n}`, scope: 'milestone', value: `m${n}` },
    specCounts: { draft: 0, specify: 0, build: 2, verify: 0, done: 0, total: 2 },
    specsDone: { done: 0, total: 2, doneEarlier: 0 },
    statusText: '10 days to target',
    doneAt: null,
    done: null,
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
    ...overrides,
  };
}

function renderList(items: MilestoneListItem[], canWrite = true) {
  const onChanged = vi.fn();
  render(
    <MemoryRouter>
      <MilestoneList items={items} canWrite={canWrite} onMove={vi.fn()} onChanged={onChanged} />
    </MemoryRouter>,
  );
  return { onChanged };
}

const ticked = () =>
  screen
    .getAllByTestId('milestone-pause-spec')
    .filter((li) => (within(li).getByRole('checkbox') as HTMLInputElement).checked)
    .map((li) => li.dataset.handle);

beforeEach(() => {
  fetchMilestone.mockReset();
  pauseMilestone.mockReset();
  unpauseMilestone.mockReset();
});

describe('spec-592 t-9: Pause milestone in the row menu (ac-3)', () => {
  it('follows the move items, and opens a dialog that fetches the Specs to offer', async () => {
    tagAc(AC(3));
    tagAc(AC(18));
    const user = userEvent.setup();
    fetchMilestone.mockResolvedValueOnce(
      milestoneDetail({
        handle: 'ms-2',
        title: 'Milestone 2',
        stage: 'in_progress',
        specs: [memberSpec(11, 'specify'), memberSpec(12, 'build', { pausedAt: PAUSE.at }), memberSpec(13, 'verify'), memberSpec(14, 'done')],
      }),
    );
    pauseMilestone.mockResolvedValueOnce({ id: 'id-2', handle: 'ms-2', pausedAt: PAUSE.at, event: null, specs: [], skipped: [], unpausedSpecs: [] });
    const { onChanged } = renderList([item(1), item(2), item(3)]);
    await user.click(screen.getByRole('button', { name: 'Actions for Milestone 2' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Move to top',
      'Move up',
      'Move down',
      'Pause milestone',
      // spec-599 t-4: Archive comes last.
      'Archive',
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'Pause milestone' }));
    expect(screen.getByRole('dialog', { name: 'Pause ms-2: Milestone 2?' })).toBeInTheDocument();
    expect(fetchMilestone).toHaveBeenCalledWith('ms-2');
    expect(await screen.findAllByTestId('milestone-pause-spec')).toHaveLength(2);
    expect(ticked()).toEqual(['spec-11', 'spec-13']);
    await user.type(screen.getByLabelText('Reason'), 'Waiting');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pause milestone' }));
    expect(pauseMilestone).toHaveBeenCalledWith('ms-2', { reason: 'Waiting', specs: ['spec-11', 'spec-13'] });
    expect(screen.queryByRole('dialog')).toBeNull();
    // The list is read again for its own act, not only on the bus's echo.
    expect(onChanged).toHaveBeenCalledTimes(1);
    // Focus is back on the row's ⋯ button, which stays.
    expect(screen.getByRole('button', { name: 'Actions for Milestone 2' })).toHaveFocus();
  });

  it('Cancel reads nothing again', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    fetchMilestone.mockResolvedValueOnce(milestoneDetail({ handle: 'ms-1', title: 'Milestone 1' }));
    const { onChanged } = renderList([item(1), item(2)]);
    await user.click(screen.getByRole('button', { name: 'Actions for Milestone 1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Pause milestone' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('a paused row offers Unpause, whose dialog offers the Specs paused with it', async () => {
    tagAc(AC(3));
    tagAc(AC(18));
    const user = userEvent.setup();
    fetchMilestone.mockResolvedValueOnce(
      milestoneDetail({
        handle: 'ms-1',
        title: 'Milestone 1',
        specs: [memberSpec(12, 'build', { pausedAt: PAUSE.at }), memberSpec(13, 'build')],
        paused: PAUSE,
        unpausedSpecs: ['spec-13'],
      }),
    );
    renderList([item(1, { paused: PAUSE, unpausedSpecs: ['spec-13'] }), item(2)]);
    await user.click(screen.getByRole('button', { name: 'Actions for Milestone 1' }));
    expect(screen.queryByRole('menuitem', { name: 'Pause milestone' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Unpause' }));
    expect(screen.getByRole('dialog', { name: 'Unpause ms-1: Milestone 1?' })).toBeInTheDocument();
    expect(await screen.findAllByTestId('milestone-pause-spec')).toHaveLength(1);
    expect(ticked()).toEqual(['spec-12']);
  });

  it('the only row still gets a menu, holding Pause milestone (and spec-599 Archive) alone', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    renderList([item(1)]);
    await user.click(screen.getByRole('button', { name: 'Actions for Milestone 1' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Pause milestone', 'Archive']);
  });

  it('is keyboard-operable: End then Up reaches Pause milestone (Archive is last), Enter opens the dialog', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    fetchMilestone.mockReturnValueOnce(new Promise(() => {}));
    renderList([item(1), item(2)]);
    screen.getByRole('button', { name: 'Actions for Milestone 1' }).focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{End}{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Pause milestone' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'Pause ms-1: Milestone 1?' })).toBeInTheDocument();
    expect(screen.getByTestId('milestone-pause-specs-loading')).toBeInTheDocument();
  });

  it('a failed fetch is shown in the dialog, and nothing can be sent', async () => {
    tagAc(AC(18));
    const user = userEvent.setup();
    fetchMilestone.mockRejectedValueOnce(new Error('Network down'));
    renderList([item(1), item(2)]);
    await user.click(screen.getByRole('button', { name: 'Actions for Milestone 1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Pause milestone' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Network down');
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pause milestone' })).toBeDisabled();
  });

  it('a paused Done row still offers Unpause; an unpaused Done row offers no Pause (dec-5 §3)', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    renderList([item(1, { stage: 'done', paused: PAUSE }), item(2, { stage: 'done' })]);
    await user.click(screen.getByRole('button', { name: 'Actions for Milestone 1' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move down', 'Unpause', 'Archive']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Actions for Milestone 2' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move to top', 'Move up', 'Archive']);
  });

  it('a read-only visitor gets no menu at all', () => {
    tagAc(AC(3));
    renderList([item(1), item(2)], false);
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
  });
});
