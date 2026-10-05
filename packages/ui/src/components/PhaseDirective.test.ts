import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { isUnverifiedAc, phaseGate, phaseGateFacts, type PhaseGateInput } from './PhaseDirective';

const AC55 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-55';

// spec-578 t-4 — the one gate function both Spec pages read (ac-29's level-bar half;
// its assistant half is t-10's, so this is not tagged yet). The copy itself is pinned
// by DocDocument's spec-159 / spec-196 tests, which now run through this module.
const base: PhaseGateInput = {
  phase: 'build',
  narrativeLastConsolidatedAt: null,
  decisions: [],
  acs: [],
  tasks: [],
};

describe('phaseGate', () => {
  it('has no gate out of draft or done', () => {
    expect(phaseGate(phaseGateFacts({ ...base, phase: 'draft' }))).toBeNull();
    expect(phaseGate(phaseGateFacts({ ...base, phase: 'done' }))).toBeNull();
  });

  it('counts only active ACs and only unverified ones block verify', () => {
    const facts = phaseGateFacts({
      ...base,
      phase: 'verify',
      acs: [
        { ac: { status: 'active' }, verificationState: 'verified' },
        { ac: { status: 'active' }, verificationState: 'untested' },
        { ac: { status: 'superseded' }, verificationState: 'failing' },
      ],
    });
    expect(facts.activeAcCount).toBe(2);
    expect(phaseGate(facts)).toEqual({
      target: 'done',
      groups: [{ ems: ['1 Acceptance Criterion (AC)'], rest: 'must be verified' }],
      tail: '',
    });
  });

  it('merges consecutive fragments that share a requirement', () => {
    const gate = phaseGate(phaseGateFacts({ ...base, phase: 'specify' }));
    expect(gate?.groups).toEqual([
      { ems: ['Decisions', 'Acceptance Criteria (ACs)'], rest: 'must be created' },
    ]);
  });

  it('is clear once nothing blocks the phase', () => {
    const facts = phaseGateFacts({ ...base, tasks: [{ status: 'complete' }] });
    expect(phaseGate(facts)).toBeNull();
  });
});

// spec-578 t-20 (issue-5, decided by the PO on 2026-10-05): only untested or failing ACs
// block the move to done. A manually accepted AC is a verification (spec-188 dec-1), and a
// stale one (its tests pass, the oldest pass is over 7 days old) does not block.
describe('spec-578 ac-55: what "must be verified" counts', () => {
  const active = (verificationState: PhaseGateInput['acs'][number]['verificationState']) => ({
    ac: { status: 'active' as const },
    verificationState,
  });

  it('counts untested and failing, never verified, accepted or stale', () => {
    tagAc(AC55);
    expect(isUnverifiedAc(active('untested'))).toBe(true);
    expect(isUnverifiedAc(active('failing'))).toBe(true);
    expect(isUnverifiedAc(active('verified'))).toBe(false);
    expect(isUnverifiedAc(active('accepted'))).toBe(false);
    expect(isUnverifiedAc(active('stale'))).toBe(false);
    expect(isUnverifiedAc({ ac: { status: 'superseded' }, verificationState: 'untested' })).toBe(false);
  });

  it('a Spec whose remaining ACs are accepted or stale has a clear gate out of verify', () => {
    tagAc(AC55);
    const facts = phaseGateFacts({ ...base, phase: 'verify', acs: [active('verified'), active('accepted'), active('stale')] });
    expect(facts.unverifiedAcCount).toBe(0);
    expect(phaseGate(facts)).toBeNull();
  });

  it('still blocks on a failing AC beside accepted ones', () => {
    tagAc(AC55);
    const facts = phaseGateFacts({ ...base, phase: 'verify', acs: [active('accepted'), active('failing')] });
    expect(phaseGate(facts)?.groups).toEqual([{ ems: ['1 Acceptance Criterion (AC)'], rest: 'must be verified' }]);
  });
});
