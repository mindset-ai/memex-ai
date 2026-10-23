// spec-591 t-13 — the milestone page's Done view, the record page (dec-9, dec-10;
// Design & UX § Done).
//
//   ac-6   the record: the headline and the sub-line, then one row per DONE_RECORD_ROW_LABELS
//          entry (Timeline, Scope, Descoped, Issues, Acceptance, People), each line exactly
//          as the server wrote it, including the Scope row's "Done before this milestone
//          started" line and the Descoped row's "Removed" lines (dec-15); then "What happens
//          now". The milestone's ACs are shown read-only.
//   ac-23  the Since Done callout: the server's line whenever anything changed after
//          done_at, nothing when nothing did. It blocks nothing.
//   ac-29  Reopen milestone, for a visitor who may write: a reason is required, and the
//          move is Done → Sign off through the REST client; the page reloads after it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { DONE_RECORD_ROW_LABELS } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  changeMilestoneStage: vi.fn(),
  addMilestoneAc: vi.fn(),
  editMilestoneAc: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import type { MilestoneAcView, MilestoneDoneView as DoneData } from '../../../../api/milestones';
import { milestoneDetail, milestoneDone } from '../../../../test/milestoneFixtures';
import { MilestoneDoneView } from './MilestoneDoneView';

// The server's words (services/milestones/text.ts), made-up people only (std-31).
const ROWS: DoneData['rows'] = {
  timeline: [
    'Started 10 Oct 2026 → done 24 Oct 2026',
    '14 days, 11 active · reopened once',
    'First marked done 20 Oct 2026',
    'Reopened 21 Oct 2026 by Ada Quill: the refund AC needed another look',
  ],
  scope: [
    'Original plan: 3 Specs · 1 AC · target 30 Oct 2026',
    'Added: spec-14',
    'Done before this milestone started, not counted: spec-10',
  ],
  descoped: [
    "spec-12 · Won't do: no longer needed for launch",
    'spec-13 · Moved to ms-5: follow-up work',
    'spec-15 · Removed: tagged by mistake',
  ],
  issues: ["issue-2 on spec-11 · Won't fix: cosmetic only", 'Left open: issue-3 on spec-11'],
  acceptance: ['ac-1: Refunds work end to end · Accepted with exception by Ada Quill, 23 Oct 2026: one P2 fixed'],
  people: ['Owner: Ada Quill', 'Built by: Bo Tamsin'],
};

const SUBLINE = "Original plan 3 · added 1 · delivered 2 · 1 won't do · 1 moved · 1 removed";
const HEADLINE = 'Spring launch delivered 24 Oct 2026, 6 days before target';

const AC_1: MilestoneAcView = {
  id: 'ac-id-1',
  seq: 1,
  handle: 'ac-1',
  statement: 'Refunds work end to end',
  status: 'accepted',
  acceptedBy: 'Ada Quill',
  acceptedAt: '2026-10-23T09:00:00.000Z',
  note: null,
  exception: 'one P2 fixed',
  acceptance: 'accepted_with_exception',
  acceptanceLabel: 'Accepted with exception',
  coveringSpecs: [],
  evidence: [],
  evidenceHidden: 0,
  evidenceLines: [],
  exceptionText: 'Exception: one P2 fixed',
};

