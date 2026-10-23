// spec-591 t-11 — Mark <name> done (Design & UX § Sign-off dialogs; dec-6), opened from
// the callout's Mark milestone done. Its confirm step reads fetchMarkDoneCheck first.
//
//   ac-5   with nothing to warn about, the dialog summarises and confirms with "Mark done"
//          in primary style, which moves the milestone to Done; when the check finds Mark
//          done held after all (the page was stale), the confirm stays disabled and says why.
//   ac-14  with open issues, or no milestone ACs, a warning Alert at the top names each open
//          issue and its Spec, and/or "This milestone has no ACs: nothing was accepted"; the
//          button reads "Mark done, leaving n open", in warning style. A warning, never a block.
// Focus returns to Mark milestone done on Cancel.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneSignOff } from '../../../../test/milestoneFixtures';
import type { MarkDoneCheck, MilestoneAcView } from '../../../../api/milestones';
import { outOfScope, signOffIssue } from './signOffFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  fetchMarkDoneCheck: vi.fn(),
  changeMilestoneStage: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ApiError } from '../../../../api/errors';
import { MilestoneSignOffView } from './MilestoneSignOffView';

const ACCEPTED_AC = (seq: number, exception: string | null): MilestoneAcView => ({
  id: `ac-id-${seq}`,
  seq,
  handle: `ac-${seq}`,
  statement: `Statement ${seq}`,
  status: 'accepted',
  acceptedBy: 'Ada Quill',
  acceptedAt: '2026-10-21T09:00:00.000Z',
  note: null,
  exception,
  acceptance: exception ? 'accepted_with_exception' : 'accepted',
  acceptanceLabel: exception ? 'Accepted with exception' : 'Accepted',
  coveringSpecs: [],
  evidence: [],
  evidenceHidden: 0,
  evidenceLines: [],
  exceptionText: exception ? `Exception: ${exception}` : null,
});

const check = (overrides: Partial<MarkDoneCheck> = {}): MarkDoneCheck => ({
  handle: 'ms-4',
  stage: 'sign_off',
  ready: true,
  specsNotDone: [],
  acsNotAccepted: [],
  warnings: { openIssues: [], noAcs: false },
  ...overrides,
});

function renderView() {
  const onChanged = vi.fn();
  const signOff = milestoneSignOff({
    outOfScope: [outOfScope(14, 'wont_do'), outOfScope(15, 'moved')],
    issues: [
      signOffIssue(3, 'spec-11', 'done', { state: 'wont_fix', reason: 'Cosmetic', stateText: "Won't fix: Cosmetic" }),
    ],
  });
  const milestone = milestoneDetail({
    stage: 'sign_off',
    signOff,
    acs: [ACCEPTED_AC(1, null), ACCEPTED_AC(2, 'One P2 regression, fixed')],
  });
  render(
    <MemoryRouter>
      <MilestoneSignOffView milestone={milestone} signOff={signOff} canWrite onChanged={onChanged} hold={() => () => undefined} />
    </MemoryRouter>,
  );
  return { onChanged };
}

const dialog = () => screen.getByRole('dialog', { name: 'Mark Spring launch done' });
const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Mark milestone done' }));
  await within(dialog()).findByTestId('signoff-mark-done-summary');
};

beforeEach(() => {
  api.fetchMarkDoneCheck.mockReset();
  api.changeMilestoneStage.mockReset();
});

