// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (dec-5; ac-14) — which Memexes the hidden Outcome page is shown in. On the
// pattern of services/cost-panel-flag.ts: an explicit environment variable, read live on
// every call (never cached), trimmed and case-insensitive, holding a comma-separated list
// of Memex refs:
//
//   unset · empty · whitespace   →  no Memex: the page's read answers not-found everywhere
//   "mindset-prod/memex-x"       →  that Memex only
//   "a/b, c/d"                   →  both
//   "*"                          →  every Memex
//
// DEFAULT CLOSED is the property that matters. A forgotten, mistyped or unrecognised value
// keeps the page hidden; it never opens it early. The Memex that holds the onboarding
// Outcome is a fact about our deployment, so it is named in the deployment's configuration
// (deploy-config.sh passes it through, deploy.sh forwards it to both services), never in
// code shipped to every self-hosted install.
//
// This module only decides. The read (routes/.ee/outcomes/page-read.ts) enforces it, and a
// Memex not on the list gets the same 404 as a missing Outcome [per std-7].

export const OUTCOME_PAGE_MEMEXES_ENV = "OUTCOME_PAGE_MEMEXES";

const ALL = "*";

/** The list as configured: trimmed, lower-cased, empty entries dropped. */
function outcomePageAllowlist(): string[] {
  return (process.env[OUTCOME_PAGE_MEMEXES_ENV] ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Whether the hidden Outcome page may be served in this Memex. Takes the server-resolved
 * namespace and memex slugs separately, so no caller can pass a longer ref and match a
 * prefix; a blank slug never matches.
 */
export function outcomePageEnabledFor(namespace: string, memex: string): boolean {
  const allowlist = outcomePageAllowlist();
  if (allowlist.length === 0) return false;
  if (allowlist.includes(ALL)) return true;
  const ns = namespace.trim().toLowerCase();
  const mx = memex.trim().toLowerCase();
  if (ns.length === 0 || mx.length === 0) return false;
  return allowlist.includes(`${ns}/${mx}`);
}
