// spec-608 t-10 (std-55 cl-12) — the milestone guidance an agent reads covers what spec-608
// changed: removing a milestone AC (an agent's verb in Plan only; after Start a person's act
// on the page, with a reason), a need edit after Start needing a reason that the agent gives
// by section, accepting as a person's act in In progress as well as Sign off, and the stage
// bar opening earlier stages. The footers keep spec-598's shape and caps (pinned in
// scaffold-data.spec-598-milestone-guidance.test.ts); the calls named here are checked
// against the tool manifest by the guidance-reference check (guidance-refs.spec-598).

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_NEXT_BLOCKS, toMilestonesTopic } from './scaffold-data.js';
import { MILESTONE_PEOPLE_ONLY_TEXT } from './milestones.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

const topic = toMilestonesTopic({ verbs: ['ac', 'remove-ac', 'reason'], views: ['history', 'burnup', 'prompt'] });
const footer = (stage: keyof typeof MILESTONE_NEXT_BLOCKS) => MILESTONE_NEXT_BLOCKS[stage].text;

describe('removing a milestone AC (spec-608 dec-1)', () => {
  it('the topic names remove-ac, Plan only for an agent, and hands it to a person after Start', () => {
    tagAc(AC(5));
    tagAc(AC(1));
    expect(topic).toContain("milestone({ verb: 'remove-ac' })");
    expect(topic).toMatch(/In Plan only/);
    expect(topic).toContain("Once the milestone has started, removing an AC needs a reason and is a person's act on the milestone page");
    expect(topic).toContain('its number is never reused');
  });

  it("the Plan footer offers remove-ac; the started stages' footers hand it to a person", () => {
    tagAc(AC(5));
    expect(footer('plan')).toContain("milestone(verb: 'remove-ac')");
    for (const stage of ['in_progress', 'sign_off'] as const) {
      expect(footer(stage)).not.toContain("verb: 'remove-ac'");
      expect(footer(stage)).toMatch(new RegExp(`[Rr]emoving an AC[^:]*: ${MILESTONE_PEOPLE_ONLY_TEXT}`));
    }
  });
});

describe('need edits after Start (spec-608 dec-4)', () => {
  it('the topic says a need edit after Start needs a reason, given by section', () => {
    tagAc(AC(6));
    expect(topic).toContain('Editing the need after Start is a change too');
    expect(topic).toContain("milestone({ verb: 'reason', section: 's-N' })");
  });

  it('the In progress and Sign off footers say so', () => {
    tagAc(AC(6));
    for (const stage of ['in_progress', 'sign_off'] as const) {
      expect(footer(stage)).toContain("milestone(verb: 'reason', section: 's-N')");
    }
    expect(footer('plan')).not.toContain("section: 's-N'");
  });
});

describe('accepting is a person\'s act in In progress and Sign off (spec-608 issue-1)', () => {
  it('the topic and the In progress footer say so', () => {
    tagAc(AC(9));
    expect(topic).toContain('accepting or withdrawing a milestone AC (in In progress or Sign off)');
    expect(footer('in_progress')).toMatch(new RegExp(`accepting an AC[^:]*: ${MILESTONE_PEOPLE_ONLY_TEXT}`));
  });
});

describe('the stage bar opens earlier stages (spec-608 dec-3)', () => {
  it('the topic says a person can open an earlier stage, which never moves the milestone, and get carries the need', () => {
    tagAc(AC(8));
    tagAc(AC(3));
    expect(topic).toContain('the stage bar opens any stage the milestone has reached');
    expect(topic).toContain('opening one never moves the milestone');
    expect(topic).toContain('`get` on a milestone carries its need and references at every stage');
  });
});
