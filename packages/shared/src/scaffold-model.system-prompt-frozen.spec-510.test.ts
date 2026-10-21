// spec-510 t-8 (ac-15) — the system-prompt channel is FROZEN for the duration of
// this Spec.
//
// WHY THIS GUARD EXISTS, AND WHY IT IS NOT TIDINESS. spec-510 rewrites the FOOTER
// channel (`toNudge` → composeGuidanceEnvelope) twice over: suppression removes
// static blocks after first sight, and channel targeting changes which blocks
// match at all. The SYSTEM-PROMPT channel — `toPhaseGuidance`, consumed at
// `packages/server/src/agent/system-prompt.ts:269` — is a DIFFERENT channel,
// emitted once per conversation, with nothing repeated to suppress. It must not
// move.
//
// dec-5 was authored on exactly this confusion (two similarly-named projections
// read as one) and was DISSOLVED once the source was read. This test is what
// stops that recurring: `toPhaseGuidance` and `toNudge` are neighbours in
// scaffold-model.ts, and the Spec's original `toNudge` line anchor had already
// drifted onto `toPhaseGuidance` by the time it was re-grounded (s-4, Bucket 1).
// No line numbers are cited here on purpose — resolve both by SYMBOL. Citing a
// line in an anti-drift guard is how the guard itself goes stale; this file's
// own anchors were wrong within one task of being written.
//
// THE ORG-ISOLATION HALF (b-68 ac-31). The React path deliberately excludes
// cross-phase globals AND Org additions. Widening that block set — even as a
// well-meaning side effect of "making both surfaces consistent" — would breach a
// tenancy guarantee. The guarantee here is STRUCTURAL rather than behavioural:
// `toPhaseGuidance(dataset, phase)` has no `orgBlocks` parameter, so an Org block
// has no way in. Asserting the arity is therefore a stronger check than passing
// Org blocks and looking for their absence — you cannot pass them at all.
//
// IF THIS TEST REDS: do not update the hashes to make it green. A changed hash
// means the React agent's system prompt changed, which ac-15 says must not happen
// while spec-510 is in flight. Either the change belongs in the footer channel
// (fix the code) or the freeze is being lifted deliberately (record that on the
// Spec first, then move the hash).
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { toPhaseGuidance } from './scaffold-model.js';
import type { Phase } from './scaffold-model.js';

const AC_15 = 'mindset-prod/memex-building-itself/specs/spec-510/acs/ac-15';

/** Captured 2026-09-22 from `origin/develop` @ c3affa4e, before any spec-510
 *  footer work reached this channel. Length travels with the hash so a failure
 *  says WHICH WAY the prompt moved, not merely that it did. */
