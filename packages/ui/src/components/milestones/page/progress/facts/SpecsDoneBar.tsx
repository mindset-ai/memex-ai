// spec-590 t-17 — the Specs-done tile's phase bar: Done, Verify, Build and not started,
// each as its share of the COUNTED Specs (the server's total). A Spec Done before the
// milestone started is not counted (dec-2, ac-14), so it is never a segment; it appears
// only in the server's breakdown line. One labelled image, its segments decorative; the
// label is the server's own text.

import type { MilestoneProgressFacts } from '../../../../../api/milestones';

type SpecsDone = MilestoneProgressFacts['specsDone'];

const SEGMENTS = [
  { key: 'done', count: (s: SpecsDone) => s.done, className: 'bg-status-success-text' },
  { key: 'verify', count: (s: SpecsDone) => s.inVerify, className: 'bg-phase-verify-bg' },
  { key: 'build', count: (s: SpecsDone) => s.inBuild, className: 'bg-phase-build-bg' },
  { key: 'not-started', count: (s: SpecsDone) => s.notStarted, className: 'bg-status-neutral-border' },
] as const;

export function SpecsDoneBar({ specsDone }: { specsDone: SpecsDone }) {
  const label = `Specs done ${specsDone.text}${specsDone.breakdown ? `: ${specsDone.breakdown}` : ''}`;
  return (
    <span role="img" aria-label={label} className="flex h-1.5 w-full overflow-hidden rounded-full bg-overlay">
      {specsDone.total > 0 &&
        SEGMENTS.map((seg) => {
          const n = seg.count(specsDone);
          return n > 0 ? (
            <span
              key={seg.key}
              data-segment={seg.key}
              className={seg.className}
              style={{ width: `${(n / specsDone.total) * 100}%` }}
            />
          ) : null;
        })}
    </span>
  );
}
