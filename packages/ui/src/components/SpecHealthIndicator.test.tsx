// Tests for the SpecHealthIndicator (b-66 t-1). Each test tags the
// Scope ACs on b-66 it empirically asserts, so the board treatment shows
// up as verified on the Spec's AC tab.
//
// spec-647 removed the card's left border and bottom progress strip (a board card
// now carries one status); their tests went with them. The state rule and the chip
// remain, and are what the Specs list and board draw.

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SpecHealthChip, deriveCardHealthState } from './SpecHealthIndicator';
import { tagAc } from "@memex-ai-ac/vitest";
import type { AcHealth } from '../api/types';

const B66 = 'mindset-int/memex-app/specs/spec-66';

function makeHealth(overrides: Partial<AcHealth> = {}): AcHealth {
  return {
    totalActive: 0,
    covered: 0,
    verified: 0,
    failing: 0,
    stale: 0,
    untested: 0,
    ...overrides,
  };
}

describe('deriveCardHealthState', () => {
  it('returns no-commitments when health is undefined', () => {
    tagAc(`${B66}/acs/ac-4`);
    expect(deriveCardHealthState(undefined)).toBe('no-commitments');
  });

  it('returns no-commitments when totalActive is 0', () => {
    tagAc(`${B66}/acs/ac-4`);
    expect(deriveCardHealthState(makeHealth({ totalActive: 0 }))).toBe('no-commitments');
  });

  it('returns failing when any AC is failing, even if 49/50 are verified (failing-wins)', () => {
    // b-66 dec-2: one failing AC out of fifty still paints the card red.
    // The alarm semantic is load-bearing.
    tagAc(`${B66}/acs/ac-1`);
    expect(
      deriveCardHealthState(makeHealth({ totalActive: 50, verified: 49, failing: 1 })),
    ).toBe('failing');
  });

  it('returns verified only when verified covers totalActive with no failing/stale/untested', () => {
    tagAc(`${B66}/acs/ac-1`);
    expect(
      deriveCardHealthState(makeHealth({ totalActive: 5, verified: 5 })),
    ).toBe('verified');
  });

  it('returns partial when verified < totalActive and nothing is failing', () => {
    // b-66 dec-3: stale + untested collapse into card-level amber. The
    // strip carries the four-way split.
    tagAc(`${B66}/acs/ac-1`);
    expect(
      deriveCardHealthState(makeHealth({ totalActive: 5, verified: 3, untested: 2 })),
    ).toBe('partial');
    expect(
      deriveCardHealthState(makeHealth({ totalActive: 5, verified: 3, stale: 2 })),
    ).toBe('partial');
  });
});

describe('SpecHealthChip', () => {
  it('renders nothing when there are no commitments', () => {
    // b-66 ac-4
    tagAc(`${B66}/acs/ac-4`);
    const { container } = render(<SpecHealthChip health={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the failing count on a failing card (not the verified ratio)', () => {
    // b-66 dec-2: "1 failing", not "49/50 verified". The alarm is what
    // the manager needs to read first.
    tagAc(`${B66}/acs/ac-1`);
    render(<SpecHealthChip health={makeHealth({ totalActive: 50, verified: 49, failing: 1 })} />);
    const chip = screen.getByTestId('spec-health-chip');
    expect(chip).toHaveTextContent('1 failing');
    expect(chip).toHaveAttribute('data-health-state', 'failing');
  });

  it('shows the verified ratio on a fully-verified card', () => {
    tagAc(`${B66}/acs/ac-1`);
    render(<SpecHealthChip health={makeHealth({ totalActive: 6, verified: 6 })} />);
    const chip = screen.getByTestId('spec-health-chip');
    expect(chip).toHaveTextContent('6/6 verified');
    expect(chip).toHaveAttribute('data-health-state', 'verified');
  });

  it('shows the verified ratio on a partial card', () => {
    tagAc(`${B66}/acs/ac-1`);
    render(<SpecHealthChip health={makeHealth({ totalActive: 5, verified: 3, untested: 2 })} />);
    const chip = screen.getByTestId('spec-health-chip');
    expect(chip).toHaveTextContent('3/5 verified');
    expect(chip).toHaveAttribute('data-health-state', 'partial');
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Decision-bound implementation ACs (b-66 ac-6, ac-7, ac-8).
//
// Each describe block asserts the concrete mechanism committed by one of the
// b-66 resolved decisions. Tagging the implementation AC ties the test back
// to the decision so the AC tab can show, per-decision, whether the
// resolution has a verifying test in the codebase.
// ──────────────────────────────────────────────────────────────────────────

describe('dec-2 (failing-wins, not proportional) — one failing AC reads as failing', () => {
  it('sizes the chip to "N failing", not the verified ratio', () => {
    tagAc(`${B66}/acs/ac-7`);
    const health = makeHealth({ totalActive: 50, verified: 49, failing: 1 });
    expect(deriveCardHealthState(health)).toBe('failing');
    const chipRender = render(<SpecHealthChip health={health} />);
    const chip = chipRender.getByTestId('spec-health-chip');
    expect(chip).toHaveTextContent('1 failing');
    expect(chip).not.toHaveTextContent('49/50 verified');
    chipRender.unmount();
  });

  it('does not promote to failing when failing is 0 (alarm is bound to failing, not partial)', () => {
    tagAc(`${B66}/acs/ac-7`);
    const partial = makeHealth({ totalActive: 5, verified: 3, untested: 2 });
    expect(deriveCardHealthState(partial)).toBe('partial');
  });
});

describe('dec-3 (amber-collapse) — card-level palette has four states', () => {
  it('stale-only and untested-only Specs render the same card-level state (both → partial)', () => {
    // dec-3: stale and untested collapse into one card-level amber state.
    // The promise is that a manager scanning the board only learns four
    // colours — not five — and the strip carries the underlying detail.
    // Failure mode this catches: someone adds a fifth state because
    // "stale should look softer" without first updating dec-3.
    tagAc(`${B66}/acs/ac-8`);
    const allStale = makeHealth({ totalActive: 3, verified: 0, stale: 3 });
    const allUntested = makeHealth({ totalActive: 3, verified: 0, untested: 3 });
    expect(deriveCardHealthState(allStale)).toBe('partial');
    expect(deriveCardHealthState(allUntested)).toBe('partial');
  });

  it('the card-level palette has exactly four named states, no fifth', () => {
    // Structural assertion against `CardHealthState`. If a contributor adds
    // a new card-level state (e.g. 'stale-only' as a separate colour) they
    // need to either update dec-3 or update this test — either path forces
    // the conversation back to the resolution.
    tagAc(`${B66}/acs/ac-8`);
    const states = new Set<string>();
    states.add(deriveCardHealthState(undefined));
    states.add(deriveCardHealthState(makeHealth({ totalActive: 0 })));
    states.add(deriveCardHealthState(makeHealth({ totalActive: 5, verified: 5 })));
    states.add(deriveCardHealthState(makeHealth({ totalActive: 5, verified: 3, failing: 2 })));
    states.add(deriveCardHealthState(makeHealth({ totalActive: 5, verified: 3, untested: 2 })));
    states.add(deriveCardHealthState(makeHealth({ totalActive: 5, verified: 3, stale: 2 })));
    expect(states).toEqual(new Set(['no-commitments', 'verified', 'failing', 'partial']));
  });
});
