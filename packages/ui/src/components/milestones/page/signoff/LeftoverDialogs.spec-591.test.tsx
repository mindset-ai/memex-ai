// spec-591 t-11 — the two leftover dialogs (Design & UX § Sign-off dialogs): Won't do and
// Move to another milestone, opened from a Specs left row.
//
//   ac-2   Won't do asks for a reason (required, at most the archive's cap), warns that the
//          Spec is archived, and confirms in warning style; Move picks a destination among
//          the milestones that aren't Done or archived (this one left out), asks for a
//          reason, and confirms in primary style. Each refusal (no reason, no destination,
//          the server's) is announced; the std-53 warnings come back as sent.
//   ac-26  a paused leftover can be marked won't do or moved like any other.
// Focus returns to the row's button on Cancel, and to the Specs left heading after a settle.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneSignOff } from '../../../../test/milestoneFixtures';
import type { MilestoneListItem } from '../../../../api/milestones';
import { leftover, PAUSE } from '../../../../test/signOffFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  settleLeftoverSpec: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ARCHIVE_REASON_MAX_LENGTH, MILESTONE_MOVE_REASON_MAX } from '../../../../api/milestones';
import { ApiError } from '../../../../api/errors';
// t-15: the view reads the signed-in person (MilestoneAcs' evidence actions) and tracks
// settles; both hooks are replaced so the view renders outside the app's providers.
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-pat', name: 'Pat Example' } }) }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
import { MilestoneSignOffView } from './MilestoneSignOffView';

function listItem(n: number, stage: MilestoneListItem['stage'], title: string): MilestoneListItem {
  const base = milestoneDetail({ id: `id-${n}`, handle: `ms-${n}`, title, stage });
  return {
    ...base,
    position: n,
    tag: { id: `tag-${n}`, scope: 'milestone', value: `group-${n}` },
    specCounts: { draft: 0, specify: 0, build: 0, verify: 0, done: 0 },
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    done: null,
  } as MilestoneListItem;
}

const LIST = {
  stage: null,
  items: [listItem(4, 'sign_off', 'Spring launch'), listItem(7, 'plan', 'Follow-ups'), listItem(8, 'in_progress', 'Autumn')],
  doneCount: 2,
};

function renderView() {
  const onChanged = vi.fn();
  const signOff = milestoneSignOff({
    leftovers: [leftover(12, 'build'), leftover(13, 'build', { paused: PAUSE })],
    nothingLeftText: null,
    markDone: { ready: false, specsNotDone: 2, acsNotAccepted: 0, openIssues: 0, blockers: ['2 Specs are not Done'] },
  });
  render(
    <MemoryRouter>
      <MilestoneSignOffView
        milestone={milestoneDetail({ stage: 'sign_off', signOff })}
        signOff={signOff}
        canWrite
        onChanged={onChanged}
        hold={() => () => undefined}
      />
    </MemoryRouter>,
  );
  return { onChanged };
}

/** Choose a destination in the dialog's milestone search field (t-21): search, then pick. */
async function pick(user: ReturnType<typeof userEvent.setup>, scope: HTMLElement, handle: string) {
  await user.type(within(scope).getByRole('combobox', { name: 'Destination' }), handle);
  await user.click(await within(scope).findByRole('option', { name: new RegExp(`^${handle} · `) }));
}

const settled = (outcome: 'wont_do' | 'move', spec: string, warnings?: string[]) => ({
  outcome,
  milestone: 'ms-4',
  spec: { handle: spec, title: 'Spec title' },
  movedTo: outcome === 'move' ? 'ms-7' : null,
  ...(warnings ? { warnings } : {}),
});

beforeEach(() => {
  api.fetchMilestoneList.mockReset().mockResolvedValue(LIST);
  api.settleLeftoverSpec.mockReset();
});

