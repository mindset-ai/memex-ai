// @vitest-environment node
// spec-599 (dec-5) — a restore on the page's history ledger reads "Milestone restored in
// <stage>", the stage it was archived in and came back in (to_value.stage); the reason rides
// the entry's own line.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { eventText } from './historyText';

const AC_5 = 'mindset-prod/memex-building-itself/specs/spec-599/acs/ac-5';

// Made-up people (std-31).
function restoredEvent(stage: string | null): MilestoneHistoryEvent {
  return {
    id: 'e-restored',
    kind: 'restored',
    milestoneHandle: 'ms-7',
    specId: null,
    specHandle: null,
    fromValue: { archived: true },
    toValue: stage === null ? null : { stage },
    reason: 'Back on the plan',
    actorUserId: 'u-1',
    actorName: 'Mira Holt',
    channel: 'rest_ui',
    createdAt: '2026-10-14T09:30:00.000Z',
    reasonAddedByName: null,
    reasonAddedAt: null,
    reasonAddedChannel: null,
    pending: false,
    specLinkable: false,
  };
}

describe('spec-599: a restore in the history ledger', () => {
  it('names the stage it came back in', () => {
    tagAc(AC_5);
    expect(eventText(restoredEvent('in_progress'))).toBe('Milestone restored in In progress');
    expect(eventText(restoredEvent('plan'))).toBe('Milestone restored in Plan');
  });
});
