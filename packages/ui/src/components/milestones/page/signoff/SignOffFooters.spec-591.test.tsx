// spec-591 t-23 (issue-5) — the sign-off dialogs' footers.
//
//   ac-43  The Convert to task dialog on a Done Spec no longer wraps its buttons: the two
//          choices read "New Spec" and "Reopen and add task" (the owner's call over widening
//          the dialog) and still do their jobs. Every sign-off dialog's footer is no-wrap, so
//          an over-long label shows as overflow in review rather than as a silent wrap. Move
//          and Convert to Spec keep their confirm disabled until a milestone is chosen.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../../test/milestoneFixtures';
import type { MilestoneAcView, MilestoneListItem } from '../../../../api/milestones';
import { leftover, signOffIssue } from '../../../../test/signOffFixtures';

const AC43 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-43';

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  fetchMarkDoneCheck: vi.fn(),
  settleLeftoverSpec: vi.fn(),
  settleMilestoneIssue: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ConvertToTaskDialog } from './ConvertToTaskDialog';
import { ConvertToSpecDialog, WontFixDialog } from './IssueDialogs';
import { MoveSpecDialog, WontDoDialog } from './LeftoverDialogs';
import { MarkDoneDialog } from './MarkDoneDialog';
import type { Destination } from './MilestonePicker';
import { StageReasonDialog } from '../stage/StageReasonDialog';
import { AcceptDialog } from '../acceptance/AcceptDialog';
import { CoversDialog } from '../acceptance/CoversDialog';
import { ReviewAllDialog } from '../acceptance/ReviewAllDialog';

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
  items: [listItem(4, 'sign_off', 'Spring launch'), listItem(7, 'plan', 'Follow-ups')],
  doneCount: 0,
};

const HERE: Destination = {
  handle: 'ms-4',
  title: 'Spring launch',
  stage: 'sign_off',
  tag: { id: 'tag-4', scope: 'milestone', value: 'group-4' },
};

const AC_VIEW: MilestoneAcView = {
  id: 'mac-1',
  seq: 1,
  handle: 'ac-1',
  statement: 'Invoices total to the cent.',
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
  evidenceLines: [],
  exceptionText: null,
};

const DONE_ISSUE = signOffIssue(2, 'spec-11', 'done', { title: 'Retry banner flickers' });

beforeEach(() => {
  api.fetchMilestoneList.mockReset().mockResolvedValue(LIST);
  api.fetchMarkDoneCheck.mockReset().mockResolvedValue({
    handle: 'ms-4',
    stage: 'sign_off',
    ready: true,
    specsNotDone: [],
    acsNotAccepted: [],
    warnings: { openIssues: [{ issue: 'issue-3' }, { issue: 'issue-4' }], noAcs: false },
    summary: [],
    warningText: { lead: 'Two issues stay open.', items: [], tail: null, noAcs: null },
    heldLines: [],
  });
  api.settleLeftoverSpec.mockReset();
  api.settleMilestoneIssue.mockReset();
});

function renderDoneTask() {
  const props = { onClose: vi.fn(), onSettled: vi.fn(), onConvertToSpec: vi.fn() };
  render(<ConvertToTaskDialog milestone={HERE} issue={DONE_ISSUE} pauseReason={null} {...props} />);
  return { dialog: screen.getByRole('dialog', { name: 'Convert issue-2 to a task' }), ...props };
}

