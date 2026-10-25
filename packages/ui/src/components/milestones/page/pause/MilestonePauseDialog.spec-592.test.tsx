// spec-592 t-9 — the pause and unpause dialogs (Design & UX § Pausing a milestone; dec-5 §2):
//   ac-18  the pause dialog offers every member Spec not Done and not already paused, in any
//          phase, ticked by default; the unpause dialog offers the Specs still paused that
//          were paused with the milestone, ticked by default; nothing to offer → one line.
//   ac-3   a person pauses or unpauses a milestone with a reason, and pausing offers its
//          Specs that are not Done.
// Plus: the reason is required, at most 280 and counted; a refusal is shown in the
// server's words; nothing is sent until the reason is right.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { ApiError } from '../../../../api/errors';
import { memberSpec, milestoneDetail } from '../../../../test/milestoneFixtures';
import type { MilestonePauseAct } from '../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

const pauseMilestone = vi.fn();
const unpauseMilestone = vi.fn();
vi.mock('../../../../api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/milestones')>()),
  pauseMilestone: (...args: unknown[]) => pauseMilestone(...args),
  unpauseMilestone: (...args: unknown[]) => unpauseMilestone(...args),
}));

import { MilestonePauseDialog, type SpecOffer } from './MilestonePauseDialog';
import { offersPause, offersUnpause, pauseOffer, unpauseOffer, type OfferedSpec } from './pauseOffer';

const MILESTONE = { handle: 'ms-7', title: 'Northwind launch' };

const act = (overrides: Partial<MilestonePauseAct> = {}): MilestonePauseAct => ({
  id: 'id-7',
  handle: 'ms-7',
  pausedAt: '2026-10-14T09:30:00.000Z',
  event: { id: 'e-1', kind: 'paused', at: '2026-10-14T09:30:00.000Z', reason: 'Waiting', specs: [] },
  specs: [],
  skipped: [],
  unpausedSpecs: [],
  ...overrides,
});

const ready = (specs: OfferedSpec[]): SpecOffer => ({ status: 'ready', specs });

const offered: OfferedSpec[] = [
  { handle: 'spec-11', title: 'Draft one', phase: 'draft' as const },
  { handle: 'spec-12', title: 'Build one', phase: 'build' as const },
  { handle: 'spec-13', title: 'Verify one', phase: 'verify' as const },
];

function renderDialog(props: Partial<Parameters<typeof MilestonePauseDialog>[0]> = {}) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(
    <MilestonePauseDialog
      mode="pause"
      milestone={MILESTONE}
      offer={ready(offered)}
      onClose={onClose}
      onDone={onDone}
      {...props}
    />,
  );
  return { onClose, onDone };
}

const boxes = () => screen.getAllByTestId('milestone-pause-spec').map((li) => within(li).getByRole('checkbox'));

beforeEach(() => {
  pauseMilestone.mockReset();
  unpauseMilestone.mockReset();
});

