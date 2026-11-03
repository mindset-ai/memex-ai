// @vitest-environment node
// spec-578 ac-36 (journeys half) — every user-facing flow of the new design has a std-28
// e2e journey, for as long as both designs exist. The old design's flows are the whole
// existing suite, which runs with the switch off (its default).
//
// A pass on one flow's journey must not verify "every flow has a journey" (#764 review
// M1), so this inventory is what ac-36 is checked by: each flow the Spec's design names
// maps to its journey file, which must exist and carry the tag of the AC that flow is
// verified by. Deleting a journey, or untagging it, makes this red. Offline: it reads
// the e2e sources, it does not run them.
//
// What it cannot see: a NEW flow shipped with no journey adds no file, so FLOWS itself
// (the list of flows) is checked by review against the Spec's Design & UX section, not
// by code. The third test only keeps the list honest the other way: every spec-578
// journey file is listed (#764 review L1).
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tagAc } from '@memex-ai-ac/vitest';

const AC36 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-36';
const E2E = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'e2e');

/** Each flow of the new design (Design & UX, dec-5 … dec-11), its journey, and the ACs
 *  that journey must emit to. A flow with no AC of its own lists none. */
const FLOWS: { flow: string; journey: string; acs: number[] }[] = [
  { flow: 'turn the new design on and off from My profile', journey: 'journey-79-spec-578-design-switch.spec.ts', acs: [38, 32] },
  { flow: 'the typography everywhere, and today\'s when off', journey: 'journey-80-spec-578-typography.spec.ts', acs: [58, 34, 52] },
  { flow: 'the Spec page shell: level bar, gate line, Spec bar; no phase move', journey: 'journey-81-spec-578-spec-page.spec.ts', acs: [23] },
  { flow: 'the build lens map: columns, links, hover and select, list view; node shapes and state colours; every item\'s content in Detail', journey: 'journey-83-spec-578-build-map.spec.ts', acs: [14, 15, 5, 44, 46, 47, 48, 49, 50] },
  { flow: 'act on an item from the map', journey: 'journey-84-spec-578-map-actions.spec.ts', acs: [41, 20] },
  { flow: 'the specify lens', journey: 'journey-85-spec-578-specify-lens.spec.ts', acs: [24] },
  { flow: 'the verify lens, and its chips opening the map at an item', journey: 'journey-86-spec-578-verify-lens.spec.ts', acs: [57, 52, 46] },
  { flow: 'the done lens, and reopening', journey: 'journey-87-spec-578-done-lens.spec.ts', acs: [26, 52] },
  { flow: 'live updates', journey: 'journey-88-spec-578-live-updates.spec.ts', acs: [9] },
  { flow: 'the assistant on the open Spec, opening on the next step', journey: 'journey-89-spec-578-assistant.spec.ts', acs: [28, 29, 52] },
  { flow: 'the Assistant | Detail tabs and focus chat', journey: 'journey-90-spec-578-left-column.spec.ts', acs: [28] },
  { flow: 'the assistant navigates the page to an item', journey: 'journey-91-spec-578-assistant-navigate.spec.ts', acs: [30] },
  { flow: 'a Spec page follows the switch both ways', journey: 'journey-92-spec-578-both-designs.spec.ts', acs: [10] },
  { flow: 'the desktop client with the new design on', journey: 'journey-93-spec-578-desktop.spec.ts', acs: [17] },
  { flow: 'a comment link opens the comment where it lives', journey: 'journey-94-spec-578-comment-link.spec.ts', acs: [] },
  { flow: 'change the Spec\'s state, and the phase prompts', journey: 'journey-95-spec-578-phase-move.spec.ts', acs: [54] },
];

describe('spec-578 ac-36: every flow of the new design has its journey', () => {
  it('each flow\'s journey exists', () => {
    tagAc(AC36);
    expect(FLOWS.filter((f) => !existsSync(join(E2E, f.journey))).map((f) => f.journey)).toEqual([]);
  });

  it('each journey emits to the ACs its flow is verified by', () => {
    tagAc(AC36);
    const missing = FLOWS.flatMap((f) => {
      const path = join(E2E, f.journey);
      if (!existsSync(path)) return [];
      const src = readFileSync(path, 'utf8');
      return f.acs.filter((n) => !src.includes(`/acs/ac-${n}\``)).map((n) => `${f.journey} → ac-${n}`);
    });
    expect(missing).toEqual([]);
  });

  it('every spec-578 journey file is listed in the inventory', () => {
    tagAc(AC36);
    const listed = new Set(FLOWS.map((f) => f.journey));
    const onDisk = readdirSync(E2E).filter((n) => /-spec-578-/.test(n));
    expect(onDisk.filter((n) => !listed.has(n))).toEqual([]);
  });
});

