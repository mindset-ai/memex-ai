// spec-693 (std-35): the events the new onboarding records, and the goal event it retires.
import { describe, expect, it } from 'vitest';
import { USAGE_EVENT_REGISTRY, applyEventPropRules, getUsageEventDef } from './usage-events-registry.js';

describe('spec-693: onboarding events in the registry', () => {
  it('records that onboarding guidance was first served, by experience and variant only', () => {
    const def = getUsageEventDef('onboarding.guidance_served');
    expect(def?.source).toBe('backend');
    expect(def?.delivery).toBe('direct');
    expect(Object.keys(def!.props).sort()).toEqual(['experience', 'variant']);
    expect(applyEventPropRules('onboarding.guidance_served', { experience: 'new', variant: 'full', text: 'hello' })).toEqual({
      experience: 'new',
      variant: 'full',
    });
  });

  it('records which phrase was copied by its index, never its text', () => {
    const def = getUsageEventDef('getting_started.phrase_copied');
    expect(def?.source).toBe('frontend');
    expect(Object.keys(def!.props)).toEqual(['index']);
    expect(applyEventPropRules('getting_started.phrase_copied', { index: 2, phrase: 'Carry on with spec-1' })).toEqual({
      index: 2,
    });
  });

  it('records a setup token minted, with no properties', () => {
    const def = getUsageEventDef('getting_started.setup_token_minted');
    expect(def?.source).toBe('backend');
    expect(def?.delivery).toBe('direct');
    expect(def?.props).toEqual({});
  });

  it('retires home.goal_selected (dec-6) and keeps it readable', () => {
    expect(getUsageEventDef('home.goal_selected')?.status).toBe('retired');
    // No longer emitted, so no longer a required journey step the baseline counts missing.
    expect(getUsageEventDef('home.goal_selected')?.journey?.required).toBe(false);
  });

  it('the new events are active', () => {
    for (const name of ['onboarding.guidance_served', 'getting_started.phrase_copied', 'getting_started.setup_token_minted']) {
      const def = USAGE_EVENT_REGISTRY.find((e) => e.name === name);
      expect(def?.status ?? 'active', name).toBe('active');
    }
  });
});
