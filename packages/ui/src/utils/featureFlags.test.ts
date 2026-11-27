// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { isNewExperienceSession } from './featureFlags';
import type { SessionPayload } from '../api/client';

// spec-629 — the pure session predicates. (spec-649 deleted the hide-list ones.)

function sessionWith(): SessionPayload {
  return {
    user: { id: 'u-1', email: 'a@b.com', name: 'A', status: 'active', emailVerified: true },
    memberships: [],
    currentMemexId: null,
    currentRole: null,
    needsOnboarding: false,
  };
}

describe('isNewExperienceSession (spec-629)', () => {
  it('treats no session, or one cached without the field, as an existing user', () => {
    expect(isNewExperienceSession(null)).toBe(false);
    expect(isNewExperienceSession(sessionWith())).toBe(false);
  });

  it('follows the value the server sent', () => {
    expect(isNewExperienceSession({ ...sessionWith(), newExperience: true })).toBe(true);
    expect(isNewExperienceSession({ ...sessionWith(), newExperience: false })).toBe(false);
  });
});
