// Approved signup source parameters (spec-632 dec-3).
//
// Campaign labels only. Ad-click identifiers (gclid, li_fat_id, oppref) identify a
// click rather than a campaign and stay out of this path, which also keeps it clear
// of the conversion APIs. Anything else in a link is ignored. Values are short labels
// from a narrow character set, so an email address or markup cannot be stored.

export const SIGNUP_SOURCE_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
] as const;

export type SignupSource = Partial<Record<(typeof SIGNUP_SOURCE_PARAMS)[number], string>>;

// Spaces are allowed because a "+" in a link decodes to one, as in a search term.
const VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9._~+ -]{0,99}$/;

/**
 * True for a value this module accepts as a campaign label: up to 100 characters from
 * a narrow set (letters, digits, space, . _ ~ + -), so never an email address or
 * markup. The usage-event registry's `campaign_label` rule uses the same check, so a
 * label stored for an account reaches its analytics event unchanged (spec-38).
 */
export function isSignupSourceValue(value: unknown): value is string {
  return typeof value === "string" && VALUE_RE.test(value);
}

/** The approved, valid parameters in `raw`, or null when none remain. */
export function parseSignupSource(raw: unknown): SignupSource | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const out: SignupSource = {};
  for (const key of SIGNUP_SOURCE_PARAMS) {
    const value = Object.prototype.hasOwnProperty.call(input, key) ? input[key] : undefined;
    if (isSignupSourceValue(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Reads the approved parameters from a URL query string. */
export function readSignupSourceFromSearch(search: string): SignupSource | null {
  const params = new URLSearchParams(search);
  const raw: Record<string, string> = {};
  for (const key of SIGNUP_SOURCE_PARAMS) {
    const value = params.get(key);
    if (value !== null) raw[key] = value;
  }
  return parseSignupSource(raw);
}
