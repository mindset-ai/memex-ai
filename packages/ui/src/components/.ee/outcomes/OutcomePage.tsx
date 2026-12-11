// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-5 — the hidden page for one Outcome (dec-5, dec-9; Design & UX § The hidden
// page). Reached only by its address, /:namespace/:memex/measured-outcomes/:handle, linked
// from nowhere (OutcomePage.unlisted.spec-692.test.ts holds that) and marked noindex. It
// shows the Outcome's measured behaviours top to bottom in criterion order as steps: the
// behaviour's words, its count of distinct subjects in the window against its target, a
// bar of one against the other and a line of the count by day; then a health line. No
// controls, no filters, no editing: a measure is set by an agent (std-34 — the page names
// that step only where a prompt to hand over is the obvious next move, the empty state).
//
// A behaviour that has never received an event says "No events yet" and never shows a
// zero as its result. Every refusal of the read is a 404, and every 404 shows the same
// not-found, so the page tells nobody whether the Outcome exists (std-7).
//
// This page is a check that the loop works, not the Live page; unit 3 replaces it.
//
// spec-692 t-4: beside each count of people the step shows the events behind it in the same
// window ("12 people · 15 events", ac-22), so twelve people once each reads differently from
// one person twelve times; the target stays on people. The no-measures state hands the step
// to an agent with the Scaffold's `set-outcome-measure` Prompt Button (issue-1, std-34 cl-3,
// std-23): the prose is the node's, this page passes only the Memex and Outcome refs.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import type { OutcomeEventRefusalView, OutcomePageBehaviour, OutcomePageRead } from '@memex/shared';
import { fetchOutcomePage } from '../../../api/.ee/outcomes/outcomePage';
import { NotFoundError } from '../../../api/errors';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { useChartPalette } from '../../insights/theme';
import { OutcomeDailyLine } from './OutcomeDailyLine';
import { PromptButton } from '../../PromptButton';
import { useOrgScaffoldBlocks } from '../../../hooks/useOrgScaffoldBlocks';

export const OUTCOME_PAGE_SUBTITLE = 'Measured from events. Not linked from anywhere.';
export const OUTCOME_PAGE_CAVEAT =
  'Each count is everyone who did that step in the window. It is not one group followed from step to step. People who sign up inside the Claude app can skip the middle steps.';
export const OUTCOME_NO_MEASURES_TEXT = 'No behaviour on this Outcome has a measure yet. Ask your agent to set one.';
export const OUTCOME_NO_EVENTS_TEXT = 'No events yet';
/** The Scaffold node the no-measures state copies (packages/shared/src/scaffold-data.ts). */
export const SET_MEASURE_PROMPT_BUTTON_ID = 'set-outcome-measure';
/** The highlighted action words, and the handover after them (std-34 cl-4). */
export const SET_MEASURE_LINK_TEXT = 'Copy prompt: set a measure';
export const SET_MEASURE_HANDOVER = 'Paste it into a coding agent connected to Memex.';
/** How many refusal entries the health line names (the read returns up to ten). */
const HEALTH_REASONS_SHOWN = 3;

type LoadState =
  | { status: 'loading' }
  | { status: 'notFound' }
  | { status: 'error'; message: string }
  | { status: 'ready'; read: OutcomePageRead };

export function OutcomePage() {
  useNoIndex();
  const { namespace = '', memex = '', handle = '' } = useParams<{ namespace: string; memex: string; handle: string }>();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    const abort = new AbortController();
    setState({ status: 'loading' });
    fetchOutcomePage(namespace, memex, handle, abort.signal).then(
      (read) => {
        if (!abort.signal.aborted) setState({ status: 'ready', read });
      },
      (err: unknown) => {
        if (abort.signal.aborted) return;
        if (err instanceof NotFoundError) setState({ status: 'notFound' });
        else setState({ status: 'error', message: err instanceof Error ? err.message : 'The page could not be read.' });
      },
    );
    return () => abort.abort();
  }, [namespace, memex, handle, attempt]);

  if (state.status === 'loading') {
    return (
      <p className="px-6 py-4 text-sm text-muted" role="status">
        Loading…
      </p>
    );
  }
  if (state.status === 'notFound') return <Scroll><PageNotFound /></Scroll>;
  if (state.status === 'error') {
    return (
      <div role="alert" className="px-6 py-4 space-y-2 text-sm text-status-danger-text">
        <p>{state.message}</p>
        <Button type="button" variant="secondary" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <Scroll>
      <OutcomeView read={state.read} namespace={namespace} memex={memex} />
    </Scroll>
  );
}

