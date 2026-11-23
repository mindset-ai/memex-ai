// spec-38: the recipient rule moved to @memex/shared so the browser's sign-up
// conversion and the server conversion APIs suppress the same addresses. The SQL twin
// (email_recipient_class) is pinned to it by external-users.spec-635.integration.test.ts.
import { describe, it, expect } from 'vitest';
import { classifyRecipient, forwardableEventProps, isSignupSourceValue, parseSignupSource } from './index.js';

describe('classifyRecipient (spec-632 dec-6, spec-635 dec-5)', () => {
  it.each([
    ['qa@mindset.ai', 'internal'],
    ['QA@MINDSET.AI', 'internal'],
    ['someone@memex.ai', 'internal'],
    ['person@example.com', 'test'],
    ['person@example.co.uk', 'test'],
    ['person@acme.test', 'test'],
    ['person@localhost', 'test'],
    ['no-domain', 'test'],
    ['', 'test'],
    [null, 'test'],
    ['person@notmindset.ai', 'external'],
    ['person@gmail.com', 'external'],
  ] as const)('%s is %s', (email, expected) => {
    expect(classifyRecipient(email)).toBe(expected);
  });
});

describe('signup.source_captured carries campaign labels to Mixpanel (spec-38)', () => {
  it('forwards has_campaign and the five utm values', () => {
    const props = {
      has_campaign: true,
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'sdd_launch',
      utm_content: 'ad_1',
      utm_term: 'spec-driven',
    };
    expect(forwardableEventProps('signup.source_captured', props)).toEqual(props);
  });

  // The utm props use the campaign_label rule: exactly what parseSignupSource accepts
  // at signup, so a stored label is never cut down on its way to Mixpanel.
  const LONG = 'a'.repeat(100);

  it.each([
    ['spaces', 'Spring Sale 2026'],
    ['plus and tilde', 'brand+generic~v2'],
    ['100 characters', LONG],
  ])('keeps a campaign label with %s', (_why, value) => {
    expect(isSignupSourceValue(value)).toBe(true);
    expect(forwardableEventProps('signup.source_captured', { utm_campaign: value, utm_term: value })).toEqual({
      utm_campaign: value,
      utm_term: value,
    });
  });

  it.each([
    ['an email address', 'someone@acme.io'],
    ['markup', '<b>sale</b>'],
    ['101 characters', 'a'.repeat(101)],
    ['a leading space', ' sale'],
  ])('still drops %s, as parseSignupSource does', (_why, value) => {
    expect(isSignupSourceValue(value)).toBe(false);
    expect(parseSignupSource({ utm_campaign: value })).toBeNull();
    expect(forwardableEventProps('signup.source_captured', { has_campaign: true, utm_campaign: value })).toEqual({
      has_campaign: true,
    });
  });

  it('never carries click identifiers', () => {
    const out = forwardableEventProps('signup.source_captured', {
      has_campaign: false,
      utm_source: 'google',
      gclid: 'abc',
      li_fat_id: 'def',
    });
    expect(out).toEqual({ has_campaign: false, utm_source: 'google' });
  });
});
