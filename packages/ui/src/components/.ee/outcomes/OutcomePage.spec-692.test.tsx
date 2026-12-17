// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-5 — the hidden Outcome page against the shared read shape (OutcomePageRead),
// with the read mocked (the server read is t-4's).
//
//   ac-5  the measured behaviours in criterion order as steps, each with its count of
//         distinct subjects against its target and one line by day; a behaviour with no
//         events says so instead of showing zero; no measured behaviours explains itself;
//         any 404 from the read is the ordinary not-found.
//   ac-22 (t-4) beside each count of people, the events in the same window, so one person
//         twelve times and twelve people once each read differently; the daily table too.
//   issue-1 (t-4) the no-measures state hands the step to an agent with the Scaffold's
//         `set-outcome-measure` Prompt Button (std-34 cl-3, std-23).
// Untagged: loading, an error that is not a 404, the health line, the noindex directive.
//
// jsdom has no layout, so ResponsiveLine measures 0×0 and draws nothing: the mock hands
// the real props to nivo's fixed-size Line, so the SVG under test is nivo's own (the
// burn-up tests' pattern).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ComponentProps } from 'react';
import type { OutcomePageBehaviour, OutcomePageRead } from '@memex/shared';
import { NotFoundError } from '../../../api/errors';
import { BASE_SCAFFOLD, toButtonPrompt } from '@memex/shared';
import userEvent from '@testing-library/user-event';


vi.mock('@nivo/line', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nivo/line')>();
  return {
    ...actual,
    ResponsiveLine: (props: ComponentProps<typeof actual.ResponsiveLine>) => (
      <actual.Line {...props} width={640} height={112} animate={false} />
    ),
  };
});

const fetchOutcomePage = vi.fn<(ns: string, mx: string, handle: string, signal?: AbortSignal) => Promise<OutcomePageRead>>();
vi.mock('../../../api/.ee/outcomes/outcomePage', () => ({
  fetchOutcomePage: (...args: Parameters<typeof fetchOutcomePage>) => fetchOutcomePage(...args),
}));

import {
  OUTCOME_NO_EVENTS_TEXT,
  OUTCOME_NO_MEASURES_TEXT,
  OUTCOME_PAGE_CAVEAT,
  OUTCOME_PAGE_SUBTITLE,
  OutcomePage,
  SET_MEASURE_HANDOVER,
  SET_MEASURE_PROMPT_BUTTON_ID,
} from './OutcomePage';

const AC5 = 'mindset-prod/memex-building-itself/specs/spec-692/acs/ac-5';
const AC22 = 'mindset-prod/memex-building-itself/specs/spec-692/acs/ac-22';

// ── fixtures ────────────────────────────────────────────────────────────────

function series(start: string, counts: number[], events: number[] = counts) {
  const t0 = Date.parse(`${start}T00:00:00Z`);
  return counts.map((count, i) => ({ day: new Date(t0 + i * 86_400_000).toISOString().slice(0, 10), count, eventCount: events[i] ?? count }));
}

function behaviour(over: Partial<OutcomePageBehaviour>): OutcomePageBehaviour {
  return {
    handle: 'ac-1',
    seq: 1,
    statement: 'Signed up',
    eventKey: 'account.created',
    target: 100,
    windowDays: 28,
    count: 40,
    eventCount: 40,
    dailySeries: series('2026-12-01', [3, 5, 2, 8, 4]),
    lastEventAt: '2026-12-05T10:00:00.000Z',
    ...over,
  };
}

