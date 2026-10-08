// spec-503: the manifest is the steering surface (std-16) — edit_section must
// exist as a planning verb and update_section must point targeted edits at it,
// with both summaries inside the manifest bound.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { toolManifest } from './tool-manifest.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-503/acs/ac-${n}`;

// Mirrors MAX_SUMMARY_LEN in tool-manifest.test.ts — kept in both places so a
// bound change is a deliberate two-file edit.
const MAX_SUMMARY_LEN = 240;

// spec-511 t-12: edit_section and update_section fold into `section` as its edit and
// update verbs. The steering they carried moves into the one `section` summary.
describe('spec-503: the section edit verb + update steering', () => {
  const entry = toolManifest.find((e) => e.name === 'section');

  it('edit is a planning-group mutating verb of section with the one-pair args shape', () => {
    tagAc(AC(9));
    expect(entry).toBeDefined();
    expect(entry!.group).toBe('planning');
    expect(entry!.verbs.edit).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(entry!.args).toMatch(/oldText\?, newText\?, replaceAll\?\)$/);
  });

  it('the summary carries the edit cost advantage and the replaceAll remedy', () => {
    tagAc(AC(9));
    tagAc(AC(6));
    const summary = entry!.summary;
    expect(summary).toMatch(/no body re-emission/i);
    expect(summary).toMatch(/replaceAll/);
    expect(summary.length).toBeLessThanOrEqual(MAX_SUMMARY_LEN);
  });

  it('update is marked as full-body replacement and steers to edit', () => {
    tagAc(AC(9));
    tagAc(AC(6));
    const summary = entry!.summary;
    expect(summary).toMatch(/update replaces the ENTIRE body/);
    expect(summary).toMatch(/prefer edit/);
  });
});
