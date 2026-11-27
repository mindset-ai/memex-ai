// spec-511 (dec-13): the surface shrank from 75 tools to 36, and no capability was
// lost. Every name the old surface carried is either still a live tool, or a retired
// alias that dispatches to an operation a live tool declares. A name that resolves
// to neither is an operation the fold dropped: this test names it.
//
// The inverse check pins the surface too: a genuinely new tool reds it. Such a tool
// is not a moved capability, so it belongs in ADDED_AFTER_FOLD with the Spec that
// added it (and raised TOOL_CEILING), never in MOVED.
//
// The check is at name/verb grain, not argument grain: each fold's argument parity
// was established in its own PR (migration-errors, the per-fold integration tests).
//
// OLD_SURFACE is frozen on purpose: it is the manifest at a4278f61 (2026-10-02, the
// re-grounding base of s-2), the surface this Spec set out to fold. Deriving it from
// the current manifest or the retired map would make the test agree with whatever the
// folds did, which is the claim under test.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { resolveRetiredCall } from './retired-tool-names.js';
import { operationsOf, toolManifest } from './tool-manifest.js';

// ac-31 is the scope outcome (36 tools, no capability lost); ac-32 is this mechanism.
const AC_NO_CAPABILITY_LOST = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-31';
const AC_CAPABILITY_TEST = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-32';

const OLD_SURFACE = [
  'get_information', 'list_memexes', 'list_docs', 'get_doc', 'get_prompt', 'export_doc', 'list_tasks',
  'list_comments', 'search_memex', 'search_issues', 'create_doc', 'update_doc', 'create_tag', 'rename_tag',
  'delete_tag', 'add_section', 'update_section', 'edit_section', 'add_clause', 'edit_clause', 'delete_clause',
  'retitle_section', 'delete_section', 'create_decision', 'update_decision', 'delete_decision',
  'resolve_decision', 'approve_candidate', 'reject_candidate', 'assess_spec', 'publish_spec', 'ground_spec',
  'set_sensitive', 'supersede_spec', 'create_task', 'update_task', 'delete_task', 'write_qa_report',
  'flag_drift', 'propose_standard_change', 'accept_standard_change', 'facets', 'register_issue', 'list_issues',
  'get_issue', 'update_issue', 'resolve_issue', 'convert_issue_to_task', 'kick_task_to_issue', 'set_spec_role',
  'get_spec_roles', 'assign_spec', 'unassign_spec', 'claim_spec', 'unclaim_spec', 'create_ac', 'list_acs',
  'provision_ac_emission', 'get_ac', 'get_test_matrix', 'discontinue_test_events', 'update_ac', 'delete_ac',
  'propose_ac_supersession', 'accept_ac_supersession', 'reject_ac_supersession', 'override_done_gate',
  'link_ac_to_decision', 'list_skills', 'get_skill', 'update_skill', 'add_comment', 'update_comment',
  'memex__send_slack_message', 'memex__send_discord_message',
] as const;

/** The verbs an old verb-dispatched tool took (a4278f61's summary). A rename carries
 *  the caller's verb across, so each of them must be an operation of the new tool. */
const OLD_VERBS: Readonly<Record<string, readonly string[]>> = {
  update_skill: ['create', 'edit', 'delete', 'restore'],
};

/** Part of an old tool's capability that moved to a tool no alias reaches. t-11
 *  split update_skill: removing a file and overwriting one at an existing path left
 *  `edit` for skill_file (dec-3), so skill:edit no longer carries them. */
const MOVED: Readonly<Record<string, readonly string[]>> = {
  update_skill: ['skill_file:delete', 'skill_file:replace'],
};

/** Tools added AFTER the fold, each by a Spec of its own that raised TOOL_CEILING
 *  with its reason (std-54 cl-5). They carry no old capability, so no old name may
 *  reach them; they are kept apart here so the fold's own claim stays checked as
 *  it was: 36 live tools reached by the 75 old names. */
const ADDED_AFTER_FOLD: Readonly<Record<string, string>> = {
  milestone: 'spec-590 t-12: the milestone write tool (create, update, ac, order, rank, archive)',
};

/** Tools of the fold removed AFTER it, each by a Spec that removed the capability on
 *  purpose and lowered TOOL_CEILING (std-54 cl-6). spec-651 removed per-Spec roles:
 *  `role`'s assignment and checkout verbs moved to `spec`, and its role verb went. */
const REMOVED_AFTER_FOLD: Readonly<Record<string, string>> = {
  role: 'spec-651: per-Spec roles removed; assign / unassign / claim / unclaim moved to spec',
};

/** Old names whose capability was removed on purpose after the fold — they answer
 *  with an honest tombstone instead of reaching a tool. */
