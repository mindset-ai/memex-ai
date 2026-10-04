import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { Decision, Issue, Task } from '../api/types';
import type { AcWithVerification } from '../api/acs';
import type { SpecViewModel } from './specViewModel';

// spec-578 t-9 — the done lens: the Spec's record, through today's DoneSummary.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

const api = vi.hoisted(() => ({
  fetchDocAssignees: vi.fn(async () => [{ userId: 'u2', name: 'An assignee', email: null }]),
  updateDocStatus: vi.fn(async () => ({})),
}));
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), ...api }));

import { DoneLens } from './DoneLens';
import { DoneSummary } from '../components/DoneSummary';

const decisions = [{ id: 'd1', seq: 1, title: 'D', status: 'resolved' }] as Decision[];
const tasks = [{ id: 't1', seq: 1, title: 'T', status: 'complete' }, { id: 't2', seq: 2, title: 'U', status: 'in_progress' }] as Task[];
const acs = [{ ac: { id: 'a1', seq: 1, status: 'active' }, verificationState: 'verified', tests: [{}], parents: [] }] as unknown as AcWithVerification[];
const issues = [{ id: 'i1', seq: 1, title: 'I', status: 'wont_fix' }, { id: 'i2', seq: 2, title: 'J', status: 'resolved' }] as Issue[];

function model(status: string): SpecViewModel {
  return {
    doc: {
      id: 'doc', handle: 'spec-7', title: 'A Spec', docType: 'spec', status,
      createdAt: '2026-09-01T00:00:00Z', statusChangedAt: '2026-09-20T00:00:00Z', sections: [], decisions: [], tasks: [],
      creator: { name: 'The creator', email: null },
    } as unknown as SpecViewModel['doc'],
    sections: [], qaReports: [], decisions, acs, tasks, issues, links: [], commentsByItemId: new Map(),
  };
}

function show(status: string, canWrite = true, onChanged = vi.fn(), onOpenLens = vi.fn()) {
  render(<DoneLens model={model(status)} canWrite={canWrite} onChanged={onChanged} onOpenLens={onOpenLens} />);
  return onChanged;
}

const rows = (root: HTMLElement) =>
  ['Timeline', 'Decisions', 'Tasks', 'Acceptance', 'Issues', 'People'].map(
    (label) => within(root).getByText(label).parentElement!.textContent,
  );

beforeEach(() => vi.clearAllMocks());

describe('spec-578 ac-26: the done lens is the Spec\'s record, as DoneSummary shows it', () => {
  it('renders no map, and the six rows with the values DoneSummary computes for the same data', async () => {
    tagAc(`${AC}/ac-26`);
    show('done');
    expect(screen.queryAllByTestId('map-node')).toHaveLength(0);
    const lens = screen.getByTestId('done-lens');
    await waitFor(() => expect(within(lens).getByText('People').parentElement).toHaveTextContent('An assignee'));
    const m = model('done');
    const { container } = render(
      <DoneSummary doc={m.doc} decisions={decisions} tasks={tasks} acs={acs} issues={issues}
        people={[{ userId: 'u2', name: 'An assignee', email: null }] as never} />,
    );
    expect(rows(lens)).toEqual(rows(container));
    expect(api.fetchDocAssignees).toHaveBeenCalledWith('doc');
  });

  it('reads as a preview while the Spec is not done, without Reopen', () => {
    tagAc(`${AC}/ac-26`);
    show('verify');
    const lens = screen.getByTestId('done-lens');
    expect(lens).toHaveTextContent('This spec will be completed');
    expect(within(lens).getByText('Tasks').parentElement).toHaveTextContent('1 completed · 1 not complete yet');
    expect(within(lens).getByText('Issues').parentElement).toHaveTextContent("2 raised · 1 resolved or converted · 1 won't fix");
    expect(screen.queryByTestId('done-reopen')).toBeNull();
  });

  it('once done, a reader with write access can reopen it, through the tabbed page\'s call', async () => {
    tagAc(`${AC}/ac-26`);
    const onChanged = show('done');
    expect(screen.getByTestId('done-lens')).toHaveTextContent(/This spec was completed on/);
    fireEvent.click(screen.getByTestId('done-reopen'));
    fireEvent.change(screen.getByTestId('done-reopen-reason'), { target: { value: 'A gap' } });
    fireEvent.click(screen.getByTestId('done-reopen-yes'));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'verify', 'A gap'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('a read-only reader of a done Spec is offered no Reopen', () => {
    tagAc(`${AC}/ac-26`);
    show('done', false);
    expect(screen.queryByTestId('done-reopen')).toBeNull();
  });
});

describe('spec-578 ac-52: the done lens wears the prototype\'s record (t-14)', () => {
  it('an open, centred record: a headline in the display face, SUMMARY in small caps, act-style buttons', () => {
    tagAc(`${AC}/ac-52`);
    show('verify');
    const summary = screen.getByTestId('done-summary');
    expect(summary).toHaveClass('done-reading');
    expect(within(summary).getByText(/This spec will be completed/)).toHaveClass('font-game');
    expect(within(summary).getByRole('heading', { name: 'Summary' })).toHaveClass('map-colhead');
    expect(screen.getByTestId('done-read-spec')).toHaveClass('verify-chip');
  });

  it('once done, Reopen is an act-style button too', () => {
    tagAc(`${AC}/ac-52`);
    show('done');
    expect(screen.getByTestId('done-reopen')).toHaveClass('verify-chip');
  });
});

// The preview's wording and where Reopen is offered are the done lens's behaviour
// (ac-26), not its styling — kept apart so ac-52 rests on styling alone (#776 review).
describe('spec-578 ac-26: the done lens says what a preview is, and when Reopen comes', () => {
  it('a preview explains itself and says Reopen appears once the Spec is done', () => {
    tagAc(`${AC}/ac-26`);
    show('verify');
    const summary = screen.getByTestId('done-summary');
    expect(summary).toHaveTextContent('A preview — spec-7 is still in Verify. The record below fills in as it closes.');
    expect(summary).toHaveTextContent('Reopen appears once the Spec is done.');
  });

  it('once done, neither the preview line nor the Reopen note shows', () => {
    tagAc(`${AC}/ac-26`);
    show('done');
    const summary = screen.getByTestId('done-summary');
    expect(summary).not.toHaveTextContent('A preview');
    expect(summary).not.toHaveTextContent('Reopen appears once');
  });
});

describe('spec-578 t-14: the done lens\'s buttons open the lens that reads it', () => {
  it('"Read the spec" opens Specify and "QA report" opens Verify, unfolding nothing below', () => {
    tagAc(`${AC}/ac-52`);
    const onOpenLens = vi.fn();
    const m = model('verify');
    m.doc = { ...m.doc, sections: [{ id: 'q1', seq: 9, sectionType: 'qa_report', title: 'QA Report', content: 'Body.', createdAt: '2026-09-30T10:00:00Z' }] } as never;
    render(<DoneLens model={m} canWrite onChanged={vi.fn()} onOpenLens={onOpenLens} />);
    fireEvent.click(screen.getByTestId('done-read-spec'));
    expect(onOpenLens).toHaveBeenLastCalledWith('specify');
    fireEvent.click(screen.getByTestId('done-qa-report'));
    expect(onOpenLens).toHaveBeenLastCalledWith('verify');
    expect(screen.queryByTestId('done-read-spec-body')).toBeNull();
    expect(screen.queryByTestId('done-qa-report-body')).toBeNull();
    expect(screen.getByTestId('done-read-spec')).not.toHaveAttribute('aria-expanded');
  });
});
