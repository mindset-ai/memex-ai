// spec-591 t-21 (issue-3) — the destination milestone is a search field, not a dropdown.
// One picker serves Move to another milestone and Convert to Spec:
//
//   ac-41  typing filters the destinations (milestones in this Memex not Done or archived);
//          each match reads ms-N first, then the name, then the stage; a choice is
//          required before the confirm goes through; the field is labelled and keyboard
//          choosable; both dialogs use it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../../test/milestoneFixtures';
import type { MilestoneListItem } from '../../../../api/milestones';
import { leftover, signOffIssue } from '../../../../test/signOffFixtures';

const AC41 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-41';

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  settleLeftoverSpec: vi.fn(),
  settleMilestoneIssue: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MoveSpecDialog } from './LeftoverDialogs';
import { ConvertToSpecDialog } from './IssueDialogs';
import type { Destination } from './MilestonePicker';

function listItem(n: number, stage: MilestoneListItem['stage'], title: string): MilestoneListItem {
  return {
    ...milestoneDetail({ id: `id-${n}`, handle: `ms-${n}`, title, stage }),
    position: n,
    tag: { id: `tag-${n}`, scope: 'milestone', value: `group-${n}` },
    specCounts: { draft: 0, specify: 0, build: 0, verify: 0, done: 0 },
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    done: null,
  } as MilestoneListItem;
}

const LIST = {
  stage: null,
  items: [
    listItem(4, 'sign_off', 'Spring launch'),
    listItem(7, 'plan', 'Follow-ups'),
    listItem(8, 'in_progress', 'Autumn'),
    listItem(9, 'done', 'Last year'),
  ],
  doneCount: 1,
};

const HERE: Destination = {
  handle: 'ms-4',
  title: 'Spring launch',
  stage: 'sign_off',
  tag: { id: 'tag-4', scope: 'milestone', value: 'group-4' },
};

const optionNames = (scope: HTMLElement) => within(scope).getAllByRole('option').map((o) => o.textContent);

function renderMove() {
  render(<MoveSpecDialog milestone={HERE} spec={leftover(12, 'build')} onClose={vi.fn()} onSettled={vi.fn()} />);
  return screen.getByRole('dialog', { name: 'Move spec-12 to another milestone' });
}

function renderConvert() {
  render(
    <ConvertToSpecDialog milestone={HERE} issue={signOffIssue(2, 'spec-11', 'build')} onClose={vi.fn()} onSettled={vi.fn()} />,
  );
  return screen.getByRole('dialog', { name: 'Convert issue-2 to a Spec' });
}

beforeEach(() => {
  api.fetchMilestoneList.mockReset().mockResolvedValue(LIST);
  api.settleLeftoverSpec.mockReset().mockResolvedValue({
    outcome: 'move',
    milestone: 'ms-4',
    spec: { handle: 'spec-12', title: 'Spec title 12' },
    movedTo: 'ms-8',
  });
  api.settleMilestoneIssue.mockReset().mockResolvedValue({ outcome: 'spec', milestone: 'ms-4', spec: 'spec-20' });
});

