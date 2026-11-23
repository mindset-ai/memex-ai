import { classifyRecipient } from '@memex/shared';

// The attribution fields the browser forwards (GTM dataLayer, GA4). oppref, the
// OpenAI click id, is deliberately absent: OpenAI tracking was removed (spec-38
// dec-1), so it is never forwarded even when the website's cookie still carries it.
// The server keeps storing it (user_attributions.oppref); that is unchanged.
const FORWARDED_ATTRIBUTION_KEYS = [
  'gclid',
  'li_fat_id',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
] as const;

export type AttributionData = Partial<Record<(typeof FORWARDED_ATTRIBUTION_KEYS)[number], string>>;

/** The forwarded attribution fields from the `_memex_attribution` cookie, or null. */
export function readAttributionCookie(): AttributionData | null {
  try {
    const m = document.cookie.match(/(?:^|; )_memex_attribution=([^;]*)/);
    if (!m) return null;
    const parsed: unknown = JSON.parse(decodeURIComponent(m[1]));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const raw = parsed as Record<string, unknown>;
    const out: AttributionData = {};
    for (const key of FORWARDED_ATTRIBUTION_KEYS) {
      if (typeof raw[key] === 'string') out[key] = raw[key];
    }
    return out;
  } catch {
    return null;
  }
}

export function pushDataLayer(event: Record<string, unknown>): void {
  try {
    const w = window as unknown as Record<string, unknown>;
    w.dataLayer = w.dataLayer ?? [];
    (w.dataLayer as unknown[]).push(event);
  } catch {
    // never throw from analytics
  }
}

// Internal and test accounts must produce no conversion anywhere downstream
// (spec-517 ac-7, widened by spec-38). The rule is the one recipient definition in
// @memex/shared (classifyRecipient, spec-632 dec-6 / spec-635 dec-5) that the server
// conversion APIs and every report also use: only an `external` address converts, so
// mindset.ai and memex.ai (internal) and example.*, .test, .invalid … (test) never do.
// An absent email is left alone, as before: every caller passes the new user's email.
function isSuppressedEmail(email: string | null | undefined): boolean {
  return !!email && classifyRecipient(email) !== 'external';
}

// Fires the sign-up conversion across every channel for a newly created account.
// Called once, on first authenticated landing of a new user (spec-517 dec-1):
//   - dataLayer push → GTM forwards to Google Ads + LinkedIn (unchanged).
//   - gtag event     → GA4 key event `sign_up_completed` (GA4 is hardcoded, not in GTM).
// The OpenAI pixel channel was removed (spec-38 dec-1): OpenAI ads are out of scope.
// Analytics must never break the auth flow, so every send is guarded and can't
// throw. A missing tag is LOGGED rather than silently skipped, so an absent or
// ad-blocked tag can't masquerade as zero conversions (spec-517 ac-5).
export function fireSignupConversion(
  eventId: string,
  email: string | null | undefined,
  attribution: AttributionData | null,
): void {
  // spec-517 ac-7 / spec-38 — internal and test sign-ups fire nothing on any channel.
  if (isSuppressedEmail(email)) return;

  // Only the forwarded fields: an oppref (or anything else) a caller passes is dropped.
  const attr: AttributionData = {};
  for (const key of FORWARDED_ATTRIBUTION_KEYS) {
    const value = attribution?.[key];
    if (typeof value === 'string') attr[key] = value;
  }
  const w = window as unknown as { gtag?: (...args: unknown[]) => void };

  // GTM → Google Ads + LinkedIn (unchanged from the original dataLayer push).
  pushDataLayer({ event: 'sign_up_completed', event_id: eventId, ...attr });

  // GA4 key event (hardcoded gtag from index.html).
  try {
    if (typeof w.gtag === 'function') {
      w.gtag('event', 'sign_up_completed', { event_id: eventId, ...attr });
    } else {
      console.warn('[spec-517] GA4 gtag not loaded — sign_up_completed not sent to GA4');
    }
  } catch {
    // never throw from analytics
  }
}
