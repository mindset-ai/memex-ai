import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocSection, Issue } from '../api/types';
import type { AcWithVerification } from '../api/acs';
import type { SpecViewModel } from './specViewModel';
import { phaseGateFacts } from '../components/PhaseDirective';

// spec-578 t-8 — the verify lens: the QA reports through a selector, the Spec's stats,
// and a "before done" callout only while something is left.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

// The stats are today's Stats tab, read from the insights API; their own tests pin them.
const stats = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock('../components/insights/StatsView', () => ({
  StatsView: (p: { specRef: string }) => {
    stats.props.push(p);
    return <div data-testid="spec-stats-view">stats for {p.specRef}</div>;
  },
}));

import { VerifyLens } from './VerifyLens';

const report = (id: string, n: number, title: string | null, content: string, createdAt: string) =>
  ({ id, seq: 10 + n, sectionType: n === 1 ? 'qa_report' : `qa_report-${n}`, title, content, createdAt }) as unknown as DocSection;
const ac = (id: string, seq: number, verificationState: string, status = 'active', supersessionProposed = false) =>
  ({ ac: { id, seq, status, statement: `Criterion ${seq}` }, verificationState, supersessionProposed, tests: [], parents: [] }) as unknown as AcWithVerification;
const issue = (id: string, seq: number, status: Issue['status']) => ({ id, seq, title: `Issue ${seq}`, status }) as Issue;

function model(extra: Partial<SpecViewModel> = {}): SpecViewModel {
  return {
    doc: { id: 'doc', handle: 'spec-7', title: 'A Spec', docType: 'spec', status: 'verify' } as unknown as SpecViewModel['doc'],
    sections: [], qaReports: [], decisions: [], acs: [], tasks: [], issues: [], links: [],
    commentsByItemId: new Map(),
    ...extra,
  };
}

// Stored oldest first, as the Spec stores sections; the lens must not trust that order.
const reports = [
  report('r1', 1, 'QA Report — t-1 design switch', 'First session body.', '2026-09-28T10:00:00Z'),
  report('r2', 2, 'QA Report', '## 1. Front-end\nThe map now shows every link. Then more.', '2026-09-29T10:00:00Z'),
  report('r3', 3, 'QA Report — t-3 view model', 'Third session body.', '2026-09-30T10:00:00Z'),
];

function show(m: SpecViewModel, onOpenOnMap = vi.fn()) {
  render(<VerifyLens model={m} onOpenOnMap={onOpenOnMap} />);
  return onOpenOnMap;
}

const options = () => within(screen.getByTestId('qa-report-selector')).getAllByRole('button');

beforeEach(() => {
  stats.props.length = 0;
});

