// spec-592 t-7 — the burn-up's own SVG layers, drawn inside nivo's Line (BurnupChart.tsx)
// with its scales and generators (Design & UX § Burn-up):
//
//   pause shades  under everything: each paused interval, shaded (dec-3)
//   done area     the translucent fill under Done only, crisp line on top [per std-27]
//   series        the three lines; Specs in scope dashed. One point (the Start day) → a dot
//                 per series, there being no line to draw
//   target        a dashed vertical line labelled "Target" — and no overdue mark: the
//                 header's pill already says it (spec-590 ac-19)
//   original plan the dot at Start, "Original plan: N Specs"
//   archived      spec-599 (dec-4): a solid vertical line labelled "Archived <day>" where an
//                 archived milestone's series stops (the server ends its points there)
//   drops, pause labels   on top of nivo's slices, so they take the pointer: "−N" at each
//                 scope drop and "Paused" over each pause, each with its tooltip
//
// Colours: series colours come from the palette the chart passes in; the chrome (target
// rule, labels, shading) reads the shared theme's own token strings [per std-27 cl-6], so
// nothing here names a colour of its own (std-49).

import type { FunctionComponent } from 'react';
import type { LineCustomSvgLayerProps } from '@nivo/line';
import type { MilestoneBurnup } from '../../../../../api/milestones';
import { insightsTheme } from '../../../../insights/theme';
import { DAY_MS, archivedLabel, dayToDate, dropWords, originalPlanLabel, pauseWords, type MarkWords } from './burnupText';

export type BurnupSeriesKey = 'scope' | 'verify' | 'done';

/** One nivo series: display label as id [per std-27 cl-11], plus our key and look. */
export interface BurnupSeries {
  id: string;
  key: BurnupSeriesKey;
  color: string;
  dashed: boolean;
  data: { x: Date; y: number }[];
}

type LayerProps = LineCustomSvgLayerProps<BurnupSeries>;
type Layer = FunctionComponent<LayerProps>;

/** Where a mark's tooltip points, in the plot's own coordinates. */
export interface MarkAnchor {
  x: number;
  y: number;
}

export type ShowMark = (words: MarkWords, at: MarkAnchor) => void;

export interface BurnupLayerContext {
  burnup: MilestoneBurnup;
  /** The accent: the scope series' colour, which its marks (plan dot, drops) share. */
  scopeColor: string;
  doneColor: string;
  show: ShowMark;
  hide: () => void;
}

const CHROME_TEXT = String(insightsTheme.axis?.ticks?.text?.fill ?? insightsTheme.text?.fill);
const CHROME_SHADE = String(insightsTheme.grid?.line?.stroke);
const LABEL_STYLE = { fontSize: 10, fill: CHROME_TEXT } as const;
const SCOPE_DASH = '6 4';
const TARGET_DASH = '4 4';
/** Done's fill: translucent under a full-strength edge [per std-27 cl-7]. */
export const DONE_AREA_OPACITY = 0.2;
/** A pause shorter than a day still shows as a sliver. */
const MIN_PAUSE_PX = 3;

const xOf = (props: LayerProps, day: string) => props.xScale(dayToDate(day));

/** The day's inScope, for placing a drop's tick on the scope line. */
function scopeOn(burnup: MilestoneBurnup, day: string): number {
  return burnup.points.find((p) => p.date === day)?.inScope ?? 0;
}

/** Focus and hover show a mark's words; leaving either hides them. */
function markHandlers(ctx: BurnupLayerContext, words: MarkWords, at: MarkAnchor) {
  const open = () => ctx.show(words, at);
  return { onMouseEnter: open, onFocus: open, onMouseLeave: ctx.hide, onBlur: ctx.hide };
}

const ariaOf = (words: MarkWords) => [words.title, ...words.lines].join('. ');

function pauseShadeLayer(ctx: BurnupLayerContext): Layer {
  return function PauseShades(props) {
    return (
      <g pointerEvents="none">
        {ctx.burnup.pauses.map((pause) => {
          const x0 = xOf(props, pause.fromDate);
          const x1 = xOf(props, pause.toDate);
          return (
            <rect
              key={pause.from}
              data-testid="milestone-burnup-pause-shade"
              x={x0}
              y={0}
              width={Math.max(MIN_PAUSE_PX, x1 - x0)}
              height={props.innerHeight}
              fill={CHROME_SHADE}
              fillOpacity={0.5}
            />
          );
        })}
      </g>
    );
  };
}

function doneAreaLayer(ctx: BurnupLayerContext): Layer {
  return function DoneArea({ series, areaGenerator }) {
    const done = series.find((s) => s.key === 'done');
    if (!done || done.data.length < 2) return null;
    const d = areaGenerator(done.data.map((datum) => datum.position));
    return d ? (
      <path data-testid="milestone-burnup-done-area" d={d} fill={ctx.doneColor} fillOpacity={DONE_AREA_OPACITY} />
    ) : null;
  };
}

