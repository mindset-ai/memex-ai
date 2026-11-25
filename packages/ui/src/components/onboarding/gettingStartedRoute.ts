// spec-643 (dec-4): which Getting Started a person sees, A (today's checklist) or B (the
// agent-first route). `?route=b` chooses B and `?route=a` goes back; the choice is remembered
// for this browser tab. None of it counts unless the server's prototype switch is on
// (session.gettingStartedB, never on for prod): everywhere else it is route A. A later A/B
// assignment can set the same value server-side.

import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../AuthContext';

export type GettingStartedRouteId = 'a' | 'b';

const STORAGE_KEY = 'memex.gettingStarted.route';

function readStored(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(route: GettingStartedRouteId): void {
  try {
    if (route === 'b') sessionStorage.setItem(STORAGE_KEY, 'b');
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: the parameter still works for this page view.
  }
}

/** The route for a `?route=` value and what this tab remembered, with the switch on or off. */
export function chooseGettingStartedRoute(
  param: string | null,
  stored: string | null,
  enabled: boolean,
): GettingStartedRouteId {
  if (!enabled) return 'a';
  if (param === 'a' || param === 'b') return param;
  return stored === 'b' ? 'b' : 'a';
}

/** The route this page shows; `?route=a|b` is remembered for the tab when the switch is on. */
export function useGettingStartedRoute(): GettingStartedRouteId {
  const { session } = useAuth();
  const { search } = useLocation();
  const enabled = session?.gettingStartedB === true;
  return useMemo(() => {
    const param = new URLSearchParams(search).get('route');
    const route = chooseGettingStartedRoute(param, readStored(), enabled);
    if (enabled && (param === 'a' || param === 'b')) writeStored(route);
    return route;
  }, [search, enabled]);
}
