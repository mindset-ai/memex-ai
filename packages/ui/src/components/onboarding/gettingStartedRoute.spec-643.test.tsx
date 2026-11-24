// spec-643 (dec-4, ac-12 / ac-1 / ac-2): ?route=b chooses Getting Started B and is remembered
// for the tab, ?route=a clears it, and with the prototype switch off it is always route A.
import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;
const auth = vi.hoisted(() => ({ enabled: true }));
vi.mock('../AuthContext', () => ({ useAuth: () => ({ session: { gettingStartedB: auth.enabled } }) }));

import { chooseGettingStartedRoute, useGettingStartedRoute } from './gettingStartedRoute';

const at = (url: string) => {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>;
  return renderHook(() => useGettingStartedRoute(), { wrapper }).result.current;
};

beforeEach(() => {
  auth.enabled = true;
  sessionStorage.clear();
});

describe('chooseGettingStartedRoute', () => {
  it('the parameter wins, then the stored choice, then A', () => {
    tagAc(AC(12));
    expect(chooseGettingStartedRoute('b', null, true)).toBe('b');
    expect(chooseGettingStartedRoute('a', 'b', true)).toBe('a');
    expect(chooseGettingStartedRoute(null, 'b', true)).toBe('b');
    expect(chooseGettingStartedRoute(null, null, true)).toBe('a');
    expect(chooseGettingStartedRoute('nonsense', null, true)).toBe('a');
  });

  it('with the switch off, it is A whatever the parameter or stored value', () => {
    tagAc(AC(12));
    tagAc(AC(2));
    expect(chooseGettingStartedRoute('b', 'b', false)).toBe('a');
    expect(chooseGettingStartedRoute(null, 'b', false)).toBe('a');
  });
});

describe('useGettingStartedRoute', () => {
  it('?route=b on getting-started and home selects B and is remembered for the tab; ?route=a clears it', () => {
    tagAc(AC(12));
    tagAc(AC(1));
    expect(at('/acme/main/getting-started?route=b')).toBe('b');
    expect(at('/acme/main/home')).toBe('b');
    expect(at('/acme/main/getting-started?route=a')).toBe('a');
    expect(at('/acme/main/getting-started')).toBe('a');
    expect(sessionStorage.getItem('memex.gettingStarted.route')).toBeNull();
  });

  it('without the parameter it is route A', () => {
    tagAc(AC(1));
    expect(at('/acme/main/getting-started')).toBe('a');
  });

  it('with the switch off, ?route=b shows A and remembers nothing', () => {
    tagAc(AC(2));
    tagAc(AC(12));
    auth.enabled = false;
    expect(at('/acme/main/getting-started?route=b')).toBe('a');
    expect(sessionStorage.getItem('memex.gettingStarted.route')).toBeNull();
    sessionStorage.setItem('memex.gettingStarted.route', 'b');
    expect(at('/acme/main/home')).toBe('a');
  });

  it('survives storage that throws', () => {
    tagAc(AC(12));
    const blocked = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(at('/acme/main/getting-started?route=b')).toBe('b');
    expect(at('/acme/main/getting-started')).toBe('a');
    blocked.mockRestore();
  });
});
