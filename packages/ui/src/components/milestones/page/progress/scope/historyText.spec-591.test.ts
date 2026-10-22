// spec-591 t-1 — the Scope changes list words a stage move with the ONE shared stage list
// (std-50), so Sign off and Done read as the stage bar names them.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_STAGES as SHARED_STAGES } from '@memex/shared';
import { MILESTONE_STAGES, type MilestoneHistoryEvent } from '../../../../../api/milestones';
import { eventText } from './historyText';

const AC_15 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-15';

function stageChange(from: string, to: string): MilestoneHistoryEvent {
  return {
    id: 'e1',
    kind: 'stage_changed',
    milestoneHandle: 'ms-1',
    specId: null,
    specHandle: null,
    fromValue: { stage: from },
    toValue: { stage: to },
    reason: null,
    actorUserId: null,
    actorName: 'Fixture person',
    channel: 'rest_ui',
    createdAt: '2026-10-22T10:00:00.000Z',
    reasonAddedByName: null,
    reasonAddedAt: null,
  };
}

describe('spec-591: stage moves in the history read the shared stage labels', () => {
  it('names In progress, Sign off and Done as the shared list does', () => {
    tagAc(AC_15);
    expect(eventText(stageChange('in_progress', 'sign_off'))).toBe('Stage changed from In progress to Sign off');
    expect(eventText(stageChange('sign_off', 'done'))).toBe('Stage changed from Sign off to Done');
    expect(eventText(stageChange('done', 'sign_off'))).toBe('Stage changed from Done to Sign off');
  });

  it('the UI client re-exports the shared list itself, not a copy', () => {
    tagAc(AC_15);
    expect(MILESTONE_STAGES).toBe(SHARED_STAGES);
  });
});
