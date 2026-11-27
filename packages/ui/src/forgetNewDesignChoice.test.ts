import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { forgetNewDesignChoice } from './forgetNewDesignChoice';

const AC = 'mindset-prod/memex-building-itself/specs/spec-645/acs';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('spec-645 dec-3: the retired new-design choice is forgotten on load', () => {
  it.each(['on', 'off'])('removes a stored %s choice', (stored) => {
    tagAc(`${AC}/ac-9`);
    tagAc(`${AC}/ac-1`);
    localStorage.setItem('memex.newDesign', stored);
    localStorage.setItem('memex.other', 'kept');
    forgetNewDesignChoice();
    expect(localStorage.getItem('memex.newDesign')).toBeNull();
    expect(localStorage.getItem('memex.other')).toBe('kept');
  });

  it('does not throw when storage is blocked', () => {
    tagAc(`${AC}/ac-9`);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(() => forgetNewDesignChoice()).not.toThrow();
  });
});
