// spec-591 t-12 — the milestone AC rows once the page passes the stage (Design & UX §
// Milestone acceptance; dec-2, dec-5, dec-7):
//
//   ac-4   the status is a text pill (Open / Accepted / Accepted with exception) with the
//          glyph aria-hidden; an exception stays on the row; Accept and Withdraw
//          acceptance on the row's ⋯ menu (spec-608 t-1 moved them there and opened them
//          to In progress too: MilestoneAcsAccept.spec-608.test.tsx).
//   ac-10  the evidence lines are the server's: each covering Spec, its phase and AC
//          counts, "left the milestone", the notes, or "No evidence yet".
//   ac-30  Covered by · Edit and + Add evidence at every stage before Done, never in Done;
//          saving the covering Specs shows the server's +/− diff.
//   ac-34  Remove shows only on the signed-in person's own note, and never in Done.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneAcView, MilestoneStage } from '../../../../../api/milestones';
import { memberSpec } from '../../../../../test/milestoneFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  addMilestoneAc: vi.fn(),
  editMilestoneAc: vi.fn(),
  acceptMilestoneAc: vi.fn(),
  withdrawMilestoneAcAcceptance: vi.fn(),
  setMilestoneAcCovers: vi.fn(),
  addMilestoneAcEvidence: vi.fn(),
  removeMilestoneAcEvidence: vi.fn(),
}));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ApiError } from '../../../../../api/errors';
import { EVIDENCE_NOT_AUTHOR_CODE, MILESTONE_AC_EVIDENCE_MAX } from '../../../../../api/milestones';
import { MilestoneAcs } from './MilestoneAcs';

const NOTE_MINE = {
  id: 'note-1',
  body: 'Seen on staging: https://example.test/run/1',
  authorUserId: 'u-me',
  authorName: 'Pat Example',
  createdAt: '2026-10-21T09:00:00.000Z',
  text: 'Added by Pat Example, 21 Oct: Seen on staging: https://example.test/run/1',
};
const NOTE_THEIRS = {
  id: 'note-2',
  body: 'Signed off by finance',
  authorUserId: 'u-other',
  authorName: 'Robin Sample',
  createdAt: '2026-10-22T09:00:00.000Z',
  text: 'Added by Robin Sample, 22 Oct: Signed off by finance',
};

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

const covered = mac(1, {
  coveringSpecs: [
    {
      id: 'spec-id-11',
      handle: 'spec-11',
      title: 'Spec title 11',
      phase: 'done',
      member: true,
      verification: { total: 14, verified: 14, failing: 0, untested: 0, failingAcs: [] },
      text: 'From Specs: spec-11 Spec title 11 · Done · 14 of 14 ACs verified',
    },
    {
      id: 'spec-id-9',
      handle: 'spec-9',
      title: 'Spec title 9',
      phase: 'build',
      member: false,
      verification: null,
      text: 'From Specs: spec-9 Spec title 9 · left the milestone',
    },
  ],
  evidence: [NOTE_MINE, NOTE_THEIRS],
  evidenceLines: [
    'From Specs: spec-11 Spec title 11 · Done · 14 of 14 ACs verified',
    'From Specs: spec-9 Spec title 9 · left the milestone',
    NOTE_MINE.text,
    NOTE_THEIRS.text,
  ],
});

const acceptedWithException = mac(2, {
  acceptedAt: '2026-10-22T10:00:00.000Z',
  acceptedBy: 'Pat Example',
  exception: 'Cents round half-up for now',
  acceptance: 'accepted_with_exception',
  acceptanceLabel: 'Accepted with exception',
  exceptionText: 'Exception: Cents round half-up for now',
});

const SPECS = [memberSpec(11, 'done'), memberSpec(12, 'build')];

function renderAcs(acs: MilestoneAcView[], stage: MilestoneStage = 'sign_off', canWrite = true, currentUserId: string | null = 'u-me') {
  const onChanged = vi.fn();
  const { unmount } = render(
    <MilestoneAcs
      handle="ms-4"
      acs={acs}
      canWrite={canWrite}
      onChanged={onChanged}
      stage={stage}
      specs={SPECS}
      currentUserId={currentUserId}
    />,
  );
  return { onChanged, unmount };
}

