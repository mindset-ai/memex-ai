// SpecHealthIndicator — per-card AC-health visual treatment for the Specs
// board (b-66). Three layered signals so the card reads at every zoom level:
//
//   1. Thin left-border accent (3px) — state-coded; scan-distance signal
//   2. Horizontal progress strip along the bottom (2px) — five-way breakdown
//      (verified / failing / stale / accepted / untested)
//   3. Tiny coverage chip in the bottom-right — exact numbers
//
// Reuses STATE_DOT / STATE_PILL / STATE_LABEL from AcPill.tsx — does NOT
// define a parallel state→colour mapping (b-66 ac-2).
//
// Card-level palette has four buckets (verified / failing / partial-amber /
// no-commitments). The per-state breakdown survives one level down on the
// progress strip, where it pulls AcPill's per-state colours directly so the
// AC tab's vocabulary holds (b-66 dec-3).
//
// Failing-wins semantics (b-66 dec-2): any `failing > 0` paints the border red
// and the chip shows the failing count, even if 49 of 50 ACs are verified.
// The strip still shows the green/red proportion so the manager can read
// "1 of 50" without clicking in. Border is the alarm; strip is the detail.
//
// Absence-of-signal rule (b-66 ac-4): when `health` is undefined or
// `totalActive === 0`, every sub-component returns null. The caller can render
// the card as-is. The absence of the treatment IS the signal that the Spec
// has no commitments yet — explicitly NOT a warning state.

import type { AcHealth } from '../api/types';
// spec-566 dec-2 — one rendering decision for the superseded count.
import { coverageAnnotationLabels } from '@memex/shared';

export type CardHealthState =
  | 'verified'
  | 'failing'
  | 'partial'
  | 'no-commitments';

export function deriveCardHealthState(health: AcHealth | undefined): CardHealthState {
  // Treat "no payload at all" the same as "no active ACs" — both mean the
  // card should render as today, with no border/chip/strip overlay. The
  // server omits the field entirely for some shapes (legacy responses,
  // requests that don't pass `?include=acHealth`); both collapse to the
  // calm default here.
  if (!health || health.totalActive === 0) return 'no-commitments';
  // Failing-wins: one failing AC paints the card red even if everything
  // else is green. The alarm semantic is load-bearing (b-66 dec-2).
  if (health.failing > 0) return 'failing';
  // All-verified requires the full set: no failing, no stale, no untested.
  // A manual acceptance is a verification (spec-188 dec-1; spec-578 ac-56), so
  // verified + accepted covering totalActive is verified. Anything less is amber.
  if (health.verified + (health.accepted ?? 0) === health.totalActive) return 'verified';
  return 'partial';
}

// Card-level palette. Border classes only — kept narrow on purpose so the
// dominant state is legible at scan distance without making the verified
// case feel like a celebration (b-66 ac-5: "verified is the calm default").
// Verified deliberately uses a softer green (green-500/60 vs green-500) so
// a fully-green board doesn't feel loud; failing keeps full intensity
// because that's the alarm.
const BORDER_BY_STATE: Record<Exclude<CardHealthState, 'no-commitments'>, string> = {
  verified: 'border-l-[3px] border-l-green-500/60',
  failing: 'border-l-[3px] border-l-rose-500',
  partial: 'border-l-[3px] border-l-amber-400/80',
};

// Chip palette. Mirrors AcPill's chipByState tones (bg-{colour}/10 +
// text-{colour}-700/dark:text-{colour}-400) so the chip on the card reads
// the same as a pill on the AC tab. Verified chip is intentionally muted —
// the chip's job is to label, not to celebrate.
const CHIP_BY_STATE: Record<Exclude<CardHealthState, 'no-commitments'>, string> = {
  verified: 'bg-green-500/10 text-green-700 dark:text-green-400',
  failing: 'bg-rose-500/15 text-rose-700 dark:text-rose-400',
  partial: 'bg-amber-400/10 text-amber-700 dark:text-amber-400',
};

interface SpecHealthIndicatorProps {
  health: AcHealth | undefined;
}

/**
 * Returns the Tailwind border class to apply to the card's root element.
 * Empty string when there's no signal — caller spreads it into className
 * unconditionally and the card renders exactly as today.
 */
export function borderClassForHealth(health: AcHealth | undefined): string {
  const state = deriveCardHealthState(health);
  if (state === 'no-commitments') return '';
  return BORDER_BY_STATE[state];
}

/**
 * The bottom-right numeric chip. Reads "N verified" / "N failing" / "N/M
 * verified" per state. Returns null when there's no signal.
 *
 * Failing state shows the failing count explicitly (b-66 dec-2) — "1 failing"
 * not "49/50 verified" — because the alarm is what the manager needs to
 * read first.
 */
