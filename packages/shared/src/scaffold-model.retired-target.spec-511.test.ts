// spec-511 t-13 — a nudge target that names a RETIRED tool is read through the
// alias table, against a synthetic dataset (the mechanism, not BASE_SCAFFOLD).
// Org additions store their target tool by name, so a fold must not silence them:
//   - an alias (create_task → task:create) fires on that verb only;
//   - a rename that carries the verb (update_skill → skill) fires on every verb;
//   - a tombstone (no replacement) never matches a live tool;
//   - a live name compares exactly, as before.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { toNudge, type GuidanceBlock, type ScaffoldDataset } from './scaffold-model.js';

const AC_ALIAS = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-11';

const block = (text: string, tool: string): GuidanceBlock => ({
  kind: 'guidance_block',
  source: 'base',
  target: { tool },
  text,
  enabled: true,
  order: 0,
});

const datasetOf = (...blocks: GuidanceBlock[]): ScaffoldDataset =>
  ({ phases: [], promptBlocks: [], tools: [], transitions: [], baseGuidance: blocks, promptButtons: [] }) as unknown as ScaffoldDataset;

describe('spec-511 — a retired target tool name keeps matching its replacement', () => {
  it('an alias fires on its own verb and on no sibling', () => {
    tagAc(AC_ALIAS);
    const dataset = datasetOf(block('OLD', 'create_task'));
    expect(toNudge({ dataset, tool: 'task', operation: 'task:create' })).toBe('OLD');
    expect(toNudge({ dataset, tool: 'task', operation: 'task:update' })).toBe('');
    // A caller that cannot say which verb asserts nothing.
    expect(toNudge({ dataset, tool: 'task' })).toBe('');
    // The old name is no longer dispatched under its own name.
    expect(toNudge({ dataset, tool: 'create_task' })).toBe('');
  });

  it('a rename that carries the verb fires on every verb of the new tool', () => {
    const dataset = datasetOf(block('RENAMED', 'update_skill'));
    expect(toNudge({ dataset, tool: 'skill', operation: 'skill:update' })).toBe('RENAMED');
    expect(toNudge({ dataset, tool: 'skill', operation: 'skill:create' })).toBe('RENAMED');
    expect(toNudge({ dataset, tool: 'task', operation: 'task:create' })).toBe('');
  });

  it('a tombstone never matches a live tool, and a live name still compares exactly', () => {
    const dataset = datasetOf(block('GONE', 'get_repo_overview'), block('LIVE', 'task'));
    expect(toNudge({ dataset, tool: 'task', operation: 'task:update' })).toBe('LIVE');
    expect(toNudge({ dataset, tool: 'skill', operation: 'skill:update' })).toBe('');
    // A prototype key is not an alias.
    expect(toNudge({ dataset: datasetOf(block('PROTO', 'constructor')), tool: 'task' })).toBe('');
  });
});
