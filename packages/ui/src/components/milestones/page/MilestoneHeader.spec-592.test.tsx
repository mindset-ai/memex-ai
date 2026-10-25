// spec-592 t-9 — pausing from the milestone page's header (Design & UX § Pausing a milestone):
//   ac-20  a paused milestone shows a Paused pill with who, when and why on its page
//          (the server's `paused.text`), keeping its stage.
//   ac-21  while paused, the page names the member Specs not Done and not paused, and
//          "Pause them" opens the pause dialog with exactly those ticked (dec-6).
//   ac-3   Pause milestone / Unpause in the header's actions, none for read-only visitors;
//          Pause milestone hidden on Done and archived milestones, Unpause shown whenever
//          paused, Done and archived included (dec-5 §3: unpausing is never refused).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestonePause } from '../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

vi.mock('../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: null }) }));
vi.mock('../../../api/org', () => ({ listTeamMembersApi: vi.fn().mockResolvedValue([]) }));

const pauseMilestone = vi.fn();
const unpauseMilestone = vi.fn();
vi.mock('../../../api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/milestones')>()),
  pauseMilestone: (...args: unknown[]) => pauseMilestone(...args),
  unpauseMilestone: (...args: unknown[]) => unpauseMilestone(...args),
}));

import { MilestoneHeader } from './MilestoneHeader';

// Made-up people (std-31).
const PAUSE: MilestonePause = {
  at: '2026-10-14T09:30:00.000Z',
  byName: 'Mira Holt',
  reason: 'Waiting on the design review',
  text: 'Paused 14 Oct by Mira Holt: Waiting on the design review',
  specs: ['spec-11'],
};

function paused(overrides: Partial<MilestoneDetail> = {}): MilestoneDetail {
  return milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    statusText: '10 days to target',
    specs: [
      memberSpec(11, 'build', { pausedAt: PAUSE.at }),
      memberSpec(41, 'build'),
      memberSpec(42, 'specify'),
      memberSpec(43, 'done'),
    ],
    paused: PAUSE,
    unpausedSpecs: ['spec-41', 'spec-42'],
    ...overrides,
  });
}

function renderHeader(milestone: MilestoneDetail, canWrite = true) {
  const onChanged = vi.fn();
  render(<MilestoneHeader milestone={milestone} canWrite={canWrite} onChanged={onChanged} />);
  return { onChanged };
}

const ticked = () =>
  screen
    .getAllByTestId('milestone-pause-spec')
    .filter((li) => (within(li).getByRole('checkbox') as HTMLInputElement).checked)
    .map((li) => li.dataset.handle);

beforeEach(() => {
  pauseMilestone.mockReset();
  unpauseMilestone.mockReset();
});

describe('spec-592 t-9: the Paused pill on the page (ac-20)', () => {
  it('sits in the title row as the warn pill, with who, when and why beside it', () => {
    tagAc(AC(20));
    renderHeader(paused());
    const pill = screen.getByTestId('milestone-header-paused');
    const title = screen.getByRole('heading', { level: 1, name: 'Spring launch' });
    expect(pill.textContent).toBe('Paused');
    expect(pill).toHaveClass('border-status-warning-border', 'bg-status-warning-bg', 'text-status-warning-text');
    expect(pill.closest('[data-testid="milestone-header-title-row"]')).toBe(title.parentElement);
    const text = screen.getByTestId('milestone-header-paused-text');
    expect(text.textContent).toBe('14 Oct by Mira Holt: Waiting on the design review');
    expect(text).toHaveAttribute('title', PAUSE.text);
    // The status pill (the stage's own fact) is unchanged beside it.
    expect(screen.getByTestId('milestone-header-status')).toHaveTextContent('10 days to target');
  });

  it('shows no pill and no unpaused line while not paused', () => {
    tagAc(AC(20));
    renderHeader(milestoneDetail());
    expect(screen.queryByTestId('milestone-header-paused')).toBeNull();
    expect(screen.queryByTestId('milestone-header-unpaused')).toBeNull();
  });

  it('a read-only visitor sees the pill too', () => {
    tagAc(AC(20));
    renderHeader(paused(), false);
    expect(screen.getByTestId('milestone-header-paused')).toBeInTheDocument();
  });
});