describe("spec-591 — Won't do", () => {
  const dialog = () => screen.getByRole('dialog', { name: "Won't do: spec-12" });
  const open = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: "Won't do: spec-12" }));

  it('warns that the Spec is archived, asks for a reason, and confirms in warning style (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView();
    await open(user);
    expect(within(dialog()).getByTestId('signoff-dialog-warning')).toHaveTextContent(
      "The Spec is archived. It leaves this milestone's work and shows struck through under Out of scope, with your reason. It can be restored later.",
    );
    expect(within(dialog()).getByLabelText('Reason')).toBeInTheDocument();
    const confirm = within(dialog()).getByRole('button', { name: "Mark won't do" });
    expect(confirm.className).toContain('status-warning');
    expect(confirm.className).not.toContain('danger');
  });

  it('refuses a blank reason, and one over the archive cap, before any request (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView();
    await open(user);
    await user.click(within(dialog()).getByRole('button', { name: "Mark won't do" }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason.');
    expect(within(dialog()).getByLabelText('Reason')).toHaveFocus();
    await user.click(within(dialog()).getByLabelText('Reason'));
    await user.paste('x'.repeat(ARCHIVE_REASON_MAX_LENGTH + 1));
    await user.click(within(dialog()).getByRole('button', { name: "Mark won't do" }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(`at most ${ARCHIVE_REASON_MAX_LENGTH} characters`);
    expect(api.settleLeftoverSpec).not.toHaveBeenCalled();
  });

  it('marks it won\'t do with the trimmed reason, reloads, and puts focus on Specs left (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    api.settleLeftoverSpec.mockResolvedValue(settled('wont_do', 'spec-12'));
    const { onChanged } = renderView();
    await open(user);
    await user.type(within(dialog()).getByLabelText('Reason'), '  Not needed for launch  ');
    await user.click(within(dialog()).getByRole('button', { name: "Mark won't do" }));
    expect(api.settleLeftoverSpec).toHaveBeenCalledWith('ms-4', 'spec-12', { wontDo: { reason: 'Not needed for launch' } });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Focus moves in a passive effect after the dialog's own cleanup.
    await waitFor(() => expect(screen.getByRole('region', { name: 'Specs left' })).toHaveFocus());
  });

  it("shows the server's refusal as it said it, announced, and keeps the dialog open (ac-2)", async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    api.settleLeftoverSpec.mockRejectedValue(new ApiError(400, 'spec-12 is Done, so it isn\'t a leftover of ms-4.'));
    const { onChanged } = renderView();
    await open(user);
    await user.type(within(dialog()).getByLabelText('Reason'), 'Because');
    await user.click(within(dialog()).getByRole('button', { name: "Mark won't do" }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent("spec-12 is Done, so it isn't a leftover of ms-4.");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('closes on Cancel and returns focus to the row button', async () => {
    const user = userEvent.setup();
    renderView();
    await open(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Won't do: spec-12" })).toHaveFocus();
  });

  it('marks a paused leftover won\'t do like any other (ac-26)', async () => {
    tagAc(AC(26));
    const user = userEvent.setup();
    api.settleLeftoverSpec.mockResolvedValue(settled('wont_do', 'spec-13'));
    renderView();
    await user.click(screen.getByRole('button', { name: "Won't do: spec-13" }));
    const d = screen.getByRole('dialog', { name: "Won't do: spec-13" });
    await user.type(within(d).getByLabelText('Reason'), 'Paused for good');
    await user.click(within(d).getByRole('button', { name: "Mark won't do" }));
    expect(api.settleLeftoverSpec).toHaveBeenCalledWith('ms-4', 'spec-13', { wontDo: { reason: 'Paused for good' } });
  });
});

describe('spec-591 — Move to another milestone', () => {
  const dialog = () => screen.getByRole('dialog', { name: 'Move spec-12 to another milestone' });
  const open = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Move to milestone: spec-12' }));

  it("lists the destinations that aren't this one, with stage and handle, and confirms in primary style (ac-2)", async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView();
    await open(user);
    expect(within(dialog()).getByText('It keeps its phase, its assignee, its place on the board and its open issues.')).toBeInTheDocument();
    expect(within(dialog()).getByRole('combobox', { name: 'Destination' })).toHaveFocus();
    const picker = await within(dialog()).findByRole('listbox', { name: 'Destination' });
    await within(picker).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' });
    const names = within(picker).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual(['ms-7 · Follow-ups · Plan', 'ms-8 · Autumn · In progress']);
    expect(api.fetchMilestoneList).toHaveBeenCalledWith();
    const confirm = within(dialog()).getByRole('button', { name: 'Move Spec' });
    expect(confirm.className).toContain('bg-btn-primary');
    expect(within(dialog()).queryByTestId('signoff-dialog-warning')).not.toBeInTheDocument();
  });

  it('refuses without a destination, or without a reason, before any request (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView();
    await open(user);
    await within(dialog()).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' });
    await user.type(within(dialog()).getByLabelText('Reason'), 'Follows launch');
    // t-23: without a destination the confirm is disabled, so a press sends nothing.
    expect(within(dialog()).getByRole('button', { name: 'Move Spec' })).toBeDisabled();
    await user.click(within(dialog()).getByRole('button', { name: 'Move Spec' }));
    await pick(user, dialog(), 'ms-7');
    await user.clear(within(dialog()).getByLabelText('Reason'));
    await user.click(within(dialog()).getByRole('button', { name: 'Move Spec' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason.');
    await user.click(within(dialog()).getByLabelText('Reason'));
    await user.paste('x'.repeat(MILESTONE_MOVE_REASON_MAX + 1));
    await user.click(within(dialog()).getByRole('button', { name: 'Move Spec' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(`at most ${MILESTONE_MOVE_REASON_MAX} characters`);
    expect(api.settleLeftoverSpec).not.toHaveBeenCalled();
  });

  it("says what the move does, naming the destination's tag (ac-2)", async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView();
    await open(user);
    await pick(user, dialog(), 'ms-7');
    expect(dialog()).toHaveTextContent('Its tag changes to milestone::group-7.');
    expect(dialog()).toHaveTextContent('Both milestones record the move.');
    expect(dialog()).toHaveTextContent('Its issues travel with it.');
  });

  it("moves it with the reason, and shows the server's std-53 warning as sent after it closes (ac-2)", async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    const warning = 'spec-12 moved to ms-7. ⚠️ Its place on ms-7 could not be set.';
    api.settleLeftoverSpec.mockResolvedValue(settled('move', 'spec-12', [warning]));
    const { onChanged } = renderView();
    await open(user);
    await pick(user, dialog(), 'ms-7');
    await user.type(within(dialog()).getByLabelText('Reason'), 'Follows launch');
    await user.click(within(dialog()).getByRole('button', { name: 'Move Spec' }));
    expect(api.settleLeftoverSpec).toHaveBeenCalledWith('ms-4', 'spec-12', {
      moveTo: { milestone: 'ms-7', reason: 'Follows launch' },
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
    const shown = screen.getByTestId('signoff-notice-warnings');
    expect(shown).toHaveAttribute('role', 'alert');
    expect(shown).toHaveTextContent(warning);
    expect(shown.className).toContain('status-warning');
  });

  it('moves a paused leftover like any other (ac-26)', async () => {
    tagAc(AC(26));
    const user = userEvent.setup();
    api.settleLeftoverSpec.mockResolvedValue(settled('move', 'spec-13'));
    renderView();
    await user.click(screen.getByRole('button', { name: 'Move to milestone: spec-13' }));
    const d = screen.getByRole('dialog', { name: 'Move spec-13 to another milestone' });
    await pick(user, d, 'ms-8');
    await user.type(within(d).getByLabelText('Reason'), 'Later');
    await user.click(within(d).getByRole('button', { name: 'Move Spec' }));
    expect(api.settleLeftoverSpec).toHaveBeenCalledWith('ms-4', 'spec-13', { moveTo: { milestone: 'ms-8', reason: 'Later' } });
  });

  it('closes on Escape and returns focus to the row button', async () => {
    const user = userEvent.setup();
    renderView();
    await open(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move to milestone: spec-12' })).toHaveFocus();
  });
});
