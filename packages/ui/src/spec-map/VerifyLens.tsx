// spec-578 t-8 — the verify lens: the QA reports, the Spec's stats, and what is left
// before done. No map.
//
// The reports are ordered with selectQaReports, so "newest" means here what it means in
// every other seat (the newest build session first); the selected one is read through
// QaReportCard, the tabbed page's read-only renderer. The stats are today's Stats view,
// fed by the insights API: every figure is an API field, none is derived here.
//
// The "before done" callout lists, while any is left, the live ACs that are untested or
// failing (acProgress, AcPanel's own definitions) and the open issues; each opens the
// map at that item.
import { useState } from 'react';
import { QaReportCard, selectQaReports } from '../components/QaReportCard';
import { StatsView } from '../components/insights/StatsView';
import { acProgress } from '../components/progressMeters';
import type { DocSection } from '../api/types';
import { formatDate } from '../utils/format';
import type { SpecViewModel } from './specViewModel';

interface Props {
  model: SpecViewModel;
  /** Open the build lens with this item selected. */
  onOpenOnMap: (itemId?: string) => void;
}

export function VerifyLens({ model, onOpenOnMap }: Props) {
  const reports = selectQaReports(model.qaReports);
  const [selected, setSelected] = useState(0);
  const current = Math.min(selected, Math.max(reports.length - 1, 0));
  const { untested, failing } = acProgress(model.acs);
  const openIssues = model.issues.filter((i) => i.status === 'open');
  const leftAcs = [...untested.map((r) => ({ r, state: 'untested' })), ...failing.map((r) => ({ r, state: 'failing' }))].sort(
    (a, b) => a.r.ac.seq - b.r.ac.seq,
  );

  return (
    <div data-testid="verify-lens" className="mt-3 space-y-4">
      {(leftAcs.length > 0 || openIssues.length > 0) && (
        <div
          data-testid="before-done-callout"
          className="rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm"
        >
          <p className="text-primary">Before done:</p>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {leftAcs.map(({ r, state }) => (
              <li key={r.ac.id}>
                <CalloutItem onClick={() => onOpenOnMap(r.ac.id)}>
                  <span className="font-mono text-xs">ac-{r.ac.seq}</span> is {state}
                </CalloutItem>
              </li>
            ))}
            {openIssues.map((i) => (
              <li key={i.id}>
                <CalloutItem onClick={() => onOpenOnMap(i.id)}>
                  <span className="font-mono text-xs">issue-{i.seq}</span> {i.title} is open
                </CalloutItem>
              </li>
            ))}
          </ul>
        </div>
      )}

      {reports.length === 0 ? (
        <QaReportCard reports={[]} emptyState="No QA report yet — generated when build hands off to verify" />
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <nav aria-label="QA reports" data-testid="qa-report-selector" className="flex shrink-0 flex-col gap-1 lg:w-64">
            {reports.map((r, i) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={i === current}
                onClick={() => setSelected(i)}
                className={`rounded-md border px-2.5 py-1.5 text-left text-sm ${
                  i === current ? 'border-edge-strong bg-selected text-heading' : 'border-edge text-secondary hover:text-heading'
                }`}
              >
                <span data-label className="block">{qaReportLabel(r)}</span>
                <span className="font-mono text-[11px] text-muted">{formatDate(r.createdAt)}</span>
              </button>
            ))}
          </nav>
          <article className="min-w-0 flex-1 rounded-md border border-edge p-4">
            <div className="mb-3 flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                disabled={current >= reports.length - 1}
                onClick={() => setSelected(current + 1)}
                className="text-secondary hover:text-heading disabled:opacity-40"
              >
                ← Older
              </button>
              <button
                type="button"
                disabled={current === 0}
                onClick={() => setSelected(current - 1)}
                className="text-secondary hover:text-heading disabled:opacity-40"
              >
                Newer →
              </button>
            </div>
            <QaReportCard reports={[reports[current]]} bare />
          </article>
        </div>
      )}

      <StatsView specRef={model.doc.handle} />
    </div>
  );
}

function CalloutItem({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="text-left text-secondary underline-offset-2 hover:text-heading hover:underline">
      {children}
    </button>
  );
}

/** A report's own title, or — for the "QA Report" default and untitled ones — its first
 *  prose sentence (headings skipped, markdown emphasis dropped). */
function qaReportLabel(r: DocSection): string {
  const title = r.title?.trim();
  if (title && title !== 'QA Report') return title;
  const line = r.content
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('#'));
  if (!line) return 'QA report';
  const plain = line.replace(/[*_`]/g, '').replace(/^[-+>]\s*/, '');
  const sentence = /^.*?[.!?](?=\s|$)/.exec(plain)?.[0] ?? plain;
  return sentence.length > 90 ? `${sentence.slice(0, 89).trimEnd()}…` : sentence;
}
