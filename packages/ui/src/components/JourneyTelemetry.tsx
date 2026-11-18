// spec-632: signed-in journey signals that no single page owns. Renders nothing.
//   - app.session_started: on arrival and after 30 minutes away, the return signal.
//   - nav.route_changed on flat pages such as setup and settings. Tenant pages already
//     report through TenantLayout, so this covers only the rest.
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { tenantBase } from '../api/http';
import { parseTenantFromPathname } from '../utils/tenantUrl';
import { routeTemplate, trackAnonymous, useTelemetry } from '../hooks/useTelemetry';
import type { RegisteredEventName } from '@memex/shared';

const LAST_ACTIVE_KEY = 'memex.journey.lastActive';
const SESSION_GAP_MS = 30 * 60 * 1000;
const SETTLE_MS = 1200;

function readLastActive(): number | null {
  try {
    const value = Number(window.sessionStorage.getItem(LAST_ACTIVE_KEY));
    return value > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeLastActive(at: number): void {
  try {
    window.sessionStorage.setItem(LAST_ACTIVE_KEY, String(at));
  } catch {
    // Storage unavailable: the in-memory guard below still prevents repeats.
  }
}

export function JourneyTelemetry() {
  const { pathname } = useLocation();
  const { track } = useTelemetry(true);
  const lastRoute = useRef<string | null>(null);
  const lastActive = useRef<number | null>(null);

  useEffect(() => {
    // Deferred so a route the user bounces straight off records nothing (std-35 cl-6).
    const timer = setTimeout(() => {
      const send = (name: RegisteredEventName, props: Record<string, unknown>) => {
        if (tenantBase()) track(name, props);
        else trackAnonymous(name, props);
      };
      const inTenant = parseTenantFromPathname(pathname) !== null;
      const now = Date.now();
      const previous = lastActive.current ?? readLastActive();
      if (previous === null || now - previous >= SESSION_GAP_MS) {
        send('app.session_started', { surface: inTenant ? 'tenant' : 'flat' });
      }
      lastActive.current = now;
      writeLastActive(now);

      const route = routeTemplate(pathname);
      if (!inTenant && route !== lastRoute.current) {
        lastRoute.current = route;
        send('nav.route_changed', { route });
      }
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [pathname, track]);

  return null;
}
