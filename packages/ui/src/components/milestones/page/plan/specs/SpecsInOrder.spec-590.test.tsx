// spec-590 t-16 — "Specs in order of work" on the Plan view.
//
//   ac-16  the search asks for this milestone's Memex only (the server's search route for
//          this milestone), and shows what it returns.
//   ac-3   Add puts a Spec in the milestone; a Spec in another milestone shows
//          "in <milestone>" and Move here, which asks for a reason.
//   ac-47  Move here is refused without a non-blank reason — here and, shown as
//          returned, by the server.
//   ac-13  the Build/Verify warning is the server's, computed at read time.
//   ac-14  a Spec Done before the milestone started reads "Done before this milestone
//          started, not counted".
// Plus: grouped by phase; the placement warnings (c-35) shown as a non-blocking notice;
// milestone.spec_added tracked with via search | move_here.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MOVE_NEEDS_REASON_CODE } from '@memex/shared';
import { memberSpec, milestoneDetail } from '../../../../../test/milestoneFixtures';
import type { MilestoneSpecSearchResult } from '../../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  searchSpecsForMilestone: vi.fn(),
  addSpecToMilestone: vi.fn(),
  moveSpecToMilestone: vi.fn(),
}));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

const track = vi.hoisted(() => vi.fn());
vi.mock('../../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { SpecsInOrder } from './SpecsInOrder';
import { ApiError } from '../../../../../api/errors';

const result = (n: number, overrides: Partial<MilestoneSpecSearchResult> = {}): MilestoneSpecSearchResult => ({
  handle: `spec-${n}`,
  title: `Found Spec ${n}`,
  phase: 'specify',
  milestone: null,
  action: 'add',
  ...overrides,
});

function renderSpecs(overrides: Parameters<typeof milestoneDetail>[0] = {}, canWrite = true) {
  const onChanged = vi.fn();
  render(
    <MemoryRouter>
      <SpecsInOrder milestone={milestoneDetail(overrides)} canWrite={canWrite} onChanged={onChanged} />
    </MemoryRouter>,
  );
  return { onChanged };
}

async function search(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(screen.getByRole('searchbox', { name: 'Search Specs to add' }), text);
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  track.mockReset();
});

describe('the heading', () => {
  it('shows the tag pill and "the same order as every board"', () => {
    tagAc(AC(3));
    renderSpecs();
    const box = screen.getByTestId('milestone-specs');
    expect(within(box).getByTestId('tag-chip')).toHaveTextContent('milestone::spring-launch');
    expect(box).toHaveTextContent('the same order as every board');
  });

  it('reads "Tag [pill] · the same order as every board." under the section label (t-30 item 22)', () => {
    tagAc(AC(2));
    renderSpecs();
    const box = screen.getByTestId('milestone-specs');
    expect(within(box).getByRole('heading', { name: 'Specs in order of work' })).toBeInTheDocument();
    expect(within(box).getByTestId('milestone-specs-helper')).toHaveTextContent(
      'Tag milestone::spring-launch · the same order as every board.',
    );
  });
});