describe('spec-591 — Mark done with nothing to warn about', () => {
  it('reads the check, summarises, and confirms with the primary Mark done (ac-5)', async () => {
    tagAc(AC(5));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(check());
    api.changeMilestoneStage.mockResolvedValue({ id: 'id-4', handle: 'ms-4', from: 'sign_off', to: 'done', reason: null, doneAt: 'x', doneRecord: null });
    const { onChanged } = renderView();
    await openDialog(user);
    expect(api.fetchMarkDoneCheck).toHaveBeenCalledWith('ms-4');
    expect(dialog()).toHaveTextContent("This is the milestone's finish line.");
    const summary = within(dialog()).getByTestId('signoff-mark-done-summary');
    expect(summary).toHaveTextContent('2 milestone ACs accepted, 1 with an exception');
    expect(summary).toHaveTextContent("1 won't do");
    expect(summary).toHaveTextContent('1 moved');
    expect(summary).toHaveTextContent("issue-3 on spec-11 · bug: Won't fix: Cosmetic");
    expect(within(dialog()).queryByTestId('signoff-mark-done-warning')).not.toBeInTheDocument();
    const confirm = within(dialog()).getByRole('button', { name: 'Mark done' });
    expect(confirm.className).toContain('bg-btn-primary');
    await user.click(confirm);
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', 'done');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('keeps the confirm disabled, saying what holds it, when the check finds it held (ac-5)', async () => {
    tagAc(AC(5));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(
      check({
        ready: false,
        specsNotDone: [{ handle: 'spec-12', title: 'Spec title 12', status: 'build' }],
        acsNotAccepted: [{ seq: 2, statement: 'Statement 2' }],
      }),
    );
    renderView();
    await openDialog(user);
    const held = within(dialog()).getByTestId('signoff-mark-done-held');
    expect(held).toHaveTextContent('spec-12 Spec title 12 is not Done');
    expect(held).toHaveTextContent('ac-2 Statement 2 is not accepted');
    expect(within(dialog()).getByRole('button', { name: 'Mark done' })).toBeDisabled();
  });

  it("shows the server's refusal as it said it, announced", async () => {
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(check());
    api.changeMilestoneStage.mockRejectedValue(new ApiError(409, 'ms-4 is not ready: spec-12 is not Done.'));
    const { onChanged } = renderView();
    await openDialog(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Mark done' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('ms-4 is not ready: spec-12 is not Done.');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('closes on Cancel and returns focus to Mark milestone done', async () => {
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(check());
    renderView();
    await openDialog(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Mark milestone done' })).toHaveFocus();
  });
});

describe('spec-591 — Mark done with a warning', () => {
  it('names each open issue and its Spec, and confirms "Mark done, leaving n open" in warning style (ac-14)', async () => {
    tagAc(AC(14));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(
      check({
        warnings: {
          openIssues: [
            { issue: 'issue-2', onSpec: 'spec-11', title: 'Retry banner flickers' },
            { issue: 'issue-1', onSpec: 'spec-12', title: 'Export is slow' },
          ],
          noAcs: false,
        },
      }),
    );
    api.changeMilestoneStage.mockResolvedValue({ id: 'id-4', handle: 'ms-4', from: 'sign_off', to: 'done', reason: null, doneAt: 'x', doneRecord: null });
    renderView();
    await openDialog(user);
    const warning = within(dialog()).getByTestId('signoff-mark-done-warning');
    expect(warning).toHaveAttribute('role', 'alert');
    expect(warning).toHaveTextContent('2 issues are still open and will be left open');
    expect(warning).toHaveTextContent('issue-2 on spec-11: Retry banner flickers');
    expect(warning).toHaveTextContent('issue-1 on spec-12: Export is slow');
    expect(warning.className).toContain('status-warning');
    // The warning sits at the top, above the summary.
    const summary = within(dialog()).getByTestId('signoff-mark-done-summary');
    expect(warning.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const confirm = within(dialog()).getByRole('button', { name: 'Mark done, leaving 2 open' });
    expect(confirm).toBeEnabled();
    expect(confirm.className).toContain('status-warning');
    expect(confirm.className).not.toContain('danger');
    await user.click(confirm);
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', 'done');
  });

  it('says "This milestone has no ACs: nothing was accepted", in warning style (ac-14)', async () => {
    tagAc(AC(14));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(check({ warnings: { openIssues: [], noAcs: true } }));
    renderView();
    await openDialog(user);
    expect(within(dialog()).getByTestId('signoff-mark-done-warning')).toHaveTextContent(
      'This milestone has no ACs: nothing was accepted',
    );
    const confirm = within(dialog()).getByRole('button', { name: 'Mark done' });
    expect(confirm).toBeEnabled();
    expect(confirm.className).toContain('status-warning');
  });

  it('shows both warnings together when there are open issues and no ACs (ac-14)', async () => {
    tagAc(AC(14));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(
      check({ warnings: { openIssues: [{ issue: 'issue-2', onSpec: 'spec-11', title: 'Retry banner flickers' }], noAcs: true } }),
    );
    renderView();
    await openDialog(user);
    const warning = within(dialog()).getByTestId('signoff-mark-done-warning');
    expect(warning).toHaveTextContent('1 issue is still open and will be left open');
    expect(warning).toHaveTextContent('This milestone has no ACs: nothing was accepted');
    expect(within(dialog()).getByRole('button', { name: 'Mark done, leaving 1 open' })).toBeEnabled();
  });
});
