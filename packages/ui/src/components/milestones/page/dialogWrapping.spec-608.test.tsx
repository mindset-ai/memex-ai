// spec-608 t-9 — text a person reads in a milestone dialog wraps; nothing is cut to one line.
//
//   ac-4  In every milestone dialog, text a person needs to read (Spec titles, milestone
//         titles, reasons) wraps to fit and is never cut off; the Pause milestone dialog
//         is included.
//
// jsdom does no layout, so each test asserts the classes that decide it: from the text up
// to the dialog, nothing truncates, clamps or forbids wrapping, every flex item on the way
// may shrink (min-w-0), and a long unbroken word may break (wrap-break-word, which the
// dialog body sets once and every descendant inherits).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../test/milestoneFixtures';
import { leftover, signOffIssue } from '../../../test/signOffFixtures';
import type { MarkDoneCheck, MilestoneAcView, MilestoneListItem } from '../../../api/milestones';

const AC4 = 'mindset-prod/memex-building-itself/specs/spec-608/acs/ac-4';

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  fetchMilestone: vi.fn(),
  fetchMarkDoneCheck: vi.fn(),
}));
vi.mock('../../../api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/milestones')>()),
  ...api,
}));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-pat', name: 'Pat Example' } }) }));
vi.mock('../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));

import { MilestonePauseDialog } from './pause/MilestonePauseDialog';
import { RowPauseDialog } from './pause/RowPauseDialog';
import { MarkDoneDialog } from './signoff/MarkDoneDialog';
import { StageReasonDialog } from './stage/StageReasonDialog';
import { MoveSpecDialog, WontDoDialog } from './signoff/LeftoverDialogs';
import { ConvertToSpecDialog, WontFixDialog } from './signoff/IssueDialogs';
import { ConvertToTaskDialog } from './signoff/ConvertToTaskDialog';
import { MoveHereDialog } from './plan/specs/MoveHereDialog';
import { AddReasonDialog } from './progress/scope/AddReasonDialog';
import { CoversDialog } from './acceptance/CoversDialog';
import { AcceptDialog } from './acceptance/AcceptDialog';
import { ReviewAllDialog } from './acceptance/ReviewAllDialog';
import { SignOffIssues } from './signoff/SignOffIssues';

/** A title with an unbroken run no line can hold, then words. */
const LONG = `Lanterns${'x'.repeat(160)} across every depot, county and harbour in the whole northern region`;
const LONG_MILESTONE = `Northwind${'y'.repeat(160)} launch for the depots`;

const CUTS = /(^|\s)(truncate|line-clamp-\S+|whitespace-nowrap|text-ellipsis|text-nowrap)(\s|$)/;

/** From `el` up to its dialog (or `stop`): no one-line cut, flex items may shrink, and long words break. */
function expectWraps(el: HTMLElement, stop?: HTMLElement) {
  let breaks = false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    expect(node.className, `"${node.tagName.toLowerCase()}.${node.className}" must not cut text to one line`).not.toMatch(CUTS);
    if (/(^|\s)wrap-break-word(\s|$)/.test(node.className)) breaks = true;
    const parent = node.parentElement;
    if (parent && /(^|\s)(inline-)?flex(\s|$)/.test(parent.className) && node !== el.closest('[role="dialog"]')) {
      expect(node.className, `flex item "${node.tagName.toLowerCase()}" holding reader text needs min-w-0`).toMatch(
        /(^|\s)min-w-0(\s|$)/,
      );
    }
    if (node === stop || node.getAttribute('role') === 'dialog') break;
  }
  expect(breaks, 'a long unbroken word must be allowed to break (wrap-break-word)').toBe(true);
}

const DEST = { handle: 'ms-4', title: LONG_MILESTONE, stage: 'sign_off' as const, tag: { id: 't-4', scope: 'milestone', value: 'northwind' } };