describe('Spec rows in the new Spec UI language (t-30 item 23)', () => {
  it("shows the milestone's Specs with the phase glyph, the handle above the title and the phase pill (ac-2)", () => {
    tagAc(AC(2));
    renderSpecs({ specs: [memberSpec(1, 'build'), memberSpec(2, 'done')] });
    const [build, done] = screen.getAllByTestId('milestone-spec');
    expect(build!.querySelector('svg[data-glyph] [data-fill]')).toHaveAttribute('data-fill', 'active');
    expect(done!.querySelector('svg[data-glyph] [data-fill]')).toHaveAttribute('data-fill', 'settled');
    expect(within(build!).getByTestId('spec-row-handle')).toHaveTextContent('spec-1');
    expect(within(build!).getByTestId('spec-row-phase')).toHaveTextContent('Build');
  });

  it('shows search results as the same row, with Add and Move here as default-size secondary buttons (ac-3)', async () => {
    tagAc(AC(3));
    api.searchSpecsForMilestone.mockResolvedValue([
      result(21, { phase: 'specify' }),
      result(31, { action: 'move', milestone: { handle: 'ms-2', title: 'Autumn billing', archived: false } }),
    ]);
    const user = userEvent.setup();
    renderSpecs();

    await search(user, 'x');
    const rows = await screen.findAllByTestId('milestone-spec-search-result');
    expect(rows[0]!.querySelector('svg[data-glyph]')).toHaveAttribute('data-shape', 'square');
    expect(within(rows[0]!).getByTestId('spec-row-phase')).toHaveTextContent('Specify');
    const add = within(rows[0]!).getByRole('button', { name: 'Add spec-21' });
    const move = within(rows[1]!).getByRole('button', { name: 'Move spec-31 here' });
    for (const button of [add, move]) {
      expect(button.className).toContain('bg-btn-secondary');
      expect(button.className).toContain('text-sm');
    }
  });
});

