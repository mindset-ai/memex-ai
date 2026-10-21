import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { NON_TIMELINE_ENTITIES, isNonTimelineEntity } from './index.js';

const AC19 = 'mindset-prod/memex-building-itself/specs/spec-455/acs/ac-19';

describe('spec-455 ac-19: the non-timeline entity list', () => {
  it('holds the CI firehose and board placements, and nothing else', () => {
    tagAc(AC19);
    expect([...NON_TIMELINE_ENTITIES].sort()).toEqual(['spec_placement', 'test_event']);
  });

  it('answers by entity name, so a work entity stays on the timeline', () => {
    tagAc(AC19);
    expect(isNonTimelineEntity('spec_placement')).toBe(true);
    expect(isNonTimelineEntity('test_event')).toBe(true);
    expect(isNonTimelineEntity('document')).toBe(false);
    expect(isNonTimelineEntity('decision')).toBe(false);
  });
});
