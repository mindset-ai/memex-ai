// spec-643 (ac-7): Getting Started usage events record which route the person saw. The page
// stamps `route` on every event fired inside it; the registry keeps it on the Getting
// Started events and drops it from any event that does not declare it.
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { applyEventPropRules } from '@memex/shared';

vi.mock('../../api/http', () => ({
  BASE_URL: '/api',
  tenantBase: vi.fn(() => 'https://app/api/ns/mx'),
  fetchWithRetry: vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))),
}));

import { fetchWithRetry } from '../../api/http';
import { TelemetryPropsContext, useTelemetry } from '../../hooks/useTelemetry';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;
const posted = () =>
  (fetchWithRetry as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls.map(([, init]) =>
    JSON.parse(String(init.body)),
  );

beforeEach(() => vi.clearAllMocks());

describe('the Getting Started route rides every event fired on the page', () => {
  for (const route of ['a', 'b'] as const) {
    it(`route ${route}: home.viewed and connect.* carry route "${route}"`, () => {
      tagAc(AC(7));
      const wrapper = ({ children }: { children: ReactNode }) => (
        <TelemetryPropsContext.Provider value={{ route }}>{children}</TelemetryPropsContext.Provider>
      );
      const { result } = renderHook(() => useTelemetry(true), { wrapper });
      result.current.track('home.viewed');
      result.current.track('connect.client_selected', { client: 'cursor', surface: 'home' });
      expect(posted()).toEqual([
        { name: 'home.viewed', props: { route } },
        { name: 'connect.client_selected', props: { route, client: 'cursor', surface: 'home' } },
      ]);
    });
  }

  it('outside Getting Started nothing is stamped', () => {
    tagAc(AC(7));
    const { result } = renderHook(() => useTelemetry(true));
    result.current.track('connect.client_selected', { client: 'cursor', surface: 'settings' });
    expect(posted()).toEqual([{ name: 'connect.client_selected', props: { client: 'cursor', surface: 'settings' } }]);
  });

  it('the registry keeps route a|b on the Getting Started events, and nothing else', () => {
    tagAc(AC(7));
    for (const name of ['home.viewed', 'home.goal_selected', 'connect.client_selected', 'connect.install_action', 'connect.prompt_copied']) {
      expect(applyEventPropRules(name, { route: 'b' }), name).toEqual({ route: 'b' });
      expect(applyEventPropRules(name, { route: 'c' }), name).toBeUndefined();
    }
    expect(applyEventPropRules('agent.run_finished', { route: 'b' })).toBeUndefined();
  });
});
