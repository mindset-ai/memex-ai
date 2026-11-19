// spec-629: where someone was heading when sign-in or setup interrupted them. The server
// repeats these checks before it puts a destination in an email.

const NOT_A_DESTINATION = new Set(['/', '/login', '/onboarding', '/verify-email', '/magic-link']);

/** A path inside this app worth returning to, or null. */
export function localDestination(value: string | null | undefined): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  const path = value.split(/[?#]/, 1)[0];
  return NOT_A_DESTINATION.has(path) ? null : value;
}

/** The current page, or the page a `returnTo` on it points at, for carrying through sign-up. */
export function currentDestination(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const { pathname, search } = window.location;
  const returnTo = new URLSearchParams(search).get('returnTo');
  return localDestination(returnTo) ?? localDestination(`${pathname}${search}`) ?? undefined;
}

/** The setup screen, remembering the page that sent the user there. */
export function setupPathFor(location: { pathname: string; search: string }): string {
  const next = localDestination(`${location.pathname}${location.search}`);
  return next ? `/onboarding?next=${encodeURIComponent(next)}` : '/onboarding';
}