// ── the page ──────────────────────────────────────────────────────────────────────────

function OutcomeView({ read, namespace, memex }: { read: OutcomePageRead; namespace: string; memex: string }) {
  const steps = [...read.behaviours].sort((a, b) => a.seq - b.seq);
  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-6" data-testid="outcome-page">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold text-heading">
          {read.outcome.title} <span className="text-secondary font-normal">{read.outcome.handle}</span>
        </h1>
        <p className="text-sm text-secondary">{OUTCOME_PAGE_SUBTITLE}</p>
      </header>

      {steps.length === 0 ? (
        <Card data-testid="outcome-no-measures" className="space-y-2">
          <p className="text-sm text-secondary">{OUTCOME_NO_MEASURES_TEXT}</p>
          <SetMeasurePrompt namespace={namespace} memex={memex} outcomeHandle={read.outcome.handle} />
        </Card>
      ) : (
        <>
          <p className="text-sm text-secondary" data-testid="outcome-caveat">
            {OUTCOME_PAGE_CAVEAT}
          </p>
          <ol className="space-y-4" aria-label="Steps">
            {steps.map((b, i) => (
              <OutcomeStep key={b.handle} behaviour={b} position={i + 1} />
            ))}
          </ol>
        </>
      )}

      <HealthLine health={read.health} />
    </div>
  );
}

/** The hand-over to an agent when nothing is measured yet (issue-1). */
function SetMeasurePrompt({ namespace, memex, outcomeHandle }: { namespace: string; memex: string; outcomeHandle: string }) {
  const orgBlocks = useOrgScaffoldBlocks();
  const memexRef = `${namespace}/${memex}`;
  return (
    <PromptButton
      buttonId={SET_MEASURE_PROMPT_BUTTON_ID}
      context={{ memexRef, outcomeRef: `${memexRef}/milestones/${outcomeHandle}` }}
      orgBlocks={orgBlocks}
      linkText={SET_MEASURE_LINK_TEXT}
      sentence={
        <span data-testid="outcome-set-measure-helper" className="text-xs text-muted">
          {SET_MEASURE_HANDOVER}
        </span>
      }
      sentenceLabel={`${SET_MEASURE_LINK_TEXT}. ${SET_MEASURE_HANDOVER}`}
    />
  );
}

function OutcomeStep({ behaviour, position }: { behaviour: OutcomePageBehaviour; position: number }) {
  const { count, target, windowDays, statement } = behaviour;
  const windowText = `Last ${windowDays} ${windowDays === 1 ? 'day' : 'days'}`;
  return (
    <li data-testid="outcome-step" data-handle={behaviour.handle}>
      <Card className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-base font-medium text-primary">
            <span className="text-muted tabular-nums mr-2">{position}.</span>
            {statement}
          </h2>
          <span className="text-xs text-muted whitespace-nowrap" data-testid="outcome-step-window">
            {windowText}
          </span>
        </div>

        {count === null ? (
          <p className="text-sm text-secondary" data-testid="outcome-step-no-events">
            <span className="font-medium text-primary">{OUTCOME_NO_EVENTS_TEXT}</span>
            <span className="text-muted"> · target {formatCount(target)}</span>
          </p>
        ) : (
          <>
            <CountAgainstTarget count={count} target={target} />
            <p className="text-sm text-secondary tabular-nums" data-testid="outcome-step-people-events">
              {peopleAndEvents(count, behaviour.eventCount ?? 0)}
            </p>
            <OutcomeDailyLine points={behaviour.dailySeries} label={statement} />
            <DailyTable behaviour={behaviour} />
          </>
        )}
        <p className="text-xs text-muted">
          Event <span className="font-mono">{behaviour.eventKey}</span>
        </p>
      </Card>
    </li>
  );
}

/** The count, the target and a bar of one against the other. The words carry it all. */
function CountAgainstTarget({ count, target }: { count: number; target: number }) {
  const palette = useChartPalette();
  const share = target > 0 ? count / target : 0;
  const pct = Math.round(share * 100);
  const reached = count >= target;
  const words = `${formatCount(count)} of ${formatCount(target)} target (${pct}%)${reached ? ', target reached' : ''}`;
  return (
    <div className="space-y-1.5" data-testid="outcome-step-count">
      <p className="text-sm text-secondary">
        <span className="text-2xl font-semibold text-heading tabular-nums" data-testid="outcome-step-count-value">
          {formatCount(count)}
        </span>{' '}
        of <span className="tabular-nums" data-testid="outcome-step-target">{formatCount(target)}</span> target
        <span className="text-muted tabular-nums"> · {pct}%</span>
        {reached && <span className="ml-2 text-status-success-text">✓ Target reached</span>}
      </p>
      <div
        className="h-1.5 w-full rounded-full bg-surface overflow-hidden border border-edge-subtle"
        role="meter"
        aria-label={words}
        aria-valuemin={0}
        aria-valuemax={target}
        aria-valuenow={Math.min(count, target)}
      >
        <div className="h-full rounded-full" style={{ width: `${Math.min(100, share * 100)}%`, background: palette.accent }} />
      </div>
    </div>
  );
}