describe('spec-591 t-21 — the destination picker is a search field', () => {
  it('is a labelled search field, not a dropdown (ac-41)', () => {
    tagAc(AC41);
    const move = renderMove();
    const field = within(move).getByRole('combobox', { name: 'Destination' });
    expect(field.tagName).toBe('INPUT');
    expect(move.querySelector('select')).toBeNull();
  });

  it('shows ms-N first, then the name, then the stage, for the milestones not Done (ac-41)', async () => {
    tagAc(AC41);
    const user = userEvent.setup();
    const move = renderMove();
    await user.click(within(move).getByRole('combobox', { name: 'Destination' }));
    await within(move).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' });
    // Move leaves this milestone out; a Done milestone is never offered.
    expect(optionNames(move)).toEqual(['ms-7 · Follow-ups · Plan', 'ms-8 · Autumn · In progress']);
  });

  it('filters the destinations by the typed text (ac-41)', async () => {
    tagAc(AC41);
    const user = userEvent.setup();
    const move = renderMove();
    await user.type(within(move).getByRole('combobox', { name: 'Destination' }), 'aut');
    expect(optionNames(move)).toEqual(['ms-8 · Autumn · In progress']);
    await user.clear(within(move).getByRole('combobox', { name: 'Destination' }));
    await user.type(within(move).getByRole('combobox', { name: 'Destination' }), 'ms-7');
    expect(optionNames(move)).toEqual(['ms-7 · Follow-ups · Plan']);
    await user.type(within(move).getByRole('combobox', { name: 'Destination' }), 'zzz');
    expect(within(move).queryAllByRole('option')).toHaveLength(0);
    expect(within(move).getByText('No milestones found.')).toBeInTheDocument();
  });

  it('chooses by keyboard: arrows move through the matches and Enter picks one without submitting (ac-41)', async () => {
    tagAc(AC41);
    const user = userEvent.setup();
    const move = renderMove();
    // A filled Reason, so an Enter that leaked to the form would send the move.
    await user.type(within(move).getByLabelText('Reason'), 'Follows launch');
    const field = within(move).getByRole('combobox', { name: 'Destination' });
    await user.click(field);
    await within(move).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' });
    // Opening highlights nothing; the first arrow lands on the first match.
    expect(field).not.toHaveAttribute('aria-activedescendant');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(field.getAttribute('aria-activedescendant')).toBe(
      within(move).getByRole('option', { name: 'ms-8 · Autumn · In progress' }).id,
    );
    await user.keyboard('{Enter}');
    expect(field).toHaveValue('ms-8 · Autumn · In progress');
    expect(within(move).queryAllByRole('option')).toHaveLength(0);
    expect(within(move).queryByRole('alert')).not.toBeInTheDocument();
    expect(api.settleLeftoverSpec).not.toHaveBeenCalled();
  });

  it('keeps the choice when the field is focused again and Enter is pressed (ac-41)', async () => {
    tagAc(AC41);
    const user = userEvent.setup();
    const convert = renderConvert();
    const field = within(convert).getByRole('combobox', { name: 'Milestone' });
    await user.clear(field);
    await user.type(field, 'ms-7');
    await user.click(await within(convert).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' }));
    await user.click(within(convert).getByLabelText('Spec title'));
    await user.click(field);
    await user.keyboard('{Enter}');
    // No highlight, so Enter is left to the form (in a browser it submits through the footer's
    // form-linked button; jsdom's implicit submission does not follow `form=`).
    expect(field).toHaveValue('ms-7 · Follow-ups · Plan');
    await user.click(within(convert).getByRole('button', { name: 'Create Spec' }));
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith(
      'ms-4',
      { spec: 'spec-11', issue: 'issue-2' },
      { spec: { title: 'Issue title 2', milestone: 'ms-7' } },
    );
  });

  it('opens the matches as a popover over the dialog, not in its flow, and names it only while open (ac-41)', async () => {
    tagAc(AC41);
    const user = userEvent.setup();
    const move = renderMove();
    const field = within(move).getByRole('combobox', { name: 'Destination' });
    await user.click(within(move).getByLabelText('Reason'));
    expect(field).not.toHaveAttribute('aria-controls');
    await user.click(field);
    const list = await within(move).findByRole('listbox', { name: 'Destination' });
    expect(field).toHaveAttribute('aria-controls', list.id);
    expect(list.className).toContain('absolute');
    expect(list.parentElement?.className).toContain('relative');
    expect(list.parentElement).toContainElement(field);
  });

  it('Move needs a choice before its confirm goes through, and choosing one lets it (ac-41)', async () => {
    tagAc(AC41);
    const user = userEvent.setup();
    const move = renderMove();
    await user.type(within(move).getByLabelText('Reason'), 'Follows launch');
    // t-23: with nothing chosen the confirm is disabled, so a press sends nothing.
    expect(within(move).getByRole('button', { name: 'Move Spec' })).toBeDisabled();
    await user.click(within(move).getByRole('button', { name: 'Move Spec' }));
    expect(api.settleLeftoverSpec).not.toHaveBeenCalled();

    await user.type(within(move).getByRole('combobox', { name: 'Destination' }), 'autumn');
    await user.click(within(move).getByRole('option', { name: 'ms-8 · Autumn · In progress' }));
    expect(within(move).queryByRole('alert')).not.toBeInTheDocument();
    await user.click(within(move).getByRole('button', { name: 'Move Spec' }));
    expect(api.settleLeftoverSpec).toHaveBeenCalledWith('ms-4', 'spec-12', {
      moveTo: { milestone: 'ms-8', reason: 'Follows launch' },
    });
  });

  it('Convert to Spec uses the same picker: it defaults visibly to this milestone, and typing clears the choice (ac-41)', async () => {
    tagAc(AC41);
    const user = userEvent.setup();
    const convert = renderConvert();
    const field = within(convert).getByRole('combobox', { name: 'Milestone' });
    expect(field).toHaveValue('ms-4 · Spring launch · Sign off');
    await user.clear(field);
    await user.type(field, 'follow');
    expect(optionNames(convert)).toEqual(['ms-7 · Follow-ups · Plan']);
    // t-23: with the choice cleared the confirm is disabled, so a press sends nothing.
    expect(within(convert).getByRole('button', { name: 'Create Spec' })).toBeDisabled();
    await user.click(within(convert).getByRole('button', { name: 'Create Spec' }));
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
    // Leaving the field drops the unfinished search: it shows that nothing is chosen.
    expect(field).toHaveValue('');

    await user.type(field, 'follow');
    await user.click(within(convert).getByRole('option', { name: 'ms-7 · Follow-ups · Plan' }));
    expect(field).toHaveValue('ms-7 · Follow-ups · Plan');
    await user.click(within(convert).getByRole('button', { name: 'Create Spec' }));
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith(
      'ms-4',
      { spec: 'spec-11', issue: 'issue-2' },
      { spec: { title: 'Issue title 2', milestone: 'ms-7' } },
    );
  });
});
