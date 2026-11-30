// spec-510 t-2 (dec-1 — ac-8): the block-list projection, beside an UNCHANGED toNudge.
//
// WHY A SIBLING AND NOT A CHANGE. The seat cannot suppress an individual block
// today because `toNudge` hands it one joined string — by the time the seat sees
// it, the blocks are gone. dec-1 put suppression at the seat and kept the
// projector PURE, so the fix is ADDITIVE: a sibling that returns the blocks
// still addressable, with `toNudge` delegating to it and joining.
//
// WHY THAT MATTERS BEYOND TIDINESS. `packages/shared` exists to be free of
// request scope so it can serialize across the server↔React boundary [per
// std-15]. Suppression needs a session; a session is request scope. Pushing it
// into the projector would drag that scope into the shared package and break the
// React path. dec-1's phrasing: suppressing a block is *deciding not to send it*,
// not *composing text* — the decision belongs to the layer that sends.
//
// ⚠ WHY THERE IS NO "THE SIBLING AGREES WITH toNudge" TEST HERE. The obvious one
// — compare `toNudge(x)` against `toNudgeBlocks(x).map(text).join()` — CANNOT
// FAIL, because `toNudge` delegates to the sibling and joins. Divergence is
// impossible by construction, so such a test would assert nothing while looking
// thorough. (That is the same shape as the defect this Spec found in the
// footer-baseline guard, issue-6; not repeating it here.)
//
// What CAN fail, and is what t-2 actually promises, is that `toNudge`'s OUTPUT
// is unchanged by the refactor. So the surface is hashed against a value
// captured from the PRE-REFACTOR implementation. That is a real before/after,
// not a self-comparison.
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { toNudge, toNudgeBlocks } from './scaffold-model.js';
import type { GuidanceBlock, Phase } from './scaffold-model.js';

const AC_8 = 'mindset-prod/memex-building-itself/specs/spec-510/acs/ac-8';

const PHASES: Phase[] = ['specify', 'build', 'verify', 'done'];
const GROUNDINGS = [undefined, 'not_grounded', 'grounded', 'grounded_stale'] as const;
/** Every tool the Scaffold knows about, plus the no-tool case. */
const TOOLS: Array<string | undefined> = [
  undefined,
  ...BASE_SCAFFOLD.tools.map((t) => t.name),
];

function orgBlock(over: Partial<GuidanceBlock> = {}): GuidanceBlock {
  return {
    kind: 'guidance_block',
    id: 'org-fixture-1',
    source: 'org',
    target: { phase: 'build' },
    text: 'ORG HOUSE STYLE',
    enabled: true,
    order: 5,
    rationale: 'fixture',
    ...over,
  };
}

/** Captured from the PRE-t-2 `toNudge` (commit 42f21be8) by running this exact
 *  composition against the implementation that built the string inline. Every
 *  (tool × phase × grounding) combination the Scaffold can produce. */