describe('searching Specs to add', () => {
  it("asks this milestone's own search, which answers for its Memex only (ac-16)", async () => {
    tagAc(AC(16));
    api.searchSpecsForMilestone.mockResolvedValue([result(21), result(22, { phase: 'build' })]);
    const user = userEvent.setup();
    renderSpecs();

    await search(user, 'billing');
    await waitFor(() => expect(api.searchSpecsForMilestone).toHaveBeenLastCalledWith('ms-4', 'billing'));
    const rows = await screen.findAllByTestId('milestone-spec-search-result');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('spec-21');
    expect(rows[0]).toHaveTextContent('Found Spec 21');
    expect(rows[1]).toHaveTextContent(/build/i);
    expect(screen.getByTestId('milestone-spec-search-hint')).toHaveTextContent(
      "Adding gives the Spec this milestone's tag and puts it after the milestone's last Spec, on every board.",
    );
  });

  // t-29: a Spec number can be one digit, and the server resolves it (ac-52), so the
  // field sends any non-blank query — it sets no minimum length of its own.
  it('a single-digit Spec number is sent as typed and its Spec is listed (ac-52)', async () => {
    tagAc(AC(52));
    tagAc(AC(16));
    api.searchSpecsForMilestone.mockResolvedValue([result(7)]);
    const user = userEvent.setup();
    renderSpecs();

    await search(user, '7');
    await waitFor(() => expect(api.searchSpecsForMilestone).toHaveBeenLastCalledWith('ms-4', '7'));
    const row = await screen.findByTestId('milestone-spec-search-result');
    expect(row).toHaveAttribute('data-handle', 'spec-7');
    expect(row).toHaveTextContent('Found Spec 7');
  });

  it('Add puts the Spec in the milestone and tracks via search (ac-3)', async () => {
    tagAc(AC(3));
    api.searchSpecsForMilestone.mockResolvedValue([result(21)]);
    api.addSpecToMilestone.mockResolvedValue({
      spec: { handle: 'spec-21', title: 'Found Spec 21' },
      milestone: 'ms-4',
      joined: true,
      movedFrom: null,
    });
    const user = userEvent.setup();
    const { onChanged } = renderSpecs();

    await search(user, 'found');
    const row = await screen.findByTestId('milestone-spec-search-result');
    await user.click(within(row).getByRole('button', { name: 'Add spec-21' }));

    await waitFor(() => expect(api.addSpecToMilestone).toHaveBeenCalledWith('ms-4', 'spec-21'));
    expect(track).toHaveBeenCalledWith('milestone.spec_added', { via: 'search' });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('shows "in <milestone>" with Move here, and the archived flag when set (ac-3)', async () => {
    tagAc(AC(3));
    api.searchSpecsForMilestone.mockResolvedValue([
      result(31, { action: 'move', milestone: { handle: 'ms-2', title: 'Autumn billing', archived: false } }),
      result(32, { action: 'move', milestone: { handle: 'ms-1', title: 'Old pilot', archived: true } }),
      result(33, { action: 'none', milestone: { handle: 'ms-4', title: 'Spring launch', archived: false } }),
    ]);
    const user = userEvent.setup();
    renderSpecs();

    await search(user, 'x');
    const rows = await screen.findAllByTestId('milestone-spec-search-result');
    expect(rows[0]).toHaveTextContent('in ms-2 Autumn billing');
    expect(within(rows[0]!).getByRole('button', { name: 'Move spec-31 here' })).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent('in ms-1 Old pilot (archived)');
    expect(within(rows[2]!).queryByRole('button')).toBeNull();
    expect(rows[2]).toHaveTextContent('Already in this milestone');
  });
});

describe('Move here asks for a reason (dec-15)', () => {
  it('refuses a blank reason and sends nothing (ac-47)', async () => {
    tagAc(AC(47));
    tagAc(AC(3));
    api.searchSpecsForMilestone.mockResolvedValue([
      result(31, { action: 'move', milestone: { handle: 'ms-2', title: 'Autumn billing', archived: false } }),
    ]);
    const user = userEvent.setup();
    renderSpecs();

    await search(user, 'x');
    await user.click(await screen.findByRole('button', { name: 'Move spec-31 here' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move spec-31 here' });
    await user.type(within(dialog).getByLabelText('Reason'), '   ');
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    expect(within(dialog).getByText('Give a reason for the move.')).toBeInTheDocument();
    expect(api.moveSpecToMilestone).not.toHaveBeenCalled();
  });

  it('shows the server refusal as returned, then moves with the reason and tracks via move_here (ac-47)', async () => {
    tagAc(AC(47));
    tagAc(AC(3));
    api.searchSpecsForMilestone.mockResolvedValue([
      result(31, { action: 'move', milestone: { handle: 'ms-2', title: 'Autumn billing', archived: false } }),
    ]);
    api.moveSpecToMilestone
      .mockRejectedValueOnce(new ApiError(400, 'Moving a Spec from another milestone needs a reason', MOVE_NEEDS_REASON_CODE))
      .mockResolvedValueOnce({
        spec: { handle: 'spec-31', title: 'Found Spec 31' },
        milestone: 'ms-4',
        joined: true,
        movedFrom: 'ms-2',
      });
    const user = userEvent.setup();
    const { onChanged } = renderSpecs();

    await search(user, 'x');
    await user.click(await screen.findByRole('button', { name: 'Move spec-31 here' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move spec-31 here' });
    await user.type(within(dialog).getByLabelText('Reason'), 'Billing slipped; launch needs it first.');
    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Moving a Spec from another milestone needs a reason',
    );

    await user.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() =>
      expect(api.moveSpecToMilestone).toHaveBeenLastCalledWith('ms-4', 'spec-31', 'Billing slipped; launch needs it first.'),
    );
    // Tracked once, for the move that happened — not for the refused submit.
    expect(track.mock.calls.filter(([name]) => name === 'milestone.spec_added')).toEqual([
      ['milestone.spec_added', { via: 'move_here' }],
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows a placement warning as human copy, never the MCP verb; the join stands (c-35, std-34)', async () => {
    tagAc(AC(3));
    api.searchSpecsForMilestone.mockResolvedValue([result(21)]);
    api.addSpecToMilestone.mockResolvedValue({
      spec: { handle: 'spec-21', title: 'Found Spec 21' },
      milestone: 'ms-4',
      joined: true,
      movedFrom: null,
      warnings: ['spec-21 joined ms-4 but could not be placed after its last Spec. Place it with spec place.'],
    });
    const user = userEvent.setup();
    const { onChanged } = renderSpecs();

    await search(user, 'found');
    await user.click(await screen.findByRole('button', { name: 'Add spec-21' }));
    const notice = await screen.findByTestId('milestone-placement-warning');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent(
      "spec-21 was added, but it couldn't be placed after the milestone's last Spec. Drag it into place on the board.",
    );
    expect(document.body.textContent).not.toMatch(/spec place/i);
    expect(onChanged).toHaveBeenCalled();
  });

  it('Add of a Spec that has since joined another milestone opens Move here instead of showing the refusal', async () => {
    tagAc(AC(47));
    tagAc(AC(3));
    api.searchSpecsForMilestone
      .mockResolvedValueOnce([result(21)])
      .mockResolvedValue([
        result(21, { action: 'move', milestone: { handle: 'ms-2', title: 'Autumn billing', archived: false } }),
      ]);
    api.addSpecToMilestone.mockRejectedValue(
      new ApiError(400, 'spec-21 is in ms-2. Moving it to ms-4 needs a reason.', MOVE_NEEDS_REASON_CODE),
    );
    const user = userEvent.setup();
    renderSpecs();

    await search(user, 'found');
    await user.click(await screen.findByRole('button', { name: 'Add spec-21' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move spec-21 here' });
    expect(dialog).toHaveTextContent('ms-2 Autumn billing');
    expect(screen.queryByText(/needs a reason\./)).toBeNull();
    expect(await screen.findByRole('button', { name: 'Move spec-21 here' })).toBeInTheDocument();
  });
});

describe('the Specs, grouped by phase', () => {
  it('shows the Build/Verify warning the server computed (ac-13)', () => {
    tagAc(AC(13));
    const text = '2 Specs are already in Build or Verify while this milestone is in Plan. Start milestone to record the plan.';
    renderSpecs({ planWarning: { count: 2, text } });
    expect(screen.getByTestId('milestone-plan-warning')).toHaveTextContent(text);
  });

  it('shows no warning when the server sends none (ac-13)', () => {
    tagAc(AC(13));
    renderSpecs({ planWarning: null });
    expect(screen.queryByTestId('milestone-plan-warning')).toBeNull();
  });

  it('groups by phase in phase order, board order within a phase, with no order numbers', () => {
    tagAc(AC(3));
    renderSpecs({
      specs: [
        memberSpec(1, 'build'),
        memberSpec(2, 'specify'),
        memberSpec(3, 'build'),
        memberSpec(4, 'verify'),
      ],
    });
    const groups = screen.getAllByTestId('milestone-spec-group');
    expect(groups.map((g) => g.getAttribute('data-phase'))).toEqual(['specify', 'build', 'verify']);
    const build = within(groups[1]!).getAllByTestId('milestone-spec');
    expect(build.map((s) => s.getAttribute('data-handle'))).toEqual(['spec-1', 'spec-3']);
    expect(within(groups[1]!).getByRole('link', { name: /Spec title 1/ })).toHaveAttribute('href', '/specs/spec-1');
    expect(build[0]!.textContent).not.toMatch(/^\s*\d+[.)]/);
  });

  it('labels a Spec Done before the milestone started (ac-14)', () => {
    tagAc(AC(14));
    renderSpecs({
      specs: [
        memberSpec(5, 'done', { doneBeforeStart: true, note: 'Done before this milestone started, not counted' }),
        memberSpec(6, 'done'),
      ],
    });
    const done = screen.getAllByTestId('milestone-spec');
    expect(done[0]).toHaveTextContent('Done before this milestone started, not counted');
    expect(done[1]).not.toHaveTextContent('Done before this milestone started');
  });

  it('says so when the milestone has no Specs yet', () => {
    tagAc(AC(3));
    renderSpecs({ specs: [] });
    expect(screen.getByTestId('milestone-specs')).toHaveTextContent('No Specs in this milestone yet.');
  });

  it('offers a read-only visitor no search', async () => {
    tagAc(AC(16));
    renderSpecs({}, false);
    expect(screen.queryByRole('searchbox')).toBeNull();
    await act(async () => {});
  });
});
