// The progress figures a Spec page shows: AC coverage + verification, tasks complete,
// issues resolved (extracted verbatim from AcPanel / TaskPanel / IssuePanel), and
// decisions open/resolved counted as the phase gate counts them — so the new Spec map's
// column headers (spec-578 ac-27) cannot compute them differently.
// The reasoning behind each definition stays here, beside the arithmetic.
import { countUnresolvedDecisions, isLiveAcStatus } from '@memex/shared';
import type { AcWithVerification } from '../api/acs';
import type { Decision, Issue, Task } from '../api/types';

const pct = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 100));

/**
 * spec-566 dec-2 — every figure is over the LIVE set. A superseded criterion was a
 * commitment that got retired: leaving it in the denominator would drag the percentage
 * down for a criterion nobody is expected to satisfy; leaving it out silently would let a
 * Spec reach 100% by retiring what it could not satisfy. It leaves the maths and is
 * counted beside it (`supersededCount`).
 *
 *   coverage     = ACs with at least one test / total. Upstream of verification.
 *   verification = ACs that pass / ACs that have tests. Denominator is covered ACs, not
 *                  total — otherwise an untested-heavy Spec reads as a failing one.
 *
 * spec-188 dec-1: manually-accepted ACs count toward the verified headline — they join
 * both numerator and denominator. verified / failing / stale / accepted partition it.
 */
export function acProgress(rows: AcWithVerification[]) {
  const live = rows.filter((r) => isLiveAcStatus(r.ac.status));
  const supersededCount = rows.filter((r) => r.ac.status === 'superseded').length;
  const verified = live.filter((r) => r.verificationState === 'verified');
  const failing = live.filter((r) => r.verificationState === 'failing');
  const untested = live.filter((r) => r.verificationState === 'untested');
  const stale = live.filter((r) => r.verificationState === 'stale');
  const accepted = live.filter((r) => r.verificationState === 'accepted');
  const covered = live.filter((r) => r.tests.length > 0);
  const total = live.length;
  const testDerivedCount = verified.length + failing.length + stale.length;
  const accountable = testDerivedCount + accepted.length;
  return {
    live,
    supersededCount,
    verified,
    failing,
    untested,
    stale,
    accepted,
    covered,
    total,
    testDerivedCount,
    accountable,
    pctCovered: pct(covered.length, total),
    pctVerified: pct(verified.length + accepted.length, accountable),
  };
}

/** Tasks complete over all tasks (TaskPanel's header). */
export function taskProgress(tasks: Pick<Task, 'status'>[]) {
  const complete = tasks.filter((t) => t.status === 'complete').length;
  return { total: tasks.length, complete, pctComplete: pct(complete, tasks.length) };
}

/**
 * Issues dealt with over all issues (IssuePanel's header). spec-188 ac-4: the vocabulary
 * is "resolved", never "closed" — every non-open status (resolved / won't fix /
 * converted) counts as dealt with.
 */
export function issueProgress(issues: Pick<Issue, 'status'>[]) {
  const resolved = issues.filter((i) => i.status !== 'open').length;
  return { total: issues.length, resolved, pctResolved: pct(resolved, issues.length) };
}

/**
 * Decisions open vs resolved, counted the way the phase gate counts them
 * (countUnresolvedDecisions: only `open` blocks). A rejected or candidate decision is
 * neither, so the header never shows something left to resolve that the gate ignores
 * (spec-578, PR #755 review L1).
 */
export function decisionProgress(decisions: Pick<Decision, 'id' | 'status' | 'createdAt' | 'resolvedAt'>[]) {
  const open = countUnresolvedDecisions(
    decisions.map((d) => ({ id: d.id, status: d.status, createdAt: d.createdAt, resolvedAt: d.resolvedAt })),
  );
  const resolved = decisions.filter((d) => d.status === 'resolved').length;
  return { open, resolved, pctResolved: pct(resolved, open + resolved) };
}