function read(over: Partial<OutcomePageRead> = {}): OutcomePageRead {
  return {
    outcome: { handle: 'ms-11', title: 'Simplified onboarding' },
    behaviours: [
      // Deliberately out of order: the page lists by criterion order (seq).
      behaviour({ handle: 'ac-3', seq: 3, statement: 'Agent connected', eventKey: 'mcp.connected', count: null, eventCount: null, dailySeries: series('2026-12-01', [0, 0, 0, 0, 0]), lastEventAt: null, target: 30, windowDays: 7 }),
      behaviour({ handle: 'ac-1', seq: 1, statement: 'Signed up', count: 120, eventCount: 150, target: 100, dailySeries: series('2026-12-01', [3, 5, 2, 8, 4], [3, 6, 2, 12, 4]) }),
      behaviour({ handle: 'ac-2', seq: 2, statement: 'Verified email', eventKey: 'auth.email_verified', count: 45, eventCount: 45, target: 90, windowDays: 14 }),
    ],
    health: {
      lastEventAt: '2026-12-05T10:00:00.000Z',
      refusalsLast24h: 7,
      recentRefusals: [
        { reason: 'unknown_event_key', eventKey: 'home.goal_selected', keyPrefix: 'mxo_ab12', hour: '2026-12-05T09:00:00.000Z', count: 5, firstSeenAt: '2026-12-05T09:01:00.000Z', lastSeenAt: '2026-12-05T09:40:00.000Z', sampleDetail: null },
        { reason: 'invalid_event', eventKey: 'account.created', keyPrefix: 'mxo_ab12', hour: '2026-12-05T08:00:00.000Z', count: 2, firstSeenAt: '2026-12-05T08:10:00.000Z', lastSeenAt: '2026-12-05T08:20:00.000Z', sampleDetail: 'subject is empty' },
      ],
    },
    ...over,
  };
}

function renderAt(path = '/acme/main/measured-outcomes/ms-11') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:namespace/:memex/measured-outcomes/:handle" element={<OutcomePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  fetchOutcomePage.mockReset();
});

// ── tests ───────────────────────────────────────────────────────────────────

