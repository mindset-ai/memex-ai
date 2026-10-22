// spec-578 t-14 (ac-44) — the map's glyph: SHAPE gives the item's kind, COLOUR and symbol
// its state, exactly as in the validated prototype (v9). Used by the map's nodes and by
// its legend, so the two cannot disagree. Colour comes only from the map state tokens
// (dec-15, .map-fill-*); the symbol colour is derived per theme (std-49 cl-6).
import type { ItemKind, ItemState } from './buildMapLayout';

export const STATE_SYMBOL: Record<ItemState, string> = {
  settled: '✓',
  active: '●',
  blocking: '!',
  pending: '○',
  ghost: '–',
};

export const STATE_NAME: Record<ItemState, string> = {
  settled: 'Settled',
  active: 'In progress',
  blocking: 'Blocking',
  pending: 'Not verified yet',
  ghost: 'Superseded',
};

/** The kinds a glyph draws: the map's items, plus a Spec, drawn as the prototype's
 *  square (spec-590 t-30: the milestone page's Spec rows). */
export type GlyphKind = ItemKind | 'spec';

const SHAPE: Record<GlyphKind, 'diamond' | 'circle' | 'square' | 'triangle'> = {
  decision: 'diamond',
  ac: 'circle',
  task: 'square',
  spec: 'square',
  issue: 'triangle',
};

/** The prototype's shape paths, centred on 0,0 with radius `r`. */
function Shape({ kind, r, className }: { kind: GlyphKind; r: number; className: string }) {
  if (kind === 'decision') return <path className={className} d={`M0 ${-r} L${r} 0 L0 ${r} L${-r} 0Z`} />;
  if (kind === 'ac') return <circle className={className} r={r} />;
  if (kind === 'task' || kind === 'spec') return <rect className={className} x={-r * 0.88} y={-r * 0.88} width={r * 1.76} height={r * 1.76} rx={2} />;
  return <path className={className} d={`M0 ${-r * 1.05} L${r * 1.05} ${r * 0.8} L${-r * 1.05} ${r * 0.8}Z`} />;
}

/** A kind's shape in a state's colour, with the state's symbol on it. Without a
 *  `state`, the bare shape in the muted ink (the legend's kind entries). */
export function MapGlyph({ kind, state, size = 20 }: { kind: GlyphKind; state?: ItemState; size?: number }) {
  const r = 9;
  return (
    <svg data-glyph data-shape={SHAPE[kind]} width={size} height={size} viewBox="-11 -11 22 22" aria-hidden="true" className="shrink-0">
      {state ? (
        <g data-fill={state}>
          <Shape kind={kind} r={r} className={`map-fill-${state}`} />
          <text className="map-glyph-symbol" y={kind === 'issue' ? 1.5 : 0} fontSize={11}>
            {STATE_SYMBOL[state]}
          </text>
        </g>
      ) : (
        <Shape kind={kind} r={r * 0.75} className="fill-current text-muted" />
      )}
    </svg>
  );
}
