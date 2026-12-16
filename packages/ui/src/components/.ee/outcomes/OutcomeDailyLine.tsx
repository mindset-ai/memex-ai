// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-5 — one behaviour's count of distinct subjects by day (dec-9), a single
// `@nivo/line` on the shared theme and palette [per std-27]: one 2px line in the accent
// with a faint fill under it, no points, integer ticks, a recessive dashed grid on y only,
// no legend (there is one series) and a themed tooltip naming the day and its count.
// The chart is decoration over numbers the page also gives in words and in a table
// (OutcomeStep's "Daily counts"), so its accessible name sums it up and colour never
// carries meaning alone.

import { ResponsiveLine } from '@nivo/line';
import type { OutcomeDailyPoint } from '@memex/shared';
import { TOOLTIP_STYLE, insightsTheme, shortDate, useChartPalette } from '../../insights/theme';

interface Props {
  points: OutcomeDailyPoint[];
  /** The behaviour's words, for the chart's accessible name. */
  label: string;
}

export function OutcomeDailyLine({ points, label }: Props) {
  const palette = useChartPalette();
  const color = palette.accent;
  const data = [{ id: 'count', data: points.map((p) => ({ x: p.day, y: p.count })) }];
  const every = Math.max(1, Math.ceil(points.length / 6));
  const xTicks = points.filter((_, i) => i % every === 0).map((p) => p.day);
  const max = Math.max(0, ...points.map((p) => p.count));
  // A short chart: at most three integer ticks (0, the middle and the top).
  const top = Math.max(1, max);
  const yTicks = [...new Set([0, Math.round(top / 2), top])];
  const first = points[0];
  const last = points[points.length - 1];
  const summary =
    first && last
      ? `${label}: distinct subjects by day from ${shortDate(first.day)} to ${shortDate(last.day)}, highest ${max}, latest ${last.count}.`
      : `${label}: no days to show.`;

  return (
    <figure className="relative h-28 m-0" role="img" aria-label={summary} data-testid="outcome-daily-line">
      <ResponsiveLine
        data={data}
        xScale={{ type: 'point' }}
        yScale={{ type: 'linear', min: 0, max: top }}
        margin={{ top: 8, right: 12, bottom: 24, left: 32 }}
        colors={[color]}
        theme={insightsTheme}
        curve="monotoneX"
        enablePoints={false}
        enableArea
        areaOpacity={0.08}
        lineWidth={2}
        axisBottom={{ tickSize: 0, tickPadding: 6, tickValues: xTicks, format: (v) => shortDate(String(v)) }}
        axisLeft={{ tickSize: 0, tickPadding: 6, tickValues: yTicks }}
        gridYValues={yTicks}
        enableGridX={false}
        useMesh
        tooltip={({ point }) => (
          <div className="text-xs rounded-lg px-3 py-2" style={TOOLTIP_STYLE}>
            <div className="font-medium">{shortDate(String(point.data.x))}</div>
            <div className="text-secondary">{String(point.data.y)} distinct</div>
          </div>
        )}
        animate
      />
    </figure>
  );
}
