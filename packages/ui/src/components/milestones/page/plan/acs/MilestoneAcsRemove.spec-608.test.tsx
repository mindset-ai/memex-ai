// spec-608 t-7 (dec-1, dec-2) — removing a milestone AC from its ⋯ menu, and the
// "Removed (n)" group at the foot of Milestone acceptance.
//
//   ac-1   an AC can be removed from the page (the dialog, the reason, an accepted AC
//          directly), and the record keeps what it said, who removed it, when and why.
//   ac-2   a removed AC is out of the AC list and not counted (no Accept, no "Review and
//          accept n ACs" for it).
//   ac-9   the AC's own menu holds Accept / Withdraw acceptance in In progress and Sign off,
//          beside Edit and Remove; none on Done.
//   ac-16  the "Removed (n)" group: its words and the server's "ac-N · Removed [date] by
//          [person]: [reason]" sub-line, no status pill.
// The menu's keyboard contract and the focus returns are pinned untagged (no AC states them).
//
// The Remove dialog's copy is the owner's, exactly: "Remove ac-N", "A removed AC no longer
// counts toward Done.", "Removal reason", Cancel and Remove AC. The reason is optional in
// Plan and required after Start: the server decides, and its refusal is shown as said.
// Made-up people (std-31).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneAcView, MilestoneRemovedAcView, MilestoneStage } from '../../../../../api/milestones';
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

import { ApiError } from '../../../../../api/errors';
import {
  AC_ALREADY_REMOVED_CODE,
  AC_REMOVAL_NEEDS_REASON_CODE,
  MILESTONE_DONE_CODE,
} from '../../../../../api/milestones';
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

function removed(seq: number, reason: string | null): MilestoneRemovedAcView {
  return {
    id: `mac-${seq}`,
    seq,
    handle: `ac-${seq}`,
    statement: `Removed statement ${seq}`,
    removedAt: '2026-11-02T10:00:00.000Z',
    removedByName: 'Pat Example',
    removalReason: reason,
    text: `ac-${seq} · Removed 2 Nov 2026 by Pat Example${reason ? `: ${reason}` : ''}`,
  };
}

function renderAcs(
  acs: MilestoneAcView[],
  stage: MilestoneStage,
  removedAcs: MilestoneRemovedAcView[] = [],
  canWrite = true,
) {
  const onChanged = vi.fn();
  const ui = (a: MilestoneAcView[], r: MilestoneRemovedAcView[], s: MilestoneStage) => (
    <MilestoneAcs
      handle="ms-4"
      acs={a}
      removedAcs={r}
      canWrite={canWrite}
      onChanged={onChanged}
      stage={s}
      specs={[memberSpec(11, 'build')]}
      currentUserId="u-me"
    />
  );
  const view = render(ui(acs, removedAcs, stage));
  /** The reload: the page's refetch with what the server now holds. */
  const reload = (a: MilestoneAcView[], r: MilestoneRemovedAcView[], s: MilestoneStage = stage) =>
    view.rerender(ui(a, r, s));
  return { ...view, onChanged, reload };
}

type User = ReturnType<typeof userEvent.setup>;

async function menuItems(user: User, handle: string): Promise<string[]> {
  await user.click(screen.getByRole('button', { name: `Actions for ${handle}` }));
  const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent ?? '');
  await user.keyboard('{Escape}');
  return items;
}