const PRE_REFACTOR = {
  // Moved DELIBERATELY by spec-511's tool folds, under the standing approval
  // recorded on spec-510 t-9: the surface is (tools + 1) × 5 phases × 4
  // groundings, so a fold changes the combination count. Each fold proves the
  // untouched tools' output byte-identical and records its numbers there.
  //   t-11 tag fold: create_tag / rename_tag / delete_tag → tag + tag_delete.
  //   Was 1520 / 14_219_879 / 6c61662a…; untouched tools identical (503e8e70…).
  //   t-11 notify fold: memex__send_slack_message / memex__send_discord_message →
  //   notify. Was 1500 / 14_033_114 / b18e3608…; untouched tools identical (ea4dbf12…).
  //   t-11 standard fold: flag_drift / propose_standard_change / accept_standard_change
  //   → standard. Was 1480 / 13_845_769 / c90490ab…. Unlike the earlier folds the
  //   standards protocol NAMES these tools in every nudge, so every combination moves;
  //   with each `standard(verb: "x"…)` mapped back to its old name the untouched
  //   tools are byte-identical (3a28cd32…) — the prose-rename approval, spec-510 c-35.
  //   t-11 skill fold: update_skill → skill (a rename) + skill_file, a NEW tool (dec-3
  //   c-15: the file delete/overwrite may not share a tool with additive verbs). Was
  //   1440 / 13_518_635 / ae832669…. The other tools' 1420 combinations are byte-
  //   identical (46ecd3ec…, both sides); skill's 20 equal update_skill's apart from the
  //   name in the key; the +20 are skill_file's.
  //   t-11 role fold: set_spec_role / assign_spec / unassign_spec / claim_spec /
  //   unclaim_spec → role. Was 1460 / 13_705_768 / f4a20bf6…; untouched tools
  //   identical (ec4b4a2c…, both sides).
  //   t-12 comment fold: add_comment / update_comment → comment. Was 1380 / 12_956_376 /
  //   401c67e3…. Every combination moves, because the drift and review prose name
  //   these tools; with the rename substitutions applied to develop's text, all 1340
  //   other-tool combinations are byte-identical, and comment's 20 equal add_comment's.
  //   t-12 issue fold: register_issue / update_issue / resolve_issue / convert_issue_to_task
  //   → issue. Was 1360 / 12_783_631 / 151078d1…. With the rename substitutions applied
  //   to the comment-fold text (and register's `ref` → `spec_ref` fix in two review
  //   prompts), all 1280 other-tool combinations are byte-identical (512 untouched, 768
  //   mapped), and issue's 20 equal register_issue's.
  //   t-12 section fold: add_section / update_section / edit_section / retitle_section /
  //   delete_section → section. Was 1300 / 12_241_724 / 453551b9…. With the rename
  //   substitutions applied to the issue-fold text, all 1200 other-tool combinations are
  //   byte-identical (all mapped), and section's 20 equal update_section's with only the
  //   tool rationale swapped for the merged one.
  //   t-12 clause fold: add_clause / edit_clause / delete_clause → clause. Was 1220 /
  //   11_516_688 / 50aaf467…. With the rename substitutions applied to the section-fold
  //   text, all 1160 other-tool combinations are byte-identical (all untouched), and
  //   clause's 20 equal add_clause's with only the tool rationale swapped for the
  //   merged one.
  //   t-12 spec fold (dec-8): supersede_spec / override_done_gate → spec. Was 1180 /
  //   11_140_030 / d0a8ee59…. With no substitution at all, the 1140 other-tool
  //   combinations are byte-identical to develop's, and spec's 20 equal
  //   supersede_spec's with only the name and the tool rationale swapped for the
  //   merged one. The ac-15 phase prompts are unchanged.
  //   t-12 spec update fold (dec-8, dec-9): update_doc / publish_spec → spec(verb:
  //   "update"). Was 1160 / 10_951_421 / 4a411e6a…. Every combination moves, because the
  //   phase and refusal prose name both tools; with the rename substitutions mapped back,
  //   all 1100 other-tool combinations are byte-identical to develop's, and spec's 20
  //   equal develop's spec's.
  //   t-13 task fold: create_task / update_task / delete_task → task(verb: "create" |
  //   "update") / task_delete. Was 1120 / 10_592_803 / b3511dd6…. With the old names
  //   mapped back, all 1060 other-tool combinations are byte-identical to develop's, and
  //   task's 20 equal both create_task's and update_task's, task_delete's 20 delete_task's.
  //   t-13 decision fold: create_decision / update_decision / delete_decision /
  //   resolve_decision / approve_candidate / reject_candidate → decision(verb: …). Was
  //   1100 / 10_417_934 / af263cad…. With the old names mapped back, all 980 other-tool
  //   combinations are byte-identical to develop's, and decision's 20 equal each of the
  //   six old tools' 20 with only the tool's own name masked.
  //   t-13 AC fold: create_ac / update_ac / link_ac_to_decision → ac(verb: …),
  //   propose_ / accept_ / reject_ac_supersession → ac_supersession(verb: …), delete_ac →
  //   ac_delete, discontinue_test_events → ac_discontinue_events. Was 1000 / 9_501_909 /
  //   bcd99582…. No nudge text changed: all 920 combinations are byte-identical to their
  //   counterparts in the decision fold with no name substitution or masking, and each new
  //   tool's 20 equal its old tools' 20. Only the count, total and hash moved: four fewer
  //   tools, 80 fewer combinations. The ac-15 phase prompts are unchanged.
  //   t-15 get fold: get_ac / get_issue / get_test_matrix / export_doc / get_prompt /
  //   get_spec_roles → get(ref, view). Was 920 / 8_743_341 / aaf0ac96…. No nudge text
  //   changed: the 800 combinations of the untouched tools and the no-tool case are
  //   byte-identical to develop's with no substitution, and get's 20 equal each old
  //   tool's 20 with only the tool's own name masked. Five fewer tools, 100 fewer
  //   combinations. The phase prompts are unchanged.
  //   t-15 list fold (dec-12): list_tasks / list_acs / list_issues / list_comments /
  //   list_skills → list(of). Was 820 / 7_796_136 / 58ddcf61…. No nudge text changed:
  //   the 720 combinations of the untouched tools and the no-tool case are
  //   byte-identical to develop's with no substitution, and list's 20 equal each old
  //   tool's 20 with only the tool's own name masked. Four fewer tools, 80 fewer
  //   combinations. The phase prompts, prompt blocks and prompt buttons differ from
  //   develop's only by the renamed calls (list_X → list(of: X), and the done phase's
  //   allowance naming list instead of list_tasks / list_comments).
  //   spec-590 t-12: the `milestone` write tool, a NEW tool (std-54, ceiling 36 → 37).
  //   Was 740 / 7_038_368 / cacd43cf…. No nudge text changed: all 740 earlier
  //   combinations are byte-identical to develop's with no substitution or masking,
  //   and milestone's 20 equal the no-tool case's 20 (it carries no tool-specific
  //   block). One more tool, 20 more combinations; only the count, total and hash moved.
  //   spec-651: the `role` tool REMOVED with per-Spec roles (ceiling 37 → 36). Was 760 /
  //   7_221_209 / 21f7fef3…. No nudge text changed: per-tool hashes of every other tool
  //   and the no-tool case are byte-identical to develop's; only role's 20 are gone.
  //   spec-664 dec-1: the draft PHASE retired (draft is now a flag). Was 740; every tool
  //   loses its 4 draft-phase combinations (37 × 4 = 148 fewer).
  combinations: 592,
  // Moved DELIBERATELY once, by spec-511 t-2 (recorded on spec-510 t-9, c-23):
  // the phase-build-discipline block stopped naming the removed codebase tools
  // (list_symbols / code_search / get_symbol). Was 14_241_767 / 5df6bfb1…; the
  // −21,888 chars are that one 72-char line across every build-phase combination.
  // Also moves with the surface's size (see combinations above).
  // Moved DELIBERATELY by spec-589 t-10 (ac-21): the search_memex block's last sentence
  // no longer says paused content is excluded. Was 7_227_745 / 5699f195…; the +4,864
  // chars are that +16-char sentence in 304 combinations. With "Archived and paused
  // content is excluded by default." substituted back it is byte-identical to 5699f195….
  // Moved DELIBERATELY by the directory-resubmission wording change: the mutation-protocol
  // line no longer names `render_confirmation` (an in-app-only tool absent from MCP), saying
  // "then confirm the final action with the user." instead. Was 7_232_609 / 7fe4a27b…; the
  // −11,400 chars are that −15-char line in all 760 combinations. With "then use
  // `render_confirmation` to present the final action." substituted back it is
  // byte-identical to 7fe4a27b….
  // spec-651: −189,105 chars are role's 20 combinations (see combinations above).
  // Moved DELIBERATELY by spec-657 (F-10): the code-grounding ask routes a grounded Spec
  // through recording the grounding → one assess_spec → spec update instead of "Call assess_spec
  // again". Was 7_032_104 / de1b4b8a…; the +171,680 chars are that +232-char block in
  // all 740 combinations. With the old ask substituted back it is byte-identical to de1b4b8a….
  // Moved DELIBERATELY by spec-664 dec-1: the draft phase's 148 combinations are gone,
  // and the specify / build prose stops naming a draft phase (the specify intent says
  // draft/ready are a label set only on request). Was 7_203_784 / 6c2cb83e….
  totalChars: 5_377_339,
  sha256: 'd34ca7f05048748a8542a2767f56804074535eeb93aba59ca40546027988b3e7',
};

