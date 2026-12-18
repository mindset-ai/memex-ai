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

  it('retires getting_started.phrase_copied with the phrases (spec-695) and keeps it readable', () => {
    const def = getUsageEventDef('getting_started.phrase_copied');
    expect(def?.status).toBe('retired');
    expect(Object.keys(def!.props)).toEqual(['index']);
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

  it('records the Spec-offer switch (spec-695 dec-4) as a direct backend event carrying only on', () => {
    const def = getUsageEventDef('spec_offer.switched');
    expect(def?.source).toBe('backend');
    expect(def?.delivery).toBe('direct');
    expect(def?.props).toEqual({ on: 'boolean' });
    expect(applyEventPropRules('spec_offer.switched', { on: false, email: 'x@y.z' })).toEqual({ on: false });
  });

  it('the new events are active', () => {
    for (const name of ['onboarding.guidance_served', 'getting_started.setup_token_minted', 'spec_offer.switched']) {
      const def = USAGE_EVENT_REGISTRY.find((e) => e.name === name);
      expect(def?.status ?? 'active', name).toBe('active');
    }
  });
});