describe('the hidden Outcome page (spec-692 t-5)', () => {
  it('reads the Outcome named in the address and shows its heading, subtitle and caveat', async () => {
    tagAc(AC5);
    fetchOutcomePage.mockResolvedValue(read());
    renderAt();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Simplified onboarding ms-11');
    expect(fetchOutcomePage).toHaveBeenCalledWith('acme', 'main', 'ms-11', expect.any(AbortSignal));
    expect(screen.getByText(OUTCOME_PAGE_SUBTITLE)).toBeInTheDocument();
    expect(screen.getByTestId('outcome-caveat')).toHaveTextContent(OUTCOME_PAGE_CAVEAT);
  });

  it('lists the measured behaviours in criterion order as numbered steps, each with its window', async () => {
    tagAc(AC5);
    fetchOutcomePage.mockResolvedValue(read());
    renderAt();
    const steps = await screen.findAllByTestId('outcome-step');
    expect(steps.map((s) => s.getAttribute('data-handle'))).toEqual(['ac-1', 'ac-2', 'ac-3']);
    expect(steps.map((s) => within(s).getByRole('heading', { level: 2 }).textContent)).toEqual([
      '1.Signed up',
      '2.Verified email',
      '3.Agent connected',
    ]);
    expect(steps.map((s) => within(s).getByTestId('outcome-step-window').textContent)).toEqual([
      'Last 28 days',
      'Last 14 days',
      'Last 7 days',
    ]);
  });

  it('shows each count of distinct subjects against its target, in words and as a bar', async () => {
    tagAc(AC5);
    fetchOutcomePage.mockResolvedValue(read());
    renderAt();
    const [first, second] = await screen.findAllByTestId('outcome-step');
    expect(within(first!).getByTestId('outcome-step-count-value')).toHaveTextContent('120');
    expect(within(first!).getByTestId('outcome-step-target')).toHaveTextContent('100');
    // Over target: said in words, not only by the bar's colour or length.
    expect(within(first!).getByText(/Target reached/)).toBeInTheDocument();
    const meter = within(second!).getByRole('meter');
    expect(meter).toHaveAccessibleName('45 of 90 target (50%)');
    expect(meter).toHaveAttribute('aria-valuenow', '45');
    expect(meter).toHaveAttribute('aria-valuemax', '90');
    expect(within(second!).queryByText(/Target reached/)).toBeNull();
  });

  it('draws one line by day per step with events, with a table of the same daily values', async () => {
    tagAc(AC5);
    fetchOutcomePage.mockResolvedValue(read());
    renderAt();
    const [first] = await screen.findAllByTestId('outcome-step');
    const figure = within(first!).getByTestId('outcome-daily-line');
    expect(figure).toHaveAccessibleName(/Signed up: distinct subjects by day from Dec 1 to Dec 5, highest 8, latest 4/);
    // nivo's own SVG: one series path for the line (plus its translucent area).
    expect(figure.querySelectorAll('svg path').length).toBeGreaterThan(0);
    const table = within(first!).getByTestId('outcome-step-daily-table');
    const rows = within(table).getAllByRole('row').slice(1);
    const cells = rows.map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));
    expect(cells).toEqual([
      ['2026-12-01', '3', '3'],
      ['2026-12-02', '5', '6'],
      ['2026-12-03', '2', '2'],
      ['2026-12-04', '8', '12'],
      ['2026-12-05', '4', '4'],
    ]);
  });

  it('a behaviour with no events says "No events yet" and never shows a zero, a bar or a line', async () => {
    tagAc(AC5);
    fetchOutcomePage.mockResolvedValue(read());
    renderAt();
    const steps = await screen.findAllByTestId('outcome-step');
    const empty = steps[2]!;
    expect(within(empty).getByTestId('outcome-step-no-events')).toHaveTextContent(`${OUTCOME_NO_EVENTS_TEXT} · target 30`);
    expect(within(empty).queryByTestId('outcome-step-count-value')).toBeNull();
    expect(within(empty).queryByRole('meter')).toBeNull();
    expect(within(empty).queryByTestId('outcome-daily-line')).toBeNull();
    expect(within(empty).queryByTestId('outcome-step-daily-table')).toBeNull();
    expect(within(empty).queryByText(/^0$/)).toBeNull();
  });

  it('shows the events in the window beside each count of people; the target stays on people (ac-22)', async () => {
    tagAc(AC22);
    fetchOutcomePage.mockResolvedValue(read());
    renderAt();
    const [first, second, third] = await screen.findAllByTestId('outcome-step');
    expect(within(first!).getByTestId('outcome-step-people-events')).toHaveTextContent('120 people · 150 events');
    expect(within(first!).getByTestId('outcome-step-target')).toHaveTextContent('100');
    expect(within(second!).getByTestId('outcome-step-people-events')).toHaveTextContent('45 people · 45 events');
    // No events: no people-and-events line, never "0 people".
    expect(within(third!).queryByTestId('outcome-step-people-events')).toBeNull();
  });

  it('one person twelve times reads as 1 person and 12 events; twelve people once each as 12 and 12 (ac-22)', async () => {
    tagAc(AC22);
    fetchOutcomePage.mockResolvedValue(
      read({
        behaviours: [
          behaviour({ handle: 'ac-1', seq: 1, count: 1, eventCount: 12, target: 10 }),
          behaviour({ handle: 'ac-2', seq: 2, statement: 'Verified email', eventKey: 'auth.email_verified', count: 12, eventCount: 12, target: 10 }),
        ],
      }),
    );
    renderAt();
    const [one, twelve] = await screen.findAllByTestId('outcome-step');
    expect(within(one!).getByTestId('outcome-step-people-events')).toHaveTextContent('1 person · 12 events');
    expect(within(one!).getByTestId('outcome-step-count-value')).toHaveTextContent('1');
    expect(within(twelve!).getByTestId('outcome-step-people-events')).toHaveTextContent('12 people · 12 events');
  });

  it('with nothing measured, offers the Scaffold prompt to set a measure, filled with this Outcome (issue-1)', async () => {
    fetchOutcomePage.mockResolvedValue(read({ behaviours: [] }));
    renderAt();
    const empty = await screen.findByTestId('outcome-no-measures');
    expect(within(empty).getByTestId('outcome-set-measure-helper')).toHaveTextContent(SET_MEASURE_HANDOVER);
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const label = BASE_SCAFFOLD.promptButtons.find((b) => b.id === SET_MEASURE_PROMPT_BUTTON_ID)!.label;
    await user.click(within(empty).getByRole('button', { name: label }));
    // spec-697: one line naming the Outcome; the Org's appends never reach the clipboard.
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).toBe(toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: SET_MEASURE_PROMPT_BUTTON_ID, context: { ms: copied.replace('Help me set the measures for ', '') } }));
    expect(copied).toMatch(/^Help me set the measures for ms-11( http:\/\/[^ ]+\/acme\/main\/milestones\/ms-11)?$/);
    expect(await screen.findByTestId('copy-prompt-line')).toHaveTextContent(copied);
  });

  it('an Outcome with no measured behaviours explains itself and lists no steps', async () => {
    tagAc(AC5);
    fetchOutcomePage.mockResolvedValue(read({ behaviours: [] }));
    renderAt();
    expect(await screen.findByTestId('outcome-no-measures')).toHaveTextContent(OUTCOME_NO_MEASURES_TEXT);
    expect(screen.queryAllByTestId('outcome-step')).toHaveLength(0);
    expect(screen.queryByTestId('outcome-caveat')).toBeNull();
  });

  it('any 404 from the read shows the ordinary not-found, naming nothing about the Outcome', async () => {
    tagAc(AC5);
    fetchOutcomePage.mockRejectedValue(new NotFoundError('Not found'));
    renderAt('/acme/main/measured-outcomes/ms-99');
    expect(await screen.findByTestId('outcome-page-not-found')).toHaveTextContent('Page not found');
    expect(screen.queryByTestId('outcome-page')).toBeNull();
    expect(document.body.textContent).not.toMatch(/ms-99|Outcome/);
  });

  it('shows loading until the read answers', async () => {
    let resolve!: (r: OutcomePageRead) => void;
    fetchOutcomePage.mockReturnValue(new Promise((r) => (resolve = r)));
    renderAt();
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    resolve(read());
    expect(await screen.findByTestId('outcome-page')).toBeInTheDocument();
  });

  it('an error that is not a 404 is shown with a retry, not as not-found', async () => {
    fetchOutcomePage.mockRejectedValueOnce(new Error('Server error')).mockResolvedValueOnce(read());
    renderAt();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Server error');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('outcome-page')).toBeInTheDocument();
  });

  it('the health line gives the last event, refusals in the last 24 hours and the latest reasons', async () => {
    fetchOutcomePage.mockResolvedValue(read());
    renderAt();
    const health = await screen.findByTestId('outcome-health');
    expect(health).toHaveTextContent('Last event received 5 Dec 2026, 10:00 UTC');
    expect(within(health).getByTestId('outcome-health-refusals')).toHaveTextContent('7 refusals in the last 24 hours');
    const reasons = within(health).getAllByRole('listitem').map((li) => li.textContent);
    expect(reasons).toEqual([
      'unknown_event_key for home.goal_selected · 5 events, last 5 Dec 2026, 09:40 UTC',
      'invalid_event for account.created · 2 events, last 5 Dec 2026, 08:20 UTC · subject is empty',
    ]);
  });

  it('with no event ever received the health line says so', async () => {
    fetchOutcomePage.mockResolvedValue(read({ health: { lastEventAt: null, refusalsLast24h: 1, recentRefusals: [] } }));
    renderAt();
    const health = await screen.findByTestId('outcome-health');
    expect(health).toHaveTextContent('No event received yet · 1 refusal in the last 24 hours');
  });

  it('carries the robots noindex directive while mounted', async () => {
    fetchOutcomePage.mockResolvedValue(read());
    const { unmount } = renderAt();
    await screen.findByTestId('outcome-page');
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
    unmount();
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });
});
