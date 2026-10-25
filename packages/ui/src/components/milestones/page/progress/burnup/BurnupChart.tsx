// spec-592 t-7 — the burn-up chart (Design & UX § Burn-up; dec-1, dec-4; ac-1, ac-7, ac-30).
// A `@nivo/line` chart on the shared theme and palette [per std-27]: Specs in scope in the
// accent, dashed; Reached Verify in phase.verify; Done in phase.done with a translucent
// fill under it; integer ticks; a themed day tooltip naming the three counts. The x-axis
// runs Start → the later of today and the target; days after today are empty (no
// forecast — phase 1 shows facts). The marks (original plan, Target, scope drops, pauses)
// are burnupLayers.tsx's; the legend sits under the chart, and the figure's accessible
// name sums it up. A burn-up with no Spec in scope on any day draws no axes: it explains
// itself instead [per std-27 cl-12].
//
// Pure presentation of the route's reply: MilestoneBurnupPanel fetches it.

import { useCallback, useMemo, useState } from 'react';
import { ResponsiveLine, type SliceTooltipProps } from '@nivo/line';
import type { MilestoneBurnup } from '../../../../../api/milestones';
import { TOOLTIP_STYLE, insightsTheme, integerTicks, useChartPalette, type ChartPalette } from '../../../../insights/theme';
import { burnupLayers, domainEnd, type BurnupSeries, type BurnupSeriesKey, type MarkAnchor } from './burnupLayers';
import { burnupSummary, countWords, dateToDay, dayLabel, dayToDate, tickLabel, xTicks, type MarkWords } from './burnupText';

export const BURNUP_EMPTY_TEXT =
  'No Specs in scope. The burn-up fills in as Specs join this milestone and move to Verify and Done.';

const MARGIN = { top: 28, right: 24, bottom: 36, left: 40 };

interface SeriesLook {
  key: BurnupSeriesKey;
  label: string;
  color: string;
  dashed: boolean;
  field: 'inScope' | 'reachedVerify' | 'done';
}

/** The three series in legend order, coloured from the palette only (dec-1, std-49). */
function seriesLooks(palette: ChartPalette): SeriesLook[] {
  return [
    { key: 'scope', label: 'Specs in scope', color: palette.accent, dashed: true, field: 'inScope' },
    { key: 'verify', label: 'Reached Verify', color: palette.phase.verify, dashed: false, field: 'reachedVerify' },
    { key: 'done', label: 'Done', color: palette.phase.done, dashed: false, field: 'done' },
  ];
}

function toSeries(burnup: MilestoneBurnup, looks: SeriesLook[]): BurnupSeries[] {
  return looks.map((look) => ({
    id: look.label,
    key: look.key,
    color: look.color,
    dashed: look.dashed,
    data: burnup.points.map((p) => ({ x: dayToDate(p.date), y: p[look.field] })),
  }));
}

function yTicksOf(burnup: MilestoneBurnup): { ticks: number[]; max: number } {
  const top = Math.max(1, burnup.originalPlan.specCount, ...burnup.points.map((p) => p.inScope));
  const base = integerTicks(top);
  const last = base[base.length - 1];
  // integerTicks can stop below the top (9 → 0…8): add one step so the axis covers the line.
  const ticks = last >= top ? base : [...base, last + (base[1] - base[0])];
  return { ticks, max: ticks[ticks.length - 1] };
}

function Legend({ looks }: { looks: SeriesLook[] }) {
  return (
    <ul data-testid="milestone-burnup-legend" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-secondary">
      {looks.map((look) => (
        <li key={look.key} data-testid="milestone-burnup-legend-item" data-series={look.key} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            data-testid="milestone-burnup-legend-swatch"
            className="inline-block w-4"
            style={{ borderTopWidth: 2, borderTopStyle: look.dashed ? 'dashed' : 'solid', borderTopColor: look.color }}
          />
          {look.label}
        </li>
      ))}
    </ul>
  );
}

interface OpenMark {
  words: MarkWords;
  at: MarkAnchor;
}

