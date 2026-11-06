// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { isMeaningfulWork, rankHotSpecs, workingNow } from './pulseDerive';
import type { ActivityRow } from './types';

// spec-455 t-4 — "bus yes, feed no" in the Pulse derivations. A board placement
// (and the CI firehose) is never work: it must not count in the feed's moving
// set, heat a spec in Hot Specs, or list someone in Working now.
const AC19 = 'mindset-prod/memex-building-itself/specs/spec-455/acs/ac-19';
const NOW = Date.parse('2026-10-20T12:00:00Z');

function row(o: Partial<ActivityRow> = {}): ActivityRow {
  return {
    id: 'r-1',
    memexId: 'mx',
    briefId: 'doc-1',
    actorUserId: 'u-1',
    actorName: 'Barrie',
    actorKind: 'human',
    channel: 'rest_ui',
    clientId: 'c-1',
    entity: 'decision',
    action: 'updated',
    narrative: 'Did a thing',
    payload: null,
    createdAt: new Date(NOW - 60_000).toISOString(),
    ...o,
  };
}

describe('spec-455 ac-19: non-timeline entities are never work', () => {
  it('isMeaningfulWork is false for test_event and spec_placement, true for decision', () => {
    tagAc(AC19);
    expect(isMeaningfulWork({ entity: 'test_event', action: 'created' })).toBe(false);
    expect(isMeaningfulWork({ entity: 'spec_placement', action: 'updated' })).toBe(false);
    expect(isMeaningfulWork({ entity: 'decision', action: 'updated' })).toBe(true);
  });

  it('rankHotSpecs ignores a placement row, even one carrying a spec id', () => {
    tagAc(AC19);
    const placement = row({ id: 'p', entity: 'spec_placement', briefId: 'doc-placed' });
    const work = row({ id: 'w', entity: 'decision', briefId: 'doc-worked' });
    expect(rankHotSpecs([], [placement, work], { now: NOW }).map((s) => s.docId)).toEqual(['doc-worked']);
  });

  it('workingNow does not list someone whose only signal is a placement', () => {
    tagAc(AC19);
    const placement = row({ id: 'p', entity: 'spec_placement', actorUserId: 'u-placer', briefId: null });
    const work = row({ id: 'w', entity: 'decision', actorUserId: 'u-worker' });
    expect(workingNow([], [placement, work], NOW).map((w) => w.actorUserId)).toEqual(['u-worker']);
  });
});