const rowOf = (handle: string) =>
  screen.getAllByTestId('milestone-ac').find((r) => within(r).getByTestId('milestone-ac-sub').textContent?.startsWith(handle))!;

beforeEach(() => Object.values(api).forEach((f) => f.mockReset()));

/** spec-608 t-1: a row's acts are on its ⋯ menu. */
async function chooseFromMenu(user: ReturnType<typeof userEvent.setup>, handle: string, item: string) {
  await user.click(screen.getByRole('button', { name: `Actions for ${handle}` }));
  await user.click(screen.getByRole('menuitem', { name: item }));
}

describe('Milestone AC rows: status pill', () => {
  it('carries the status in a text pill, the glyph hidden from assistive tech (ac-4)', () => {
    tagAc(AC(4));
    renderAcs([mac(3), acceptedWithException, mac(5, { acceptedAt: '2026-10-22T10:00:00.000Z', acceptance: 'accepted', acceptanceLabel: 'Accepted' })]);
    expect(within(rowOf('ac-3')).getByTestId('milestone-ac-open')).toHaveTextContent('Open');
    expect(within(rowOf('ac-2')).getByTestId('milestone-ac-accepted')).toHaveTextContent('Accepted with exception');
    expect(within(rowOf('ac-5')).getByTestId('milestone-ac-accepted')).toHaveTextContent(/^Accepted$/);
    for (const row of screen.getAllByTestId('milestone-ac')) {
      const glyph = row.querySelector('svg[data-glyph]')!;
      expect(glyph.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it('keeps the exception on the row (ac-4)', () => {
    tagAc(AC(4));
    renderAcs([acceptedWithException]);
    expect(within(rowOf('ac-2')).getByTestId('milestone-ac-exception')).toHaveTextContent('Exception: Cents round half-up for now');
  });
});

describe('Milestone AC rows: evidence lines', () => {
  it('shows the server-written lines, covering Specs first, then the notes (ac-10)', () => {
    tagAc(AC(10));
    renderAcs([covered]);
    const lines = within(rowOf('ac-1')).getAllByTestId('milestone-ac-evidence-line');
    expect(lines.map((l) => l.querySelector('[data-line-text]')?.textContent)).toEqual(covered.evidenceLines);
    expect(lines[1]).toHaveTextContent('left the milestone');
    const link = within(lines[2]!).getByRole('link', { name: 'https://example.test/run/1' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('says there is no evidence yet when the server says so, and does not say who accepts twice (ac-10)', () => {
    tagAc(AC(10));
    renderAcs([mac(3)], 'plan');
    expect(within(rowOf('ac-3')).getByTestId('milestone-ac-evidence-line')).toHaveTextContent('No evidence yet. The owner accepts it.');
    expect(within(rowOf('ac-3')).getByTestId('milestone-ac-sub').textContent).toBe('ac-3');
  });
});

describe('Milestone AC rows: spec-590 rows stay as they were', () => {
  // Untagged: it pins that spec-590's stage-less rows are unchanged, not an ac-10 claim.
  it('shows no evidence lines and no new actions when the page passes no stage', () => {
    render(<MilestoneAcs handle="ms-4" acs={[covered, mac(3)]} canWrite onChanged={vi.fn()} />);
    expect(screen.queryAllByTestId('milestone-ac-evidence-line')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Covered by|Add evidence|Review and accept|Withdraw/ })).toBeNull();
  });
});

describe('Milestone AC rows: Remove on your own note', () => {
  it('offers Remove only on the signed-in person’s own note (ac-34)', () => {
    tagAc(AC(34));
    renderAcs([covered]);
    const lines = within(rowOf('ac-1')).getAllByTestId('milestone-ac-evidence-line');
    expect(within(lines[2]!).getByRole('button', { name: 'Remove your note on ac-1' })).toBeInTheDocument();
    expect(within(lines[3]!).queryByRole('button')).toBeNull();
    expect(within(lines[0]!).queryByRole('button')).toBeNull();
  });

  it('offers no Remove when nobody is signed in, to a read-only visitor, or in Done (ac-34)', () => {
    tagAc(AC(34));
    const { unmount } = render(
      <MilestoneAcs handle="ms-4" acs={[covered]} canWrite onChanged={vi.fn()} stage="sign_off" specs={SPECS} currentUserId={null} />,
    );
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    unmount();
    const second = render(
      <MilestoneAcs handle="ms-4" acs={[covered]} canWrite={false} onChanged={vi.fn()} stage="sign_off" specs={SPECS} currentUserId="u-me" />,
    );
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    second.unmount();
    render(<MilestoneAcs handle="ms-4" acs={[covered]} canWrite onChanged={vi.fn()} stage="done" specs={SPECS} currentUserId="u-me" />);
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('sends the id of the note Remove sits on, with two notes by different authors in any order (ac-34)', async () => {
    tagAc(AC(34));
    api.removeMilestoneAcEvidence.mockResolvedValue({ removed: { id: 'note-1' } });
    const user = userEvent.setup();
    // Theirs first, after a hidden-notes line the server puts before the notes: my note is
    // neither first nor at a fixed offset.
    const reordered = mac(1, {
      evidence: [NOTE_THEIRS, NOTE_MINE],
      evidenceHidden: 1,
      evidenceLines: ['From Specs: spec-11 Spec title 11 · Done · 14 of 14 ACs verified', '1 earlier note not shown', NOTE_THEIRS.text, NOTE_MINE.text],
    });
    renderAcs([reordered]);
    const lines = within(rowOf('ac-1')).getAllByTestId('milestone-ac-evidence-line');
    expect(lines.map((l) => l.querySelector('[data-line-text]')?.textContent)).toEqual(reordered.evidenceLines);
    expect(within(lines[2]!).queryByRole('button')).toBeNull();
    expect(lines[3]).toHaveAttribute('data-note-id', 'note-1');
    await user.click(within(lines[3]!).getByRole('button', { name: 'Remove your note on ac-1' }));
    await waitFor(() => expect(api.removeMilestoneAcEvidence).toHaveBeenCalledWith('ms-4', 'ac-1', 'note-1'));
    expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(1);
  });

  it('removes the note through the client, and shows a refusal as the server said it (ac-34)', async () => {
    tagAc(AC(34));
    api.removeMilestoneAcEvidence
      .mockRejectedValueOnce(new ApiError(403, 'Only the note’s author can remove it.', EVIDENCE_NOT_AUTHOR_CODE))
      .mockResolvedValueOnce({ removed: { id: 'note-1' } });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([covered]);
    await user.click(screen.getByRole('button', { name: 'Remove your note on ac-1' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the note’s author can remove it.');
    await user.click(screen.getByRole('button', { name: 'Remove your note on ac-1' }));
    await waitFor(() => expect(api.removeMilestoneAcEvidence).toHaveBeenLastCalledWith('ms-4', 'ac-1', 'note-1'));
    expect(onChanged).toHaveBeenCalled();
  });
});

describe('Milestone AC rows: Covered by and + Add evidence', () => {
  it('appears at every stage before Done, and never in Done or to a read-only visitor (ac-30)', () => {
    tagAc(AC(30));
    for (const stage of ['plan', 'in_progress', 'sign_off'] as const) {
      const { unmount } = render(
        <MilestoneAcs handle="ms-4" acs={[mac(3)]} canWrite onChanged={vi.fn()} stage={stage} specs={SPECS} currentUserId="u-me" />,
      );
      expect(screen.getByRole('button', { name: /^Covered by · Edit \(ac-\d+\)$/ })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^\+ Add evidence: a note, links welcome \(ac-\d+\)$/ })).toBeInTheDocument();
      unmount();
    }
    const done = render(
      <MilestoneAcs handle="ms-4" acs={[mac(3)]} canWrite onChanged={vi.fn()} stage="done" specs={SPECS} currentUserId="u-me" />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    done.unmount();
    render(<MilestoneAcs handle="ms-4" acs={[mac(3)]} canWrite={false} onChanged={vi.fn()} stage="plan" specs={SPECS} currentUserId="u-me" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('picks covering Specs from the milestone’s Specs and shows the server’s diff (ac-30)', async () => {
    tagAc(AC(30));
    api.setMilestoneAcCovers.mockResolvedValue({
      covers: { specs: [{ id: 'spec-id-12', handle: 'spec-12', title: 'Spec title 12', member: true }], added: ['spec-12'], removed: ['spec-9', 'spec-11'] },
      added: null,
      removed: null,
    });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([covered], 'in_progress');
    await user.click(within(rowOf('ac-1')).getByRole('button', { name: /^Covered by · Edit \(ac-\d+\)$/ }));
    const dialog = screen.getByTestId('milestone-ac-covers-dialog');
    // The milestone's Specs, plus a covering Spec that has left, marked so.
    expect(within(dialog).getByRole('checkbox', { name: /spec-11/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /spec-12/ })).not.toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /spec-9.*left the milestone/ })).toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: /spec-11/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: /spec-9/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: /spec-12/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.setMilestoneAcCovers).toHaveBeenCalledWith('ms-4', 'ac-1', ['spec-12']));
    expect(await screen.findByTestId('milestone-ac-covers-diff')).toHaveTextContent('Covering Specs saved: +spec-12, −spec-9, −spec-11');
    expect(screen.queryByTestId('milestone-ac-covers-dialog')).toBeNull();
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows a covering refusal as the server said it, in the dialog (ac-30)', async () => {
    tagAc(AC(30));
    api.setMilestoneAcCovers.mockRejectedValue(new ApiError(400, 'spec-12 does not carry this milestone’s tag.', 'covers_not_member'));
    const user = userEvent.setup();
    renderAcs([mac(3)], 'plan');
    await user.click(screen.getByRole('button', { name: /^Covered by · Edit \(ac-\d+\)$/ }));
    await user.click(screen.getByRole('checkbox', { name: /spec-12/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await within(screen.getByTestId('milestone-ac-covers-dialog')).findByRole('alert')).toHaveTextContent(
      'spec-12 does not carry this milestone’s tag.',
    );
  });

  it('adds an evidence note, trimmed, through the client (ac-30)', async () => {
    tagAc(AC(30));
    api.addMilestoneAcEvidence.mockResolvedValue({ added: { id: 'n', body: 'x', by: 'Pat Example', at: 'now' } });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([mac(3)], 'plan');
    await user.click(screen.getByRole('button', { name: /^\+ Add evidence: a note, links welcome \(ac-\d+\)$/ }));
    await user.type(screen.getByLabelText('Evidence note for ac-3'), '  Demo: https://example.test/d  ');
    await user.click(screen.getByRole('button', { name: 'Add evidence' }));
    await waitFor(() => expect(api.addMilestoneAcEvidence).toHaveBeenCalledWith('ms-4', 'ac-3', 'Demo: https://example.test/d'));
    expect(onChanged).toHaveBeenCalled();
  });

  it('stops a blank or overlong note before a round trip, announced and tied to the field (ac-30)', async () => {
    tagAc(AC(30));
    const user = userEvent.setup();
    renderAcs([mac(3)], 'plan');
    await user.click(screen.getByRole('button', { name: /^\+ Add evidence: a note, links welcome \(ac-\d+\)$/ }));
    const box = screen.getByLabelText('Evidence note for ac-3');
    await user.type(box, '   ');
    await user.click(screen.getByRole('button', { name: 'Add evidence' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Write the note first.');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
    await user.clear(box);
    await user.click(box);
    await user.paste('x'.repeat(MILESTONE_AC_EVIDENCE_MAX + 1));
    await user.click(screen.getByRole('button', { name: 'Add evidence' }));
    expect(screen.getByRole('alert')).toHaveTextContent('A note must be at most 2,000 characters.');
    expect(api.addMilestoneAcEvidence).not.toHaveBeenCalled();
  });
});

describe('Milestone AC rows: acceptance actions', () => {
  it('offers Accept and Withdraw acceptance on the row menu, to a writer only (ac-4)', async () => {
    tagAc(AC(4));
    const user = userEvent.setup();
    const signOff = renderAcs([mac(3), acceptedWithException], 'sign_off');
    await user.click(within(rowOf('ac-3')).getByRole('button', { name: 'Actions for ac-3' }));
    expect(screen.getByRole('menuitem', { name: 'Accept' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(within(rowOf('ac-2')).getByRole('button', { name: 'Actions for ac-2' }));
    expect(screen.getByRole('menuitem', { name: 'Withdraw acceptance' })).toBeInTheDocument();
    signOff.unmount();
    renderAcs([mac(3), acceptedWithException], 'sign_off', false);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('withdraws an acceptance through the client and reloads (ac-4)', async () => {
    tagAc(AC(4));
    api.withdrawMilestoneAcAcceptance.mockResolvedValue({ acceptance: null });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([acceptedWithException]);
    await chooseFromMenu(user, 'ac-2', 'Withdraw acceptance');
    await waitFor(() => expect(api.withdrawMilestoneAcAcceptance).toHaveBeenCalledWith('ms-4', 'ac-2'));
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows a refused withdrawal as the server said it, and reloads the stale row (ac-4)', async () => {
    tagAc(AC(4));
    api.withdrawMilestoneAcAcceptance.mockRejectedValue(
      new ApiError(409, 'ac-2 on ms-4 is not accepted, so there is nothing to withdraw.', 'ac_not_accepted'),
    );
    const user = userEvent.setup();
    const { onChanged } = renderAcs([acceptedWithException]);
    await chooseFromMenu(user, 'ac-2', 'Withdraw acceptance');
    expect(await screen.findByRole('alert')).toHaveTextContent('ac-2 on ms-4 is not accepted, so there is nothing to withdraw.');
    expect(onChanged).toHaveBeenCalled();
  });

  it('keeps a refused withdrawal on screen after the reload turns the row open (ac-4)', async () => {
    tagAc(AC(4));
    api.withdrawMilestoneAcAcceptance.mockRejectedValue(
      new ApiError(409, 'ac-2 on ms-4 is not accepted, so there is nothing to withdraw.', 'ac_not_accepted'),
    );
    const user = userEvent.setup();
    const props = { handle: 'ms-4', canWrite: true, onChanged: vi.fn(), stage: 'sign_off' as const, specs: SPECS, currentUserId: 'u-me' };
    const { rerender } = render(<MilestoneAcs {...props} acs={[acceptedWithException]} />);
    await chooseFromMenu(user, 'ac-2', 'Withdraw acceptance');
    await waitFor(() => expect(props.onChanged).toHaveBeenCalled());
    // The reload: someone else had already withdrawn it, so the row is open again.
    rerender(<MilestoneAcs {...props} acs={[mac(2)]} />);
    await user.click(screen.getByRole('button', { name: 'Actions for ac-2' }));
    expect(screen.queryByRole('menuitem', { name: 'Withdraw acceptance' })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('ac-2 on ms-4 is not accepted, so there is nothing to withdraw.');
  });

  it('moves focus to the statement after an accept, the AC that changed (ac-4)', async () => {
    tagAc(AC(4));
    api.acceptMilestoneAc.mockResolvedValue({ acceptance: { by: 'Pat Example' } });
    const user = userEvent.setup();
    renderAcs([mac(3)]);
    await chooseFromMenu(user, 'ac-3', 'Accept');
    await user.click(within(screen.getByTestId('milestone-ac-accept-dialog')).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(screen.queryByTestId('milestone-ac-accept-dialog')).toBeNull());
    expect(within(rowOf('ac-3')).getByTestId('milestone-ac-statement')).toHaveFocus();
  });

  it('offers Review and accept n ACs only with more than one AC open (ac-4)', () => {
    tagAc(AC(4));
    const { unmount } = renderAcs([mac(3), acceptedWithException]);
    expect(screen.queryByRole('button', { name: /^Review and accept \d+ ACs$/ })).toBeNull();
    unmount();
    renderAcs([mac(3), mac(4), acceptedWithException]);
    expect(screen.getByRole('button', { name: 'Review and accept 2 ACs' })).toBeInTheDocument();
  });

  it('in Done, shows the rows read-only: no add, edit, accept or withdraw (ac-4)', () => {
    tagAc(AC(4));
    renderAcs([mac(3), acceptedWithException], 'done');
    expect(screen.queryByRole('button')).toBeNull();
    expect(within(rowOf('ac-2')).getByTestId('milestone-ac-accepted')).toHaveTextContent('Accepted with exception');
  });
});