describe('spec-510 t-2 — toNudge output is unchanged by the refactor (ac-8)', () => {
  it('hashes identically to the pre-refactor implementation over the whole surface', () => {
    tagAc(AC_8);
    const parts: string[] = [];
    for (const tool of TOOLS) {
      for (const phase of PHASES) {
        for (const grounding of GROUNDINGS) {
          const input = { dataset: BASE_SCAFFOLD, tool, phase, grounding } as Parameters<
            typeof toNudge
          >[0];
          parts.push(`${tool ?? ''}|${phase}|${grounding ?? ''}|${toNudge(input)}`);
        }
      }
    }
    const joined = parts.join('\u0000');

    // Count and size first — they say WHICH WAY it moved when the hash fails.
    expect(parts.length, 'the surface itself changed size').toBe(PRE_REFACTOR.combinations);
    expect(joined.length, 'total emitted guidance changed length').toBe(PRE_REFACTOR.totalChars);
    expect(
      createHash('sha256').update(joined, 'utf8').digest('hex'),
      'toNudge emits different bytes than it did before t-2. The task is a PURE ' +
        'refactor — extract the block list, keep the joined output identical. If ' +
        'this moved, the extraction changed behaviour.',
    ).toBe(PRE_REFACTOR.sha256);
  });

  it('agrees once Org blocks are in play, including the base-then-org order', () => {
    tagAc(AC_8);
    const orgBlocks = [
      orgBlock({ id: 'org-a', order: 9, text: 'ORG A' }),
      orgBlock({ id: 'org-b', order: 1, text: 'ORG B' }),
      orgBlock({ id: 'org-off', enabled: false, text: 'ORG DISABLED' }),
    ];
    const input = { dataset: BASE_SCAFFOLD, tool: 'get_doc', phase: 'build' as Phase, orgBlocks };

    const blocks = toNudgeBlocks(input);
    expect(blocks.map((b) => b.text).join('\n\n')).toBe(toNudge(input));

    // A disabled Org block contributes to neither.
    expect(blocks.some((b) => b.text === 'ORG DISABLED')).toBe(false);
    // Base first, Org second, each ordered by `order` — ORG B (1) before ORG A (9).
    const orgTexts = blocks.filter((b) => b.source === 'org').map((b) => b.text);
    expect(orgTexts).toEqual(['ORG B', 'ORG A']);
    const firstOrg = blocks.findIndex((b) => b.source === 'org');
    expect(blocks.slice(0, firstOrg).every((b) => b.source === 'base')).toBe(true);
  });
});

