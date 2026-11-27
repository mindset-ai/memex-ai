// spec-651 ac-5: the assignment and checkout verbs live on `spec`, and only there.
//
// spec-511 t-11 folded set_spec_role / assign_spec / unassign_spec / claim_spec /
// unclaim_spec into a `role` tool. spec-651 removed per-Spec roles — everyone in a
// Memex can edit every Spec — so `role` went too: its `set` verb has no meaning left,
// and assign / unassign / claim / unclaim moved, unchanged, onto `spec` (a Spec's
// lifecycle) [per std-54: verbs, not tools]. Two tools answering the same operation
// is the drift std-54 exists to stop, and for claim/unclaim it would also split the
// checkout signal the memex-checkout plugin reads. So the four verbs are pinned to
// `spec`, and `set` is pinned to nowhere.
//
// One named exception (spec-605 dec-5): `comment` declares `assign` and `unassign`
// for a comment's own owner, which is a different resource from a Spec's assignee.
// The exception is exact: any other of these verbs on `comment`, or either verb on
// any other tool, is still a stray.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { isAutoAssignExempt, toolManifest } from './tool-manifest.js';

const AC_5 = 'mindset-prod/memex-building-itself/specs/spec-651/acs/ac-5';
const AC_3 = 'mindset-prod/memex-building-itself/specs/spec-651/acs/ac-3';

const SPEC_VERBS = ['assign', 'unassign', 'claim', 'unclaim'] as const;

/** The only of these verbs another tool may declare, each named in full. */
const ALLOWED_ELSEWHERE: ReadonlySet<string> = new Set(['comment:assign', 'comment:unassign']);

type Entry = { name: string; verbs: Readonly<Record<string, unknown>> };

/** Every `tool:verb` outside `spec` that declares one of the verbs, less the named exception. */
function strayVerbs(manifest: readonly Entry[]): string[] {
  return manifest
    .filter((e) => e.name !== 'spec')
    .flatMap((e) =>
      Object.keys(e.verbs)
        .filter((v) => (SPEC_VERBS as readonly string[]).includes(v))
        .map((v) => `${e.name}:${v}`),
    )
    .filter((op) => !ALLOWED_ELSEWHERE.has(op));
}

describe('spec-651 ac-5: assignment and checkout are verbs of `spec`; per-Spec roles are gone', () => {
  it('there is no role tool, and get has no roles view', () => {
    tagAc(AC_5);
    tagAc(AC_3);
    expect(toolManifest.map((e) => e.name)).not.toContain('role');
    const get = toolManifest.find((e) => e.name === 'get');
    expect(Object.keys(get!.verbs)).not.toContain('roles');
    expect(get!.summary).not.toMatch(/\broles\b/);
  });

  it('spec declares all four assignment and checkout verbs, and no tool declares set', () => {
    tagAc(AC_5);
    const spec = toolManifest.find((e) => e.name === 'spec');
    expect(Object.keys(spec!.verbs)).toEqual(expect.arrayContaining([...SPEC_VERBS]));
    expect(spec!.args).toContain('user?');
    for (const e of toolManifest) {
      expect(Object.keys(e.verbs), `${e.name} must not set a per-Spec role`).not.toContain('set');
    }
  });

  it('no other tool declares any of them beyond the named exception', () => {
    tagAc(AC_5);
    expect(strayVerbs(toolManifest)).toEqual([]);
  });

  it('the check reports a verb declared on another tool, and the exception is exact', () => {
    tagAc(AC_5);
    const comment = toolManifest.find((e) => e.name === 'comment');
    const withStrays: Entry[] = [
      ...toolManifest.filter((e) => e.name !== 'comment'),
      { name: 'comment', verbs: { ...comment!.verbs, claim: {} } },
      { name: 'task', verbs: { create: {}, assign: {} } },
    ];
    expect(strayVerbs(withStrays).sort()).toEqual(['comment:claim', 'task:assign']);
  });

  it('the four verbs are exempt from auto-assignment; the rest of spec is not', () => {
    tagAc(AC_5);
    for (const verb of SPEC_VERBS) {
      expect(isAutoAssignExempt('spec', { verb }), `spec:${verb}`).toBe(true);
    }
    expect(isAutoAssignExempt('spec', { verb: 'update' })).toBe(false);
    expect(isAutoAssignExempt('notify', { destination: 'slack' })).toBe(true);
    expect(isAutoAssignExempt('task', { verb: 'create' })).toBe(false);
  });
});
