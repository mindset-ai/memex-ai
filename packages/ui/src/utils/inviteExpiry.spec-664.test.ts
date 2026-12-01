// spec-664 (ac-14): a freshly minted 7-day invite link reads "expires in 7d", not "6d".
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { inviteExpiresIn } from './inviteExpiry';

const AC14 = 'mindset-prod/memex-building-itself/specs/spec-664/acs/ac-14';
const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const H = 60 * 60 * 1000;
const D = 24 * H;

describe('inviteExpiresIn', () => {
  it('a 7-day link minted a moment ago reads 7d', () => {
    tagAc(AC14);
    tagAc(AC14.replace(/ac-14$/, 'ac-19'));
    expect(inviteExpiresIn(new Date(NOW + 7 * D - 50), NOW)).toBe('expires in 7d');
    expect(inviteExpiresIn(new Date(NOW + 7 * D).toISOString(), NOW)).toBe('expires in 7d');
  });

  it('rounds up within the day and the hour, and says expired at or past the time', () => {
    tagAc(AC14);
    tagAc(AC14.replace(/ac-14$/, 'ac-19'));
    expect(inviteExpiresIn(new Date(NOW + 2 * D + H), NOW)).toBe('expires in 3d');
    expect(inviteExpiresIn(new Date(NOW + D), NOW)).toBe('expires in 24h');
    expect(inviteExpiresIn(new Date(NOW + 90 * 60 * 1000), NOW)).toBe('expires in 2h');
    expect(inviteExpiresIn(new Date(NOW + 1000), NOW)).toBe('expires in 1h');
    expect(inviteExpiresIn(new Date(NOW), NOW)).toBe('expired');
    expect(inviteExpiresIn('not a date', NOW)).toBe('expired');
  });
});
