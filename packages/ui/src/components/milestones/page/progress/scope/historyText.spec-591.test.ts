// @vitest-environment node
// spec-591 t-1 — the Scope changes list words a stage move with the ONE shared stage list
// (std-50), so Sign off and Done read as the stage bar names them.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_STAGES as SHARED_STAGES } from '@memex/shared';
import { MILESTONE_STAGES, type MilestoneHistoryEvent } from '../../../../../api/milestones';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

// spec-591 t-16 — the sign-off kinds of dec-8 in words, as the MCP history line words them
// (agent/handlers/milestone-reads.ts eventDetail / settledOutcome), never "changed from none
// to —". The values are the rows' own shapes: acceptance.ts's acceptanceValue (to_value on
// ac_accepted, from_value on ac_acceptance_withdrawn) and settle-issue.ts's Settlement.
const AC_31 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-31';

function signOffEvent(kind: MilestoneHistoryEvent['kind'], values: Partial<MilestoneHistoryEvent>): MilestoneHistoryEvent {
  return { ...stageChange('sign_off', 'sign_off'), kind, fromValue: null, toValue: null, ...values };
}

const acceptance = (exception: string | null) => ({
  ac: 'ac-3',
  seq: 3,
  statement: 'Pay by card',
  acceptedBy: 'Fixture person',
  acceptedAt: '2026-10-22T10:00:00.000Z',
  exception,
  note: null,
});

describe('spec-591: acceptance and settled issues read in the history', () => {
  it('names the accepted milestone AC, and its exception when there is one', () => {
    tagAc(AC_31);
    expect(eventText(signOffEvent('ac_accepted', { toValue: acceptance(null) }))).toBe('Milestone AC ac-3 accepted');
    expect(eventText(signOffEvent('ac_accepted', { toValue: acceptance('Amex comes later') }))).toBe(
      'Milestone AC ac-3 accepted with an exception: Amex comes later',
    );
  });

  it('names the milestone AC whose acceptance was withdrawn, from what the row kept', () => {
    tagAc(AC_31);
    expect(eventText(signOffEvent('ac_acceptance_withdrawn', { fromValue: acceptance('Amex comes later') }))).toBe(
      'Milestone AC ac-3 acceptance withdrawn',
    );
  });

  it("names a won't fix, the task an issue became, and the Spec and milestone of a new Spec", () => {
    tagAc(AC_31);
    const settled = (toValue: unknown, specHandle: string | null = 'spec-4') =>
      eventText(signOffEvent('issue_settled', { specHandle, toValue, reason: toValue && (toValue as { action?: unknown }).action === 'wont_fix' ? 'Out of support' : null }));
    // The won't-fix reason is the row's own `reason`, which the entry shows on its Reason
    // line (ScopeChangeEntry), as the MCP line carries it in `reason:`; not twice.
    expect(settled({ issue: 'issue-2', action: 'wont_fix' })).toBe("issue-2 on spec-4 settled: won't fix");
    expect(settled({ issue: 'issue-2', action: 'task', task: 't-7' })).toBe('issue-2 on spec-4 settled: → t-7');
    expect(settled({ issue: 'issue-2', action: 'spec', spec: 'spec-9', milestone: 'ms-3', tagged: true, linked: true })).toBe(
      'issue-2 on spec-4 settled: → spec-9 in ms-3',
    );
    expect(settled({ issue: 'issue-2', action: 'task', task: 't-7' }, null)).toBe('issue-2 settled: → t-7');
  });

  it('says what of a new Spec did not happen: the tag, the link to the issue', () => {
    tagAc(AC_31);
    const settled = (tagged: boolean, linked: boolean) =>
      eventText(
        signOffEvent('issue_settled', {
          specHandle: 'spec-4',
          toValue: { issue: 'issue-2', action: 'spec', spec: 'spec-9', milestone: 'ms-3', tagged, linked },
        }),
      );
    expect(settled(false, true)).toBe('issue-2 on spec-4 settled: → spec-9 (not tagged to ms-3)');
    expect(settled(true, false)).toBe('issue-2 on spec-4 settled: → spec-9 in ms-3 (issue not linked)');
    expect(settled(false, false)).toBe('issue-2 on spec-4 settled: → spec-9 (not tagged to ms-3) (issue not linked)');
  });
});

// The guard: every kind the database accepts (MILESTONE_EVENT_KINDS, the closed list the
// server schema's CHECK is built from) has a case of its own, so a kind a later Spec adds
// can't fall through to generic words in silence. The UI can't import the server, so the
// list is read from its one source. An unknown kind reads as its bare words.
const unknownKindText = (kind: string) => kind.replace(/_/g, ' ');
const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '../../../../../../../server/src/db/schema.ts');

function serverEventKinds(): string[] {
  const source = readFileSync(SCHEMA, 'utf8');
  const list = /export const MILESTONE_EVENT_KINDS = \[([\s\S]*?)\] as const;/.exec(source);
  if (!list) throw new Error(`MILESTONE_EVENT_KINDS not found in ${SCHEMA}`);
  return [...list[1].replace(/\/\/[^\n]*/g, '').matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
}

describe('spec-591: every milestone event kind has words of its own', () => {
  it('reads the server list, and no kind on it falls through to the unknown-kind words', () => {
    tagAc(AC_31);
    const kinds = serverEventKinds();
    expect(kinds).toContain('issue_settled');
    expect(kinds.length).toBeGreaterThanOrEqual(15);
    for (const kind of kinds) {
      const text = eventText(signOffEvent(kind as MilestoneHistoryEvent['kind'], {}));
      expect(text, kind).not.toBe(unknownKindText(kind));
    }
  });

  it('a kind outside the list reads as its own words, never as a change', () => {
    tagAc(AC_31);
    expect(eventText(signOffEvent('later_kind' as MilestoneHistoryEvent['kind'], {}))).toBe(unknownKindText('later_kind'));
  });
});
