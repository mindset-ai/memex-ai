import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { DoneSummary } from './DoneSummary';
import { SpecHealthChip, SpecHealthStrip, borderClassForHealth, deriveCardHealthState } from './SpecHealthIndicator';
import type { AcHealth, DocWithGraph } from '../api/types';
import type { AcWithVerification } from '../api/client';

// spec-578 t-21 (ac-56): the surfaces that report AC verification agree with the gate
// (ac-55, PO 2026-10-05) — a manual acceptance is a verification, named apart from the
// test-verified ones so the two kinds of evidence stay distinguishable.
const AC56 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-56';

function ac(seq: number, verificationState: AcWithVerification['verificationState']): AcWithVerification {
  return {
    ac: { id: `ac${seq}`, seq, docId: 'doc', kind: 'scope', status: 'active', statement: `Statement ${seq}`, updatedAt: '2026-10-01T00:00:00Z' },
    verificationState,
    tests: [],
  } as unknown as AcWithVerification;
}

const doc = {
  id: 'doc', handle: 'spec-9', title: 'A closed Spec', docType: 'spec', status: 'done',
  createdAt: '2026-09-01T00:00:00Z', statusChangedAt: '2026-09-08T00:00:00Z', createdBy: 'u1', createdByName: 'Owner',
} as unknown as DocWithGraph;

function health(overrides: Partial<AcHealth>): AcHealth {
  return { totalActive: 0, covered: 0, verified: 0, failing: 0, stale: 0, untested: 0, accepted: 0, superseded: 0, ...overrides } as AcHealth;
}

describe('spec-578 ac-56: the Done record names accepted ACs beside the verified ones', () => {
  it('reads "10 ACs · 8 verified · 2 accepted"', () => {
    tagAc(AC56);
    const acs = [...Array.from({ length: 8 }, (_, i) => ac(i + 1, 'verified')), ac(9, 'accepted'), ac(10, 'accepted')];
    render(<DoneSummary doc={doc} decisions={[]} tasks={[]} acs={acs} issues={[]} />);
    const row = within(screen.getByTestId('done-summary')).getByText('Acceptance').parentElement!;
    expect(row.textContent).toContain('10 ACs · 8 verified · 2 accepted');
  });

  it('says nothing about acceptance when no AC was accepted by hand', () => {
    tagAc(AC56);
    render(<DoneSummary doc={doc} decisions={[]} tasks={[]} acs={[ac(1, 'verified'), ac(2, 'untested')]} issues={[]} />);
    const row = within(screen.getByTestId('done-summary')).getByText('Acceptance').parentElement!;
    expect(row.textContent).toContain('2 ACs · 1 verified');
    expect(row.textContent).not.toContain('accepted');
  });
});

describe('spec-578 ac-56: a board card whose live ACs are all verified or accepted reads as verified', () => {
  const h = health({ totalActive: 5, covered: 3, verified: 3, accepted: 2 });

  it('takes the verified state and border, not the amber partial', () => {
    tagAc(AC56);
    expect(deriveCardHealthState(h)).toBe('verified');
    expect(borderClassForHealth(h)).toBe(borderClassForHealth(health({ totalActive: 5, covered: 5, verified: 5 })));
  });

  it('names the accepted count on the chip, apart from the verified one', () => {
    tagAc(AC56);
    render(<SpecHealthChip health={h} />);
    expect(screen.getByTestId('spec-health-chip')).toHaveTextContent('3/5 verified · 2 accepted');
  });

  it('gives accepted ACs their own strip segment instead of the untested rest', () => {
    tagAc(AC56);
    render(<SpecHealthStrip health={h} />);
    expect(screen.getByTestId('spec-health-strip-accepted')).toHaveStyle({ width: '40%' });
    expect(screen.queryByTestId('spec-health-strip-untested')).toBeNull();
  });

  it('stays partial while an AC is still untested beside accepted ones', () => {
    tagAc(AC56);
    expect(deriveCardHealthState(health({ totalActive: 5, covered: 3, verified: 3, accepted: 1, untested: 1 }))).toBe('partial');
  });

  it('splits the strip into whole percentages that sum to 100, with no segment for an empty state (#787 review)', () => {
    tagAc(AC56);
    const widths = (hh: AcHealth) => {
      const { container, unmount } = render(<SpecHealthStrip health={hh} />);
      const out = Object.fromEntries(
        Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="spec-health-strip-"]')).map((el) => [
          el.dataset.testid!.replace('spec-health-strip-', ''),
          parseInt(el.style.width, 10),
        ]),
      );
      unmount();
      return out;
    };
    // Three equal thirds, nothing untested: no grey sliver.
    const thirds = widths(health({ totalActive: 3, covered: 3, verified: 1, failing: 1, accepted: 1 }));
    expect(thirds.untested).toBeUndefined();
    expect(Object.values(thirds).reduce((a, b) => a + b, 0)).toBe(100);
    // 1 verified + 7 accepted of 8 rounds to 13 + 88: never past 100.
    const heavy = widths(health({ totalActive: 8, covered: 8, verified: 1, accepted: 7 }));
    expect(Object.values(heavy).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