describe('spec-592 t-9: what each dialog offers (ac-18)', () => {
  it('the pause offer is every member Spec not Done and not paused, any phase, in board order', () => {
    tagAc(AC(18));
    const detail = milestoneDetail({
      specs: [
        memberSpec(11, 'draft'),
        memberSpec(12, 'specify'),
        memberSpec(13, 'build', { pausedAt: '2026-10-13T09:00:00.000Z' }),
        memberSpec(14, 'verify'),
        memberSpec(15, 'done'),
      ],
    });
    expect(pauseOffer(detail).map((s) => s.handle)).toEqual(['spec-11', 'spec-12', 'spec-14']);
    expect(pauseOffer(detail)[0]).toEqual({ handle: 'spec-11', title: 'Spec title 11', phase: 'draft' });
  });

  it('the unpause offer is the Specs paused with it, with their titles and phases', () => {
    tagAc(AC(18));
    const detail = milestoneDetail({
      specs: [memberSpec(11, 'build', { pausedAt: '2026-10-14T09:30:00.000Z' }), memberSpec(12, 'build')],
      paused: { at: '2026-10-14T09:30:00.000Z', byName: 'Mira Holt', reason: 'Waiting', text: 'Paused 14 Oct by Mira Holt: Waiting', specs: ['spec-11'] },
    });
    expect(unpauseOffer(detail)).toEqual([{ handle: 'spec-11', title: 'Spec title 11', phase: 'build' }]);
    expect(unpauseOffer(milestoneDetail())).toEqual([]);
  });

  it('pause: titled with the milestone, one checkbox per offered Spec with handle, title and phase, all ticked', () => {
    tagAc(AC(18));
    tagAc(AC(3));
    renderDialog();
    const dialog = screen.getByRole('dialog', { name: 'Pause ms-7: Northwind launch?' });
    expect(dialog).toHaveTextContent('A paused milestone keeps its place in the list and its record. Nothing is lost.');
    expect(within(dialog).getByRole('group', { name: 'Also pause its Specs' })).toBeInTheDocument();
    const rows = screen.getAllByTestId('milestone-pause-spec');
    expect(rows.map((r) => r.dataset.handle)).toEqual(['spec-11', 'spec-12', 'spec-13']);
    expect(rows[1]).toHaveTextContent('spec-12');
    expect(rows[1]).toHaveTextContent('Build one');
    expect(rows[1]).toHaveTextContent('Build');
    boxes().forEach((box) => expect(box).toBeChecked());
    expect(screen.getByTestId('milestone-pause-specs-note')).toHaveTextContent(
      'Paused Specs keep their phase. Agents stop before working on them until someone unpauses them.',
    );
    expect(dialog).toHaveTextContent('The pause and its reason are recorded, with who and when.');
    expect(dialog).toHaveTextContent('Anyone can unpause it later, with a reason.');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Pause milestone' })).toBeInTheDocument();
  });

  it('pause: with `ticked`, exactly those start ticked', () => {
    tagAc(AC(18));
    tagAc(AC(21));
    renderDialog({ ticked: ['spec-13'] });
    expect(boxes().map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, true]);
  });

  it('pause: nothing to offer keeps the heading and says so in one line', () => {
    tagAc(AC(18));
    renderDialog({ offer: ready([]) });
    expect(screen.getByRole('group', { name: 'Also pause its Specs' })).toBeInTheDocument();
    expect(screen.getByTestId('milestone-pause-specs-empty')).toHaveTextContent('Every Spec is Done or already paused.');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByTestId('milestone-pause-specs-note')).toBeNull();
  });

  it('unpause: offers the Specs paused with it, ticked, and says so when there are none', () => {
    tagAc(AC(18));
    renderDialog({ mode: 'unpause', offer: ready([offered[1]]) });
    const dialog = screen.getByRole('dialog', { name: 'Unpause ms-7: Northwind launch?' });
    expect(within(dialog).getByRole('group', { name: 'Also unpause the Specs paused with it' })).toBeInTheDocument();
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0]).toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Unpause milestone' })).toBeInTheDocument();
  });

  it('unpause: nothing to offer reads one line', () => {
    tagAc(AC(18));
    renderDialog({ mode: 'unpause', offer: ready([]) });
    expect(screen.getByTestId('milestone-pause-specs-empty')).toHaveTextContent(
      'None of its Specs are still paused from this pause.',
    );
  });

  it('while the Specs load, says so and sends nothing; a failed load is shown', async () => {
    tagAc(AC(18));
    const user = userEvent.setup();
    const { rerender } = render(
      <MilestonePauseDialog mode="pause" milestone={MILESTONE} offer={{ status: 'loading' }} onClose={vi.fn()} onDone={vi.fn()} />,
    );
    expect(screen.getByTestId('milestone-pause-specs-loading')).toHaveTextContent('Loading its Specs…');
    await user.type(screen.getByLabelText('Reason'), 'Waiting');
    expect(screen.getByRole('button', { name: 'Pause milestone' })).toBeDisabled();
    rerender(
      <MilestonePauseDialog
        mode="pause"
        milestone={MILESTONE}
        offer={{ status: 'error', message: 'Could not load its Specs.' }}
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load its Specs.');
    expect(screen.getByRole('button', { name: 'Pause milestone' })).toBeDisabled();
    expect(pauseMilestone).not.toHaveBeenCalled();
  });
});

