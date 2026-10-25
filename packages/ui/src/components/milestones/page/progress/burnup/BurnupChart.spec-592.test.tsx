// spec-592 t-7 — the burn-up chart on the In progress page (Design & UX § Burn-up; dec-1).
//
//   ac-1   a milestone in progress shows Specs in scope, Reached Verify and Done against the
//          target date, with the original plan and the scope drops marked.
//   ac-7   the three lines are drawn in std-27's palette from useChartPalette(): Specs in
//          scope in the accent, dashed; Reached Verify in phase.verify; Done in phase.done,
//          in both light and dark themes.
//   ac-30  no Spec in scope on any day → the explanatory empty state, no axes.
// Untagged: the Start-day state (one point and the target line), paused intervals with
// their reason, no overdue mark, and a far target that keeps the axis readable.
//
// jsdom has no layout, so ResponsiveLine measures 0×0 and draws nothing: the mock hands
// the real props to nivo's fixed-size Line, so the SVG under test is nivo's own.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ComponentProps } from 'react';
import type { MilestoneBurnup, MilestoneBurnupPoint } from '../../../../../api/milestones';
import { ThemeProvider } from '../../../../ThemeContext';
import { CHART_PALETTES } from '../../../../insights/theme';

vi.mock('@nivo/line', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nivo/line')>();
  return {
    ...actual,
    ResponsiveLine: (props: ComponentProps<typeof actual.ResponsiveLine>) => (
      <actual.Line {...props} width={720} height={280} animate={false} />
    ),
  };
});

import { BurnupChart } from './BurnupChart';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

// ── fixtures ────────────────────────────────────────────────────────────────

function days(start: string, counts: Array<[number, number, number]>): MilestoneBurnupPoint[] {
  const t0 = Date.parse(`${start}T00:00:00Z`);
  return counts.map(([inScope, reachedVerify, done], i) => ({
    date: new Date(t0 + i * 86_400_000).toISOString().slice(0, 10),
    inScope,
    reachedVerify,
    done,
  }));
}

/** Started 10 Oct with 8 planned; today 20 Oct; target 30 Oct. One drop, one pause. */
function burnup(overrides: Partial<MilestoneBurnup> = {}): MilestoneBurnup {
  const points = days('2026-10-10', [
    [8, 0, 0],
    [8, 1, 0],
    [9, 2, 1],
    [9, 3, 1],
    [8, 3, 2],
    [9, 4, 2],
    [9, 5, 3],
    [9, 5, 3],
    [9, 6, 4],
    [9, 6, 5],
    [9, 7, 5],
  ]);
  const last = points[points.length - 1];
  return {
    handle: 'ms-4',
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    doneAt: null,
    until: '2026-10-20T12:00:00.000Z',
    range: { start: '2026-10-10', end: '2026-10-30', today: '2026-10-20' },
    originalPlan: { date: '2026-10-10', specCount: 8, targetDate: '2026-10-30' },
    target: { date: '2026-10-30', daysToTarget: 10 },
    points,
    current: { inScope: last.inScope, reachedVerify: last.reachedVerify, done: last.done },
    empty: false,
    drops: [
      {
        date: '2026-10-14',
        count: 1,
        specs: [
          {
            handle: 'spec-441',
            title: 'Offline drafts',
            kind: 'left',
            at: '2026-10-14T10:00:00.000Z',
            reason: 'Moved to the summer release',
            byName: 'Bo Tamsin',
          },
        ],
      },
    ],
    pauses: [
      {
        from: '2026-10-16T08:00:00.000Z',
        to: '2026-10-18T08:00:00.000Z',
        fromDate: '2026-10-16',
        toDate: '2026-10-18',
        days: 2,
        reason: 'Waiting on the vendor contract',
        byName: 'Ada Quill',
        unpauseReason: 'Contract signed',
        unpausedByName: 'Cy Ferrow',
      },
    ],
    ...overrides,
  };
}

const startDay = (): MilestoneBurnup => {
  const points = days('2026-10-20', [[3, 0, 0]]);
  return burnup({
    startedAt: '2026-10-20T09:00:00.000Z',
    until: '2026-10-20T12:00:00.000Z',
    range: { start: '2026-10-20', end: '2026-10-30', today: '2026-10-20' },
    originalPlan: { date: '2026-10-20', specCount: 3, targetDate: '2026-10-30' },
    points,
    current: { inScope: 3, reachedVerify: 0, done: 0 },
    drops: [],
    pauses: [],
  });
};

