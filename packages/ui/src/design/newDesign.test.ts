import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  NEW_DESIGN_DEFAULT,
  isNewDesignOn,
  setNewDesignOn,
  useNewDesign,
  syncRootWithNewDesign,
} from './newDesign';

// spec-578 t-1 — the new-design switch's store: browser-only (dec-9), one default
// in one place (dec-11), and every reader agrees on the value.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';
const STORAGE_KEY = 'memex.newDesign';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('spec-578 ac-32: the choice lives in the browser only', () => {
  it('reads the default when nothing is stored', () => {
    tagAc(`${AC}/ac-32`);
    expect(isNewDesignOn()).toBe(NEW_DESIGN_DEFAULT);
  });

  it('survives a reload: what was set is what is read back from storage', () => {
    tagAc(`${AC}/ac-32`);
    setNewDesignOn(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('on');
    expect(isNewDesignOn()).toBe(true);
    setNewDesignOn(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('off');
    expect(isNewDesignOn()).toBe(false);
  });

  it('an explicit choice outlives a change of default', () => {
    tagAc(`${AC}/ac-32`);
    // A stored "off" is read as off whatever the default, so flipping the default
    // at dec-11 step 2 does not overrule someone who turned it off.
    localStorage.setItem(STORAGE_KEY, 'off');
    expect(isNewDesignOn()).toBe(false);
    localStorage.setItem(STORAGE_KEY, 'on');
    expect(isNewDesignOn()).toBe(true);
  });

  it('an unreadable or garbage value falls back to the default', () => {
    tagAc(`${AC}/ac-32`);
    localStorage.setItem(STORAGE_KEY, 'maybe');
    expect(isNewDesignOn()).toBe(NEW_DESIGN_DEFAULT);
  });

  it('blocked storage shows the default and never throws, on read or write', () => {
    tagAc(`${AC}/ac-32`);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(isNewDesignOn()).toBe(NEW_DESIGN_DEFAULT);
    expect(() => setNewDesignOn(true)).not.toThrow();
    // The toggle still responds for this tab even though nothing could be stored.
    expect(isNewDesignOn()).toBe(true);
    vi.restoreAllMocks();
    setNewDesignOn(NEW_DESIGN_DEFAULT); // leave the module as the next test expects
  });

  it('writing the choice sends no request to the server', () => {
    tagAc(`${AC}/ac-32`);
    tagAc(`${AC}/ac-11`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    setNewDesignOn(true);
    setNewDesignOn(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('spec-578 ac-11: every reader in the app agrees on the choice', () => {
  it('a mounted reader re-renders when the choice changes elsewhere', () => {
    tagAc(`${AC}/ac-11`);
    const { result } = renderHook(() => useNewDesign());
    expect(result.current).toBe(NEW_DESIGN_DEFAULT);
    act(() => setNewDesignOn(!NEW_DESIGN_DEFAULT));
    expect(result.current).toBe(!NEW_DESIGN_DEFAULT);
  });
});

// ac-36's first half: the default is one value in one place, so moving from opt-in to
// default-on changes that value and nothing else. (Its journeys half: the spec-578
// journeys for the new design, and the whole existing suite for the old one.)
describe('spec-578 ac-36: the default and the storage key have one home', () => {
  const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return sourceFiles(p);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
    });
  }

  it('the default is off during the beta (dec-11 step 1)', () => {
    tagAc(`${AC}/ac-36`);
    expect(NEW_DESIGN_DEFAULT).toBe(false);
  });

  it('only the store module names the storage key or defines the default', () => {
    tagAc(`${AC}/ac-36`);
    const offenders = sourceFiles(srcRoot)
      .filter((f) => {
        const src = readFileSync(f, 'utf8');
        return src.includes(STORAGE_KEY) || /NEW_DESIGN_DEFAULT\s*=/.test(src);
      })
      .map((f) => relative(srcRoot, f));
    expect(offenders).toEqual(['design/newDesign.ts']);
  });
});

// spec-578 t-2 — the switch reaches the document root, where the typography is scoped.
describe('spec-578 t-2: the document root follows the switch', () => {
  it('marks <html> when on, clears it when off, and follows later changes', () => {
    setNewDesignOn(true);
    const stop = syncRootWithNewDesign();
    expect(document.documentElement.dataset.design).toBe('new');
    setNewDesignOn(false);
    expect(document.documentElement.dataset.design).toBeUndefined();
    setNewDesignOn(true);
    expect(document.documentElement.dataset.design).toBe('new');
    stop();
    setNewDesignOn(false);
    // After stop() the root no longer follows.
    expect(document.documentElement.dataset.design).toBe('new');
    delete document.documentElement.dataset.design;
  });
});