const CAPABILITY_REMOVED: Readonly<Record<string, string>> = {
  set_spec_role: 'spec-651: there is no per-Spec role to set',
  get_spec_roles: 'spec-651: there is no per-Spec role to read',
};

const live = new Set<string>(toolManifest.map((entry) => entry.name));
const folded = new Set<string>([...live].filter((name) => !(name in ADDED_AFTER_FOLD)));

/** Where an old name's capability lives now, or why it is lost. */
function reach(name: string): { live: true } | { op: string } | { lost: string } {
  if (live.has(name)) return { live: true };
  const retired = resolveRetiredCall(name, {});
  if (retired?.kind !== 'dispatch') return { lost: retired ? `tombstoned: ${retired.message}` : 'not retired' };
  const verbs: string[] = operationsOf(retired.tool);
  if (retired.verb === null) {
    // A rename: the caller's own verb carries across, so every verb the old tool took
    // must still be declared.
    const missing = (OLD_VERBS[name] ?? []).filter((verb) => !verbs.includes(`${retired.tool}:${verb}`));
    if (!(name in OLD_VERBS)) return { lost: `renamed to ${retired.tool}, but its old verbs are not recorded here` };
    if (missing.length > 0) return { lost: `${retired.tool} does not declare ${missing.join(', ')}` };
    const moved = (MOVED[name] ?? []).filter((op) => !operationsOf(op.split(':')[0]).includes(op as never));
    return moved.length === 0 ? { op: retired.tool } : { lost: `moved to ${moved.join(', ')}, which is not declared` };
  }
  const op = `${retired.tool}:${retired.verb}`;
  return verbs.includes(op) ? { op } : { lost: `dispatches to ${op}, which ${retired.tool} does not declare` };
}

describe('no capability lost on the folded surface (spec-511 dec-13)', () => {
  it('the old surface is the 75 tools of a4278f61, the folded one is 36', () => {
    tagAc(AC_NO_CAPABILITY_LOST);
    tagAc(AC_CAPABILITY_TEST);
    expect(new Set(OLD_SURFACE).size).toBe(75);
    expect(folded.size + Object.keys(REMOVED_AFTER_FOLD).length).toBe(36);
    expect(Object.keys(REMOVED_AFTER_FOLD).filter((name) => live.has(name))).toEqual([]);
    // Every later addition is live, so the list cannot hide a dropped tool.
    expect(Object.keys(ADDED_AFTER_FOLD).filter((name) => !live.has(name))).toEqual([]);
    expect(live.size).toBe(36 + Object.keys(ADDED_AFTER_FOLD).length - Object.keys(REMOVED_AFTER_FOLD).length);
  });

  it('every old tool name is a live tool or dispatches to an operation a live tool declares', () => {
    tagAc(AC_NO_CAPABILITY_LOST);
    tagAc(AC_CAPABILITY_TEST);
    const lost = OLD_SURFACE.flatMap((name) => {
      if (name in CAPABILITY_REMOVED) return [];
      const where = reach(name);
      return 'lost' in where ? [`${name}: ${where.lost}`] : [];
    });
    expect(lost, lost.join('\n')).toEqual([]);
  });

  it('every live tool is reached by an old name, or is where part of one moved (#838 review M1)', () => {
    tagAc(AC_NO_CAPABILITY_LOST);
    tagAc(AC_CAPABILITY_TEST);
    const reached = new Set<string>();
    // Built from where each name points, not from reach()'s verdict: a defect in a
    // moved operation is reported by the test above, at the tool it is in (#838 L1).
    for (const name of OLD_SURFACE) {
      if (live.has(name)) reached.add(name);
      const retired = resolveRetiredCall(name, {});
      if (retired?.kind === 'dispatch') reached.add(retired.tool);
      for (const op of MOVED[name] ?? []) reached.add(op.split(':')[0]);
    }
    const unreached = [...folded].filter((name) => !reached.has(name));
    expect(unreached, `live tools no old name reaches: ${unreached.join(', ')}`).toEqual([]);
    // A tool added after the fold is new capability: an old name reaching it would
    // mean it is a moved one, which belongs in MOVED, not here.
    const misfiled = Object.keys(ADDED_AFTER_FOLD).filter((name) => reached.has(name));
    expect(misfiled, `added after the fold, yet an old name reaches it: ${misfiled.join(', ')}`).toEqual([]);
  });

  it('the check fails on a name that reaches nothing', () => {
    tagAc(AC_NO_CAPABILITY_LOST);
    tagAc(AC_CAPABILITY_TEST);
    expect(reach('drop_everything')).toEqual({ lost: 'not retired' });
  });
});