/** The line's text equivalent: every day and its count. */
function DailyTable({ behaviour }: { behaviour: OutcomePageBehaviour }) {
  if (behaviour.dailySeries.length === 0) return null;
  return (
    <details className="text-xs text-secondary">
      <summary className="cursor-pointer select-none">Daily counts (table)</summary>
      <table className="mt-2 w-full max-w-xs border-collapse" data-testid="outcome-step-daily-table">
        <caption className="sr-only">People and events by day for {behaviour.statement}</caption>
        <thead>
          <tr className="text-left text-muted">
            <th scope="col" className="py-1 font-medium">Day (UTC)</th>
            <th scope="col" className="py-1 font-medium text-right">People</th>
            <th scope="col" className="py-1 font-medium text-right">Events</th>
          </tr>
        </thead>
        <tbody>
          {behaviour.dailySeries.map((p) => (
            <tr key={p.day} className="border-t border-edge-subtle">
              <td className="py-0.5 tabular-nums">{p.day}</td>
              <td className="py-0.5 tabular-nums text-right">{p.count}</td>
              <td className="py-0.5 tabular-nums text-right">{p.eventCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function HealthLine({ health }: { health: OutcomePageRead['health'] }) {
  const reasons = health.recentRefusals.slice(0, HEALTH_REASONS_SHOWN);
  return (
    <section className="text-sm text-secondary space-y-1 border-t border-edge pt-4" data-testid="outcome-health" aria-label="Health">
      <p>
        {health.lastEventAt ? (
          <>
            Last event received <time dateTime={health.lastEventAt}>{formatInstant(health.lastEventAt)}</time>
          </>
        ) : (
          'No event received yet'
        )}
        {' · '}
        <span data-testid="outcome-health-refusals">
          {health.refusalsLast24h} {health.refusalsLast24h === 1 ? 'refusal' : 'refusals'} in the last 24 hours
        </span>
      </p>
      {reasons.length > 0 && (
        <ul className="text-xs text-muted space-y-0.5" aria-label="Latest refusals">
          {reasons.map((r) => (
            <li key={`${r.hour}|${r.keyPrefix}|${r.reason}|${r.eventKey ?? ''}`}>
              <RefusalWords refusal={r} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RefusalWords({ refusal }: { refusal: OutcomeEventRefusalView }) {
  return (
    <>
      <span className="font-mono">{refusal.reason}</span>
      {refusal.eventKey && (
        <>
          {' '}
          for <span className="font-mono">{refusal.eventKey}</span>
        </>
      )}
      {` · ${refusal.count} ${refusal.count === 1 ? 'event' : 'events'}, last ${formatInstant(refusal.lastSeenAt)}`}
      {refusal.sampleDetail && <> · {refusal.sampleDetail}</>}
    </>
  );
}

// ── shared bits ───────────────────────────────────────────────────────────────────────

/** The same not-found for every refusal: it never says what was asked for (std-7). */
function PageNotFound() {
  return (
    <div className="max-w-3xl mx-auto px-6 py-12" data-testid="outcome-page-not-found">
      <div className="text-secondary text-center py-16 border border-edge rounded-lg bg-panel">Page not found</div>
    </div>
  );
}

function Scroll({ children }: { children: ReactNode }) {
  return <div className="relative h-full overflow-y-auto">{children}</div>;
}

function formatCount(n: number): string {
  return n.toLocaleString('en-GB');
}

/** "12 people · 15 events" (ac-22): the people counted beside the events they sent. */
function peopleAndEvents(people: number, events: number): string {
  return `${formatCount(people)} ${people === 1 ? 'person' : 'people'} · ${formatCount(events)} ${events === 1 ? 'event' : 'events'}`;
}

function formatInstant(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
}

// The app ships one index.html, so the robots directive is added for this route only and
// removed when it unmounts (the /live page's pattern, spec-458).
function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => {
      meta.remove();
    };
  }, []);
}
