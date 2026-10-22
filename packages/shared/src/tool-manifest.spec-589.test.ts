// spec-589 t-3 (ac-19): `pause`, `unpause` and `proceed` are verbs on the existing
// `spec` tool — not a new tool [per std-54] — declared once, here, in the manifest
// [per std-16]. The runtime half (schema, handler, refusals, the checkout and
// read-only gates) is pinned by the server's spec-pause MCP suite; this file pins the
// contract the manifest states.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { resolveOperation, toolManifest } from './tool-manifest.js';

const AC_19 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-19';

const PAUSE_VERBS = ['pause', 'unpause', 'proceed'] as const;

const spec = () => toolManifest.find((e) => e.name === 'spec');

describe('spec(verb: pause | unpause | proceed) in the tool manifest (spec-589 ac-19)', () => {
  it.each(PAUSE_VERBS)('%s is a write verb of the spec tool, never phase-gated and never destructive', (verb) => {
    tagAc(AC_19);
    const entry = spec();
    expect(entry).toBeDefined();
    // readOnly: false is what makes spec-596's write refusal turn away a read-only
    // caller (a visitor to a public Memex) the same way it turns away every write.
    expect(entry!.verbs[verb]).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(resolveOperation('spec', { verb })?.key).toBe(`spec:${verb}`);
  });

  it('adds no tool: one `spec` entry, no pause tool of its own, and the tool count stays 37', () => {
    tagAc(AC_19);
    expect(toolManifest.filter((e) => e.name === 'spec')).toHaveLength(1);
    const names = toolManifest.map((e) => e.name);
    for (const stray of ['pause', 'unpause', 'proceed', 'pause_spec', 'unpause_spec', 'proceed_spec', 'spec_pause']) {
      expect(names, `${stray} must be a verb, not a tool`).not.toContain(stray);
    }
    // TOOL_CEILING is unchanged at 37 (std-54 cl-6); the count is the same as before.
    expect(toolManifest).toHaveLength(37);
  });

  it('keeps the tool a writer, so its MCP readOnlyHint stays false', () => {
    tagAc(AC_19);
    expect(spec()!.readOnlyHint).toBe(false);
    expect(spec()!.destructiveHint).toBe(false);
  });

  it('documents the three verbs and their required reason in the summary; no new argument', () => {
    tagAc(AC_19);
    const entry = spec()!;
    for (const verb of PAUSE_VERBS) expect(entry.summary).toMatch(new RegExp(`\\b${verb}\\b`));
    expect(entry.summary).toMatch(/reason/);
    // `reason` already exists (override, update's reopen), so the signature is unchanged.
    expect(entry.args).toBe(
      'spec(verb, ref, status?, from?, title?, tags?, removeTags?, supersededBy?, note?, reason?, refs?, after?, before?, top?)',
    );
  });
});
