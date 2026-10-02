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
import { useMemo, useState } from 'react';
import { QaReportCard, selectQaReports } from '../components/QaReportCard';
import { StatsView } from '../components/insights/StatsView';
import { isUnverifiedAc } from '../components/PhaseDirective';
import type { DocSection } from '../api/types';
import { formatDate } from '../utils/format';
import type { SpecViewModel } from './specViewModel';
import { layoutBuildMap, type ItemKind, type ItemState } from './buildMapLayout';
import { MapGlyph } from './MapGlyph';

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

  // Each chip wears its item's glyph as the map draws it: the state comes from the
  // same layout the map uses, so the two never disagree.
  const stateOf = useMemo(() => {
    const { columns } = layoutBuildMap(model);
    return new Map(columns.flatMap((c) => [...c.items, ...c.folded]).map((i) => [i.id, i.state]));
  }, [model]);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const byState = (v: string) => unverified.filter((r) => r.verificationState === v).length;
  const summary = [
    ...['untested', 'failing', 'stale', 'accepted'].map((v) => (byState(v) ? plural(byState(v), `${v} AC`, `${v} ACs`) : '')),
    proposed.length ? plural(proposed.length, 'AC with an open proposal', 'ACs with an open proposal') : '',
    openIssues.length ? `${plural(openIssues.length, 'open issue', 'open issues')} (issues don't block done)` : '',
  ].filter(Boolean);

  return (
    <div data-testid="verify-lens" className="mt-1 space-y-4">
      <p className="max-w-xl text-[13px] text-muted">
        Each build session leaves a QA report. Pick one on the left; the newest is open. The map is under the Build
        level.
      </p>
      {summary.length > 0 && (
        <div data-testid="before-done-callout" className="verify-before-done">
          <p>
            <b>Before done:</b> {summary.join(' · ')}
          </p>
          <div className="flex flex-wrap gap-2">
            <CalloutGroup testid="before-done-acs">
              {unverified.map((r) => (
                <Chip key={r.ac.id} kind="ac" state={stateOf.get(r.ac.id)} handle={`ac-${r.ac.seq}`} said={r.verificationState} onClick={() => onOpenOnMap(r.ac.id)} />
              ))}
            </CalloutGroup>
            <CalloutGroup testid="before-done-proposals">
              {proposed.map((r) => (
                <Chip key={r.ac.id} kind="ac" state={stateOf.get(r.ac.id)} handle={`ac-${r.ac.seq}`} said="open supersession proposal" onClick={() => onOpenOnMap(r.ac.id)} />
              ))}
            </CalloutGroup>
            <CalloutGroup testid="before-done-issues">
              {openIssues.map((i) => (
                <Chip key={i.id} kind="issue" state={stateOf.get(i.id)} handle={`issue-${i.seq}`} said={i.title} onClick={() => onOpenOnMap(i.id)} />
              ))}
            </CalloutGroup>
          </div>
        </div>
      )}

      {reports.length === 0 ? (
        <QaReportCard reports={[]} emptyState="No QA report yet — generated when build hands off to verify" />
      ) : (
        <div className="verify-qa-grid">
          <nav aria-label="QA reports" data-testid="qa-report-selector" className="verify-qa-list">
            <h4 className="map-colhead font-game">QA reports · {reports.length}</h4>
            {reports.map((r, i) => (
              <button key={r.id} type="button" aria-pressed={i === current} onClick={() => setSelected(i)}>
                <span data-date className="font-mono text-[11.5px] text-muted">{formatDate(r.createdAt)}</span>
                <span data-label className="text-[13px] leading-snug text-primary">{qaReportLabel(r)}</span>
              </button>
            ))}
          </nav>
          <article data-testid="qa-report-reading" className="min-w-0 max-w-[82ch]">
            <h3 className="font-game text-2xl leading-tight text-heading">{qaReportLabel(reports[current])}</h3>
            <p data-testid="qa-report-meta" className="mt-2 mb-4 flex flex-wrap gap-2.5 font-mono text-xs text-muted">
              <span>{formatDate(reports[current].createdAt)}</span>
              <span>s-{reports[current].seq}</span>
              <span>
                report {reports.length - current} of {reports.length}
              </span>
            </p>
            <QaReportCard reports={[reports[current]]} bare />
            <div className="mt-6 flex justify-between gap-2 border-t border-edge pt-3.5">
              <button
                type="button"
                disabled={current >= reports.length - 1}
                onClick={() => setSelected(current + 1)}
                className="verify-chip disabled:invisible"
              >
                ← Older report
              </button>
              <button
                type="button"
                disabled={current === 0}
                onClick={() => setSelected(current - 1)}
                className="verify-chip disabled:invisible"
              >
                Newer report →
              </button>
            </div>
          </article>
        </div>
      )}

      <StatsView specRef={model.doc.handle} />
    </div>
  );
}

/** A group of chips; renders nothing of its own (its chips sit in the callout's row). */
function CalloutGroup({ testid, children }: { testid: string; children: React.ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <span data-testid={testid} className="contents">
      {children}
    </span>
  );
}

/** One item left before done: its glyph and handle, opening the map at it. */
function Chip({ kind, state, handle, said, onClick }: { kind: ItemKind; state?: ItemState; handle: string; said: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={`${handle} · ${said}`} title={`${handle} · ${said} — open on the map`} onClick={onClick} className="verify-chip">
      <MapGlyph kind={kind} state={state ?? 'pending'} size={16} />
      {handle}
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