export function SpecHealthChip({ health }: SpecHealthIndicatorProps) {
  const state = deriveCardHealthState(health);
  // spec-566 ac-11 — the retired count, beside the ratio and never inside it.
  // `totalActive` is already the live set (the aggregate query filters to
  // `status = 'active'`), so the ratio needed no change; what it needed was for
  // the retirement to stop being invisible.
  const annotations = coverageAnnotationLabels({
    superseded: health?.superseded ?? 0,
    // Absent health = no ACs aggregated for this brief, so there is no figure to
    // qualify and 0 is true, not a default — the same posture as `superseded`.
    revised: health?.revised ?? 0,
    overrides: health?.overrides ?? 0,
    reopens: health?.reopens ?? 0,
  });
  const supersededLabel = annotations.length ? annotations.join(' · ') : null;
  // A Spec with NO live criteria still renders when some were retired. Without
  // this, "every criterion was superseded" and "no criteria were ever written"
  // are the same card — the badge this Spec exists to make falsifiable.
  // `deriveCardHealthState` is deliberately untouched: b-66's states are about
  // live commitments, and a retirement is not one.
  if (state === 'no-commitments' || !health) {
    if (!supersededLabel) return null;
    return (
      <span
        data-testid="spec-health-chip"
        data-health-state={state}
        className="inline-flex items-center rounded-xs px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-muted"
      >
        {supersededLabel}
      </span>
    );
  }
  // spec-578 ac-56: accepted ACs are named apart from the test-verified ones.
  const accepted = health.accepted ?? 0;
  const acceptedLabel = accepted > 0 ? ` · ${accepted} accepted` : '';
  const label = (() => {
    if (state === 'failing') {
      return `${health.failing} failing`;
    }
    if (state === 'verified') {
      return `${health.verified}/${health.totalActive} verified${acceptedLabel}`;
    }
    // partial: show the verified-over-total ratio. Matches the "N% verified
    // (of covered)" framing on the AC tab but compressed for a card chip.
    return `${health.verified}/${health.totalActive} verified${acceptedLabel}`;
  })();
  return (
    <span
      data-testid="spec-health-chip"
      data-health-state={state}
      className={`inline-flex items-center rounded-xs px-1.5 py-0.5 text-[10px] font-mono tabular-nums ${CHIP_BY_STATE[state]}`}
    >
      {label}
      {supersededLabel && (
        <span data-testid="spec-health-superseded" className="ml-1 text-muted">
          · {supersededLabel}
        </span>
      )}
    </span>
  );
}

/**
 * The bottom progress strip. 2px tall, full card width, divided into five
 * proportional segments (verified / failing / stale / accepted / untested) using
 * AcPill's per-state colours so the strip reads as a horizontal flattening
 * of the AC tab's pills.
 *
 * Renders null when health is absent or totalActive is 0 — the absence-
 * of-signal rule (b-66 ac-4).
 */
export function SpecHealthStrip({ health }: SpecHealthIndicatorProps) {
  if (!health || health.totalActive === 0) return null;
  // Use totalActive as the denominator (not covered) — an untested AC
  // is a real commitment the manager should see, not a hidden one.
  const total = health.totalActive;
  // Whole percentages, split by largest remainder (#787 review): each state gets the
  // floor of its share, and the points left over go to the largest fractions. The
  // segments always sum to exactly 100, and a state with no AC never gets a sliver —
  // the old "residual to untested" could overshoot (13 + 88) or draw a grey untested
  // segment on a Spec with nothing untested (33 + 33 + 33). Accepted ACs (spec-578
  // ac-56) have their own segment, in AcPill's sky.
  const counts = [health.verified, health.failing, health.stale, health.accepted ?? 0, health.untested];
  const raw = counts.map((n) => (n / total) * 100);
  const pct = raw.map(Math.floor);
  const byRemainder = counts
    .map((_, i) => i)
    .filter((i) => counts[i] > 0)
    .sort((x, y) => raw[y] - pct[y] - (raw[x] - pct[x]));
  const leftover = 100 - pct.reduce((sum, p) => sum + p, 0);
  for (let k = 0; k < leftover; k += 1) pct[byRemainder[k % byRemainder.length]] += 1;
  const [verifiedPct, failingPct, stalePct, acceptedPct, untestedPct] = pct;
  return (
    <div
      data-testid="spec-health-strip"
      className="absolute inset-x-0 bottom-0 h-[2px] flex overflow-hidden rounded-b-md"
      aria-hidden="true"
    >
      {verifiedPct > 0 && (
        <div
          data-testid="spec-health-strip-verified"
          className="bg-green-500"
          style={{ width: `${verifiedPct}%` }}
        />
      )}
      {failingPct > 0 && (
        <div
          data-testid="spec-health-strip-failing"
          className="bg-rose-500"
          style={{ width: `${failingPct}%` }}
        />
      )}
      {stalePct > 0 && (
        <div
          data-testid="spec-health-strip-stale"
          className="bg-amber-400"
          style={{ width: `${stalePct}%` }}
        />
      )}
      {acceptedPct > 0 && (
        <div
          data-testid="spec-health-strip-accepted"
          className="bg-sky-500"
          style={{ width: `${acceptedPct}%` }}
        />
      )}
      {untestedPct > 0 && (
        <div
          data-testid="spec-health-strip-untested"
          className="bg-zinc-300"
          style={{ width: `${untestedPct}%` }}
        />
      )}
    </div>
  );
}