function renderChart(data: MilestoneBurnup, theme?: 'light' | 'dark') {
  if (!theme) return render(<BurnupChart burnup={data} />);
  window.localStorage.setItem('memex-theme', theme);
  return render(
    <ThemeProvider>
      <BurnupChart burnup={data} />
    </ThemeProvider>,
  );
}

const line = (series: string) =>
  screen.getByTestId('milestone-burnup-chart').querySelector(`[data-testid="milestone-burnup-line"][data-series="${series}"]`);

beforeEach(() => {
  window.localStorage.clear();
});

// ── ac-7: the palette, both themes ──────────────────────────────────────────

describe('the three lines in the shared palette (ac-7)', () => {
  for (const theme of ['dark', 'light'] as const) {
    it(`draws scope in the accent (dashed), Reached Verify in phase.verify and Done in phase.done — ${theme}`, () => {
      tagAc(AC(7));
      renderChart(burnup(), theme);
      const palette = CHART_PALETTES[theme];

      const scope = line('scope');
      expect(scope).not.toBeNull();
      expect(scope).toHaveAttribute('stroke', palette.accent);
      expect(scope?.getAttribute('stroke-dasharray')).toBeTruthy();
      expect(line('verify')).toHaveAttribute('stroke', palette.phase.verify);
      expect(line('verify')?.getAttribute('stroke-dasharray')).toBeFalsy();
      expect(line('done')).toHaveAttribute('stroke', palette.phase.done);
      expect(line('done')?.getAttribute('stroke-dasharray')).toBeFalsy();

      // The legend's swatches are the same three palette colours.
      const legend = screen.getByTestId('milestone-burnup-legend');
      const swatch = (series: string) =>
        within(legend)
          .getAllByTestId('milestone-burnup-legend-item')
          .find((el) => el.dataset.series === series)
          ?.querySelector('[data-testid="milestone-burnup-legend-swatch"]') as HTMLElement;
      expect(swatch('scope').style.borderTopColor).toBe(hexToRgb(palette.accent));
      expect(swatch('scope').style.borderTopStyle).toBe('dashed');
      expect(swatch('verify').style.borderTopColor).toBe(hexToRgb(palette.phase.verify));
      expect(swatch('done').style.borderTopColor).toBe(hexToRgb(palette.phase.done));
    });
  }

  it('fills under Done only, translucent, in the done colour', () => {
    tagAc(AC(7));
    renderChart(burnup(), 'dark');
    const areas = screen.getByTestId('milestone-burnup-chart').querySelectorAll('[data-testid="milestone-burnup-done-area"]');
    expect(areas).toHaveLength(1);
    const area = areas[0];
    expect(area).toHaveAttribute('fill', CHART_PALETTES.dark.phase.done);
    const opacity = Number(area.getAttribute('fill-opacity'));
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(0.5);
  });
});

function hexToRgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

// ── ac-1: the chart, its legend, summary and marks ─────────────────────────

