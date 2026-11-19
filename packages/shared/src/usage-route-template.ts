// Route templates for analytics (spec-632, std-35 cl-5).
//
// A template names the page, never whose page it is. Tenant URLs are
// /<namespace>/<memex>/<section>/..., so the first two segments are removed, and any
// segment that is not a known static word becomes `:id`. The allowlist is what makes
// this safe: a slug, handle or title cannot survive by looking harmless. The function
// is idempotent because the browser applies it and the server applies it again.

const FLAT_ROOTS = [
  "login",
  "onboarding",
  "setup",
  "welcome",
  "wizard",
  "invite",
  "invites",
  "install",
  "installation",
  "oauth",
  "email-preview",
  "upgrade",
  "account",
  "verify-email",
  "verify-domain",
  "magic-link",
  "reset-password",
  "share",
  "live",
  "backstage",
];

const TENANT_SECTIONS = [
  "home",
  "pulse",
  "insights",
  "qa-reports",
  "decisions",
  "specs",
  "milestones",
  "issues",
  "standards",
  "trails",
  "skills",
  "drift",
  "docs",
  "org",
  "settings",
  "keys",
  "scaffold",
];

const STATIC_WORDS: ReadonlySet<string> = new Set([
  ...FLAT_ROOTS,
  ...TENANT_SECTIONS,
  "tags",
  "archive",
  "integrations",
  "profile",
  "tokens",
  "confirmation",
  "experiments",
  "mcp",
  "auth",
  "authorize",
]);

const ROOTS: ReadonlySet<string> = new Set([...FLAT_ROOTS, ...TENANT_SECTIONS]);
const NAMESPACE = ":namespace";
const MEMEX = ":memex";
const ID = ":id";
const MAX_SEGMENTS = 8;

function template(segments: readonly string[]): string {
  const mapped = segments
    .slice(0, MAX_SEGMENTS)
    .map((segment) => (STATIC_WORDS.has(segment) ? segment : ID));
  return `/${mapped.join("/")}`;
}

/** The tenant-free template for a path. Unknown input can only become placeholders. */
export function normalizeRouteTemplate(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0] ?? "";
  const segments = path.split("/").filter(Boolean);
  const [first, second] = segments;
  if (first === undefined) return "/";
  if (first === MEMEX && segments.length === 1) return `/${MEMEX}`;
  if (first === NAMESPACE) return second === "settings" ? `/${NAMESPACE}/settings` : `/${NAMESPACE}`;
  if (ROOTS.has(first)) return template(segments);
  if (second === undefined) return `/${NAMESPACE}`;
  if (second === "settings" && segments.length === 2) return `/${NAMESPACE}/settings`;
  const rest = segments.slice(2);
  return rest.length === 0 ? `/${MEMEX}` : template(rest);
}
