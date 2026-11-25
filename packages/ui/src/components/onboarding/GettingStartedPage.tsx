// spec-643 (dec-4): Getting Started at /getting-started and on the /home first-run landing
// renders route A (FirstRunHome, unchanged) or, with `?route=b` and the prototype switch on,
// route B (GettingStartedB). Every usage event fired inside carries which route the person
// saw (ac-7), so the prototype can become an A/B test without changing the events.

import { lazy, Suspense } from 'react';
import { FirstRunHome } from '../../pages/FirstRunHome';
import { TelemetryPropsContext } from '../../hooks/useTelemetry';
import type { GettingStartedVariant } from '../features/useFirstRun';
import { useGettingStartedRoute } from './gettingStartedRoute';

const GettingStartedB = lazy(() => import('../../pages/GettingStartedB').then((m) => ({ default: m.GettingStartedB })));

const ROUTE_A = { route: 'a' } as const;
const ROUTE_B = { route: 'b' } as const;

export function GettingStartedPage({ variant }: { variant?: GettingStartedVariant }) {
  const route = useGettingStartedRoute();
  return (
    <TelemetryPropsContext.Provider value={route === 'b' ? ROUTE_B : ROUTE_A}>
      {route === 'b' ? (
        <Suspense fallback={null}>
          <GettingStartedB variant={variant} />
        </Suspense>
      ) : (
        <FirstRunHome variant={variant} />
      )}
    </TelemetryPropsContext.Provider>
  );
}
