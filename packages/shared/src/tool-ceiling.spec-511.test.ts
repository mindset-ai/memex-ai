// spec-511 t-3 (dec-5, ac-14): the brake on tool-surface growth [per std-54].
//
// This surface has been consolidated at least four times — spec-7, spec-14
// (62 → ~30), spec-24 (31 → 21) — and regrew to 75 each time without anyone
// deciding it should. Every other guard checks CONSISTENCY (manifest ↔ catalogue,
// readOnlyHint ↔ mutate coverage); a correctly declared new tool passes all of
// them in silence. Only a count catches growth.
//
// A count guard existed once: spec-14's two-sided 28–32 range. A REDUCTION
// tripped its floor, it was `it.skip`-ed "until the tools are restored", and the
// surface went 21 → 75 under a green suite. So this one is deliberately
// ONE-SIDED: there is no floor, and shrinking the surface can never redden it.
//
// WHEN THIS GOES RED: adding a tool is allowed, silently is not. Either make the
// new operation a verb on an existing tool, or raise TOOL_CEILING in the SAME PR
// that adds the tool, saying why in the PR — a reviewed, deliberate edit.
// When a PR removes tools, lower TOOL_CEILING to the new count (std-54 cl-6).
// Nothing ENFORCES that half: a ceiling left above the count passes silently, so
// the ratchet is a review obligation, not a check. The no-floor rule (cl-7) is
// the deliberate trade-off — enforcing equality would redden every reduction,
// which is exactly how spec-14's guard died.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { toolManifest } from './tool-manifest.js';

const AC_CEILING = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-14';
// The scope outcome: adding tools past an agreed count fails the build until the
// limit is deliberately raised, and the failure cites the standard (std-54) that
// says when a new tool is justified and why the rule exists.
const AC_NO_REGROWTH = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-5';

/** The most tools the MCP surface may declare. Set to the measured count on
 *  2026-10-02 (spec-511 s-2); lowered as each resource folds into a verb tool.
 *  Raised once, 71 → 72, by t-11's skill fold: skill_file is a new tool because a
 *  hard delete may not share a tool with additive verbs (std-54 cl-3, dec-3 c-15).
 *  54 → 49 by t-13's decision fold: six soft decision tools became one.
 *  49 → 45 by t-13's AC fold: eight AC tools became ac, ac_supersession, ac_delete
 *  and ac_discontinue_events. This is t-13's final value, deliberately with no
 *  headroom: the ceiling only ratchets down, and a spare slot would let a tool
 *  land without the reason std-54 asks the raising PR to state.
 *  45 → 40 by t-15's get fold: get_ac, get_issue, get_test_matrix, export_doc,
 *  get_prompt and get_spec_roles became get(ref, view).
 *  40 → 36 by t-15's list fold: list_tasks, list_acs, list_issues, list_comments
 *  and list_skills became list(of); list_memexes stays named (dec-12).
 *  Raised 36 → 37 by spec-590 t-12 for the `milestone` write tool (create, update,
 *  ac, order, rank, archive). Its reads became verbs on existing tools —
 *  list(of: 'milestones') and get(view: 'history') — but its writes could not:
 *  rank and order have no natural home on an existing tool, and a write cannot
 *  share a read tool (std-54 cl-2, cl-5).
 *  37 → 36 by spec-651: per-Spec roles were removed, so the `role` tool went and its
 *  assign / unassign / claim / unclaim verbs moved onto `spec` (std-54 cl-6). */
const TOOL_CEILING = 36;

// spec-590 ac-39: the `milestone` tool lands in the same change that raises the
// ceiling to 37, with the reason stated above.
const AC_MILESTONE_TOOL = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-39';
// spec-651 ac-3: the MCP surface has no role tool, and the ceiling is lowered to match.
const AC_ROLE_TOOL_GONE = 'mindset-prod/memex-building-itself/specs/spec-651/acs/ac-3';

function ceilingViolation(names: readonly string[], ceiling: number): string | undefined {
  if (names.length <= ceiling) return undefined;
  return [
    `The MCP tool surface declares ${names.length} tools; the ceiling is ${ceiling}.`,
    'A new tool must be a deliberate decision, not a side effect (std-54):',
    'prefer a new verb on an existing tool, or raise TOOL_CEILING in this same PR',
    'and say why in the PR description.',
    `Tools: ${[...names].sort().join(', ')}`,
  ].join('\n');
}

describe('tool-surface ceiling (spec-511 ac-14)', () => {
  const names = toolManifest.map((e) => e.name);

  it('the manifest stays within TOOL_CEILING', () => {
    tagAc(AC_CEILING);
    tagAc(AC_NO_REGROWTH);
    expect(ceilingViolation(names, TOOL_CEILING)).toBeUndefined();
  });

  it('one tool past the ceiling fails, naming every tool and the remedy', () => {
    tagAc(AC_CEILING);
    tagAc(AC_NO_REGROWTH);
    const message = ceilingViolation([...names, 'one_more_tool'], TOOL_CEILING);

    expect(message).toContain(`declares ${names.length + 1} tools; the ceiling is ${TOOL_CEILING}`);
    expect(message).toContain('one_more_tool');
    expect(message).toContain('get_doc');
    expect(message).toContain('raise TOOL_CEILING in this same PR');
    expect(message).toContain('std-54');
  });

  it('spec-590: the milestone tool is on the surface, within the ceiling', () => {
    tagAc(AC_MILESTONE_TOOL);
    expect(names).toContain('milestone');
    expect(ceilingViolation(names, TOOL_CEILING)).toBeUndefined();
  });

  it('spec-651: the role tool is gone and the ceiling was lowered to exactly the count', () => {
    tagAc(AC_ROLE_TOOL_GONE);
    expect(names).not.toContain('role');
    expect(TOOL_CEILING).toBe(36);
    expect(names).toHaveLength(TOOL_CEILING);
  });

  it('has no floor: a shrinking surface never fails', () => {
    tagAc(AC_CEILING);
    expect(ceilingViolation(names.slice(0, 1), TOOL_CEILING)).toBeUndefined();
    expect(ceilingViolation([], TOOL_CEILING)).toBeUndefined();
  });
});
