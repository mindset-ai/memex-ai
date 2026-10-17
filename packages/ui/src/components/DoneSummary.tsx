// DoneSummary — the report view shown when a Spec is done (spec-159 dec-1, t-4).
//
// Calm, conclusive, retrospective: the deliberate opposite of the active Verify
// view. A SINGLE column — no two-column layout, no sub-tabs. Where Verify feels
// in-motion (live AC states, failing items shouted out), this reads as a
// finished record: what was done, when it was done, and how long ago.
//
// It is NOT a stored artifact. The whole report is derived from data the page
// has already fetched — the doc, its decisions, tasks, ACs, and issues — passed
// in as props. The component makes NO network call of its own (ac-9): no fetch,
// no new endpoint, no new table. The same panels (DecisionPanel / TaskPanel /
// AcPanel / IssuePanel) are handed these exact shapes elsewhere on the page.
//
// spec-196 dec-4: beneath the report, a "Read the spec" toggle (ALL postures —
// reading is not a write) expands the full record inline: the sorted narrative
// sections plus read-only decision/task/AC/issue detail. It shares the footer's
// single action row with Reopen (which spec-196 relaxed from an editor-posture
// gate to an org-write gate — the reviewer/editor split means nothing here).
// Deliberately NOT the live panels — AcPanel and IssuePanel fetch their own
// data and TaskPanel fetches plan readiness, which would break this
// component's fetch-free posture (ac-9 / spec-196 ac-14). The detail renders
// from the props above; no mutation affordances; expanding never changes phase.
//
// Timeline degradation: the doc data carries only `createdAt` and the LATEST
// `statusChangedAt` (when it became `done`) — there is no per-phase change log
// on the doc today. So the timeline renders what's actually known (start → done
// + total elapsed) rather than fabricating intermediate specify/build/verify dates.

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { MarkdownText } from './chat/MarkdownText';
// spec-566 dec-2 — one rendering decision for the superseded count.
import { isQaReportSectionType, isLiveAcStatus, coverageAnnotationLabels, countRevisedUnproven } from '@memex/shared';
import type { Decision, Task, Issue, DocWithGraph } from '../api/types';
import type { AcWithVerification, DocAssigneeView } from '../api/client';
import { Button, Card } from './ui';
import { QaReportCard, selectQaReports } from './QaReportCard';
import { phaseDisplayName } from '../utils/phaseDisplay';

interface DoneSummaryProps {
  /** The full Spec document — supplies title, completion timestamp, creator. */
  doc: DocWithGraph;
  /** Same shape DecisionPanel receives. */
  decisions: Decision[];
  /** Same shape TaskPanel receives. */
  tasks: Task[];
  /** Same shape AcPanel works with (fetchAcsForBrief result). */
  acs: AcWithVerification[];
  /** Same shape IssuePanel works with (fetchIssues result). */
  issues: Issue[];
  /**
   * The Spec's assignees (spec-118 shape). Optional and already-fetched by the
   * parent — DoneSummary never fetches them itself. When absent it degrades to
   * the doc's creator, so the People row always shows someone.
   */
  people?: DocAssigneeView[];
  /**
   * spec-164 dec-5 (relaxed by spec-196): when true the report carries the
   * "Reopen" affordance — the one deliberate door back to `verify`. The parent
   * now gates this on org WRITE ACCESS, not an editor posture: the
   * reviewer/editor distinction carries no meaning on a closed spec, so any
   * member who could write may reopen. Still hidden for read-only (non-member)
   * viewers, whose reopen would 403. Defaults to false.
   */
  canReopen?: boolean;
  /**
   * Confirmed-reopen callback. The PARENT performs the status write (and the
   * refetch) — DoneSummary itself still makes no network call (ac-9).
   */
  onReopen?: (reason: string) => void | Promise<void>;
  /**
   * spec-258/dec-3: when DoneSummary is the Done-TAB preview (the spec is NOT
   * yet closed — browsing Done before the move), the headline reads forward
   * ("This spec will be completed") instead of the retrospective past tense, and
   * carries no completion date — nothing has happened yet. The post-close report
   * (default, `preview` false) reads "This spec was completed on …". Defaults to
   * false.
   */
  preview?: boolean;
  /**
   * spec-578 t-14: 'reading' is the new Spec page's done lens — the prototype's
   * record: headline in the display face, the preview's one-line explanation, the
   * prototype's rows and act-style buttons. Defaults to 'panel', the tabbed Done tab.
   */
  variant?: 'panel' | 'reading';
  /**
   * spec-578 t-14: on the new Spec page the narrative and the QA reports have lenses
   * of their own — given these, "Read the spec" and "QA report" open them instead of
   * unfolding the record below. Without them (the Done tab) they unfold, as before.
   */
  onReadSpec?: () => void;
  onQaReport?: () => void;
}

