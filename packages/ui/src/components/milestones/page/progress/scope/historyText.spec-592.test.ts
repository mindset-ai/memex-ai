// @vitest-environment node
// spec-592 t-9 — a pause and an unpause on the page's history ledger (Design & UX §
// Pausing a milestone, "History"; ac-26 page half): "Paused by <name>: <reason> · with
// spec-433, spec-434" and "Unpaused by <name>: <reason>". The person behind the act is
// named whatever channel they acted through (no channel shown; std-32 records it on the row).

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { eventText, speaksForItself } from './historyText';

const AC_26 = 'mindset-prod/memex-building-itself/specs/spec-592/acs/ac-26';

// Made-up people (std-31).
function pauseEvent(
  kind: 'paused' | 'unpaused',
  overrides: Partial<MilestoneHistoryEvent> = {},
): MilestoneHistoryEvent {
  return {
    id: 'e-pause',
    kind,
    milestoneHandle: 'ms-7',
    specId: null,
    specHandle: null,
    fromValue: null,
    toValue: { specs: ['spec-433', 'spec-434'] },
    reason: 'Waiting on the design review',
    actorUserId: 'u-1',
    actorName: 'Mira Holt',
    channel: 'rest_ui',
    createdAt: '2026-10-14T09:30:00.000Z',
    reasonAddedByName: null,
    reasonAddedAt: null,
    reasonAddedChannel: null,
    pending: false,
    specLinkable: false,
    ...overrides,
  };
}

describe('spec-592 t-9: pause and unpause lines in the history ledger (ac-26)', () => {
  it('names who paused it, why, and the Specs paused with it', () => {
    tagAc(AC_26);
    expect(eventText(pauseEvent('paused'))).toBe(
      'Paused by Mira Holt: Waiting on the design review · with spec-433, spec-434',
    );
  });

  it('leaves the Specs out when none were paused with it', () => {
    tagAc(AC_26);
    expect(eventText(pauseEvent('paused', { toValue: { specs: [] } }))).toBe(
      'Paused by Mira Holt: Waiting on the design review',
    );
    expect(eventText(pauseEvent('paused', { toValue: null }))).toBe('Paused by Mira Holt: Waiting on the design review');
  });

  it('names who unpaused it and why, and the Specs unpaused with it', () => {
    tagAc(AC_26);
    expect(eventText(pauseEvent('unpaused', { toValue: { specs: [] }, actorName: 'Rowan Pike', reason: 'Review done' }))).toBe(
      'Unpaused by Rowan Pike: Review done',
    );
    expect(eventText(pauseEvent('unpaused', { actorName: 'Rowan Pike', reason: 'Review done' }))).toBe(
      'Unpaused by Rowan Pike: Review done · with spec-433, spec-434',
    );
  });

  it('reads the same through a coding agent: the person is named, the channel is not', () => {
    tagAc(AC_26);
    const viaAgent = eventText(pauseEvent('paused', { channel: 'mcp' }));
    expect(viaAgent).toBe(eventText(pauseEvent('paused')));
    expect(viaAgent).not.toMatch(/mcp|agent/i);
  });

  it('says someone when the actor was not recorded, and ignores a malformed Specs value', () => {
    tagAc(AC_26);
    expect(eventText(pauseEvent('paused', { actorName: null, toValue: { specs: 'spec-1' } }))).toBe(
      'Paused by someone: Waiting on the design review',
    );
  });

  it('marks pause lines as carrying their own who and why, so the entry does not repeat them', () => {
    tagAc(AC_26);
    expect(speaksForItself(pauseEvent('paused'))).toBe(true);
    expect(speaksForItself(pauseEvent('unpaused'))).toBe(true);
    expect(speaksForItself(pauseEvent('paused', { kind: 'spec_joined' }))).toBe(false);
  });
});