describe("spec-592 t-9: the Specs that aren't paused (ac-21, dec-6)", () => {
  it('names them under the pill, with Pause them', () => {
    tagAc(AC(21));
    renderHeader(paused());
    const line = screen.getByTestId('milestone-header-unpaused');
    expect(line).toHaveTextContent("2 Specs aren't paused: spec-41, spec-42");
    expect(within(line).getByRole('button', { name: 'Pause them' })).toBeInTheDocument();
  });

  it('reads in the singular for one', () => {
    tagAc(AC(21));
    renderHeader(paused({ unpausedSpecs: ['spec-41'] }));
    expect(screen.getByTestId('milestone-header-unpaused')).toHaveTextContent("1 Spec isn't paused: spec-41");
  });

  it('is not shown when every member Spec is Done or paused', () => {
    tagAc(AC(21));
    renderHeader(paused({ unpausedSpecs: [] }));
    expect(screen.queryByTestId('milestone-header-unpaused')).toBeNull();
  });

  it('Pause them opens the pause dialog with exactly those Specs ticked', async () => {
    tagAc(AC(21));
    tagAc(AC(18));
    const user = userEvent.setup();
    // spec-44 is offered (not Done, not paused) but the server did not name it: it starts unticked.
    renderHeader(paused({ specs: [...paused().specs, memberSpec(44, 'draft')], unpausedSpecs: ['spec-41', 'spec-42'] }));
    await user.click(screen.getByRole('button', { name: 'Pause them' }));
    expect(screen.getByRole('dialog', { name: 'Pause ms-4: Spring launch?' })).toBeInTheDocument();
    expect(ticked()).toEqual(['spec-41', 'spec-42']);
  });

  it('after Pause them, focus lands on the Unpause button, which survives the re-read', async () => {
    tagAc(AC(21));
    const user = userEvent.setup();
    pauseMilestone.mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', pausedAt: PAUSE.at, event: null, specs: ['spec-41', 'spec-42'], skipped: [], unpausedSpecs: [] });
    renderHeader(paused());
    await user.click(screen.getByRole('button', { name: 'Pause them' }));
    await user.type(screen.getByLabelText('Reason'), 'These too');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pause milestone' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Unpause' })).toHaveFocus();
  });

  it('a read-only visitor sees the line without Pause them', () => {
    tagAc(AC(21));
    renderHeader(paused(), false);
    expect(screen.getByTestId('milestone-header-unpaused')).toHaveTextContent("2 Specs aren't paused: spec-41, spec-42");
    expect(screen.queryByRole('button', { name: 'Pause them' })).toBeNull();
  });
});

describe('spec-592 t-9: Pause milestone and Unpause in the header (ac-3)', () => {
  it('Pause milestone opens the dialog with every Spec not Done and not paused ticked, and reloads after', async () => {
    tagAc(AC(3));
    tagAc(AC(18));
    const user = userEvent.setup();
    pauseMilestone.mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', pausedAt: PAUSE.at, event: null, specs: [], skipped: [], unpausedSpecs: [] });
    const detail = milestoneDetail({
      specs: [memberSpec(11, 'draft'), memberSpec(12, 'verify', { pausedAt: PAUSE.at }), memberSpec(13, 'done')],
    });
    const { onChanged } = renderHeader(detail);
    expect(screen.queryByRole('button', { name: 'Unpause' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Pause milestone' }));
    expect(ticked()).toEqual(['spec-11']);
    await user.type(screen.getByLabelText('Reason'), 'Waiting');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pause milestone' }));
    expect(pauseMilestone).toHaveBeenCalledWith('ms-4', { reason: 'Waiting', specs: ['spec-11'] });
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('while paused, Unpause offers the Specs paused with it', async () => {
    tagAc(AC(3));
    tagAc(AC(18));
    const user = userEvent.setup();
    unpauseMilestone.mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', pausedAt: null, event: null, specs: ['spec-11'], skipped: [], unpausedSpecs: [] });
    const { onChanged } = renderHeader(paused());
    expect(screen.queryByRole('button', { name: 'Pause milestone' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Unpause' }));
    expect(ticked()).toEqual(['spec-11']);
    await user.type(screen.getByLabelText('Reason'), 'Review done');
    await user.click(screen.getByRole('button', { name: 'Unpause milestone' }));
    expect(unpauseMilestone).toHaveBeenCalledWith('ms-4', { reason: 'Review done', specs: ['spec-11'] });
    expect(onChanged).toHaveBeenCalled();
  });

  it('is hidden for a read-only visitor', () => {
    tagAc(AC(3));
    renderHeader(milestoneDetail(), false);
    expect(screen.queryByRole('button', { name: 'Pause milestone' })).toBeNull();
    renderHeader(paused(), false);
    expect(screen.queryByRole('button', { name: 'Unpause' })).toBeNull();
  });

  it('an unpaused Done or archived milestone offers neither Pause milestone nor Unpause', () => {
    tagAc(AC(3));
    renderHeader(milestoneDetail({ stage: 'done', startedAt: '2026-10-10T09:00:00.000Z' }));
    renderHeader(milestoneDetail({ archivedAt: '2026-10-20T09:00:00.000Z' }));
    expect(screen.queryByRole('button', { name: 'Pause milestone' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unpause' })).toBeNull();
  });

  it('a paused Done milestone still offers Unpause (dec-5 §3), but not Pause milestone or Pause them', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    unpauseMilestone.mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', pausedAt: null, event: null, specs: [], skipped: [], unpausedSpecs: [] });
    const { onChanged } = renderHeader(paused({ stage: 'done' }));
    expect(screen.queryByRole('button', { name: 'Pause milestone' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause them' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Unpause' }));
    await user.type(screen.getByLabelText('Reason'), 'Shipped');
    await user.click(screen.getByRole('button', { name: 'Unpause milestone' }));
    expect(unpauseMilestone).toHaveBeenCalledWith('ms-4', { reason: 'Shipped', specs: ['spec-11'] });
    expect(onChanged).toHaveBeenCalled();
    // The Unpause button goes once the page re-reads (nothing is offered on Done), so focus
    // goes to the title, a target that stays.
    expect(screen.getByRole('heading', { level: 1, name: 'Spring launch' })).toHaveFocus();
  });

  it('a paused archived milestone still offers Unpause, but not Pause them', () => {
    tagAc(AC(3));
    renderHeader(paused({ archivedAt: '2026-10-20T09:00:00.000Z' }));
    expect(screen.getByRole('button', { name: 'Unpause' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause milestone' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause them' })).toBeNull();
  });
});