function listItem(n: number, title: string): MilestoneListItem {
  return {
    ...milestoneDetail({ id: `id-${n}`, handle: `ms-${n}`, title, stage: 'plan' }),
    position: n,
    tag: { id: `tag-${n}`, scope: 'milestone', value: `group-${n}` },
    specCounts: { draft: 0, specify: 0, build: 0, verify: 0, done: 0 },
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    done: null,
  } as MilestoneListItem;
}

const AC: MilestoneAcView = {
  id: 'mac-1',
  seq: 1,
  handle: 'ac-1',
  statement: LONG,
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
} as MilestoneAcView;

const noop = () => undefined;

beforeEach(() => {
  api.fetchMilestoneList.mockReset().mockResolvedValue({ stage: null, items: [listItem(7, LONG_MILESTONE)], doneCount: 0 });
  api.fetchMilestone.mockReset();
  api.fetchMarkDoneCheck.mockReset();
});

const dialog = () => screen.getByRole('dialog');
const title = () => within(dialog()).getByRole('heading', { level: 2 });

describe('spec-608 — milestone dialogs wrap what a person reads (ac-4)', () => {
  it('Pause milestone: the milestone title in the heading and every Spec title wrap', () => {
    tagAc(AC4);
    render(
      <MilestonePauseDialog
        mode="pause"
        milestone={{ handle: 'ms-4', title: LONG_MILESTONE }}
        offer={{ status: 'ready', specs: [{ handle: 'spec-12', title: LONG, phase: 'build', ticked: true }] }}
        onClose={noop}
        onDone={noop}
      />,
    );
    expect(title()).toHaveTextContent(LONG_MILESTONE);
    expectWraps(title());
    expectWraps(within(dialog()).getByText(LONG));
  });

  it('Pause from a Milestones row (RowPauseDialog): the Spec titles it loads wrap', async () => {
    tagAc(AC4);
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({
        stage: 'in_progress',
        startedAt: '2026-10-10T09:00:00.000Z',
        specs: [{ ...milestoneDetail().specs[0], handle: 'spec-12', title: LONG, phase: 'build' }],
      }),
    );
    render(<RowPauseDialog mode="pause" milestone={{ handle: 'ms-4', title: LONG_MILESTONE }} onClose={noop} onDone={noop} />);
    expectWraps(await within(dialog()).findByText(LONG));
    expectWraps(title());
  });

  it('Mark done: the milestone title in the heading wraps', async () => {
    tagAc(AC4);
    api.fetchMarkDoneCheck.mockResolvedValue({
      handle: 'ms-4',
      stage: 'sign_off',
      ready: true,
      specsNotDone: [],
      acsNotAccepted: [],
      warnings: { openIssues: [], noAcs: false },
      summary: [`${LONG} Done`],
      warningText: null,
      heldLines: [],
    } as MarkDoneCheck);
    render(<MarkDoneDialog milestone={{ handle: 'ms-4', title: LONG_MILESTONE }} onClose={noop} onDone={noop} />);
    expect(title()).toHaveTextContent(LONG_MILESTONE);
    expectWraps(title());
    expectWraps(await within(dialog()).findByText(`${LONG} Done`));
  });

  it('Reopen milestone: the milestone title in the heading wraps', () => {
    tagAc(AC4);
    render(<StageReasonDialog move="reopen" milestone={{ handle: 'ms-4', title: LONG_MILESTONE }} onClose={noop} onMoved={noop} />);
    expect(title()).toHaveTextContent(LONG_MILESTONE);
    expectWraps(title());
  });

  it("Won't do: the Spec title wraps", () => {
    tagAc(AC4);
    render(<WontDoDialog milestone={DEST} spec={leftover(12, 'build', { title: LONG })} onClose={noop} onSettled={noop} />);
    expectWraps(within(dialog()).getByText(LONG));
  });

  it('Move to another milestone: the Spec title and the milestone titles in the picker wrap', async () => {
    tagAc(AC4);
    const user = userEvent.setup();
    render(<MoveSpecDialog milestone={DEST} spec={leftover(12, 'build', { title: LONG })} onClose={noop} onSettled={noop} />);
    expectWraps(within(dialog()).getByText(LONG));
    await user.click(within(dialog()).getByRole('combobox'));
    const option = await within(dialog()).findByRole('option', { name: new RegExp(LONG_MILESTONE) });
    expectWraps(option);
  });

  it("Won't fix and Convert to Spec: the issue title wraps", async () => {
    tagAc(AC4);
    const issue = signOffIssue(3, 'spec-12', 'build', { title: LONG });
    const { unmount } = render(<WontFixDialog milestone={DEST} issue={issue} onClose={noop} onSettled={noop} />);
    expectWraps(within(dialog()).getByText(LONG));
    unmount();
    render(<ConvertToSpecDialog milestone={DEST} issue={issue} onClose={noop} onSettled={noop} />);
    expectWraps(within(dialog()).getByText(new RegExp(LONG)));
    await waitFor(() => expect(api.fetchMilestoneList).toHaveBeenCalled());
  });

  it('Convert to task: the issue title wraps', () => {
    tagAc(AC4);
    render(
      <ConvertToTaskDialog
        milestone={DEST}
        issue={signOffIssue(3, 'spec-12', 'build', { title: LONG })}
        pauseReason={LONG}
        onClose={noop}
        onSettled={noop}
        onConvertToSpec={noop}
      />,
    );
    expectWraps(within(dialog()).getAllByText(new RegExp(LONG))[0]);
  });

  it('Move here: the Spec and milestone titles wrap', () => {
    tagAc(AC4);
    render(
      <MoveHereDialog
        result={{ handle: 'spec-12', title: LONG, phase: 'build', milestone: { handle: 'ms-7', title: LONG_MILESTONE, archived: false }, action: 'move' }}
        onClose={noop}
        onMove={async () => undefined}
      />,
    );
    expectWraps(within(dialog()).getByText(new RegExp(LONG)));
  });

  it('Add a reason: what it is for wraps', () => {
    tagAc(AC4);
    render(<AddReasonDialog what={`spec-12 ${LONG} joined`} onClose={noop} onAdd={async () => undefined} />);
    expectWraps(within(dialog()).getByText(`spec-12 ${LONG} joined`));
  });

  it('Specs covering an AC: the statement and every Spec title wrap', () => {
    tagAc(AC4);
    render(
      <CoversDialog
        milestoneHandle="ms-4"
        ac={AC}
        specs={[{ handle: 'spec-12', title: LONG }]}
        onClose={noop}
        onStale={noop}
        onSaved={noop}
      />,
    );
    expectWraps(within(dialog()).getByText(LONG));
    expectWraps(within(dialog()).getByText(`spec-12 · ${LONG}`));
  });

  it('Accept an AC: the statement wraps', () => {
    tagAc(AC4);
    render(
      <MemoryRouter>
        <AcceptDialog milestoneHandle="ms-4" ac={AC} onClose={noop} onChanged={noop} onAccepted={noop} />
      </MemoryRouter>,
    );
    expectWraps(within(dialog()).getByText(LONG));
  });

  it('Review and accept: every AC statement wraps', () => {
    tagAc(AC4);
    render(<ReviewAllDialog milestoneHandle="ms-4" acs={[AC]} onClose={noop} onChanged={noop} />);
    expectWraps(within(dialog()).getByText(LONG));
  });

  it('Open issues on the Sign off view: an issue title wraps instead of cutting to one line', () => {
    tagAc(AC4);
    const issue = signOffIssue(3, 'spec-12', 'build', { title: LONG });
    render(<SignOffIssues issues={[issue]} canWrite onAct={noop} sectionRef={{ current: null }} />);
    const row = screen.getByTestId('signoff-issue-spec-12-issue-3');
    expectWraps(within(row).getByText(LONG), row);
  });
});
