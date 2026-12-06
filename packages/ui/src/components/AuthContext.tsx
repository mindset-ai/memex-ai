import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
} from 'react';
import {
  ssoLoginApi,
  signupApi,
  loginApi,
  magicLinkRequestApi,
  passwordResetRequestApi,
  fetchSessionApi,
  AuthApiError,
  type SessionPayload,
} from '../api/client';
import { readAttributionCookie, fireSignupConversion } from '../lib/attribution';
import { LoginScreen } from './LoginScreen';
import { MemexReadyGate } from './MemexReadyGate';
import { buildBareDomainUrl } from '../utils/tenantUrl';
import { readLastMemex, clearLastMemex } from '../utils/lastMemex';
import { useUserChangeStreamWithToken } from '../hooks/useUserChangeStream';
import { currentDestination } from '../utils/destination';

// t-23 of doc-15: the React UI router is path-based now, so every tenant
// shares one origin (localStorage works across all of them). The legacy
// cross-origin auth handoff (URL fragment `memex-auth=…`) and the
// `?returnTo=` SSO bounce have been retired — they only existed to bridge
// different subdomain origins under the host-based router.

// Restrict `?returnTo=` to the memex.ai host family so an external link can't bounce a
// just-authenticated user off to a third-party site. Kept as a safety net for any legacy
// links that still arrive carrying `?returnTo=` after the path-based rollout — when the
// host check passes we navigate same-origin via window.location.href to the path part.
function isSafeReturnUrl(url: string): boolean {
  try {
    const u = new URL(url, window.location.origin);
    const host = u.hostname.toLowerCase();
    return (
      host === 'memex.ai' ||
      host.endsWith('.memex.ai') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === window.location.hostname
    );
  } catch {
    return false;
  }
}

// Sentinel that survives one reload in dev mode to suppress the automatic session
// bootstrap after a user explicitly clicks "Sign out".
const DEV_LOGOUT_KEY = 'memex-dev-logout';
function consumeDevLogoutSentinel(): boolean {
  if (typeof sessionStorage === 'undefined') return false;
  const v = sessionStorage.getItem(DEV_LOGOUT_KEY);
  if (v) sessionStorage.removeItem(DEV_LOGOUT_KEY);
  return v === '1';
}

interface User {
  /** User id — needed to gate "delete your own comment" (spec-100). */
  id: string;
  name: string;
  email: string;
  picture: string;
  /** spec-574: the letters this user nominated for their avatar; null/absent = derived. */
  avatarLabel?: string | null;
  /** spec-574: the palette key this user picked for their avatar; null/absent = default. */
  avatarColor?: string | null;
}

