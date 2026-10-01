import { describe, it, expect } from 'vitest';
import { phaseGate, phaseGateFacts, type PhaseGateInput } from './PhaseDirective';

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