describe('spec-510 t-2 — the blocks come back ADDRESSABLE (dec-1, the point of the task)', () => {
  it('every returned block carries the id the claim key needs', () => {
    tagAc(AC_8);
    const blocks = toNudgeBlocks({ dataset: BASE_SCAFFOLD, tool: 'get_doc', phase: 'build' });
    expect(blocks.length).toBeGreaterThan(0);
    // Without an id per block the seat can filter but cannot REMEMBER — which is
    // the whole reason t-11 minted ids before this task could be built.
    for (const b of blocks) {
      expect(typeof b.id, `block ${JSON.stringify(b.text.slice(0, 40))} has no id`).toBe('string');
      expect(b.id.length).toBeGreaterThan(0);
    }
    expect(new Set(blocks.map((b) => b.id)).size).toBe(blocks.length);
  });
});

describe('spec-510 t-2 — toNudge stays STATELESS and pure (ac-8)', () => {
  it('takes exactly one argument — no session, seen-set or channel state', () => {
    tagAc(AC_8);
    // dec-1 keeps request scope out of `packages/shared` entirely. A second
    // parameter here would be the first crack in that: the React path would then
    // have to supply something it does not have.
    expect(toNudge.length).toBe(1);
    expect(toNudgeBlocks.length).toBe(1);
  });

  it('is referentially transparent — same input, same output, no accumulation', () => {
    tagAc(AC_8);
    const input = { dataset: BASE_SCAFFOLD, tool: 'get_doc', phase: 'build' as Phase };
    const a = toNudge(input);
    const b = toNudge(input);
    const c = toNudge(input);
    // If suppression had leaked into the projector, the second call would differ
    // from the first. That is exactly the failure dec-1 designs against.
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(toNudgeBlocks(input).map((x) => x.id)).toEqual(toNudgeBlocks(input).map((x) => x.id));
  });

  it('does not mutate the dataset it was handed', () => {
    tagAc(AC_8);
    const before = BASE_SCAFFOLD.baseGuidance.map((b) => `${b.id}:${b.order}:${b.enabled}`);
    toNudgeBlocks({ dataset: BASE_SCAFFOLD, tool: 'get_doc', phase: 'build' });
    toNudge({ dataset: BASE_SCAFFOLD, tool: 'get_doc', phase: 'build' });
    expect(BASE_SCAFFOLD.baseGuidance.map((b) => `${b.id}:${b.order}:${b.enabled}`)).toEqual(before);
  });
});