describe('spec-592 t-9: where Pause milestone and Unpause are offered (ac-3)', () => {
  const PAUSED = { at: '2026-10-14T09:30:00.000Z', byName: null, reason: 'Waiting', text: 'Paused 14 Oct: Waiting', specs: [] };

  it('Pause milestone: Plan, In progress and Sign off; never Done or archived', () => {
    tagAc(AC(3));
    expect(['plan', 'in_progress', 'sign_off'].map((stage) => offersPause({ stage: stage as 'plan', paused: null }))).toEqual([true, true, true]);
    expect(offersPause({ stage: 'done', paused: null })).toBe(false);
    expect(offersPause({ stage: 'plan', archivedAt: '2026-10-20T09:00:00.000Z', paused: null })).toBe(false);
  });

  it('Unpause: whenever paused, Done and archived included; never when not paused', () => {
    tagAc(AC(3));
    expect(offersUnpause({ stage: 'done', paused: PAUSED })).toBe(true);
    expect(offersUnpause({ stage: 'plan', archivedAt: '2026-10-20T09:00:00.000Z', paused: PAUSED })).toBe(true);
    expect(offersUnpause({ stage: 'in_progress', paused: PAUSED })).toBe(true);
    expect(offersUnpause({ stage: 'done', paused: null })).toBe(false);
  });
});

describe('spec-592 t-9: the reason and the act (ac-3)', () => {
  it('sends the trimmed reason and the ticked Specs, then hands back the act', async () => {
    tagAc(AC(3));
    tagAc(AC(18));
    const user = userEvent.setup();
    const done = act({ specs: ['spec-11', 'spec-13'] });
    pauseMilestone.mockResolvedValueOnce(done);
    const { onDone } = renderDialog();
    await user.click(boxes()[1]);
    await user.type(screen.getByLabelText('Reason'), '  Waiting on the design review  ');
    await user.click(screen.getByRole('button', { name: 'Pause milestone' }));
    expect(pauseMilestone).toHaveBeenCalledWith('ms-7', { reason: 'Waiting on the design review', specs: ['spec-11', 'spec-13'] });
    expect(onDone).toHaveBeenCalledWith(done);
  });

  it('unpauses with the reason and the ticked Specs', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    unpauseMilestone.mockResolvedValueOnce(act({ pausedAt: null }));
    const { onDone } = renderDialog({ mode: 'unpause', offer: ready([offered[1]]) });
    await user.type(screen.getByLabelText('Reason'), 'Review done');
    await user.click(screen.getByRole('button', { name: 'Unpause milestone' }));
    expect(unpauseMilestone).toHaveBeenCalledWith('ms-7', { reason: 'Review done', specs: ['spec-12'] });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('refuses a blank reason before sending, with focus back in the field', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText('Reason'), '   ');
    await user.click(screen.getByRole('button', { name: 'Pause milestone' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Give a reason.');
    expect(screen.getByLabelText('Reason')).toHaveFocus();
    expect(pauseMilestone).not.toHaveBeenCalled();
  });

  it('counts the reason against 280 and refuses one over it', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    renderDialog();
    const field = screen.getByLabelText('Reason');
    expect(screen.getByTestId('milestone-pause-reason-count')).toHaveTextContent('0/280');
    await user.click(field);
    await user.paste('x'.repeat(281));
    expect(screen.getByTestId('milestone-pause-reason-count')).toHaveTextContent('281/280');
    expect(screen.getByTestId('milestone-pause-reason-hint')).toHaveTextContent('kept on the milestone');
    // The hint and the count describe the field.
    expect(field).toHaveAccessibleDescription('kept on the milestone 281/280');
    await user.click(screen.getByRole('button', { name: 'Pause milestone' }));
    expect(screen.getByRole('alert')).toHaveTextContent('A reason must be at most 280 characters.');
    expect(pauseMilestone).not.toHaveBeenCalled();
  });

  it("shows a refusal in the server's own words and keeps what was typed", async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    pauseMilestone.mockRejectedValueOnce(new ApiError(409, 'ms-7 is Done. Reopen it first.', 'milestone_done'));
    const { onDone } = renderDialog();
    await user.type(screen.getByLabelText('Reason'), 'Waiting');
    await user.click(screen.getByRole('button', { name: 'Pause milestone' }));
    expect(await screen.findByTestId('milestone-pause-error')).toHaveTextContent('ms-7 is Done. Reopen it first.');
    expect(screen.getByLabelText('Reason')).toHaveValue('Waiting');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('Cancel and Escape close without sending', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    const { onClose } = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(pauseMilestone).not.toHaveBeenCalled();
  });

  it('names no MCP step and nobody to ask (std-34; Memex messages nobody)', () => {
    tagAc(AC(3));
    renderDialog();
    const text = screen.getByRole('dialog').textContent ?? '';
    expect(text).not.toMatch(/\bMCP\b|milestone\(|Ask |Remind /);
  });
});
