// spec-591 t-11 — Mark <name> done (Design & UX § Sign-off dialogs; dec-6), opened from
// the callout's Mark milestone done. Its confirm step reads fetchMarkDoneCheck first, and
// every line it shows (summary, warning, held) is the check's own server words, as sent.
//
//   ac-5   with nothing to warn about, the dialog summarises and confirms with "Mark done"
//          in primary style, which moves the milestone to Done; the dialog closes, the page
//          announces "<ms-N> is marked done." and focus goes to the page's h1. When the
//          check finds Mark done held after all (the page was stale), the confirm stays
//          disabled and says why.
//   ac-14  with open issues, or no milestone ACs, a warning Alert at the top names each open
//          issue and its Spec, and/or "This milestone has no ACs: nothing was accepted"; the
//          button reads "Mark done, leaving n open", in warning style. A warning, never a block.
// Focus returns to Mark milestone done on Cancel.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneSignOff } from '../../../../test/milestoneFixtures';
import type { MarkDoneCheck } from '../../../../api/milestones';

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
// t-15: the view reads the signed-in person (MilestoneAcs' evidence actions) and tracks
// settles; both hooks are replaced so the view renders outside the app's providers.
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-pat', name: 'Pat Example' } }) }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
import { MilestoneSignOffView } from './MilestoneSignOffView';

const SUMMARY = [
  '12 Specs Done',
  '2 milestone ACs accepted, 1 with an exception',
  "1 won't do",
  '1 moved',
  '1 removed',
  "issue-3 on spec-11 · bug: Won't fix: Cosmetic",
];

const check = (overrides: Partial<MarkDoneCheck> = {}): MarkDoneCheck => ({
  handle: 'ms-4',
  stage: 'sign_off',
  ready: true,
  specsNotDone: [],
  acsNotAccepted: [],
  warnings: { openIssues: [], noAcs: false },
  summary: SUMMARY,
  warningText: null,
  heldLines: [],
  ...overrides,
});

const MARKED = { id: 'id-4', handle: 'ms-4', from: 'sign_off', to: 'done', reason: null, doneAt: 'x', doneRecord: null };

