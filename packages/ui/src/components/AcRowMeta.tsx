import type { AcVerificationState, AcWithVerification } from '../api/acs';

// An AC row's kind badge and its meta line (tests, passing / failing, last run, stale,
// state, acceptance provenance, investigate). One implementation for the tabbed AcPanel
// and the new Spec page's Detail (spec-578 t-18), so the two never describe an AC's
// evidence differently.

const STATE_LABEL: Record<AcVerificationState, string> = {
  verified: 'verified',
  failing: 'failing',
  untested: 'untested',
  stale: 'stale',
  accepted: 'accepted',
};

export function relativeTime(d: Date | null): string {
  if (!d) return 'never';
  const s = Math.floor((Date.now() - d.getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

export function KindBadge({ kind }: { kind: 'scope' | 'implementation' }) {
  // Tiny lowercase pill next to the ac-N handle. Two shades so the eye can
  // partition the list by kind when it wants to, without the bigger visual
  // tax of a per-kind section split. May be removed in a future pass if it
  // stops earning the pixels.
  const cls =
    kind === 'scope'
      ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
      : 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300';
  return (
    <span
      data-ac-kind={kind}
      className={`inline-block rounded-sm px-1.5 py-0.5 text-[10px] font-medium tracking-wide ${cls}`}
    >
      {kind === 'scope' ? 'scope' : 'impl'}
    </span>
  );
}

export function AcRowMeta({
  row,
  onInvestigate,
}: {
  row: AcWithVerification;
  onInvestigate: (row: AcWithVerification) => void;
}) {
  const passing = row.tests.filter((t) => t.latestStatus === 'pass').length;
  const failingCount = row.tests.filter(
    (t) => t.latestStatus === 'fail' || t.latestStatus === 'error',
  ).length;
  const latestRun = row.tests.reduce<Date | null>((acc, t) => {
    const at = new Date(t.latestRunAt);
    return acc === null || at > acc ? at : acc;
  }, null);

  return (
    <div data-testid="ac-meta" className="mt-2 text-xs text-muted flex flex-wrap items-center gap-x-3 gap-y-1">
      {row.tests.length === 0 ? (
        <span>No test in the codebase asserts this yet.</span>
      ) : (
        <>
          <span>
            {row.tests.length} test{row.tests.length === 1 ? '' : 's'}
          </span>
          {failingCount > 0 && (
            <span>
              {passing} passing · {failingCount} failing
            </span>
          )}
          {failingCount === 0 && passing > 0 && <span>{passing} passing</span>}
          {latestRun && <span>last run {relativeTime(latestRun)}</span>}
          {row.daysSinceLastRun !== null && row.daysSinceLastRun > 7 && (
            <span className="text-amber-600 dark:text-amber-400">
              stale: {row.daysSinceLastRun}d since last run
            </span>
          )}
        </>
      )}
      <span className="text-muted opacity-60">{STATE_LABEL[row.verificationState]}</span>
      {/* spec-583 t-13 (ac-29): a criterion revised under another Spec's decision says
          which — the change was decided there, and that Spec answers for re-proving it. */}
      {row.revision?.crossSpecCause && (
        <span data-testid="ac-revised-by" className="text-amber-600 dark:text-amber-400">
          revised by {row.revision.crossSpecCause.specHandle}/{row.revision.crossSpecCause.decisionHandle}
        </span>
      )}
      {/* spec-188 (ac-8): acceptance provenance. Shown whenever the record
          exists — including while failing evidence suppresses the derived
          state, where the suffix names the conflict instead of hiding it. */}
      {row.ac.acceptedAt && (
        <span
          data-testid="ac-accepted-provenance"
          className="text-sky-600 dark:text-sky-400"
        >
          accepted by {row.ac.acceptedBy ?? 'unknown'} ·{' '}
          {new Date(row.ac.acceptedAt).toLocaleDateString(undefined, {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })}
          {row.verificationState === 'failing' && ' (suppressed by failing tests)'}
        </span>
      )}
      {row.verificationState === 'failing' && (
        <button
          onClick={() => onInvestigate(row)}
          className="text-blue-600 dark:text-blue-400 hover:underline"
        >
          investigate →
        </button>
      )}
    </div>
  );
}
