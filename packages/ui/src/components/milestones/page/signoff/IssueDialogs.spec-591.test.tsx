// spec-591 t-11 — the three issue dialogs (Design & UX § Sign-off dialogs; dec-1, dec-11,
// dec-12): Won't fix, Convert to task and Convert to Spec, opened from an open issue's row.
//
//   ac-2   Won't fix warns and needs a reason (at most the shared cap), confirming in
//          warning style. Convert to task pre-fills the task title from the issue, visibly
//          and editably, and asks for no reason. Convert to Spec pre-fills the title and
//          defaults the milestone, visibly, to this one; no reason either. Refusals are
//          announced; the server's notes and std-53 warnings come back as sent.
//   ac-3   Convert to task, before anything changes: no warning in Build; a gentle note in
//          Verify (primary button); in Done a short loud warning with "Convert to a new
//          Spec" and "Reopen and create task", the second asking for a reopen reason with
//          no default and confirming in warning style. A server refusal for a missing
//          reopen reason (SPEC_REOPEN_NEEDS_REASON_CODE) turns the dialog into the Done one.
//   ac-26  on a paused Spec it names the pause, which stays in place.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneSignOff } from '../../../../test/milestoneFixtures';
import type { MilestoneListItem, MilestoneSignOffIssue } from '../../../../api/milestones';
import { leftover, PAUSE, signOffIssue } from '../../../../test/signOffFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  settleMilestoneIssue: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ISSUE_RESOLUTION_REASON_MAX, SPEC_REOPEN_NEEDS_REASON_CODE } from '../../../../api/milestones';
import { ApiError } from '../../../../api/errors';
// t-15: the view reads the signed-in person (MilestoneAcs' evidence actions) and tracks
// settles; both hooks are replaced so the view renders outside the app's providers.
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-pat', name: 'Pat Example' } }) }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
import { MilestoneSignOffView } from './MilestoneSignOffView';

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

