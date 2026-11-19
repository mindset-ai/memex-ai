// The one definition of an external user (spec-632 dec-6). Every baseline, funnel and
// coverage number uses this, so two reports cannot disagree about who counts.
//
// External means an active account whose email domain is not ours or a reserved test
// domain. The comparison is on the exact domain after the last @.

import { sql, type SQL } from "drizzle-orm";

export const INTERNAL_EMAIL_DOMAINS = [
  "mindset.ai",
  "memex.ai",
  "example.com",
  "example.org",
  "example.net",
  "test.local",
] as const;

/** SQL predicate over a `users` row aliased as `alias`. */
export function externalUserCondition(alias: string): SQL {
  const table = sql.raw(alias);
  const domains = sql.join(
    INTERNAL_EMAIL_DOMAINS.map((domain) => sql`${domain}`),
    sql`, `,
  );
  return sql`(
    ${table}.status = 'active'
    AND lower(split_part(${table}.email, '@', 2)) NOT IN (${domains})
  )`;
}