const FROZEN: Record<Phase, { sha256: string; length: number }> = {
  // Moved DELIBERATELY by spec-511 t-12's issue fold (spec-510 c-35): register_issue /
  // update_issue / resolve_issue / convert_issue_to_task are named as issue(verb: …). With
  // the old names substituted back it is byte-identical to 1e531c2a… (8824 chars).
  // Moved DELIBERATELY by spec-511 t-12's section fold (spec-510 c-35): the allowance and
  // prose name `section` / section(verb: …). With the old names substituted back it is
  // byte-identical to 582180d6… (8851 chars).
  // Moved DELIBERATELY by spec-511 t-13's task fold (spec-510 c-35): create_task /
  // update_task / delete_task are named as task(verb: …) / task_delete. With the old names
  // substituted back it is byte-identical to fdf55804… (8856 chars).
  // Moved DELIBERATELY by spec-511 t-13's decision fold (spec-510 c-35): create_decision /
  // resolve_decision are named as decision(verb: …). With the old names substituted back
  // it is byte-identical to 51c305b8… (8874 chars).
  // Moved DELIBERATELY by spec-589 t-10 (ac-21): the search_memex block's last sentence
  // no longer says paused content is excluded (spec-589's pause keeps a Spec searchable).
  // With "Archived and paused content is excluded by default." substituted back it is
  // byte-identical to 922108f2… (8928 chars).
  draft: { sha256: '9bf2f8c799b89b3026958588c5866b0e586945a231ee1b22e36f9a0d9504a6a4', length: 8944 },
  // Moved DELIBERATELY by spec-511 t-12's issue fold (spec-510 c-35): register_issue /
  // update_issue / resolve_issue / convert_issue_to_task are named as issue(verb: …). With
  // the old names substituted back it is byte-identical to b1cdfca1… (10583 chars).
  // Moved DELIBERATELY by spec-511 t-12's section fold (spec-510 c-35): the allowance and
  // prose name `section` / section(verb: …). With the old names substituted back it is
  // byte-identical to 9d60c326… (10610 chars).
  // Moved DELIBERATELY by spec-511 t-13's task fold (spec-510 c-35): create_task /
  // update_task / delete_task are named as task(verb: …) / task_delete. With the old names
  // substituted back it is byte-identical to 1aa8fe0e… (10615 chars).
  // Moved DELIBERATELY by spec-511 t-13's decision fold (spec-510 c-35): create_decision /
  // resolve_decision are named as decision(verb: …). With the old names substituted back
  // it is byte-identical to 88d8ae44… (10633 chars).
  // Moved DELIBERATELY by spec-589 t-10 (ac-21): the same one sentence as draft. With
  // the old sentence substituted back it is byte-identical to 5c2f3120… (10687 chars).
  specify: { sha256: '5577ea277630909bd77fac31d218039d54c5f8ed693dea8f9cccb641c78dd549', length: 10703 },
  // Lifted DELIBERATELY once, by spec-511 t-2 (recorded on spec-510 t-9, c-23):
  // phase-build-discipline stopped naming the removed codebase tools. Was
  // 8273 / df26c234…; only build moved, by that one line (−72 chars).
  // Moved DELIBERATELY by spec-511 t-11's standard fold (spec-510 c-35): the build
  // allowance names `standard(verb: "flag-drift")` / `standard(verb: "propose-change")`.
  // Mapped back to flag_drift / propose_standard_change it is byte-identical to
  // fd08ae7f… (8201 chars).
  // Moved DELIBERATELY by spec-511 t-12's issue fold (spec-510 c-35): register_issue /
  // update_issue / resolve_issue / convert_issue_to_task are named as issue(verb: …). With
  // the old names substituted back it is byte-identical to 0138e500… (8228 chars).
  // Moved DELIBERATELY by spec-511 t-13's task fold (spec-510 c-35): create_task /
  // update_task / delete_task are named as task(verb: …) / task_delete. With the old names
  // substituted back it is byte-identical to 6019e596… (8255 chars).
  // Moved DELIBERATELY by spec-511 t-13's decision fold (spec-510 c-35): create_decision /
  // resolve_decision are named as decision(verb: …). With the old names substituted back
  // it is byte-identical to 02f22c47… (8273 chars).
  build: { sha256: '5257433a4ca93602c9ad827214656c70aa5afae79174a4680800c5739e5d07be', length: 8300 },
  // Moved DELIBERATELY by spec-511 t-12's spec update fold (spec-510 c-35): the blocked
  // allowance and the human-only line name `spec(verb: "update")` for update_doc. With the
  // old names substituted back it is byte-identical to d60e5ce2… (4415 chars).
  verify: { sha256: '99f2490ff289ff5c844e3abad69c1271de2f6d46f5b5091d5fe0da96f097a650', length: 4435 },
  // Moved DELIBERATELY by spec-511 t-12's comment fold (spec-510 c-35): done names
  // `comment(verb: "add")` and blocks `comment`. With the old names substituted back it
  // is byte-identical to 8dec8548… (1480 chars).
  // Moved DELIBERATELY by spec-511 t-12's section fold (spec-510 c-35): done's no-mutate
  // line names `section(verb: "update")`. With the old names substituted back it is byte-identical to
  // 1bb39efc… (1489 chars).
  // Moved DELIBERATELY by spec-511 t-12's spec update fold (spec-510 c-35): done blocks
  // and names `spec(verb: "update")` for update_doc. With the old names substituted back
  // it is byte-identical to 4b3adcf3… (1498 chars).
  // Moved DELIBERATELY by spec-511 t-13's task fold (spec-510 c-35): create_task /
  // update_task / delete_task are named as task(verb: …) / task_delete. With the old names
  // substituted back it is byte-identical to 0c169b08… (1508 chars).
  // Moved DELIBERATELY by spec-511 t-13's decision fold (spec-510 c-35): create_decision /
  // resolve_decision are named as decision(verb: …). With the old names substituted back
  // it is byte-identical to 7cd95bf1… (1517 chars).
  done: { sha256: '3e84b25051be309a16a2e7fdb62e5cde75e02a361fc59a044c87fdae3de6a2c9', length: 1526 },
};

const PHASES = Object.keys(FROZEN) as Phase[];

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('spec-510 t-8 — toPhaseGuidance is byte-identical (ac-15)', () => {
  it.each(PHASES)('%s: the system prompt has not moved', (phase) => {
    tagAc(AC_15);
    const out = toPhaseGuidance(BASE_SCAFFOLD, phase);
    const frozen = FROZEN[phase];

    // Length first: it is the readable half of the failure.
    expect(
      out.length,
      `toPhaseGuidance('${phase}') changed size: ${frozen.length} → ${out.length} chars. ` +
        `ac-15 freezes the React system prompt while spec-510 reworks the FOOTER. ` +
        `If a footer change reached this projection, that is the defect — not this test.`,
    ).toBe(frozen.length);

    expect(
      sha(out),
      `toPhaseGuidance('${phase}') changed content at the same length. ` +
        `Same size, different bytes — a substitution, which is exactly what a ` +
        `size-only guard would have missed.`,
    ).toBe(frozen.sha256);
  });

  it('covers every phase — a new phase cannot slip past the freeze', () => {
    tagAc(AC_15);
    // BASE_SCAFFOLD's phases are the population; if one is added, FROZEN must
    // grow with it rather than the new phase going unguarded.
    const declared = BASE_SCAFFOLD.phases.map((p) => p.phase).sort();
    expect(PHASES.slice().sort()).toEqual(declared);
  });
});

describe('spec-510 t-8 — no Org block can reach the React system prompt (ac-15, b-68 ac-31)', () => {
  it('toPhaseGuidance takes (dataset, phase) and nothing else', () => {
    tagAc(AC_15);
    // The org-isolation guarantee is structural, not behavioural: there is no
    // parameter through which an Org addition could arrive. Adding one — e.g.
    // to "make both surfaces consistent" — breaks this immediately, which is the
    // point. `toNudge`, the FOOTER projection, does take orgBlocks; that
    // asymmetry is deliberate and is the whole of b-68 ac-31.
    expect(
      toPhaseGuidance.length,
      'toPhaseGuidance gained a parameter. If it is orgBlocks, the b-68 ac-31 ' +
        'org-isolation guarantee is breached: Org additions would reach the React ' +
        'system prompt. Nothing in spec-510 requires that.',
    ).toBe(2);
  });
});
