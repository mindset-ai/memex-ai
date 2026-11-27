// SpecHealthIndicator — the per-Spec AC-health state and its chip (b-66).
//
// spec-647 slimmed the board card to one status (components/spec-board/specStatus):
// the card's left border and bottom progress strip are gone, and the chip is what the
// list row and the board card draw for the failing and verified rungs.
//
// Failing-wins semantics (b-66 dec-2): any `failing > 0` makes the state failing and
// the chip shows the failing count, even if 49 of 50 ACs are verified.
//
// Absence-of-signal rule (b-66 ac-4): when `health` is undefined or
// `totalActive === 0`, the chip renders null (unless criteria were retired).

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
    // Absent health = no ACs aggregated for this Spec, so there is no figure to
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