const seriesLayer: Layer = function Series({ series, lineGenerator }) {
  return (
    <g>
      {series.map((s) => {
        if (s.data.length === 1) {
          const { x, y } = s.data[0].position;
          return <circle key={s.key} data-testid="milestone-burnup-point" data-series={s.key} cx={x} cy={y} r={4} fill={s.color} />;
        }
        const d = lineGenerator(s.data.map((datum) => datum.position));
        return d ? (
          <path
            key={s.key}
            data-testid="milestone-burnup-line"
            data-series={s.key}
            d={d}
            fill="none"
            stroke={s.color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={s.dashed ? SCOPE_DASH : undefined}
          />
        ) : null;
      })}
    </g>
  );
};

function targetLayer(ctx: BurnupLayerContext): Layer {
  return function Target(props) {
    const { date } = ctx.burnup.target;
    if (!date || date < ctx.burnup.range.start) return null;
    const x = xOf(props, date);
    return (
      <g data-testid="milestone-burnup-target" pointerEvents="none">
        <line x1={x} x2={x} y1={0} y2={props.innerHeight} stroke={CHROME_TEXT} strokeWidth={1} strokeDasharray={TARGET_DASH} />
        <text x={x} y={-8} textAnchor="middle" style={LABEL_STYLE}>
          Target
        </text>
      </g>
    );
  };
}

function archivedLayer(ctx: BurnupLayerContext): Layer {
  return function Archived(props) {
    const { archived, range } = ctx.burnup;
    if (!archived) return null;
    const x = xOf(props, archived.date);
    return (
      <g data-testid="milestone-burnup-archived" data-date={archived.date} pointerEvents="none">
        <line x1={x} x2={x} y1={0} y2={props.innerHeight} stroke={CHROME_TEXT} strokeWidth={1.5} />
        <text x={x + 6} y={10} style={{ ...LABEL_STYLE, fontWeight: 600 }}>
          {archivedLabel(archived.date, range.today)}
        </text>
      </g>
    );
  };
}

function originalPlanLayer(ctx: BurnupLayerContext): Layer {
  return function OriginalPlan(props) {
    const { originalPlan, range } = ctx.burnup;
    const x = xOf(props, range.start);
    const y = props.yScale(originalPlan.specCount);
    // Below the dot in the upper half (the scope line runs on above it), above it in the
    // lower half (clear of the x-axis labels).
    const labelY = y < props.innerHeight / 2 ? y + 16 : y - 10;
    return (
      <g data-testid="milestone-burnup-original-plan" pointerEvents="none">
        <circle cx={x} cy={y} r={4.5} fill={ctx.scopeColor} />
        <text x={x + 8} y={labelY} style={LABEL_STYLE}>
          {originalPlanLabel(originalPlan.specCount)}
        </text>
      </g>
    );
  };
}

function dropLayer(ctx: BurnupLayerContext): Layer {
  return function Drops(props) {
    const { burnup } = ctx;
    return (
      <g>
        {burnup.drops.map((drop) => {
          const x = xOf(props, drop.date);
          const y = props.yScale(scopeOn(burnup, drop.date));
          const words = dropWords(drop, burnup.range.today);
          return (
            <g
              key={drop.date}
              data-testid="milestone-burnup-drop"
              data-date={drop.date}
              role="img"
              aria-label={ariaOf(words)}
              tabIndex={0}
              style={{ cursor: 'default', outline: 'none' }}
              {...markHandlers(ctx, words, { x, y })}
            >
              <rect x={x - 12} y={y - 2} width={24} height={30} fill="transparent" />
              <line x1={x} x2={x} y1={y + 2} y2={y + 12} stroke={ctx.scopeColor} strokeWidth={2} />
              <text x={x} y={y + 24} textAnchor="middle" style={{ ...LABEL_STYLE, fill: ctx.scopeColor }}>
                {`−${drop.count}`}
              </text>
            </g>
          );
        })}
      </g>
    );
  };
}

function pauseLabelLayer(ctx: BurnupLayerContext): Layer {
  return function PauseLabels(props) {
    const { burnup } = ctx;
    return (
      <g>
        {burnup.pauses.map((pause) => {
          const x0 = xOf(props, pause.fromDate);
          const x1 = Math.max(x0 + MIN_PAUSE_PX, props.xScale(dayToDate(pause.toDate)));
          const x = (x0 + x1) / 2;
          const words = pauseWords(pause, burnup.range.today);
          return (
            <g
              key={pause.from}
              data-testid="milestone-burnup-pause"
              role="img"
              aria-label={ariaOf(words)}
              tabIndex={0}
              style={{ cursor: 'default', outline: 'none' }}
              {...markHandlers(ctx, words, { x, y: 4 })}
            >
              <rect x={x - 22} y={2} width={44} height={16} fill="transparent" />
              <text x={x} y={14} textAnchor="middle" style={LABEL_STYLE}>
                Paused
              </text>
            </g>
          );
        })}
      </g>
    );
  };
}

/**
 * The chart's layers in paint order. nivo's own: grid, axes, crosshair and slices (the
 * day tooltip). Marks that take the pointer come after slices so they sit on top.
 */
export function burnupLayers(ctx: BurnupLayerContext) {
  return [
    'grid',
    'axes',
    pauseShadeLayer(ctx),
    doneAreaLayer(ctx),
    seriesLayer,
    targetLayer(ctx),
    archivedLayer(ctx),
    originalPlanLayer(ctx),
    'crosshair',
    'slices',
    dropLayer(ctx),
    pauseLabelLayer(ctx),
  ] as const;
}

/** The x domain's far end: range.end, or one day past Start when the two are one day. */
export function domainEnd(burnup: MilestoneBurnup): Date {
  const start = dayToDate(burnup.range.start).getTime();
  const end = dayToDate(burnup.range.end).getTime();
  return new Date(Math.max(end, start + DAY_MS));
}
