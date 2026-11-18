import { describe, expect, it } from 'vitest';
import {
  MEMEX_FEATURE_DEFINITIONS,
  MEMEX_FEATURE_SLUGS,
  isFeatureOn,
  type MemexFeatureState,
} from './index.js';

describe('isFeatureOn', () => {
  it('treats a null or absent state as every feature on', () => {
    for (const slug of MEMEX_FEATURE_SLUGS) {
      expect(isFeatureOn(null, slug)).toBe(true);
      expect(isFeatureOn(undefined, slug)).toBe(true);
    }
  });

  it('turns on only the slugs a non-null state lists', () => {
    const state: MemexFeatureState = {
      features: { drift: { via: 'used', at: '2026-11-18T00:00:00.000Z' } },
    };
    expect(isFeatureOn(state, 'drift')).toBe(true);
    for (const slug of MEMEX_FEATURE_SLUGS.filter((s) => s !== 'drift')) {
      expect(isFeatureOn(state, slug)).toBe(false);
    }
  });

  it('treats an empty state as every feature off', () => {
    for (const slug of MEMEX_FEATURE_SLUGS) {
      expect(isFeatureOn({ features: {} }, slug)).toBe(false);
    }
  });

  it('keeps the agreed slug list', () => {
    expect(MEMEX_FEATURE_SLUGS).toEqual([
      'trails',
      'skills',
      'milestones',
      'drift',
      'issues',
      'qa-reports',
      'pulse',
      'insights',
      'scaffold',
    ]);
  });
});

describe('MEMEX_FEATURE_DEFINITIONS', () => {
  it('describes every feature and nothing else', () => {
    expect(Object.keys(MEMEX_FEATURE_DEFINITIONS).sort()).toEqual([...MEMEX_FEATURE_SLUGS].sort());
    for (const slug of MEMEX_FEATURE_SLUGS) {
      expect(MEMEX_FEATURE_DEFINITIONS[slug].label).not.toBe('');
      expect(MEMEX_FEATURE_DEFINITIONS[slug].description).not.toBe('');
    }
  });

  it('gives no automatic route to the features only an admin turns on', () => {
    expect(MEMEX_FEATURE_DEFINITIONS.milestones.comesOn).toBeNull();
    expect(MEMEX_FEATURE_DEFINITIONS.scaffold.comesOn).toBeNull();
  });
});
