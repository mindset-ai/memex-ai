// The one definition of who an email address belongs to (spec-632 dec-6, widened by
// spec-635 dec-5). Every baseline, funnel, coverage and comms number uses this, so two
// reports cannot disagree about who counts. Backstage reads the same rule, and since
// spec-38 so do the sign-up conversions, in the browser and on the server.
//
// An address is one of three recipient classes, decided by its domain (the exact text
// after the last @, lower-cased):
//   internal  our own domains: mindset.ai, memex.ai
//   test      reserved or test domains, never a real inbox:
//               example.com, example.org, example.net, and any example.* domain
//               any domain ending .test, .invalid, .local, .localhost or .example
//               the bare names test, invalid, local, localhost, example
//               an address with no domain at all
//   external  everything else: the people Memex is for
//
// The SQL twin is email_recipient_class() (packages/server drizzle/0213), and
// external-users.spec-635.integration.test.ts holds the two to one table of addresses,
// so they cannot drift. Change one, change both.

export type RecipientClass = "external" | "internal" | "test";

const INTERNAL_EMAIL_DOMAINS: readonly string[] = ["mindset.ai", "memex.ai"];
const TEST_EMAIL_DOMAINS: readonly string[] = ["example.com", "example.org", "example.net"];
const TEST_BARE_NAMES: readonly string[] = ["test", "invalid", "local", "localhost", "example"];
const TEST_SUFFIXES: readonly string[] = [".test", ".invalid", ".local", ".localhost", ".example"];

function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : email.slice(at + 1).trim().toLowerCase();
}

/** The recipient class of one email address. */
export function classifyRecipient(email: string | null | undefined): RecipientClass {
  const domain = domainOf(email ?? "");
  if (INTERNAL_EMAIL_DOMAINS.includes(domain)) return "internal";
  if (
    domain === "" ||
    domain.startsWith("example.") ||
    TEST_EMAIL_DOMAINS.includes(domain) ||
    TEST_BARE_NAMES.includes(domain) ||
    TEST_SUFFIXES.some((s) => domain.endsWith(s))
  ) {
    return "test";
  }
  return "external";
}
