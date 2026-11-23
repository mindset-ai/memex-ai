// Server side of the one definition of who an email address belongs to (spec-632 dec-6,
// widened by spec-635 dec-5); the rule itself is classifyRecipient in @memex/shared. Every baseline, funnel, coverage and comms number uses this, so two
// reports cannot disagree about who counts. Backstage reads the same rule.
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
// An external user is an active account whose address is external.
// The SQL twin is email_recipient_class() (drizzle/0213). external-users.spec-635.integration.test.ts holds
// the two to one table of addresses, so they cannot drift.

import { sql, type SQL } from "drizzle-orm";

// The rule itself lives in @memex/shared so the browser applies it too (spec-38).
export { classifyRecipient, type RecipientClass } from "@memex/shared";

/**
 * The same rule in SQL: the email_recipient_class() function (drizzle/0213), which the
 * comms_log trigger and Backstage use too. Evaluates to 'external' | 'internal' | 'test'.
 */
export function recipientClassSql(email: SQL): SQL {
  return sql`email_recipient_class(${email})`;
}

/** SQL predicate over a `users` row aliased as `alias`: an active account with an external address. */
export function externalUserCondition(alias: string): SQL {
  const table = sql.raw(alias);
  return sql`(
    ${table}.status = 'active'
    AND ${recipientClassSql(sql`${table}.email`)} = 'external'
  )`;
}