describe('spec-591 t-23 — Convert to task on a Done Spec', () => {
  it('reads "New Spec" and "Reopen and add task", not the long labels (ac-43)', () => {
    tagAc(AC43);
    const { dialog } = renderDoneTask();
    expect(within(dialog).getByRole('button', { name: 'New Spec' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Reopen and add task' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Convert to a new Spec' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Reopen and create task' })).not.toBeInTheDocument();
  });

  it('"New Spec" switches to the Convert to Spec dialog (ac-43)', async () => {
    tagAc(AC43);
    const user = userEvent.setup();
    const { dialog, onConvertToSpec } = renderDoneTask();
    await user.click(within(dialog).getByRole('button', { name: 'New Spec' }));
    expect(onConvertToSpec).toHaveBeenCalledTimes(1);
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
  });

  it('"Reopen and add task" reveals the reopen reason, then confirms in warning style (ac-43)', async () => {
    tagAc(AC43);
    const user = userEvent.setup();
    const { dialog } = renderDoneTask();
    const reopen = within(dialog).getByRole('button', { name: 'Reopen and add task' });
    expect(reopen.className).toContain('status-warning');
    expect(within(dialog).queryByLabelText('Reopen reason')).not.toBeInTheDocument();
    await user.click(reopen);
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Reopen reason'), 'The partner needs the doc');
    await user.click(within(dialog).getByRole('button', { name: 'Reopen and add task' }));
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith('ms-4', { spec: 'spec-11', issue: 'issue-2' }, {
      task: { title: 'Retry banner flickers', reopen: { reason: 'The partner needs the doc' } },
    });
  });
});

const noop = () => undefined;

const DIALOGS: { name: string; testId: string; mount: () => void }[] = [
  {
    name: 'Convert to task (Done)',
    testId: 'signoff-task-dialog',
    mount: () =>
      render(<ConvertToTaskDialog milestone={HERE} issue={DONE_ISSUE} pauseReason={null} onClose={noop} onSettled={noop} onConvertToSpec={noop} />),
  },
  {
    name: 'Convert to task (Build)',
    testId: 'signoff-task-dialog',
    mount: () =>
      render(
        <ConvertToTaskDialog
          milestone={HERE}
          issue={signOffIssue(2, 'spec-11', 'build')}
          pauseReason={null}
          onClose={noop}
          onSettled={noop}
          onConvertToSpec={noop}
        />,
      ),
  },
  {
    name: 'Convert to Spec',
    testId: 'signoff-spec-dialog',
    mount: () => render(<ConvertToSpecDialog milestone={HERE} issue={signOffIssue(2, 'spec-11', 'build')} onClose={noop} onSettled={noop} />),
  },
  {
    name: "Won't fix",
    testId: 'signoff-wont-fix-dialog',
    mount: () => render(<WontFixDialog milestone={HERE} issue={signOffIssue(2, 'spec-11', 'build')} onClose={noop} onSettled={noop} />),
  },
  {
    name: "Won't do",
    testId: 'signoff-wont-do-dialog',
    mount: () => render(<WontDoDialog milestone={HERE} spec={leftover(12, 'build')} onClose={noop} onSettled={noop} />),
  },
  {
    name: 'Move',
    testId: 'signoff-move-dialog',
    mount: () => render(<MoveSpecDialog milestone={HERE} spec={leftover(12, 'build')} onClose={noop} onSettled={noop} />),
  },
  {
    name: 'Mark done',
    testId: 'signoff-mark-done-dialog',
    mount: () => render(<MarkDoneDialog milestone={HERE} onClose={noop} onDone={noop} />),
  },
  {
    name: 'Back to In progress',
    testId: 'milestone-stage-back-dialog',
    mount: () => render(<StageReasonDialog move="back" milestone={HERE} onClose={noop} onMoved={noop} />),
  },
  {
    name: 'Reopen',
    testId: 'milestone-stage-reopen-dialog',
    mount: () => render(<StageReasonDialog move="reopen" milestone={HERE} onClose={noop} onMoved={noop} />),
  },
  {
    name: 'Accept',
    testId: 'milestone-ac-accept-dialog',
    mount: () => render(<AcceptDialog milestoneHandle="ms-4" ac={AC_VIEW} onClose={noop} onChanged={noop} onAccepted={noop} />),
  },
  {
    name: 'Covered by',
    testId: 'milestone-ac-covers-dialog',
    mount: () =>
      render(
        <CoversDialog
          milestoneHandle="ms-4"
          ac={AC_VIEW}
          specs={[{ handle: 'spec-11', title: 'Spec title 11' }]}
          onClose={noop}
          onStale={noop}
          onSaved={noop}
        />,
      ),
  },
  {
    name: 'Review and accept',
    testId: 'milestone-ac-review-dialog',
    mount: () => render(<ReviewAllDialog milestoneHandle="ms-4" acs={[AC_VIEW]} onClose={noop} onChanged={noop} />),
  },
];

describe('spec-591 t-23 — no sign-off dialog footer wraps', () => {
  it.each(DIALOGS)('$name: every footer button is no-wrap (ac-43)', async ({ testId, mount }) => {
    tagAc(AC43);
    mount();
    const dialog = await screen.findByTestId(testId);
    const footer = within(dialog).getByTestId(`${testId}-footer`);
    const buttons = within(footer).getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button.closest('.whitespace-nowrap')).not.toBeNull();
  });

  it('Mark done, leaving n open: no-wrap once the check has loaded (ac-43)', async () => {
    tagAc(AC43);
    render(<MarkDoneDialog milestone={HERE} onClose={noop} onDone={noop} />);
    const confirm = await screen.findByRole('button', { name: 'Mark done, leaving 2 open' });
    expect(confirm.closest('.whitespace-nowrap')).not.toBeNull();
  });
});

describe('spec-591 t-23 — the milestone confirm waits for a choice', () => {
  it('Move Spec is disabled with no destination, and enabled once one is chosen (ac-43)', async () => {
    tagAc(AC43);
    const user = userEvent.setup();
    render(<MoveSpecDialog milestone={HERE} spec={leftover(12, 'build')} onClose={noop} onSettled={noop} />);
    const dialog = screen.getByRole('dialog', { name: 'Move spec-12 to another milestone' });
    const confirm = within(dialog).getByRole('button', { name: 'Move Spec' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('combobox', { name: 'Destination' }), 'follow');
    await user.click(await within(dialog).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' }));
    expect(confirm).toBeEnabled();
  });

  it('Create Spec is disabled once the milestone is cleared, and enabled once one is chosen (ac-43)', async () => {
    tagAc(AC43);
    const user = userEvent.setup();
    render(<ConvertToSpecDialog milestone={HERE} issue={signOffIssue(2, 'spec-11', 'build')} onClose={noop} onSettled={noop} />);
    const dialog = screen.getByRole('dialog', { name: 'Convert issue-2 to a Spec' });
    const confirm = within(dialog).getByRole('button', { name: 'Create Spec' });
    const field = within(dialog).getByRole('combobox', { name: 'Milestone' });
    // It defaults to this milestone, so once the destinations load the confirm is live.
    await within(dialog).findByDisplayValue('ms-4 · Spring launch · Sign off');
    expect(confirm).toBeEnabled();
    await user.clear(field);
    expect(confirm).toBeDisabled();
    await user.type(field, 'follow');
    await user.click(await within(dialog).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' }));
    expect(confirm).toBeEnabled();
  });
});