function renderView(issue: MilestoneSignOffIssue, opts: { paused?: boolean } = {}) {
  const onChanged = vi.fn();
  const phase = issue.onSpecPhase ?? 'build';
  const signOff = milestoneSignOff({
    leftovers:
      phase === 'done' ? [] : [leftover(11, phase, opts.paused ? { paused: PAUSE } : {})],
    issues: [issue],
    nothingLeftText: phase === 'done' ? 'All Specs are Done.' : null,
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

const ISSUE = (phase: MilestoneSignOffIssue['onSpecPhase']) =>
  signOffIssue(2, 'spec-11', phase, { title: 'Retry banner flickers' });

const issueSettled = (outcome: 'wont_fix' | 'task' | 'spec', extra: Record<string, unknown> = {}) => ({
  outcome,
  milestone: 'ms-4',
  issue: 'issue-2',
  onSpec: { handle: 'spec-11', phase: 'build', paused: false },
  task: null,
  ac: null,
  spec: null,
  reopened: false,
  notes: [],
  ...extra,
});

beforeEach(() => {
  api.fetchMilestoneList.mockReset().mockResolvedValue(LIST);
  api.settleMilestoneIssue.mockReset();
});

const REF = { spec: 'spec-11', issue: 'issue-2' };

describe("spec-591 — Won't fix", () => {
  const dialog = () => screen.getByRole('dialog', { name: "Won't fix: issue-2" });

  it('names the issue and its Spec, warns, and confirms in warning style (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView(ISSUE('build'));
    await user.click(screen.getByRole('button', { name: "Won't fix: issue-2" }));
    expect(dialog()).toHaveTextContent('Retry banner flickers');
    expect(dialog()).toHaveTextContent('on spec-11 · bug');
    expect(within(dialog()).getByTestId('signoff-dialog-warning')).toHaveTextContent(
      "issue-2 is closed as won't fix, and stays on the record with your reason",
    );
    const confirm = within(dialog()).getByRole('button', { name: "Won't fix" });
    expect(confirm.className).toContain('status-warning');
    expect(confirm.className).not.toContain('danger');
  });

  it('refuses a blank reason and one over the shared cap, then closes it with the reason (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    api.settleMilestoneIssue.mockResolvedValue(issueSettled('wont_fix'));
    const { onChanged } = renderView(ISSUE('build'));
    await user.click(screen.getByRole('button', { name: "Won't fix: issue-2" }));
    await user.click(within(dialog()).getByRole('button', { name: "Won't fix" }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason.');
    await user.click(within(dialog()).getByLabelText('Reason'));
    await user.paste('x'.repeat(ISSUE_RESOLUTION_REASON_MAX + 1));
    await user.click(within(dialog()).getByRole('button', { name: "Won't fix" }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(`at most ${ISSUE_RESOLUTION_REASON_MAX} characters`);
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
    await user.clear(within(dialog()).getByLabelText('Reason'));
    await user.type(within(dialog()).getByLabelText('Reason'), ' Cosmetic only ');
    await user.click(within(dialog()).getByRole('button', { name: "Won't fix" }));
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith('ms-4', REF, { wontFix: { reason: 'Cosmetic only' } });
    expect(onChanged).toHaveBeenCalledTimes(1);
    // Focus moves in a passive effect after the dialog's own cleanup.
    await waitFor(() => expect(screen.getByRole('region', { name: 'Open issues on these Specs' })).toHaveFocus());
  });
});

describe('spec-591 — Convert to task, by phase', () => {
  const dialog = () => screen.getByRole('dialog', { name: 'Convert issue-2 to a task' });
  const open = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Convert to task: issue-2' }));

  it('in Build: the title pre-filled and editable, the Spec named, no warning and no reason (ac-2, ac-3)', async () => {
    tagAc(AC(2));
    tagAc(AC(3));
    const user = userEvent.setup();
    api.settleMilestoneIssue.mockResolvedValue(issueSettled('task', { task: 't-3', ac: 'ac-5' }));
    renderView(ISSUE('build'));
    await open(user);
    const title = within(dialog()).getByLabelText('Task');
    expect(title).toHaveValue('Retry banner flickers');
    expect(dialog()).toHaveTextContent('On spec-11 · the Spec the issue was raised on');
    expect(within(dialog()).queryByTestId('signoff-dialog-warning')).not.toBeInTheDocument();
    expect(within(dialog()).queryByLabelText(/reason/i)).not.toBeInTheDocument();
    const confirm = within(dialog()).getByRole('button', { name: 'Convert to task' });
    expect(confirm.className).toContain('bg-btn-primary');
    await user.clear(title);
    await user.type(title, 'Stop the banner flicker');
    await user.click(confirm);
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith('ms-4', REF, { task: { title: 'Stop the banner flicker' } });
  });

  it('refuses a blank task title before any request (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView(ISSUE('build'));
    await open(user);
    await user.clear(within(dialog()).getByLabelText('Task'));
    await user.click(within(dialog()).getByRole('button', { name: 'Convert to task' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give the task a title.');
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
  });

  it("in Verify: a gentle note, the primary button, and the server's note shown as sent (ac-3)", async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    const note = 'spec-11 stays in Verify. Whoever picks up the task moves it back to Build.';
    api.settleMilestoneIssue.mockResolvedValue(issueSettled('task', { task: 't-3', notes: [note] }));
    renderView(ISSUE('verify'));
    await open(user);
    expect(within(dialog()).getByTestId('signoff-dialog-note')).toHaveTextContent(note);
    expect(within(dialog()).queryByTestId('signoff-dialog-warning')).not.toBeInTheDocument();
    const confirm = within(dialog()).getByRole('button', { name: 'Convert to task' });
    expect(confirm.className).toContain('bg-btn-primary');
    await user.click(confirm);
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith('ms-4', REF, { task: { title: 'Retry banner flickers' } });
    const notes = screen.getByTestId('signoff-notice-notes');
    expect(notes).toHaveAttribute('role', 'status');
    expect(notes).toHaveTextContent(note);
  });

  it('in Done: a loud warning and two explicit choices; the reopen asks for a reason with no default (ac-3)', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    api.settleMilestoneIssue.mockResolvedValue(issueSettled('task', { task: 't-3', reopened: true }));
    renderView(ISSUE('done'));
    await open(user);
    expect(within(dialog()).getByTestId('signoff-dialog-warning')).toHaveTextContent(
      "spec-11 is Done. Adding a task reopens it, and the milestone can't be marked done until it's Done again.",
    );
    expect(within(dialog()).getByRole('button', { name: 'Convert to a new Spec' })).toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: 'Convert to task' })).not.toBeInTheDocument();
    expect(within(dialog()).queryByLabelText('Reopen reason')).not.toBeInTheDocument();
    const reopen = within(dialog()).getByRole('button', { name: 'Reopen and create task' });
    expect(reopen.className).toContain('status-warning');
    await user.click(reopen);
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
    const reason = within(dialog()).getByLabelText('Reopen reason');
    expect(reason).toHaveValue('');
    expect(reason).toHaveFocus();
    await user.click(within(dialog()).getByRole('button', { name: 'Reopen and create task' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason.');
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
    await user.type(reason, 'The partner needs the doc');
    await user.click(within(dialog()).getByRole('button', { name: 'Reopen and create task' }));
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith('ms-4', REF, {
      task: { title: 'Retry banner flickers', reopen: { reason: 'The partner needs the doc' } },
    });
  });

  it('in Done: "Convert to a new Spec" switches to the Spec dialog (ac-3)', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    renderView(ISSUE('done'));
    await open(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Convert to a new Spec' }));
    expect(screen.queryByRole('dialog', { name: 'Convert issue-2 to a task' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Convert issue-2 to a Spec' })).toBeInTheDocument();
  });

  it('turns into the Done dialog when the server says the Spec needs a reopen reason (ac-3)', async () => {
    tagAc(AC(3));
    const user = userEvent.setup();
    const said = "spec-11 is Done. Adding a task reopens it: choose Reopen and create task, with a reason.";
    api.settleMilestoneIssue.mockRejectedValue(new ApiError(400, said, SPEC_REOPEN_NEEDS_REASON_CODE));
    renderView(ISSUE('build'));
    await open(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Convert to task' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(said);
    expect(within(dialog()).getByTestId('signoff-dialog-warning')).toHaveTextContent('spec-11 is Done.');
    expect(within(dialog()).getByRole('button', { name: 'Reopen and create task' })).toBeInTheDocument();
  });

  it('on a paused Spec names the pause, which stays in place (ac-26)', async () => {
    tagAc(AC(26));
    const user = userEvent.setup();
    renderView(ISSUE('build'), { paused: true });
    await open(user);
    expect(within(dialog()).getByTestId('signoff-dialog-pause')).toHaveTextContent(
      'spec-11 is paused: Waiting on the partner sandbox. The pause stays in place.',
    );
    expect(within(dialog()).queryByTestId('signoff-dialog-warning')).not.toBeInTheDocument();
  });

  it("shows a std-53 warning as sent, in the warning alert, after it closes (ac-2)", async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    const warning = 'spec-11 is reopened (in Build), and issue-2 is not converted to a task. ⚠️ Do not reopen spec-11 again.';
    api.settleMilestoneIssue.mockResolvedValue(issueSettled('task', { reopened: true, warnings: [warning] }));
    renderView(ISSUE('done'));
    await open(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Reopen and create task' }));
    await user.type(within(dialog()).getByLabelText('Reopen reason'), 'Needed');
    await user.click(within(dialog()).getByRole('button', { name: 'Reopen and create task' }));
    const shown = await screen.findByTestId('signoff-notice-warnings');
    expect(shown).toHaveAttribute('role', 'alert');
    expect(shown).toHaveTextContent(warning);
  });

  it('closes on Cancel and returns focus to the row button', async () => {
    const user = userEvent.setup();
    renderView(ISSUE('build'));
    await open(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Convert to task: issue-2' })).toHaveFocus();
  });
});

describe('spec-591 — Convert to Spec', () => {
  const dialog = () => screen.getByRole('dialog', { name: 'Convert issue-2 to a Spec' });

  it('pre-fills the title, defaults the milestone visibly to this one, asks no reason, and creates it (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    api.settleMilestoneIssue.mockResolvedValue(issueSettled('spec', { spec: 'spec-20' }));
    const { onChanged } = renderView(ISSUE('build'));
    await user.click(screen.getByRole('button', { name: 'Convert to Spec: issue-2' }));
    expect(within(dialog()).getByLabelText('Spec title')).toHaveValue('Retry banner flickers');
    const picker = within(dialog()).getByRole('combobox', { name: 'Milestone' });
    expect(picker).toHaveValue('ms-4 · Spring launch · Sign off');
    expect(within(dialog()).queryByLabelText(/reason/i)).not.toBeInTheDocument();
    const confirm = within(dialog()).getByRole('button', { name: 'Create Spec' });
    expect(confirm.className).toContain('bg-btn-primary');
    // t-21: the milestone is a search field — search, then pick the match.
    await user.clear(picker);
    await user.type(picker, 'ms-7');
    await user.click(await within(dialog()).findByRole('option', { name: 'ms-7 · Follow-ups · Plan' }));
    await user.click(confirm);
    expect(api.settleMilestoneIssue).toHaveBeenCalledWith('ms-4', REF, {
      spec: { title: 'Retry banner flickers', milestone: 'ms-7' },
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('refuses a blank title before any request, and shows a server refusal as said (ac-2)', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    api.settleMilestoneIssue.mockRejectedValue(new ApiError(400, 'ms-7 is Done, so Specs can\'t join it.'));
    renderView(ISSUE('build'));
    await user.click(screen.getByRole('button', { name: 'Convert to Spec: issue-2' }));
    const title = within(dialog()).getByLabelText('Spec title');
    await user.clear(title);
    await user.click(within(dialog()).getByRole('button', { name: 'Create Spec' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give the Spec a title.');
    expect(api.settleMilestoneIssue).not.toHaveBeenCalled();
    await user.type(title, 'A title');
    await user.click(within(dialog()).getByRole('button', { name: 'Create Spec' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent("ms-7 is Done, so Specs can't join it.");
  });
});