// One date, spelled the way the sketch shows it ("12 June 2026").
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

// "3 days ago" — the human-scale relative the headline trails the date with.
// Day granularity matches the retrospective tone (a done Spec is rarely
// interesting at second/minute resolution).
function relativeDays(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const days = Math.floor(ms / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return '1 day ago';
  return `${days} days ago`;
}

// Whole-day span between two timestamps, for the "(N days total)" tail.
function daysBetween(startIso: string, endIso: string): number {
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  return Math.max(0, Math.round(ms / 86_400_000));
}

function personLabel(p: { name: string | null; email: string | null }): string {
  return p.name?.trim() || p.email?.trim() || 'Unknown';
}

// A single label + value line in the report body. Keeps the column alignment
// (fixed-width label, value flows) consistent across every count row.
function ReportRow({ label, children, reading = false }: { label: string; children: React.ReactNode; reading?: boolean }) {
  return (
    <div className={reading ? 'done-row' : 'flex gap-4 text-sm'}>
      <span className={reading ? 'done-row-k' : 'w-28 shrink-0 font-medium text-muted'}>{label}</span>
      <span className={reading ? 'done-row-v' : 'text-primary'}>{children}</span>
    </div>
  );
}

/** The record's frame: today's panel card, or (t-14) the prototype's open, centred record. */
function Shell({ reading, children }: { reading: boolean; children: React.ReactNode }) {
  return reading ? (
    <div data-testid="done-summary" className="done-reading">
      {children}
    </div>
  ) : (
    <Card variant="panel" data-testid="done-summary" className="max-w-3xl mx-auto">
      {children}
    </Card>
  );
}

/** A footer action: today's secondary button, or (t-14) the prototype's act button. */
function ActButton({ reading, children, ...props }: { reading: boolean; children: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement> & { 'data-testid'?: string }) {
  return reading ? (
    <button type="button" {...props} className="verify-chip">
      {children}
    </button>
  ) : (
    <Button type="button" {...props} variant="secondary" size="sm">
      {children}
    </Button>
  );
}

export function DoneSummary({
  doc,
  decisions,
  tasks,
  acs,
  issues,
  people,
  canReopen = false,
  onReopen,
  preview = false,
  variant = 'panel',
  onReadSpec,
  onQaReport,
}: DoneSummaryProps) {
  const reading = variant === 'reading';
  // spec-164 dec-5: two-step confirm, inline (mirrors the transition
  // sentence's no-modal posture). 'idle' → button; 'confirming' → question +
  // Yes/Cancel; 'submitting' while the parent's status write is in flight.
  const [reopenState, setReopenState] = useState<'idle' | 'confirming' | 'submitting'>('idle');
  // spec-566 t-8 (dec-9): reopening is a RECORDED act, so the confirm collects
  // the reason. The server refuses a blank one — this is not the authority, it
  // is what stops a round-trip coming back with an error the user cannot act on.
  const [reopenReason, setReopenReason] = useState('');

  // spec-196 dec-4: "Read the spec" — collapsed by default so the calm
  // retrospective stays the landing state; expanding is pure presentation
  // (no fetch, no phase change).
  const [readOpen, setReadOpen] = useState(false);
  // spec-260 (dec-1): the Done seat — the QA report sits behind a gated button
  // modelled on the "Read the spec" toggle, keeping the Done screen clean while
  // the full build record stays one click away.
  const [qaOpen, setQaOpen] = useState(false);

  const handleReopenYes = async () => {
    if (!reopenReason.trim()) return;
    setReopenState('submitting');
    try {
      await onReopen?.(reopenReason.trim());
    } finally {
      // If the write succeeded the parent re-renders away from `done` and
      // this component unmounts; on failure we fall back to the button.
      setReopenState('idle');
    }
  };

  // ── Decisions: resolved of total. There's no "reopened" signal on the
  //    Decision row, so reopened renders as 0 (honest absence, not a guess).
  const decisionsResolved = decisions.filter((d) => d.status === 'resolved').length;

  // ── Tasks: completed vs the residual. A task that left the board without
  //    completing was kicked to an issue (build phase) — we don't carry a
  //    discrete "kicked" flag on Task, so the residual (non-complete) stands
  //    in for it. Degrades gracefully: both numbers always sum to the total.
  const tasksCompleted = tasks.filter((t) => t.status === 'complete').length;
  const tasksKicked = tasks.length - tasksCompleted;
  // spec-578 t-9: before the close nothing has been kicked yet — in preview the
  // residual is just work not done, and reads so.
  const tasksResidualLabel = preview ? 'not complete yet' : 'kicked to issue';

  // ── Acceptance: verified of total active ACs.
  // spec-566 dec-2 — the retrospective counts the LIVE set and names the
  // retired ones. This is the surface where an unfalsifiable badge does the most
  // damage: the Done screen is the record a reader trusts, and dec-9 freezes it.
  // "11 ACs · 10 verified" for a Spec that superseded the eleventh is exactly
  // the sentence this Spec exists to make impossible.
  const liveAcs = acs.filter((a) => isLiveAcStatus(a.ac.status));
  const acsTotal = liveAcs.length;
  const acsVerified = liveAcs.filter((a) => a.verificationState === 'verified').length;
  // spec-578 ac-56: a manual acceptance is a verification (spec-188 dec-1), named apart
  // so the record keeps human and test evidence distinguishable.
  const acsAccepted = liveAcs.filter((a) => a.verificationState === 'accepted').length;
  // dec-7 (ac-22): the override count comes off the doc payload — it is a
  // Spec-level act, so the AC rows cannot carry it.
  const acsAnnotations = coverageAnnotationLabels({
    superseded: acs.filter((a) => a.ac.status === 'superseded').length,
    revised: countRevisedUnproven(acs),
    overrides: doc.gateOverrides ?? 0,
    reopens: doc.reopens ?? 0,
  });
  const acsSupersededLabel = acsAnnotations.length ? acsAnnotations.join(' · ') : null;

  // ── Issues: raised (all) vs resolved-or-converted (wound down). spec-578 t-9:
  //    IssuePanel's meter counts every non-open status as resolved, won't-fix
  //    included; this row keeps the narrower definition and SAYS it, naming the
  //    won't-fix ones apart, so the two numbers on one page can't be read as one.
  const issuesRaised = issues.length;
  const issuesResolved = issues.filter(
    (i) => i.status === 'resolved' || i.status === 'converted',
  ).length;
  const issuesWontFix = issues.filter((i) => i.status === 'wont_fix').length;

  // ── People: assignees if the parent passed them, else the creator. Either
  //    way this is already-fetched data — DoneSummary fetches nothing.
  const peopleLabels: string[] =
    people && people.length > 0
      ? people.map(personLabel)
      : doc.creator
        ? [personLabel(doc.creator)]
        : [];

  const completedAt = doc.statusChangedAt;
  const totalDays = daysBetween(doc.createdAt, completedAt);
  const daysSoFar = daysBetween(doc.createdAt, new Date().toISOString());

  // spec-196 dec-4: the full record, from data already in hand.
  // spec-260 ac-12: qa_report sections are build output, not plan prose — they
  // render behind their own gated button below, never inside the spec read view.
  const sortedSections = [...(doc.sections ?? [])]
    .sort((a, b) => a.seq - b.seq)
    .filter((s) => !isQaReportSectionType(s.sectionType));
  const qaReports = selectQaReports(doc.sections ?? []);
  const recordHeading = 'text-sm font-semibold text-muted tracking-wide mb-3';

  return (
    <Shell reading={reading}>
      {/* Headline — the conclusion. As the post-close report: ✓ + completion
          date + how long ago. As the Done-tab PREVIEW (spec-258/dec-3, not yet
          closed): forward tense, no date — nothing has happened yet. */}
      <div className={reading ? 'done-headline' : 'text-center py-4'}>
        <p className={reading ? 'font-game' : 'text-lg text-status-success-text'}>
          <span aria-hidden="true">✓ </span>
          {preview
            ? 'This spec will be completed'
            : `This spec was completed on ${formatDate(completedAt)} (${relativeDays(completedAt)})`}
        </p>
      </div>

      {reading && preview && (
        <p className="mb-4 text-center text-[13px] text-muted">
          A preview — {doc.handle} is still in {phaseDisplayName(doc.status)}. The record below fills in as it closes.
        </p>
      )}
      {!reading && <hr className="border-edge-subtle my-2" />}

      <h3 className={reading ? 'map-colhead font-game done-h3' : 'text-sm font-semibold text-muted tracking-wide mt-4 mb-3'}>Summary</h3>

      <div className={reading ? '' : 'space-y-3'}>
        {/* Timeline — start → done with the total span. Intermediate phase
            dates aren't on the doc today, so we render what's known. */}
        <ReportRow reading={reading} label="Timeline">
          {/* spec-578 t-14: a preview is not done — it never shows a "(done)" date. */}
          {preview ? (
            <>
              {formatDate(doc.createdAt)} (created) → not done yet{'  '}
              <span className="text-muted">({daysSoFar} day{daysSoFar === 1 ? '' : 's'} so far)</span>
            </>
          ) : (
            <>
              {formatDate(doc.createdAt)} (created) → {formatDate(completedAt)} (done)
              {'  '}
              <span className="text-muted">({totalDays} day{totalDays === 1 ? '' : 's'} total)</span>
            </>
          )}
        </ReportRow>

        <ReportRow reading={reading} label="Decisions">
          {decisionsResolved} resolved · 0 reopened
        </ReportRow>

        <ReportRow reading={reading} label="Tasks">
          {tasksCompleted} completed · {tasksKicked} {tasksResidualLabel}
        </ReportRow>

        <ReportRow reading={reading} label="Acceptance">
          {acsTotal} AC{acsTotal === 1 ? '' : 's'} · {acsVerified} verified
          {acsAccepted > 0 && <> · {acsAccepted} accepted</>}
          {acsSupersededLabel && (
            <span data-testid="done-superseded-count" className="text-muted">
              {' '}· {acsSupersededLabel}
            </span>
          )}
        </ReportRow>

        <ReportRow reading={reading} label="Issues">
          {issuesRaised} raised · {issuesResolved} resolved or converted
          {issuesWontFix > 0 && <> · {issuesWontFix} won&apos;t fix</>}
        </ReportRow>

        <ReportRow reading={reading} label="People">
          {peopleLabels.length > 0 ? peopleLabels.join(' · ') : 'Unknown'}
        </ReportRow>
      </div>

      {/* The done view's action footer — one divider, one centred row.
          • "Read the spec" (spec-196 dec-4) is offered to everyone — reading is
            not a write.
          • "Reopen" (spec-164 dec-5, relaxed by spec-196) needs org write
            access (canReopen) but NOT an editor posture — the reviewer/editor
            distinction is meaningless on a closed spec. An explicit two-step
            confirm; the parent performs the verify status write. */}
      <div className={reading ? 'done-footer' : 'mt-6 pt-4 border-t border-edge-subtle'}>
        <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-secondary">
          <ActButton
            reading={reading}
            data-testid="done-read-spec"
            aria-expanded={onReadSpec ? undefined : readOpen}
            onClick={() => (onReadSpec ? onReadSpec() : setReadOpen((v) => !v))}
          >
            {readOpen ? 'Hide the spec' : 'Read the spec'}
          </ActButton>

          {/* spec-260: the QA report behind its own gated toggle — only offered
              when a build session actually wrote one. */}
          {qaReports.length > 0 && (
            <ActButton
              reading={reading}
              data-testid="done-qa-report"
              aria-expanded={onQaReport ? undefined : qaOpen}
              onClick={() => (onQaReport ? onQaReport() : setQaOpen((v) => !v))}
            >
              {qaOpen ? 'Hide the QA report' : 'QA report'}
            </ActButton>
          )}

          {canReopen &&
            (reopenState === 'idle' ? (
              <ActButton
                reading={reading}
                data-testid="done-reopen"
                onClick={() => setReopenState('confirming')}
              >
                Reopen
              </ActButton>
            ) : (
              <span
                data-testid="done-reopen-confirm"
                className="inline-flex flex-wrap items-center gap-2"
              >
                <span className="w-full">
                  Move this spec back to {phaseDisplayName('verify')}? Closing
                  certified this spec&apos;s criteria, so reopening is kept on the
                  record — your name, the time, and why.
                </span>
                <input
                  type="text"
                  data-testid="done-reopen-reason"
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  disabled={reopenState === 'submitting'}
                  className="min-w-64 flex-1 rounded-md border border-edge bg-panel px-2 py-1 text-sm text-primary"
                  placeholder="Why is this being reopened?"
                />
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="done-reopen-yes"
                  disabled={reopenState === 'submitting' || !reopenReason.trim()}
                  onClick={() => void handleReopenYes()}
                >
                  {reopenState === 'submitting' ? 'Reopening…' : 'Yes'}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={reopenState === 'submitting'}
                  onClick={() => setReopenState('idle')}
                >
                  Cancel
                </Button>
              </span>
            ))}
        </div>

        {reading && preview && (
          <p className="mt-2.5 text-center text-xs text-muted">Reopen appears once the Spec is done.</p>
        )}

        {qaOpen && (
          <div data-testid="done-qa-report-body" className="mt-6 text-left">
            <QaReportCard reports={qaReports} bare />
          </div>
        )}

        {readOpen && (
          <div data-testid="done-read-spec-body" className="mt-6 space-y-8 text-left">
            {/* The narrative — sorted sections, same prose treatment as the
                live page, minus comments/editing. */}
            <div className="space-y-6">
              {sortedSections.map((section, index) => (
                <div key={section.id} data-testid="done-read-section">
                  <h4 className="text-base font-semibold text-primary mb-2">
                    {index + 1}. {section.title || section.sectionType}
                  </h4>
                  <div className="prose-dark overflow-hidden">
                    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
                      {section.content}
                    </ReactMarkdown>
                  </div>
                </div>
              ))}
            </div>

            {decisions.length > 0 && (
              <div>
                <h3 className={recordHeading}>Decisions</h3>
                <ul className="space-y-3">
                  {decisions.map((d) => (
                    <li key={d.id} className="text-sm" data-testid="done-read-decision">
                      <span className="font-medium text-primary">{d.title}</span>{' '}
                      <span className="text-muted">({d.status})</span>
                      {d.resolution && (
                        <MarkdownText inline={false} className="text-secondary mt-1">{d.resolution}</MarkdownText>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {tasks.length > 0 && (
              <div>
                <h3 className={recordHeading}>Tasks</h3>
                <ul className="space-y-1.5">
                  {tasks.map((t) => (
                    <li key={t.id} className="text-sm text-primary" data-testid="done-read-task">
                      {t.title} <span className="text-muted">({t.status.replace('_', ' ')})</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {acs.length > 0 && (
              <div>
                <h3 className={recordHeading}>Acceptance Criteria</h3>
                <ul className="space-y-1.5">
                  {acs.map((a) => (
                    <li key={a.ac.id} className="text-sm text-primary" data-testid="done-read-ac">
                      <MarkdownText inline>{a.ac.statement}</MarkdownText>{' '}
                      <span className="text-muted">
                        ({a.ac.kind}
                        {a.verificationState === 'verified' ? ' · verified' : ''}
                        {a.verificationState === 'accepted' ? ' · accepted' : ''})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {issues.length > 0 && (
              <div>
                <h3 className={recordHeading}>Issues</h3>
                <ul className="space-y-1.5">
                  {issues.map((i) => (
                    <li key={i.id} className="text-sm text-primary" data-testid="done-read-issue">
                      {i.title} <span className="text-muted">({i.status})</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </Shell>
  );
}
