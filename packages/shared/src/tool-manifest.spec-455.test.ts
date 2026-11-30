// spec-455 t-5 (ac-21): `place` is a fourth verb on the existing `spec` tool — not a
// new tool (std-54) — declared once, here, in the manifest (std-16). The runtime half
// (schema + handler) is pinned by the server's spec-place integration suite; this
// file pins the contract the manifest states.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { resolveOperation, toolManifest } from './tool-manifest.js';

const AC_21 = 'mindset-prod/memex-building-itself/specs/spec-455/acs/ac-21';
const AC_10 = 'mindset-prod/memex-building-itself/specs/spec-455/acs/ac-10';

const spec = () => toolManifest.find((e) => e.name === 'spec');

describe('spec(verb: place) in the tool manifest (spec-455 ac-21)', () => {
  it('is a verb of the existing spec tool: not read-only, not destructive, no home phase', () => {
    tagAc(AC_21);
    const entry = spec();
    expect(entry).toBeDefined();
    // spec-589 t-3 added pause, unpause and proceed; spec-651 moved assign, unassign,
    // claim and unclaim here from the removed role tool (std-54: verbs, not tools).
    // spec-660 added attach and detach (assets).
    expect(Object.keys(entry!.verbs).sort()).toEqual(['assign', 'attach', 'claim', 'detach', 'draft', 'override', 'pause', 'place', 'proceed', 'ready', 'supersede', 'unassign', 'unclaim', 'unpause', 'update']);
    expect(entry!.verbs.place).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(resolveOperation('spec', { verb: 'place' })?.key).toBe('spec:place');
  });

  it('adds no tool: one `spec` entry, and no placement tool of its own', () => {
    tagAc(AC_21);
    expect(toolManifest.filter((e) => e.name === 'spec')).toHaveLength(1);
    const names = toolManifest.map((e) => e.name);
    for (const stray of ['place', 'place_spec', 'spec_place', 'place_specs', 'reorder', 'reorder_specs']) {
      expect(names, `${stray} must be a verb, not a tool`).not.toContain(stray);
    }
  });

  it('documents the arguments as relative only: after / before / top, never a position or key', () => {
    tagAc(AC_21);
    tagAc(AC_10);
    const entry = spec()!;
    expect(entry.args).toMatch(/\brefs\?/);
    expect(entry.args).toMatch(/\bafter\?/);
    expect(entry.args).toMatch(/\bbefore\?/);
    expect(entry.args).toMatch(/\btop\?/);
    expect(entry.args).not.toMatch(/position|index|boardKey|\bkey\b|rank/i);
    expect(entry.summary).toMatch(/\bplace\b/);
    expect(entry.summary).toMatch(/after|before|top/);
  });
});
