// spec-591 t-10 — the Scaffold half of the "How milestones work" guide (ac-7) and the
// per-stage "what to do next" lines.
//
// The lines and the guide's pages are cross-boundary prose (std-15): the milestone page
// renders them and spec-598's agent guidance reads the same lines, so they live once in
// scaffold-data.ts and never in a component. These tests pin that one home:
//   - a next-step line for every stage, worded as the Spec's Overview words it;
//   - a guide page for every stage in MILESTONE_STAGES (the one stage list), with a lead,
//     a "What happens here" list and a "Moving on" ("Afterwards" on Done) callout;
//   - each callout carries its stage's next-step line, plus the way back where there is
//     one (Back to In progress from Sign off; Reopen, with a reason, from Done);
//   - nothing offers a way back to Plan (dec-9).
// The page half (the dialog that renders these) is asserted beside it, in
// packages/ui/src/components/milestones/page/guide/MilestoneGuide.spec-591.test.tsx.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_STAGES } from './milestones.js';
import { MILESTONE_GUIDE_PROSE, MILESTONE_NEXT_STEP_PROSE } from './scaffold-data.js';

const AC7 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-7';

const stages = MILESTONE_STAGES.map((s) => s.key);

describe('spec-591 — milestone next-step lines and the guide pages (ac-7)', () => {
  it('has one next-step line per stage, as the Overview words them', () => {
    tagAc(AC7);
    expect(Object.keys(MILESTONE_NEXT_STEP_PROSE).sort()).toEqual([...stages].sort());
    expect(MILESTONE_NEXT_STEP_PROSE).toEqual({
      plan: 'Write the need and the milestone ACs, add the Specs that already exist, set a target date, then Start milestone.',
      in_progress:
        'Build and verify the Specs in the order of work, and move to Sign off when the work is nearly finished.',
      sign_off:
        'Settle each Spec and issue still open, accept each milestone AC with its evidence, then Mark milestone done.',
      done: 'Nothing more to do. Reopen it, with a reason, if something it delivered needs more work.',
    });
  });

  it('has a guide page for every stage in the one stage list, each with a lead, a list and a callout', () => {
    tagAc(AC7);
    expect(MILESTONE_GUIDE_PROSE.title).toBe('How milestones work');
    expect(MILESTONE_GUIDE_PROSE.whatHappensHeading).toBe('What happens here');
    expect(Object.keys(MILESTONE_GUIDE_PROSE.pages).sort()).toEqual([...stages].sort());
    for (const stage of stages) {
      const page = MILESTONE_GUIDE_PROSE.pages[stage];
      expect(page.lead.trim().length, `${stage} lead`).toBeGreaterThan(0);
      expect(page.whatHappens.length, `${stage} list`).toBeGreaterThanOrEqual(2);
      for (const item of page.whatHappens) expect(item.trim().length).toBeGreaterThan(0);
      expect(page.movingOn.length, `${stage} callout`).toBeGreaterThanOrEqual(1);
    }
  });

  it('heads the callout "Moving on", and "Afterwards" on Done', () => {
    tagAc(AC7);
    expect(MILESTONE_GUIDE_PROSE.pages.plan.movingOnHeading).toBe('Moving on');
    expect(MILESTONE_GUIDE_PROSE.pages.in_progress.movingOnHeading).toBe('Moving on');
    expect(MILESTONE_GUIDE_PROSE.pages.sign_off.movingOnHeading).toBe('Moving on');
    expect(MILESTONE_GUIDE_PROSE.pages.done.movingOnHeading).toBe('Afterwards');
  });

  it("leads each callout with the stage's next-step line: the same string, one source", () => {
    tagAc(AC7);
    for (const stage of stages) {
      expect(MILESTONE_GUIDE_PROSE.pages[stage].movingOn[0]).toBe(MILESTONE_NEXT_STEP_PROSE[stage]);
    }
  });

  it('says what each move does, and how to go back where there is a way back (dec-9)', () => {
    tagAc(AC7);
    const callout = (stage: keyof typeof MILESTONE_GUIDE_PROSE.pages) =>
      MILESTONE_GUIDE_PROSE.pages[stage].movingOn.join(' ');
    expect(callout('plan')).toMatch(/Start milestone records the plan/);
    expect(callout('in_progress')).toMatch(/Move to Sign off needs no reason/);
    expect(callout('sign_off')).toMatch(/Mark milestone done unlocks when every Spec is Done and every milestone AC is accepted/);
    expect(callout('sign_off')).toMatch(/Back to In progress, with a reason/);
    expect(callout('done')).toMatch(/can be reopened, with a reason/);
    expect(callout('done')).toMatch(/goes back to Sign off/);
  });

  it('never offers a way back to Plan (dec-9)', () => {
    tagAc(AC7);
    const all = stages.flatMap((stage) => {
      const page = MILESTONE_GUIDE_PROSE.pages[stage];
      return [page.lead, ...page.whatHappens, ...page.movingOn];
    });
    // Plan's own callout says it never goes back; no other line may offer the move.
    for (const line of all.filter((l) => !/never goes back to Plan/.test(l))) {
      expect(line).not.toMatch(/(back|return|move) to Plan/i);
    }
    expect(MILESTONE_GUIDE_PROSE.pages.plan.movingOn.join(' ')).toMatch(/never goes back to Plan/);
  });
});
