// spec-511 ac-20: presence and responsibility live on `role`, and only there.
//
// t-11 folded set_spec_role / assign_spec / unassign_spec / claim_spec /
// unclaim_spec into `role`. t-12/t-13 then build a `spec` tool whose verbs sit
// right next to these (a Spec's lifecycle), and the natural slip is to give it a
// `claim` or an `assign` too. Two tools answering the same operation is the
// drift std-54 exists to stop, and for claim/unclaim it also splits the checkout
// signal the memex-checkout plugin reads. So the five verbs are pinned to `role`.
//
// One named exception (spec-605 dec-5): `comment` declares `assign` and `unassign`
// for a comment's own owner, which is a different resource from a Spec's assignee,
// so it answers no operation `role` answers. The exception is exact: any other role
// verb on `comment`, or either verb on any other tool, is still a stray.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { toolManifest } from './tool-manifest.js';

const AC_20 = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-20';

const ROLE_VERBS = ['set', 'assign', 'unassign', 'claim', 'unclaim'] as const;

/** The only role verbs another tool may declare, each named in full. */
const ALLOWED_ELSEWHERE: ReadonlySet<string> = new Set(['comment:assign', 'comment:unassign']);

type Entry = { name: string; verbs: Readonly<Record<string, unknown>> };

/** Every `tool:verb` outside `role` that declares one of the role verbs, less the named exception. */
function strayRoleVerbs(manifest: readonly Entry[]): string[] {
  return manifest
    .filter((e) => e.name !== 'role')
    .flatMap((e) =>
      Object.keys(e.verbs)
        .filter((v) => (ROLE_VERBS as readonly string[]).includes(v))
        .map((v) => `${e.name}:${v}`),
    )
    .filter((op) => !ALLOWED_ELSEWHERE.has(op));
}

describe('spec-511 ac-20: the role verbs belong to `role`, with one named exception', () => {
  it('role declares all five presence and responsibility verbs', () => {
    tagAc(AC_20);
    const role = toolManifest.find((e) => e.name === 'role');
    expect(role, 'the role tool is missing from the manifest').toBeDefined();
    expect(Object.keys(role!.verbs).sort()).toEqual([...ROLE_VERBS].sort());
  });

  it('no other tool, the spec tool included, declares any of them beyond the named exception', () => {
    tagAc(AC_20);
    expect(strayRoleVerbs(toolManifest)).toEqual([]);
  });

  it('the check reports a role verb declared on another tool', () => {
    tagAc(AC_20);
    const withStray: Entry[] = [
      ...toolManifest,
      { name: 'spec', verbs: { create: {}, claim: {} } },
    ];
    expect(strayRoleVerbs(withStray)).toEqual(['spec:claim']);
  });

  it('the exception is exact: comment may not claim, and no other tool may assign', () => {
    tagAc(AC_20);
    const comment = toolManifest.find((e) => e.name === 'comment');
    expect(Object.keys(comment?.verbs ?? {})).toEqual(expect.arrayContaining(['assign', 'unassign']));
    const withStrays: Entry[] = [
      ...toolManifest.filter((e) => e.name !== 'comment'),
      { name: 'comment', verbs: { ...comment!.verbs, claim: {} } },
      { name: 'task', verbs: { create: {}, assign: {} } },
    ];
    expect(strayRoleVerbs(withStrays).sort()).toEqual(['comment:claim', 'task:assign']);
  });
});
