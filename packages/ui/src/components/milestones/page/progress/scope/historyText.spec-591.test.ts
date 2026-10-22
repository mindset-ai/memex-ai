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

// spec-591 t-5 (dec-8) — a member Spec's archive (generic or won't do) and restore, in words.
const AC_19 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-19';

function specEvent(kind: 'spec_archived' | 'spec_restored', toValue: unknown, specHandle: string | null = 'spec-12'): MilestoneHistoryEvent {
  return { ...stageChange('in_progress', 'in_progress'), kind, specId: 's1', specHandle, fromValue: null, toValue, reason: 'Folded in' };
}

describe('spec-591: a member Spec archived or restored reads in the history', () => {
  it("names an archive, marks won't do, and says a restore makes it a member again", () => {
    tagAc(AC_19);
    expect(eventText(specEvent('spec_archived', { via: 'archive' }))).toBe('spec-12 archived');
    expect(eventText(specEvent('spec_archived', { via: 'wont_do' }))).toBe("spec-12 archived (won't do)");
    expect(eventText(specEvent('spec_archived', null))).toBe('spec-12 archived');
    expect(eventText(specEvent('spec_restored', null))).toBe('spec-12 restored, a member again');
    expect(eventText(specEvent('spec_restored', null, null))).toBe('A deleted Spec restored, a member again');
  });
});