function MarkTooltip({ mark }: { mark: OpenMark }) {
  return (
    <div
      role="tooltip"
      data-testid="milestone-burnup-tooltip"
      className="pointer-events-none absolute z-10 max-w-xs rounded-lg px-3 py-2 text-xs"
      style={{
        ...TOOLTIP_STYLE,
        left: MARGIN.left + mark.at.x,
        top: MARGIN.top + mark.at.y,
        transform: 'translate(-50%, calc(-100% - 8px))',
      }}
    >
      <div className="font-medium">{mark.words.title}</div>
      {mark.words.lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </div>
  );
}

function makeSliceTooltip(looks: SeriesLook[], today: string) {
  return function BurnupSliceTooltip({ slice }: SliceTooltipProps<BurnupSeries>) {
    const first = slice.points[0];
    if (!first) return null;
    const byLabel = new Map(slice.points.map((pt) => [String(pt.seriesId), Number(pt.data.y)]));
    const counts = {
      inScope: byLabel.get(looks[0].label) ?? 0,
      reachedVerify: byLabel.get(looks[1].label) ?? 0,
      done: byLabel.get(looks[2].label) ?? 0,
    };
    const words = countWords(counts);
    return (
      <div data-testid="milestone-burnup-day-tooltip" className="rounded-lg px-3 py-2 text-xs" style={TOOLTIP_STYLE}>
        <div className="mb-1 font-medium">{dayLabel(dateToDay(first.data.x as Date), today)}</div>
        <div style={{ color: looks[0].color }}>{words.scope}</div>
        <div style={{ color: looks[1].color }}>{words.verify}</div>
        <div style={{ color: looks[2].color }}>{words.done}</div>
      </div>
    );
  };
}

function Chart({ burnup }: { burnup: MilestoneBurnup }) {
  const palette = useChartPalette();
  const [mark, setMark] = useState<OpenMark | null>(null);
  const show = useCallback((words: MarkWords, at: MarkAnchor) => setMark({ words, at }), []);
  const hide = useCallback(() => setMark(null), []);

  const looks = useMemo(() => seriesLooks(palette), [palette]);
  const data = useMemo(() => toSeries(burnup, looks), [burnup, looks]);
  const layers = useMemo(
    () => burnupLayers({ burnup, scopeColor: palette.accent, doneColor: palette.phase.done, show, hide }),
    [burnup, palette, show, hide],
  );
  const sliceTooltip = useMemo(() => makeSliceTooltip(looks, burnup.range.today), [looks, burnup.range.today]);

  const start = dayToDate(burnup.range.start);
  const end = domainEnd(burnup);
  const y = yTicksOf(burnup);

  return (
    <div
      role="figure"
      aria-label={burnupSummary(burnup)}
      data-testid="milestone-burnup-chart"
      data-in-scope={burnup.current.inScope}
      data-reached-verify={burnup.current.reachedVerify}
      data-done={burnup.current.done}
      // `relative` anchors the absolutely-positioned mark tooltip [per std-27 cl-13].
      className="relative h-64"
    >
      <ResponsiveLine
        data={data}
        xScale={{ type: 'time', format: 'native', useUTC: true, min: start, max: end }}
        yScale={{ type: 'linear', min: 0, max: y.max }}
        margin={MARGIN}
        colors={(serie) => String(serie.color)}
        theme={insightsTheme}
        curve="linear"
        layers={layers}
        axisBottom={{
          tickSize: 0,
          tickPadding: 8,
          tickValues: xTicks(start, end),
          format: (v) => tickLabel(v as Date, start, end),
        }}
        axisLeft={{ tickSize: 0, tickPadding: 8, tickValues: y.ticks }}
        gridYValues={y.ticks}
        enableGridX={false}
        enableSlices="x"
        sliceTooltip={sliceTooltip}
        animate
      />
      {mark && <MarkTooltip mark={mark} />}
    </div>
  );
}

export function BurnupChart({ burnup }: { burnup: MilestoneBurnup }) {
  const palette = useChartPalette();
  if (burnup.empty || burnup.points.length === 0) {
    return (
      <p
        data-testid="milestone-burnup-empty"
        className="rounded-lg border border-edge-subtle bg-panel px-4 py-6 text-center text-sm text-secondary"
      >
        {BURNUP_EMPTY_TEXT}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <Chart burnup={burnup} />
      <Legend looks={seriesLooks(palette)} />
    </div>
  );
}