describe('spec-578 ac-57: the verify lens reads the QA reports, newest first', () => {
  it('renders no map; lists the reports newest first, dated, and opens the newest in full', () => {
    tagAc(`${AC}/ac-57`);
    show(model({ qaReports: reports }));
    expect(screen.queryAllByTestId('map-node')).toHaveLength(0);
    const labels = options().map((b) => b.textContent);
    expect(labels).toEqual([
      expect.stringMatching(/30 Sep.*QA Report — t-3 view model/),
      expect.stringMatching(/29 Sep.*The map now shows every link\./),
      expect.stringMatching(/28 Sep.*QA Report — t-1 design switch/),
    ]);
    expect(options()[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('qa-report-content')).toHaveTextContent('Third session body.');
  });

  it('selecting a report swaps the one read; older and newer step through them', () => {
    tagAc(`${AC}/ac-57`);
    show(model({ qaReports: reports }));
    fireEvent.click(options()[2]);
    expect(screen.getByTestId('qa-report-content')).toHaveTextContent('First session body.');
    expect(screen.getByRole('button', { name: /older/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /newer/i }));
    expect(screen.getByTestId('qa-report-content')).toHaveTextContent('The map now shows every link.');
    fireEvent.click(screen.getByRole('button', { name: /newer/i }));
    expect(screen.getByTestId('qa-report-content')).toHaveTextContent('Third session body.');
    expect(screen.getByRole('button', { name: /newer/i })).toBeDisabled();
  });

  it('a new report arriving keeps the one being read selected (spec-578 t-11, ac-9)', () => {
    tagAc(`${AC}/ac-9`);
    const { rerender } = render(<VerifyLens model={model({ qaReports: reports })} onOpenOnMap={vi.fn()} />);
    fireEvent.click(options()[1]);
    expect(screen.getByTestId('qa-report-content')).toHaveTextContent('The map now shows every link.');
    const newer = report('r4', 4, 'QA Report — t-4 shell', 'Fourth session body.', '2026-10-01T10:00:00Z');
    rerender(<VerifyLens model={model({ qaReports: [...reports, newer] })} onOpenOnMap={vi.fn()} />);
    expect(options()).toHaveLength(4);
    expect(screen.getByTestId('qa-report-content')).toHaveTextContent('The map now shows every link.');
  });

  it('says so when no report exists yet, in the tabbed page\'s words', () => {
    tagAc(`${AC}/ac-57`);
    show(model());
    expect(screen.getByText(/No QA report yet — generated when build hands off to verify/)).toBeInTheDocument();
    expect(screen.queryByTestId('qa-report-selector')).toBeNull();
  });

  it("leaves the Spec's stats to the Stats level (t-14)", () => {
    tagAc(`${AC}/ac-57`);
    show(model({ qaReports: reports }));
    expect(screen.queryByTestId('spec-stats-view')).toBeNull();
    expect(stats.props).toEqual([]);
  });
});

describe('spec-578 ac-57: the "before done" callout, only while something is left', () => {
  it('is absent when every active AC is verified, no proposal is open and no issue is open', () => {
    tagAc(`${AC}/ac-57`);
    show(model({
      acs: [ac('a1', 1, 'verified'), ac('a4', 4, 'untested', 'superseded')],
      issues: [issue('i1', 1, 'resolved'), issue('i2', 2, 'wont_fix'), issue('i3', 3, 'converted')],
    }));
    expect(screen.queryByTestId('before-done-callout')).toBeNull();
  });

  it('lists exactly the ACs the gate line counts as unverified, with their state (#758 review M2)', () => {
    tagAc(`${AC}/ac-57`);
    // ac-55 (issue-5): accepted and stale ACs no longer block done, so they are not listed.
    tagAc(`${AC}/ac-55`);
    const acs = [
      ac('a1', 1, 'verified'), ac('a2', 2, 'untested'), ac('a3', 3, 'failing'),
      ac('a5', 5, 'stale'), ac('a6', 6, 'accepted'), ac('a7', 7, 'untested', 'superseded'),
    ];
    const onOpenOnMap = show(model({ acs }));
    const items = within(screen.getByTestId('before-done-acs')).getAllByRole('button');
    expect(items).toHaveLength(phaseGateFacts({ phase: 'verify', narrativeLastConsolidatedAt: null, decisions: [], acs, tasks: [] }).unverifiedAcCount);
    expect(items.map((b) => b.getAttribute('aria-label'))).toEqual([
      'ac-2 · untested', 'ac-3 · failing',
    ]);
    fireEvent.click(items[1]);
    expect(onOpenOnMap).toHaveBeenCalledWith('a3');
  });

  it('names an open supersession proposal even when every AC is verified (#758 review M1)', () => {
    tagAc(`${AC}/ac-57`);
    const onOpenOnMap = show(model({ acs: [ac('a1', 1, 'verified', 'active', true), ac('a2', 2, 'verified')] }));
    const callout = screen.getByTestId('before-done-callout');
    const items = within(screen.getByTestId('before-done-proposals')).getAllByRole('button');
    expect(items.map((b) => b.getAttribute('aria-label'))).toEqual(['ac-1 · open supersession proposal']);
    expect(callout).not.toHaveTextContent(/ac-2/);
    expect(callout).toHaveTextContent('1 AC with an open proposal');
    fireEvent.click(items[0]);
    expect(onOpenOnMap).toHaveBeenCalledWith('a1');
  });

  it("lists the open issues apart, as not blocking done", () => {
    tagAc(`${AC}/ac-57`);
    const onOpenOnMap = show(model({ acs: [ac('a1', 1, 'verified')], issues: [issue('i1', 1, 'open'), issue('i2', 2, 'resolved')] }));
    expect(screen.getByTestId('before-done-callout')).toHaveTextContent(/1 open issue \(issues don.t block done\)/);
    const items = within(screen.getByTestId('before-done-issues')).getAllByRole('button');
    expect(items.map((b) => b.getAttribute('aria-label'))).toEqual(['issue-1 · Issue 1']);
    fireEvent.click(items[0]);
    expect(onOpenOnMap).toHaveBeenCalledWith('i1');
  });
});

describe('spec-578 ac-52: the verify lens wears the prototype\'s design (t-14)', () => {
  it('the callout sums what is left, then one chip per item, wearing the map\'s glyph', () => {
    tagAc(`${AC}/ac-52`);
    show(model({
      acs: [ac('a2', 2, 'untested'), ac('a3', 3, 'untested'), ac('a4', 4, 'failing')],
      issues: [issue('i1', 1, 'open'), issue('i2', 2, 'open')],
    }));
    const callout = screen.getByTestId('before-done-callout');
    expect(callout).toHaveTextContent(/Before done:\s*2 untested ACs · 1 failing AC · 2 open issues/);
    const chip = within(callout).getByRole('button', { name: 'ac-4 · failing' });
    expect(chip).toHaveClass('verify-chip');
    expect(chip.querySelector('svg[data-glyph]')).toHaveAttribute('data-shape', 'circle');
    expect(chip.querySelector('[data-fill]')).toHaveAttribute('data-fill', 'blocking');
    expect(within(callout).getByRole('button', { name: /^issue-1/ }).querySelector('svg[data-glyph]')).toHaveAttribute('data-shape', 'triangle');
  });

  it('the report list is headed with its count; each entry is dated above its label', () => {
    tagAc(`${AC}/ac-52`);
    show(model({ qaReports: reports }));
    expect(screen.getByRole('heading', { name: 'QA reports · 3' })).toBeInTheDocument();
    const first = options()[0];
    expect(first.firstElementChild).toHaveAttribute('data-date');
    expect(within(screen.getByTestId('qa-report-reading')).getByRole('heading', { level: 3 })).toHaveTextContent('QA Report — t-3 view model');
    expect(screen.getByTestId('qa-report-meta')).toHaveTextContent('report 3 of 3');
  });
});

describe('spec-578 ac-57: an untitled report is labelled by its first sentence', () => {
  it('a real title is kept; a default or missing title gives the first prose sentence, or "QA report"', () => {
    tagAc(`${AC}/ac-57`);
    show(model({
      qaReports: [
        report('r4', 4, null, '**Bold** start, then the rest. Second.', '2026-10-01T10:00:00Z'),
        report('r5', 5, 'QA Report', '## Only a heading', '2026-10-01T11:00:00Z'),
        report('r6', 6, null, '---\n| PR | #758 |\n|---|---|\n```\ncode\n```\nThe real first line. Then more.', '2026-10-01T12:00:00Z'),
        report('r7', 7, null, '', '2026-10-01T13:00:00Z'),
      ],
    }));
    // #758 review L1: rules, table rows and code fences are skipped; a heading is the
    // fallback when there is no prose; "QA report" when there is nothing at all.
    expect(options().map((b) => b.querySelector('[data-label]')?.textContent)).toEqual([
      'QA report', 'The real first line.', 'Only a heading', 'Bold start, then the rest.',
    ]);
  });
});