export interface AuthState {
  token: string | null;
  user: User | null;
  session: SessionPayload | null;
  isAuthenticated: boolean;
  authError: string | null;
  logout: () => void;
  updateSession: (session: SessionPayload) => void;
  /** After signup/login/SSO/magic-link: store token + session, update derived user. */
  acceptSession: (session: SessionPayload) => void;
  /**
   * Re-fetch /api/auth/me and replace the cached session. Use after a mutation
   * that changes the caller's memberships/namespaces (e.g. creating a Memex)
   * when you need the updated session BEFORE proceeding — the user-change SSE
   * also triggers this, but the SSE round-trip can lose a race against a
   * user click that depends on the new membership.
   */
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

// Read at call-time (not module-load) so tests using vi.stubEnv after import
// still control the dev-bypass branch. Vite replaces import.meta.env.VITE_*
// at build time, so production behaviour is identical to a module-level const.
function getGoogleClientId(): string | undefined {
  return import.meta.env.VITE_GOOGLE_CLIENT_ID;
}

// The local-dev auto-login (dev@memex.ai) runs only when no Google client is configured
// AND this is not a self-hosted build. spec-673 (dec-3): a self-hosted Community edition
// is built with VITE_SELF_HOSTED=1 and signs people in with passwords / magic links, so
// it must never mint a dev session, Google client or not.
export function isDevAuthBypass(): boolean {
  return !getGoogleClientId() && import.meta.env.VITE_SELF_HOSTED !== '1';
}

function userFromSession(session: SessionPayload): User {
  return {
    id: session.user.id,
    name: session.user.name ?? '',
    email: session.user.email,
    picture: '',
    // `?? null`: a session cached before spec-574 has neither key.
    avatarLabel: session.user.avatarLabel ?? null,
    avatarColor: session.user.avatarColor ?? null,
  };
}

// Pick the path the user should land on after authenticating. Prefers the
// personal membership (every user has exactly one); falls back to the first
// available membership. Returns null when the session carries no memberships
// at all — caller decides what to do in that case (today: stay on /).
export function computeDefaultLanding(session: SessionPayload): string | null {
  const memberships = session.memberships;
  if (!memberships || memberships.length === 0) return null;
  const personal = memberships.find((m) => m.kind === 'personal') ?? memberships[0];
  // The wire schema names `slug` = namespace slug; `memexSlug` was added in t-18.
  // Fall back to "main" for back-compat with sessions cached before t-18 (no test
  // expectations on the fallback shape — it's the documented server default).
  const ns = personal.slug;
  const mx = personal.memexSlug ?? (personal.kind === 'personal' ? 'personal' : 'main');
  // The canonical default landing is the memex's `/home` — a thin redirect route
  // (App.tsx) that forwards to whichever surface is currently chosen as the
  // default (today: Trails). Everything that lands a user routes THROUGH /home,
  // so the default surface is a one-line knob there, not a string duplicated
  // across every auth/redirect caller (was `/specs`).
  return `/${ns}/${mx}/home`;
}

// Landing for a user RETURNING to the app (bare URL / login / a bounce off an
// invalid tenant). Prefers the tenant they were last working in — persisted across
// reloads and sessions — so a reload doesn't dump them back on personal. Falls back
// to computeDefaultLanding (personal) when there is no remembered tenant, or it is
// no longer a live, writable membership (lost access, renamed slug, different user),
// or it is a read-only Explore/visited memex (never auto-land on those).
export function computeReturnLanding(session: SessionPayload): string | null {
  const last = readLastMemex();
  if (last && session.memberships) {
    const m = session.memberships.find(
      (mm) =>
        mm.slug === last.ns &&
        (mm.memexSlug === last.mx || (!mm.memexSlug && last.mx === 'main')),
    );
    if (m && m.source !== 'featured' && m.source !== 'visited' && m.accessLevel !== 'read') {
      return `/${last.ns}/${last.mx}/home`;
    }
  }
  return computeDefaultLanding(session);
}

function restoreFromStorage(): { token: string; session: SessionPayload | null } | null {
  try {
    const token = localStorage.getItem('memex-auth-token');
    if (!token) return null;
    const sessionRaw = localStorage.getItem('memex-session');
    const session = sessionRaw ? (JSON.parse(sessionRaw) as SessionPayload) : null;
    return { token, session };
  } catch {
    localStorage.removeItem('memex-auth-token');
    localStorage.removeItem('memex-session');
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [restored] = useState(() => restoreFromStorage());
  const [token, setToken] = useState<string | null>(restored?.token ?? null);
  const [session, setSession] = useState<SessionPayload | null>(restored?.session ?? null);
  const [user, setUser] = useState<User | null>(
    restored?.session ? userFromSession(restored.session) : null,
  );
  const [authError, setAuthError] = useState<string | null>(null);

  const updateSession = useCallback((s: SessionPayload) => {
    setSession(s);
    setUser(userFromSession(s));
    localStorage.setItem('memex-session', JSON.stringify(s));
  }, []);

  const acceptSession = useCallback((s: SessionPayload) => {
    if (s.token) {
      setToken(s.token);
      localStorage.setItem('memex-auth-token', s.token);
    }
    updateSession(s);
    setAuthError(null);

    // t-23 of doc-15: same-origin path-based routing means we no longer need a
    // cross-subdomain handoff. The landing decision is owned by RootRedirect (the route
    // element for both `/` and `/login`): after acceptSession updates the session it
    // re-renders and routes by onboarding state (spec-421 dec-5: graduated → Specs, else
    // /home). So acceptSession itself does NOT force a landing in the normal case — it
    // only honours an explicit returnTo, and sends to the default tenant when 'home' is
    // hidden per-env.
    //
    // If the URL carries a `?returnTo=…` (legacy SSO bounce parameter), we
    // honour it when it points at our own host.
    if (s.token && typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const raw = params.get('returnTo');
      if (raw && isSafeReturnUrl(raw)) {
        try {
          const u = new URL(raw, window.location.origin);
          // nosemgrep: javascript.browser.security.open-redirect.js-open-redirect -- spec-403 A5:
          // host already allow-listed by isSafeReturnUrl; only path+search+hash is assigned,
          // so navigation is same-origin by construction (scheme/host dropped).
          window.location.href = u.pathname + u.search + u.hash;
          return;
        } catch {
          // fall through
        }
      }

      // spec-421 dec-5: the landing decision is owned by RootRedirect (the route element
      // for BOTH `/` and `/login`). Once acceptSession updates the session, RootRedirect
      // re-renders and routes by onboarding state (graduated → Specs, else /home). So we
      // do NOT force a landing here for the normal (home-visible) case — the old spec-312
      // `/home` hard-redirect would override the graduated→Specs decision (and fire before
      // RootRedirect's read could run). spec-649 removed the per-env 'home' hide that once
      // sent people to the default tenant from here.
    }
  }, [updateSession]);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    setSession(null);
    localStorage.removeItem('memex-auth-token');
    localStorage.removeItem('memex-session');
    // Drop the remembered tenant so the next (possibly different) user doesn't
    // inherit this one's last-visited landing.
    clearLastMemex();
    // In dev mode the bootstrap useEffect re-auths immediately; drop a sentinel so the
    // next page load skips it and the user sees the login screen.
    if (isDevAuthBypass()) {
      sessionStorage.setItem(DEV_LOGOUT_KEY, '1');
    }
    window.location.href = buildBareDomainUrl();
  }, []);