function renderView(opts: { canWrite?: boolean; done?: Partial<DoneData> } = {}) {
  const onChanged = vi.fn();
  const done = milestoneDone({ headline: HEADLINE, subline: SUBLINE, rows: ROWS, ...opts.done });
  const milestone = milestoneDetail({ stage: 'done', doneAt: done.doneAt, done, acs: [AC_1] });
  render(
    <MemoryRouter>
      <MilestoneDoneView milestone={milestone} done={done} canWrite={opts.canWrite ?? true} onChanged={onChanged} />
    </MemoryRouter>,
  );
  return { onChanged };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('spec-591 t-13: the Done record', () => {
  it('shows the headline and the sub-line as the server wrote them (ac-6)', () => {
    tagAc(AC(6));
    renderView();
    expect(screen.getByRole('heading', { name: HEADLINE })).toBeInTheDocument();
    expect(screen.getByTestId('milestone-done-subline')).toHaveTextContent(SUBLINE);
  });

  it('shows every record row under its shared label, in order, with the server lines unchanged (ac-6)', () => {
    tagAc(AC(6));
    renderView();
    const record = screen.getByTestId('milestone-done-record');
    const rows = within(record).getAllByTestId('milestone-done-row');
    expect(rows.map((r) => r.dataset.row)).toEqual(DONE_RECORD_ROW_LABELS.map((l) => l.key));
    DONE_RECORD_ROW_LABELS.forEach(({ key, label }, i) => {
      expect(within(rows[i]).getByTestId('milestone-done-row-label')).toHaveTextContent(label);
      const lines = within(rows[i])
        .getAllByTestId('milestone-done-row-line')
        .map((l) => l.textContent);
      expect(lines).toEqual(ROWS[key]);
    });
  });

  it('shows the Done-before-Start line in Scope and the Removed lines in Descoped, as sent (ac-6)', () => {
    tagAc(AC(6));
    renderView();
    const row = (key: string) =>
      screen.getAllByTestId('milestone-done-row').find((r) => r.dataset.row === key) as HTMLElement;
    expect(within(row('scope')).getByText('Done before this milestone started, not counted: spec-10')).toBeInTheDocument();
    expect(within(row('descoped')).getByText('spec-15 · Removed: tagged by mistake')).toBeInTheDocument();
    expect(within(row('issues')).getByText('Left open: issue-3 on spec-11')).toBeInTheDocument();
  });

  it('labels the record and says what happens now, in the server words (ac-6)', () => {
    tagAc(AC(6));
    renderView();
    expect(screen.getByRole('heading', { name: 'Record' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What happens now' })).toBeInTheDocument();
    expect(screen.getByTestId('milestone-done-what-happens-now')).toHaveTextContent(
      'This milestone is on the Done tab of the Milestones page. Its tag stays on its Specs, so the board filter and this record keep working.',
    );
  });

  it('shows the milestone ACs read-only: no edit, no add (ac-6)', () => {
    tagAc(AC(6));
    renderView({ canWrite: true });
    const acs = screen.getByTestId('milestone-acs');
    expect(within(acs).getByText('Refunds work end to end')).toBeInTheDocument();
    expect(within(acs).queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(within(acs).queryByRole('button', { name: /add/i })).not.toBeInTheDocument();
  });
});

describe('spec-591 t-13: Since Done', () => {
  it('shows the server line when anything changed after done_at (ac-23)', () => {
    tagAc(AC(23));
    const text = 'Since Done: spec-11 reopened · issue-9 raised on spec-14';
    renderView({
      done: {
        sinceDone: {
          reopened: [{ spec: 'spec-11', at: '2026-10-25T09:00:00.000Z', reason: 'a regression', byName: 'Bo Tamsin' }],
          raised: [{ issue: 'issue-9', onSpec: 'spec-14', title: 'A late bug', at: '2026-10-26T09:00:00.000Z' }],
          total: 2,
          text,
        },
      },
    });
    const callout = screen.getByTestId('milestone-since-done');
    expect(callout).toHaveTextContent(text);
    // It never blocks anything: no action of its own.
    expect(within(callout).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows nothing when nothing changed since Done (ac-23)', () => {
    tagAc(AC(23));
    renderView();
    expect(screen.queryByTestId('milestone-since-done')).not.toBeInTheDocument();
  });

  it('comes after the record and "What happens now" (ac-23)', () => {
    tagAc(AC(23));
    renderView({
      done: { sinceDone: { reopened: [], raised: [], total: 1, text: 'Since Done: spec-11 reopened' } },
    });
    const now = screen.getByTestId('milestone-done-what-happens-now');
    const callout = screen.getByTestId('milestone-since-done');
    expect(now.compareDocumentPosition(callout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('spec-591 t-13: Reopen milestone', () => {
  it('is offered only to a visitor who may write (ac-29)', () => {
    tagAc(AC(29));
    renderView({ canWrite: false });
    expect(screen.queryByRole('button', { name: 'Reopen milestone' })).not.toBeInTheDocument();
  });

  it('needs a reason, then moves Done → Sign off and reloads the milestone (ac-29)', async () => {
    tagAc(AC(29));
    const user = userEvent.setup();
    api.changeMilestoneStage.mockResolvedValueOnce({
      id: 'id-4',
      handle: 'ms-4',
      from: 'done',
      to: 'sign_off',
      reason: 'the refund AC needs another look',
      doneAt: null,
      doneRecord: null,
    });
    const { onChanged } = renderView();
    await user.click(screen.getByRole('button', { name: 'Reopen milestone' }));
    const dialog = screen.getByRole('dialog', { name: 'Reopen Spring launch' });

    await user.click(within(dialog).getByRole('button', { name: 'Reopen milestone' }));
    expect(api.changeMilestoneStage).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('Reason'), '  the refund AC needs another look ');
    await user.click(within(dialog).getByRole('button', { name: 'Reopen milestone' }));
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', 'sign_off', 'the refund AC needs another look');
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
