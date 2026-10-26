// spec-598 — the milestone guidance texts in the Scaffold.
//
// The footer blocks compose spec-591's stage lines and the people-only wording
// rather than copying them, stay under their own caps, and never reach a Spec
// projection (they are kept out of baseGuidance). The `milestone` tool description is
// the server's (handlers/milestones.ts), pinned in its own spec-598 test there.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  ABOUT_MILESTONE_BLOCK,
  BASE_SCAFFOLD,
  MILESTONE_GUIDANCE_BLOCKS,
  MILESTONE_NEXT_BLOCKS,
  MILESTONE_NEXT_STEP_PROSE,
  SPEC_IN_MILESTONE_MAX,
  renderSpecInMilestoneLine,
  toMilestonesTopic,
} from './scaffold-data.js';
import { MILESTONE_PEOPLE_ONLY_TEXT, MILESTONE_STAGES } from './milestones.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-598/acs/ac-${n}`;

describe('milestone footer blocks (spec-598 dec-5)', () => {
  it('open with the stage line and name each person step with the page wording', () => {
    tagAc(AC(10));
    for (const s of MILESTONE_STAGES) {
      const block = MILESTONE_NEXT_BLOCKS[s.key];
      expect(block.text.startsWith(MILESTONE_NEXT_STEP_PROSE[s.key])).toBe(true);
      expect(block.text).toContain(MILESTONE_PEOPLE_ONLY_TEXT);
    }
    expect(MILESTONE_GUIDANCE_BLOCKS.map((b) => b.id)).toEqual([
      'about-milestone',
      'milestone-next-plan',
      'milestone-next-in-progress',
      'milestone-next-sign-off',
      'milestone-next-done',
    ]);
  });

  it('stay under their own caps (300 for the definition, 600 per stage)', () => {
    tagAc(AC(10));
    expect(ABOUT_MILESTONE_BLOCK.maxChars).toBe(300);
    for (const b of MILESTONE_GUIDANCE_BLOCKS) {
      expect(b.maxChars).toBeDefined();
      expect(b.text.length, `${b.id}`).toBeLessThanOrEqual(b.maxChars ?? 0);
    }
    expect(MILESTONE_STAGES.every((s) => MILESTONE_NEXT_BLOCKS[s.key].maxChars === 600)).toBe(true);
  });

  it('never reach a Spec projection: no milestone block id is in baseGuidance', () => {
    tagAc(AC(10));
    const baseIds = new Set(BASE_SCAFFOLD.baseGuidance.map((b) => b.id));
    for (const b of MILESTONE_GUIDANCE_BLOCKS) expect(baseIds.has(b.id)).toBe(false);
  });

  it("keeps a Spec's milestone line under its cap", () => {
    tagAc(AC(13));
    const line = renderSpecInMilestoneLine('ms-9999', 'In progress', 'some-namespace/some-memex-name/milestones/ms-9999');
    expect(line.length).toBeLessThanOrEqual(SPEC_IN_MILESTONE_MAX);
  });
});

// spec-603 t-9 (spec-598 issue-3): the topic says where the next-step footer appears, and
// only there — the seat foots `get` of a milestone's content and the `milestone` writes,
// never its history / burnup / prompt views or `list` (pinned server-side by
// mcp/milestone-guidance.spec-598). The In progress block is appended to writes too, so it
// names the read that lists the order instead of saying "this read".
describe('the milestone guidance claims the footer only where it is (spec-603)', () => {
  const AC_6 = 'mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6';

  it('names get and the milestone writes, and says the views and list carry none', () => {
    tagAc(AC_6);
    const topic = toMilestonesTopic({ verbs: ['create', 'update'], views: ['history', 'burnup', 'prompt'] });
    expect(topic).not.toContain('Every milestone read and write');
    expect(topic).toContain('A `get` of a milestone and every `milestone` write end with the next step for its stage');
    expect(topic).toContain('history, burnup and prompt views and `list` do not');
  });

  it('the In progress next step does not say "this read"', () => {
    tagAc(AC_6);
    const block = MILESTONE_NEXT_BLOCKS.in_progress.text;
    expect(block).not.toContain('this read');
    expect(block).toContain('the order of work that a get of the milestone lists');
  });
});