  const isAuthenticated = token !== null;

  // Honour ?returnTo=<path> on the bare URL for users who arrive already
  // authenticated (cached session from a previous visit). Path-based routing
  // means this is just a same-origin navigation — no token in the URL, no
  // cross-subdomain handoff dance.
  useEffect(() => {
    if (!token || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('returnTo');
    if (raw && isSafeReturnUrl(raw)) {
      try {
        const u = new URL(raw, window.location.origin);
        // nosemgrep: javascript.browser.security.open-redirect.js-open-redirect -- spec-403 A5:
        // host already allow-listed by isSafeReturnUrl; only path+search+hash is assigned,
        // so navigation is same-origin by construction (scheme/host dropped).
        window.location.href = u.pathname + u.search + u.hash;
      } catch {
        /* ignore malformed */
      }
    }
  }, [token]);

  // Session bootstrap + background refresh. Fires once per token change:
  //   - If no session is cached, blocks rendering until /api/auth/me returns.
  //   - If a session IS cached (fast first paint), we still refresh in the background so
  //     schema changes shipped since the cache was written (new fields, new memberships)
  //     propagate without requiring the user to sign out and back in.
  // Token failures clear local state so the login screen takes over.
  const refreshSession = useCallback(async (): Promise<void> => {
    if (!token) return;
    try {
      const fresh = await fetchSessionApi(token);
      updateSession(fresh);
    } catch (err) {
      console.warn('Session refresh failed:', err);
      if (err instanceof AuthApiError && (err.status === 401 || err.status === 403)) {
        localStorage.removeItem('memex-auth-token');
        localStorage.removeItem('memex-session');
        setToken(null);
      }
    }
  }, [token, updateSession]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  // doc-16 Phase 2: any user-scoped change that affects the membership list
  // (new memex created, joined a new org, role flipped, namespace renamed)
  // arrives on /api/me/events with userId-scoped events. Refetch the session
  // when those land so the MemexSwitcher, OrgConsentDialog and tenant
  // membership checks all stay current without a manual reload.
  useUserChangeStreamWithToken(token, refreshSession, [
    'memex',
    'org',
    'org_membership',
    'user_namespace',
  ]);

  // Dev-mode bootstrap: when no Google client is configured, mint a dev session by calling
  // /api/auth/sso/google with an empty idToken (the server's dev-mode fallback accepts it).
  const [devLoggedOut] = useState(() => isDevAuthBypass() && consumeDevLogoutSentinel());
  useEffect(() => {
    if (!isDevAuthBypass()) return;
    if (session) return;
    if (devLoggedOut) return;
    if (token) return; // rehydration effect will handle it
    // Token-consuming public pages establish their OWN session (verify-email →
    // acceptSession as the token's user). Auto-logging-in dev@memex.ai here
    // races that flow and whichever response lands last wins — which made the
    // signup→verify e2e leg flap between identities (spec-172 issue-1). Stand
    // down and let the page's explicit flow own the session.
    if (typeof window !== 'undefined' && window.location.pathname === '/verify-email') return;
    ssoLoginApi('')
      .then(acceptSession)
      .catch((err) => console.warn('Dev session bootstrap failed:', err));
  }, [session, devLoggedOut, acceptSession, token]);

  // Dev-mode auto-bootstrap: assume the dev user is logged in unless they explicitly logged out.
  // The bootstrap useEffect above populates session; until it does, we still expose the context.
  const devUser: User = { id: '', name: 'Dev User', email: 'dev@memex.ai', picture: '' };

  const providedValue: AuthState = isDevAuthBypass() && !devLoggedOut
    ? {
        token,
        user: user ?? devUser,
        session,
        isAuthenticated: true,
        authError,
        logout,
        updateSession,
        acceptSession,
        refreshSession,
      }
    : {
        token,
        user,
        session,
        isAuthenticated,
        authError,
        logout,
        updateSession,
        acceptSession,
        refreshSession,
      };

  return (
    <AuthContext.Provider value={providedValue}>
      {children}
    </AuthContext.Provider>
  );
}

// The login screen moved out of AuthProvider so public-token-consuming routes (verify-email,
// magic-link, reset-password) can render under the provider without being blocked. App.tsx
// composes RequireAuth around authenticated routes.
export function RequireAuth({ children }: { children: ReactNode }) {
  const { isAuthenticated, session, acceptSession } = useAuth();
  const [error, setError] = useState<string | null>(null);

  const wrap = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      setError(null);
      try {
        return await fn();
      } catch (err) {
        setError(err instanceof AuthApiError ? err.message : err instanceof Error ? err.message : 'Failed');
        throw err;
      }
    },
    [],
  );

