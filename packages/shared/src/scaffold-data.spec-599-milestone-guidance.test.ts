// spec-599 t-6 (ac-7, std-55 cl-12) — the milestone guidance an agent reads covers archiving
// and restoring milestones and tags, from the same release that ships them: a milestone's
// archive needs a reason and takes its tag with it; restore brings both back, at the bottom
// of the ranking; an archived ms-N is read-only; archived milestones are found with
// list({ of: 'milestones', archived: true }) and a get on one opens with the archive line; a
// tag no milestone holds is archived and restored with the tag tool; tag_delete is only for
// a tag no Spec carries. The footers keep spec-598's shape and caps (pinned in
// scaffold-data.spec-598-milestone-guidance.test.ts); the calls named here are checked
// against the tool manifest by the guidance-reference check (guidance-refs.spec-598).

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_NEXT_BLOCKS, toMilestonesTopic } from './scaffold-data.js';
import { MILESTONE_STAGES } from './milestones.js';

const AC7 = 'mindset-prod/memex-building-itself/specs/spec-599/acs/ac-7';

const topic = toMilestonesTopic({ verbs: ['archive', 'restore'], views: ['history', 'burnup', 'prompt'] });

describe('the milestones topic covers archive and restore (spec-599 ac-7)', () => {
  it('archiving a milestone needs a reason and archives its tag with it; restore brings both back at the bottom', () => {
    tagAc(AC7);
    expect(topic).toContain('## Archiving and restoring');
    expect(topic).toContain("milestone({ verb: 'archive', ref, reason })");
    expect(topic).toContain('its tag is archived with it');
    expect(topic).toContain("milestone({ verb: 'restore', ref, reason })");
    expect(topic).toContain('at the bottom of the ranking');
  });

  it('an archived milestone is read-only, found with archived: true, and its get opens with the archive line', () => {
    tagAc(AC7);
    expect(topic).toContain('An archived ms-N is read-only');
    expect(topic).toContain('"ms-N is archived. Restore it to change it."');
    expect(topic).toContain("list({ of: 'milestones', archived: true })");
    expect(topic).toContain('a `get` on one opens with the archive line');
  });

  it('a tag no milestone holds is archived and restored with the tag tool; tag_delete only for a tag no Spec carries', () => {
    tagAc(AC7);
    expect(topic).toContain("tag({ verb: 'archive' })");
    expect(topic).toContain("tag({ verb: 'restore' })");
    expect(topic).toContain("A milestone's tag goes only with its milestone");
    expect(topic).toContain("can't be given to a Spec");
    expect(topic).toContain('`tag_delete` is only for a tag no Spec carries');
  });
});

describe('the milestone footers name archive (spec-599 ac-7)', () => {
  it("every live stage's footer names milestone(verb: 'archive') with its tag; Done also names restore and where archived ones are", () => {
    tagAc(AC7);
    for (const s of MILESTONE_STAGES) {
      expect(MILESTONE_NEXT_BLOCKS[s.key].text, s.key).toContain("milestone(verb: 'archive', reason)");
    }
    const done = MILESTONE_NEXT_BLOCKS.done.text;
    expect(done).toContain("milestone(verb: 'restore', reason)");
    expect(done).toContain("list({ of: 'milestones', archived: true })");
  });
});
