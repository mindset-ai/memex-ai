// spec-38: the recipient rule moved to @memex/shared so the browser's sign-up
// conversion and the server conversion APIs suppress the same addresses. The SQL twin
// (email_recipient_class) is pinned to it by external-users.spec-635.integration.test.ts.
import { describe, it, expect } from 'vitest';
import { classifyRecipient, forwardableEventProps } from './index.js';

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

  it('drops a value that is not a token, and never carries click identifiers', () => {
    const out = forwardableEventProps('signup.source_captured', {
      has_campaign: false,
      utm_source: 'google',
      utm_term: 'spec driven development',
      gclid: 'abc',
      li_fat_id: 'def',
    });
    expect(out).toEqual({ has_campaign: false, utm_source: 'google' });
  });
});