  const handleSignup = useCallback(
    (email: string, password: string) =>
      wrap(async () => {
        const s = await signupApi(email, password, currentDestination());
        acceptSession(s);
      }).then(() => undefined),
    [wrap, acceptSession],
  );
  const handleLogin = useCallback(
    (email: string, password: string) =>
      wrap(async () => {
        const s = await loginApi(email, password);
        acceptSession(s);
      }).then(() => undefined),
    [wrap, acceptSession],
  );
  // spec-304 t-40 (ac-30): surface the issue response's `loginRequestId` to the
  // LoginScreen so its "check your email" view can poll login-request status and
  // complete the session IN PLACE when the link is verified elsewhere. The
  // session, once polled verified, is adopted through the SAME `acceptSession`
  // path that password/SSO/`/consume` login uses — see onMagicLinkVerified below.
  const handleMagicLink = useCallback(
    (email: string): Promise<{ loginRequestId: string }> =>
      wrap(async () => magicLinkRequestApi(email, currentDestination())) as Promise<{ loginRequestId: string }>,
    [wrap],
  );
  const handlePasswordReset = useCallback(
    (email: string) => wrap(async () => passwordResetRequestApi(email)).then(() => undefined),
    [wrap],
  );
  const handleGoogle = useCallback(
    (credential: string) =>
      wrap(async () => {
        const s = await ssoLoginApi(credential, undefined, currentDestination());
        acceptSession(s);
        if (s.isNewAccount) {
          fireSignupConversion(
            s.conversionEventId ?? crypto.randomUUID(),
            s.user.email,
            readAttributionCookie(),
          );
        }
      }).then(() => undefined),
    [wrap, acceptSession],
  );

  // spec-474 dec-6: gate authenticated content on first-load Memex readiness. The gate
  // is invisible for provisioned users; a brand-new user briefly sees "Getting your
  // Memex ready…" while the onboarding content seed runs (off the signup path). It
  // defers to email verification: an unverified just-signed-up user sees VerifyEmailGate
  // (rendered by the routes in `children`), and provisioning only runs once verified.
  if (isAuthenticated)
    return (
      <MemexReadyGate emailVerified={!!session?.user.emailVerified}>{children}</MemexReadyGate>
    );

  return (
    <LoginScreen
      authError={error}
      googleClientId={getGoogleClientId() ?? null}
      onSignup={handleSignup}
      onLogin={handleLogin}
      onMagicLink={handleMagicLink}
      onMagicLinkVerified={acceptSession}
      onPasswordReset={handlePasswordReset}
      onGoogleCredential={handleGoogle}
    />
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
