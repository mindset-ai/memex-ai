// spec-578 t-8 — the verify lens: the QA reports, the Spec's stats, and what is left
// before done. No map.
//
// The reports are ordered with selectQaReports, so "newest" means here what it means in
// every other seat (the newest build session first); the selected one is read through
// QaReportCard, the tabbed page's read-only renderer. The stats are today's Stats view,
// fed by the insights API: every figure is an API field, none is derived here.
//
// The "before done" callout lists, while any is left, each opening the map at that item:
//   - the ACs the gate line counts as unverified (isUnverifiedAc — the same predicate,
//     so "N ACs must be verified" and this list never disagree), with their state;
//   - the ACs holding an open supersession proposal — the one thing the server itself
//     refuses done over (done-gate.ts; a gate override clears older ones);
//   - the open issues, said not to block done (a soft warning in spec-readiness).
import { useState } from 'react';
import { QaReportCard, selectQaReports } from '../components/QaReportCard';
import { StatsView } from '../components/insights/StatsView';
import { isUnverifiedAc } from '../components/PhaseDirective';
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
  // Selected by id, not position: a report arriving live (t-11) is prepended, and the
  // reader keeps the one they were reading. No selection yet = the newest.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const found = reports.findIndex((r) => r.id === selectedId);
  const current = found >= 0 ? found : 0;
  const setSelected = (i: number) => setSelectedId(reports[i]?.id ?? null);
  const bySeq = <T extends { ac: { seq: number } }>(a: T, b: T) => a.ac.seq - b.ac.seq;
  const unverified = model.acs.filter(isUnverifiedAc).sort(bySeq);
  const proposed = model.acs.filter((r) => r.ac.status === 'active' && r.supersessionProposed).sort(bySeq);
  const openIssues = model.issues.filter((i) => i.status === 'open');

  return (
    <div data-testid="verify-lens" className="mt-3 space-y-4">
      {(unverified.length > 0 || proposed.length > 0 || openIssues.length > 0) && (
        <div
          data-testid="before-done-callout"
          className="space-y-1.5 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm"
        >
          <p className="text-primary">Before done:</p>
          {unverified.length > 0 && (
            <CalloutGroup testid="before-done-acs" label="ACs to verify">
              {unverified.map((r) => (
                <CalloutItem key={r.ac.id} onClick={() => onOpenOnMap(r.ac.id)}>
                  <span className="font-mono text-xs">ac-{r.ac.seq}</span> is {r.verificationState}
                </CalloutItem>
              ))}
            </CalloutGroup>
          )}
          {proposed.length > 0 && (
            <CalloutGroup testid="before-done-proposals" label="Proposals to accept or reject">
              {proposed.map((r) => (
                <CalloutItem key={r.ac.id} onClick={() => onOpenOnMap(r.ac.id)}>
                  <span className="font-mono text-xs">ac-{r.ac.seq}</span> has an open supersession proposal
                </CalloutItem>
              ))}
            </CalloutGroup>
          )}
          {openIssues.length > 0 && (
            <CalloutGroup testid="before-done-issues" label="Open issues (they don't block done)">
              {openIssues.map((i) => (
                <CalloutItem key={i.id} onClick={() => onOpenOnMap(i.id)}>
                  <span className="font-mono text-xs">issue-{i.seq}</span> {i.title}
                </CalloutItem>
              ))}
            </CalloutGroup>
          )}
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

function CalloutGroup({ testid, label, children }: { testid: string; label: string; children: React.ReactNode }) {
  return (
    <div data-testid={testid} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="text-xs text-muted">{label}:</span>
      {children}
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
 *  prose sentence: headings, rules, table rows and code fences are skipped (#758 review
 *  L1), markdown emphasis dropped. No prose → its first heading; nothing → "QA report". */
function qaReportLabel(r: DocSection): string {
  const title = r.title?.trim();
  if (title && title !== 'QA Report') return title;
  const lines = r.content.split('\n').map((l) => l.trim());
  let fenced = false;
  let heading: string | null = null;
  for (const l of lines) {
    if (l.startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (fenced || l.length === 0 || l.startsWith('|') || /^(-{3,}|\*{3,}|_{3,})$/.test(l) || l.startsWith('<!--')) continue;
    if (l.startsWith('#')) {
      heading ??= l.replace(/^#+\s*/, '');
      continue;
    }
    const plain = l.replace(/[*_`]/g, '').replace(/^[-+>]\s*/, '');
    const sentence = /^.*?[.!?](?=\s|$)/.exec(plain)?.[0] ?? plain;
    return sentence.length > 90 ? `${sentence.slice(0, 89).trimEnd()}…` : sentence;
  }
  return heading || 'QA report';
}
