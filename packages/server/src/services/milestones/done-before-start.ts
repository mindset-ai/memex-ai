// spec-590 dec-2 (t-7), moved here by spec-591 t-6 — the done-before-start rule as ONE SQL
// predicate. A member Spec Done before its milestone started is shown, never counted: the
// list, the page (reads.ts), Start's original plan (lifecycle.ts) and the Done record
// (done-record.ts) all decide it here, at timestamptz precision, so they agree to the
// microsecond. A file of its own only so done-record.ts can read it without importing
// reads.ts, which imports done-record.ts.

import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * dec-2's rule as one SQL predicate: a member Spec is "Done before this milestone
 * started" when it is Done and entered Done (status_changed_at) before `startedAt`, or
 * when `startedAt` is NULL (the milestone has not started). Both reads use it, and
 * t-6's Start must build the original plan with it, so all three agree to the
 * microsecond.
 *
 * `spec` is the Spec's status and status_changed_at — the `documents` table itself, or
 * aliased columns (`sql.raw('s.status')`). `startedAt` must be a timestamptz SQL
 * expression: a column (`milestones.startedAt`), `sql\`now()\``, or
 * `sql\`${date}::timestamptz\``; a bare JS value would compare at millisecond precision
 * and leave `IS NULL` untyped.
 */
export function specDoneBeforeStartSql(
  spec: { status: SQLWrapper; statusChangedAt: SQLWrapper },
  startedAt: SQLWrapper,
): SQL<boolean> {
  return sql<boolean>`(${spec.status} = 'done' AND (${startedAt} IS NULL OR ${spec.statusChangedAt} < ${startedAt}))`;
}

/** The complement: a member Spec that counts toward the milestone (and its original plan). */
export function specCountedSql(
  spec: { status: SQLWrapper; statusChangedAt: SQLWrapper },
  startedAt: SQLWrapper,
): SQL<boolean> {
  return sql<boolean>`(NOT ${specDoneBeforeStartSql(spec, startedAt)})`;
}