describe('the burn-up of an In progress milestone (ac-1)', () => {
  it('sums the chart up in its accessible name and lays the legend under it', () => {
    tagAc(AC(1));
    renderChart(burnup());
    const chart = screen.getByRole('figure', { name: '9 Specs in scope, 7 reached Verify, 5 Done, target 30 Oct' });
    expect(chart).toHaveAttribute('data-testid', 'milestone-burnup-chart');
    const legend = screen.getByTestId('milestone-burnup-legend');
    expect(within(legend).getAllByTestId('milestone-burnup-legend-item').map((el) => el.textContent)).toEqual([
      'Specs in scope',
      'Reached Verify',
      'Done',
    ]);
    expect(chart.compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('marks the original plan at Start', () => {
    tagAc(AC(1));
    renderChart(burnup());
    const mark = screen.getByTestId('milestone-burnup-original-plan');
    expect(mark).toHaveTextContent('Original plan: 8 Specs');
    expect(mark.querySelector('circle')).not.toBeNull();
  });

  it('draws the target as a dashed vertical line labelled Target', () => {
    tagAc(AC(1));
    renderChart(burnup());
    const target = screen.getByTestId('milestone-burnup-target');
    expect(target).toHaveTextContent('Target');
    const rule = target.querySelector('line');
    expect(rule?.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(rule?.getAttribute('x1')).toBe(rule?.getAttribute('x2'));
  });

  it("ticks each scope drop with −N, its Specs and reasons in the tooltip", () => {
    tagAc(AC(1));
    renderChart(burnup());
    const drops = screen.getAllByTestId('milestone-burnup-drop');
    expect(drops).toHaveLength(1);
    expect(drops[0]).toHaveTextContent('−1');
    expect(drops[0]).toHaveAttribute('data-date', '2026-10-14');
    expect(screen.queryByTestId('milestone-burnup-tooltip')).toBeNull();

    fireEvent.mouseEnter(drops[0]);
    const tip = screen.getByTestId('milestone-burnup-tooltip');
    expect(tip).toHaveTextContent('14 Oct');
    expect(tip).toHaveTextContent('1 Spec left scope');
    expect(tip).toHaveTextContent('spec-441 Offline drafts');
    expect(tip).toHaveTextContent('Moved to the summer release');
    fireEvent.mouseLeave(drops[0]);
    expect(screen.queryByTestId('milestone-burnup-tooltip')).toBeNull();

    // Keyboard reaches the same words.
    fireEvent.focus(drops[0]);
    expect(screen.getByTestId('milestone-burnup-tooltip')).toHaveTextContent('Moved to the summer release');
  });

  it('says so when a dropped Spec has no reason yet, and names an archived one', () => {
    tagAc(AC(1));
    renderChart(
      burnup({
        drops: [
          {
            date: '2026-10-14',
            count: 2,
            specs: [
              { handle: 'spec-441', title: null, kind: 'left', at: '2026-10-14T10:00:00.000Z', reason: null, byName: null },
              { handle: 'spec-442', title: 'Search', kind: 'archived', at: '2026-10-14T11:00:00.000Z', reason: 'Duplicate', byName: 'Bo Tamsin' },
            ],
          },
        ],
      }),
    );
    const drop = screen.getByTestId('milestone-burnup-drop');
    expect(drop).toHaveTextContent('−2');
    fireEvent.mouseEnter(drop);
    const tip = screen.getByTestId('milestone-burnup-tooltip');
    expect(tip).toHaveTextContent('2 Specs left scope');
    expect(tip).toHaveTextContent('spec-441 left · no reason given yet');
    expect(tip).toHaveTextContent('spec-442 Search archived · Duplicate');
  });
});

// ── paused intervals ────────────────────────────────────────────────────────

describe('paused intervals', () => {
  it('shades each pause, labelled Paused, with its reason in the tooltip', () => {
    renderChart(burnup());
    const pauses = screen.getAllByTestId('milestone-burnup-pause');
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toHaveTextContent('Paused');
    // The shading sits under the lines; the label on top carries the tooltip.
    const shades = screen.getAllByTestId('milestone-burnup-pause-shade');
    expect(shades).toHaveLength(1);
    expect(shades[0].tagName.toLowerCase()).toBe('rect');
    expect(Number(shades[0].getAttribute('width'))).toBeGreaterThan(0);

    fireEvent.mouseEnter(pauses[0]);
    const tip = screen.getByTestId('milestone-burnup-tooltip');
    expect(tip).toHaveTextContent('Paused 16 Oct – 18 Oct');
    expect(tip).toHaveTextContent('Ada Quill: Waiting on the vendor contract');
    expect(tip).toHaveTextContent('Unpaused by Cy Ferrow: Contract signed');
  });

  it('says a pause still open runs to now', () => {
    renderChart(
      burnup({
        pauses: [
          {
            from: '2026-10-18T08:00:00.000Z',
            to: null,
            fromDate: '2026-10-18',
            toDate: '2026-10-20',
            days: 2.2,
            reason: 'Holiday freeze',
            byName: 'Ada Quill',
            unpauseReason: null,
            unpausedByName: null,
          },
        ],
      }),
    );
    fireEvent.mouseEnter(screen.getByTestId('milestone-burnup-pause'));
    const tip = screen.getByTestId('milestone-burnup-tooltip');
    expect(tip).toHaveTextContent('Paused since 18 Oct');
    expect(tip).toHaveTextContent('Ada Quill: Holiday freeze');
    expect(tip).not.toHaveTextContent('Unpaused');
  });
});

// ── no overdue mark ─────────────────────────────────────────────────────────

describe('a target already passed', () => {
  it('draws the Target line where it fell and no overdue mark of its own', () => {
    renderChart(
      burnup({
        range: { start: '2026-10-10', end: '2026-10-20', today: '2026-10-20' },
        target: { date: '2026-10-15', daysToTarget: -5 },
      }),
    );
    expect(screen.getByTestId('milestone-burnup-target')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-burnup-overdue')).toBeNull();
    expect(screen.getByTestId('milestone-burnup-chart').textContent).not.toMatch(/overdue/i);
    expect(screen.getByRole('figure').getAttribute('aria-label')).toBe(
      '9 Specs in scope, 7 reached Verify, 5 Done, target 15 Oct',
    );
  });
});

// ── Start day ───────────────────────────────────────────────────────────────

describe('on the Start day', () => {
  it('shows the single point and the target line', () => {
    renderChart(startDay());
    const chart = screen.getByTestId('milestone-burnup-chart');
    // One point: a dot per series, no line to draw.
    for (const series of ['scope', 'verify', 'done']) {
      const mark = chart.querySelector(`[data-testid="milestone-burnup-point"][data-series="${series}"]`);
      expect(mark, series).not.toBeNull();
    }
    expect(chart.querySelectorAll('[data-testid="milestone-burnup-line"]')).toHaveLength(0);
    expect(screen.getByTestId('milestone-burnup-target')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-burnup-original-plan')).toHaveTextContent('Original plan: 3 Specs');
    expect(chart.getAttribute('aria-label')).toBe('3 Specs in scope, 0 reached Verify, 0 Done, target 30 Oct');
  });

  it('still draws when Start, today and the target are the same day', () => {
    renderChart(
      burnup({
        ...startDay(),
        range: { start: '2026-10-20', end: '2026-10-20', today: '2026-10-20' },
        target: { date: '2026-10-20', daysToTarget: 0 },
      }),
    );
    expect(screen.getByTestId('milestone-burnup-target')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-burnup-chart').querySelector('[data-testid="milestone-burnup-point"]')).not.toBeNull();
  });
});

// ── a far target ────────────────────────────────────────────────────────────

describe('a target years away', () => {
  it('keeps the axis to a handful of ticks, naming the year', () => {
    renderChart(
      burnup({
        range: { start: '2026-10-10', end: '2099-12-31', today: '2026-10-20' },
        target: { date: '2099-12-31', daysToTarget: 26_000 },
      }),
    );
    const chart = screen.getByTestId('milestone-burnup-chart');
    const yearTicks = [...chart.querySelectorAll('svg text')].filter((t) => /\b20\d\d\b/.test(t.textContent ?? ''));
    expect(yearTicks.length).toBeGreaterThan(1);
    expect(yearTicks.length).toBeLessThanOrEqual(8);
    expect(chart.getAttribute('aria-label')).toBe('9 Specs in scope, 7 reached Verify, 5 Done, target 31 Dec 2099');
  });
});

// ── ac-30: empty ────────────────────────────────────────────────────────────

describe('no Spec in scope on any day (ac-30)', () => {
  it('shows the explanatory empty state and draws no axes', () => {
    tagAc(AC(30));
    const points = days('2026-10-10', [
      [0, 0, 0],
      [0, 0, 0],
    ]);
    renderChart(
      burnup({
        points,
        current: { inScope: 0, reachedVerify: 0, done: 0 },
        empty: true,
        drops: [],
        pauses: [],
      }),
    );
    expect(screen.getByTestId('milestone-burnup-empty')).toHaveTextContent(
      'No Specs in scope. The burn-up fills in as Specs join this milestone and move to Verify and Done.',
    );
    expect(screen.queryByTestId('milestone-burnup-chart')).toBeNull();
    expect(screen.queryByTestId('milestone-burnup-legend')).toBeNull();
    expect(document.querySelector('svg')).toBeNull();
  });
});