/** Inside the shell's page element and its h1, as MilestoneShell renders the view. */
function renderView() {
  const onChanged = vi.fn();
  const signOff = milestoneSignOff();
  const milestone = milestoneDetail({ stage: 'sign_off', signOff });
  render(
    <MemoryRouter>
      <div data-testid="milestone-page">
        <h1>Spring launch</h1>
        <MilestoneSignOffView milestone={milestone} signOff={signOff} canWrite onChanged={onChanged} hold={() => () => undefined} />
      </div>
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
  it('reads the check and shows its summary as sent, confirming with the primary Mark done (ac-5)', async () => {
    tagAc(AC(5));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(check());
    renderView();
    await openDialog(user);
    expect(api.fetchMarkDoneCheck).toHaveBeenCalledWith('ms-4');
    expect(dialog()).toHaveTextContent("This is the milestone's finish line.");
    const lines = within(within(dialog()).getByTestId('signoff-mark-done-summary')).getAllByRole('listitem');
    expect(lines.map((l) => l.textContent)).toEqual(SUMMARY);
    expect(within(dialog()).queryByTestId('signoff-mark-done-warning')).not.toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Mark done' }).className).toContain('bg-btn-primary');
  });

  it('marks it done, closes the dialog, announces it on the page and puts focus on the page h1 (ac-5)', async () => {
    tagAc(AC(5));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(check());
    api.changeMilestoneStage.mockResolvedValue(MARKED);
    const { onChanged } = renderView();
    // The page's announcer exists before anything is said in it.
    const announcer = screen.getByTestId('milestone-done-announcer');
    expect(announcer).toHaveAttribute('aria-live', 'polite');
    expect(announcer).toHaveTextContent('');
    await openDialog(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Mark done' }));
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', 'done');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(announcer).toHaveTextContent('ms-4 is marked done.');
    // Focus moves in a passive effect after the dialog's own cleanup.
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Spring launch' })).toHaveFocus());
  });

  it("keeps the confirm disabled, with the server's held lines, when the check finds it held (ac-5)", async () => {
    tagAc(AC(5));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(
      check({
        ready: false,
        specsNotDone: [{ handle: 'spec-12', title: 'Spec title 12', status: 'build' }],
        acsNotAccepted: [{ seq: 2, statement: 'Statement 2' }],
        heldLines: ['spec-12 Spec title 12 is not Done', 'ac-2 Statement 2 is not accepted'],
      }),
    );
    renderView();
    await openDialog(user);
    const held = within(within(dialog()).getByTestId('signoff-mark-done-held')).getAllByRole('listitem');
    expect(held.map((l) => l.textContent)).toEqual(['spec-12 Spec title 12 is not Done', 'ac-2 Statement 2 is not accepted']);
    expect(within(dialog()).getByRole('button', { name: 'Mark done' })).toBeDisabled();
  });

  it("shows the server's refusal as it said it, announced, and the confirm can be pressed again", async () => {
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(check());
    api.changeMilestoneStage.mockRejectedValue(new ApiError(409, 'ms-4 is not ready: spec-12 is not Done.'));
    const { onChanged } = renderView();
    await openDialog(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Mark done' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('ms-4 is not ready: spec-12 is not Done.');
    expect(onChanged).not.toHaveBeenCalled();
    expect(within(dialog()).getByRole('button', { name: 'Mark done' })).toBeEnabled();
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

const OPEN = [
  { issue: 'issue-2', onSpec: 'spec-11', title: 'Retry banner flickers' },
  { issue: 'issue-1', onSpec: 'spec-12', title: 'Export is slow' },
];

describe('spec-591 — Mark done with a warning', () => {
  it('names each open issue and its Spec, as sent, and confirms "Mark done, leaving n open" in warning style (ac-14)', async () => {
    tagAc(AC(14));
    const user = userEvent.setup();
    api.fetchMarkDoneCheck.mockResolvedValue(
      check({
        warnings: { openIssues: OPEN, noAcs: false },
        warningText: {
          lead: '2 issues are still open and will be left open:',
          items: ['issue-2 on spec-11: Retry banner flickers', 'issue-1 on spec-12: Export is slow'],
          tail: 'They stay open and are listed on the record.',
          noAcs: null,
        },
      }),
    );
    api.changeMilestoneStage.mockResolvedValue(MARKED);
    renderView();
    await openDialog(user);
    const warning = within(dialog()).getByTestId('signoff-mark-done-warning');
    expect(warning).toHaveAttribute('role', 'alert');
    expect(warning).toHaveTextContent('2 issues are still open and will be left open:');
    expect(within(warning).getAllByRole('listitem').map((l) => l.textContent)).toEqual([
      'issue-2 on spec-11: Retry banner flickers',
      'issue-1 on spec-12: Export is slow',
    ]);
    expect(warning).toHaveTextContent('They stay open and are listed on the record.');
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
    api.fetchMarkDoneCheck.mockResolvedValue(
      check({
        warnings: { openIssues: [], noAcs: true },
        warningText: { lead: null, items: [], tail: null, noAcs: 'This milestone has no ACs: nothing was accepted' },
      }),
    );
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
      check({
        warnings: { openIssues: OPEN.slice(0, 1), noAcs: true },
        warningText: {
          lead: '1 issue is still open and will be left open:',
          items: ['issue-2 on spec-11: Retry banner flickers'],
          tail: 'They stay open and are listed on the record.',
          noAcs: 'This milestone has no ACs: nothing was accepted',
        },
      }),
    );
    renderView();
    await openDialog(user);
    const warning = within(dialog()).getByTestId('signoff-mark-done-warning');
    expect(warning).toHaveTextContent('1 issue is still open and will be left open');
    expect(warning).toHaveTextContent('This milestone has no ACs: nothing was accepted');
    expect(within(dialog()).getByRole('button', { name: 'Mark done, leaving 1 open' })).toBeEnabled();
  });
});