async function openRemove(user: User, handle: string) {
  await user.click(screen.getByRole('button', { name: `Actions for ${handle}` }));
  await user.click(screen.getByRole('menuitem', { name: 'Remove' }));
  return screen.getByRole('dialog', { name: `Remove ${handle}` });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the AC row menu, by stage', () => {
  it('holds Edit and Remove in Plan; Edit, Accept or Withdraw acceptance, and Remove after Start (ac-9)', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    const plan = renderAcs([mac(1), accepted], 'plan');
    expect(await menuItems(user, 'ac-1')).toEqual(['Edit', 'Remove']);
    plan.unmount();
    for (const stage of ['in_progress', 'sign_off'] as const) {
      const view = renderAcs([mac(1), accepted], stage);
      expect(await menuItems(user, 'ac-1')).toEqual(['Edit', 'Accept', 'Remove']);
      expect(await menuItems(user, 'ac-2')).toEqual(['Edit', 'Withdraw acceptance', 'Remove']);
      view.unmount();
    }
  });

  it('shows no menu on Done, nor to a visitor who cannot write (ac-9)', () => {
    tagAc(AC(9));
    const done = renderAcs([mac(1), accepted], 'done', [removed(3, 'Moved on')]);
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
    done.unmount();
    renderAcs([mac(1)], 'in_progress', [], false);
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
  });

  it('moves through the menu by keyboard and returns focus to its button on Escape', async () => {
    const user = userEvent.setup();
    renderAcs([mac(1)], 'in_progress');
    const trigger = screen.getByRole('button', { name: 'Actions for ac-1' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Accept' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveFocus();
    // Remove is set apart by a separator assistive tech can read.
    expect(within(screen.getByRole('menu')).getAllByRole('separator')).toHaveLength(1);
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('keeps focus on the same item when a reload turns Accept into Withdraw acceptance, and Escape still closes', async () => {
    const user = userEvent.setup();
    const { reload } = renderAcs([mac(1)], 'in_progress');
    const trigger = screen.getByRole('button', { name: 'Actions for ac-1' });
    trigger.focus();
    await user.keyboard('{Enter}{ArrowDown}');
    const item = screen.getByRole('menuitem', { name: 'Accept' });
    expect(item).toHaveFocus();
    // A live refetch: someone else accepted ac-1 meanwhile.
    reload([mac(1, { acceptedAt: '2026-11-02T09:00:00.000Z', acceptance: 'accepted', acceptanceLabel: 'Accepted' })], []);
    expect(item).toHaveTextContent('Withdraw acceptance');
    expect(item).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('closes when focus leaves it', async () => {
    const user = userEvent.setup();
    renderAcs([mac(1), mac(2)], 'in_progress');
    await user.click(screen.getByRole('button', { name: 'Actions for ac-1' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    act(() => screen.getByRole('button', { name: 'Actions for ac-2' }).focus());
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('the Remove dialog', () => {
  it('reads exactly as settled: title, one line, a Removal reason field, Cancel and Remove AC (ac-1)', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    renderAcs([mac(1)], 'in_progress');
    const dialog = await openRemove(user, 'ac-1');
    expect(within(dialog).getByRole('heading', { name: 'Remove ac-1' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('A removed AC no longer counts toward Done.');
    expect(within(dialog).getByLabelText('Removal reason')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(
      expect.arrayContaining(['Cancel', 'Remove AC']),
    );
    expect(within(dialog).queryByRole('list')).toBeNull();
  });

  it('in Plan removes without a reason, and reloads the milestone (ac-1)', async () => {
    tagAc(AC(1));
    api.removeMilestoneAc.mockResolvedValue({ handle: 'ac-1' });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([mac(1)], 'plan');
    const dialog = await openRemove(user, 'ac-1');
    await user.click(within(dialog).getByRole('button', { name: 'Remove AC' }));
    await waitFor(() => expect(api.removeMilestoneAc).toHaveBeenCalledWith('ms-4', 'ac-1', ''));
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('after Start sends the reason, and shows the server refusal when none was given (ac-1)', async () => {
    tagAc(AC(1));
    api.removeMilestoneAc
      .mockRejectedValueOnce(
        new ApiError(
          400,
          'Give a reason for removing this AC: the milestone has started, so the removal shows in Scope changes with its reason.',
          AC_REMOVAL_NEEDS_REASON_CODE,
        ),
      )
      .mockResolvedValueOnce({ handle: 'ac-1' });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([accepted, mac(1)], 'in_progress');
    const dialog = await openRemove(user, 'ac-1');
    await user.click(within(dialog).getByRole('button', { name: 'Remove AC' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Give a reason for removing this AC');
    const field = within(dialog).getByLabelText('Removal reason');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveFocus();
    expect(onChanged).not.toHaveBeenCalled();

    await user.type(field, '  Moved to the next milestone with its Specs  ');
    await user.click(within(dialog).getByRole('button', { name: 'Remove AC' }));
    await waitFor(() =>
      expect(api.removeMilestoneAc).toHaveBeenLastCalledWith('ms-4', 'ac-1', 'Moved to the next milestone with its Specs'),
    );
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('removes an accepted AC directly, without withdrawing it first (ac-1)', async () => {
    tagAc(AC(1));
    api.removeMilestoneAc.mockResolvedValue({ handle: 'ac-2' });
    const user = userEvent.setup();
    renderAcs([accepted], 'sign_off');
    const dialog = await openRemove(user, 'ac-2');
    await user.type(within(dialog).getByLabelText('Removal reason'), 'No longer in scope');
    await user.click(within(dialog).getByRole('button', { name: 'Remove AC' }));
    await waitFor(() => expect(api.removeMilestoneAc).toHaveBeenCalledWith('ms-4', 'ac-2', 'No longer in scope'));
    expect(api.withdrawMilestoneAcAcceptance).not.toHaveBeenCalled();
  });

  it('treats "already removed" as done: closes, reloads, says so on the section and focuses it', async () => {
    api.removeMilestoneAc.mockRejectedValue(
      new ApiError(409, "ac-1 on ms-4 was removed, so it can't change.", AC_ALREADY_REMOVED_CODE),
    );
    const user = userEvent.setup();
    const { onChanged, reload } = renderAcs([mac(1), mac(4)], 'plan');
    const dialog = await openRemove(user, 'ac-1');
    await user.click(within(dialog).getByRole('button', { name: 'Remove AC' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
    // The reload: the server holds ac-1 as removed.
    reload([mac(4)], [removed(1, null)]);
    expect(screen.getByTestId('milestone-acs-notice')).toHaveTextContent('ac-1 was already removed.');
    expect(screen.getByTestId('milestone-acs')).toHaveFocus();
    expect(within(screen.getByTestId('milestone-acs-removed')).getByText('Removed statement 1')).toBeInTheDocument();
  });

  it('on a milestone that went Done, closes and puts the refusal on the section, not in the dialog', async () => {
    const message = "ms-4 is Done, so its ACs can't change. Reopen the milestone to change this.";
    api.removeMilestoneAc.mockRejectedValue(new ApiError(409, message, MILESTONE_DONE_CODE));
    const user = userEvent.setup();
    const { onChanged, reload } = renderAcs([mac(1)], 'sign_off');
    const dialog = await openRemove(user, 'ac-1');
    await user.type(within(dialog).getByLabelText('Removal reason'), 'Out of scope');
    await user.click(within(dialog).getByRole('button', { name: 'Remove AC' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
    reload([mac(1)], [], 'done');
    expect(screen.getByTestId('milestone-acs-notice')).toHaveTextContent(message);
    expect(screen.getByTestId('milestone-acs')).toHaveFocus();
  });

  it("can't be closed while the removal is in flight", async () => {
    let finish: (v: unknown) => void = () => {};
    api.removeMilestoneAc.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    const { onChanged } = renderAcs([mac(1)], 'plan');
    const dialog = await openRemove(user, 'ac-1');
    await user.click(within(dialog).getByRole('button', { name: 'Remove AC' }));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => finish({ handle: 'ac-1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChanged).toHaveBeenCalled();
  });

  it('returns focus to the menu button when cancelled', async () => {
    const user = userEvent.setup();
    renderAcs([mac(1)], 'plan');
    const dialog = await openRemove(user, 'ac-1');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Actions for ac-1' })).toHaveFocus();
  });
});

describe('the Removed (n) group (ac-16, ac-1, ac-2)', () => {
  it('lists each removed AC with its words and who, when and why, apart from the counted ACs', () => {
    tagAc(AC(16));
    tagAc(AC(1));
    tagAc(AC(2));
    renderAcs([mac(1), mac(4)], 'sign_off', [removed(2, 'Moved to phase 2 with its Specs'), removed(3, null)]);

    const group = screen.getByTestId('milestone-acs-removed');
    expect(within(group).getByText('Removed (2)')).toBeInTheDocument();
    const rows = within(group).getAllByTestId('milestone-ac-removed');
    expect(rows.map((r) => within(r).getByTestId('milestone-ac-removed-statement').textContent)).toEqual([
      'Removed statement 2',
      'Removed statement 3',
    ]);
    expect(rows.map((r) => within(r).getByTestId('milestone-ac-removed-sub').textContent)).toEqual([
      'ac-2 · Removed 2 Nov 2026 by Pat Example: Moved to phase 2 with its Specs',
      'ac-3 · Removed 2 Nov 2026 by Pat Example',
    ]);
    // No pill, no "not counted" label, no actions.
    expect(within(group).queryByTestId('milestone-ac-open')).toBeNull();
    expect(group).not.toHaveTextContent(/not counted/i);
    expect(within(group).queryByRole('button')).toBeNull();

    // Not in the counted list, and not counted by Review and accept n ACs.
    const counted = screen.getAllByTestId('milestone-ac');
    expect(counted).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Review and accept 2 ACs' })).toBeInTheDocument();
  });

  it('renders a reason as plain text, never markup', () => {
    tagAc(AC(16));
    renderAcs([], 'in_progress', [removed(5, '<b>bold</b> **not markdown**')]);
    const sub = screen.getByTestId('milestone-ac-removed-sub');
    expect(sub.textContent).toBe('ac-5 · Removed 2 Nov 2026 by Pat Example: <b>bold</b> **not markdown**');
    expect(sub.querySelector('b, strong')).toBeNull();
  });

  it('shows no group when nothing was removed', () => {
    tagAc(AC(16));
    renderAcs([mac(1)], 'in_progress');
    expect(screen.queryByTestId('milestone-acs-removed')).toBeNull();
  });
});
