// spec-645 dec-1 — how the Spec page moves a Spec's phase. Viewing and moving stay
// separate: the stepper only changes the view, and the phase is written from two places.
//
//   * The gate box: what still blocks the next phase (PhaseDirective's sentence) and,
//     for anyone with write access, one "Move to <next phase>" button. It opens a
//     confirmation that repeats what still blocks the move and never refuses: a writer
//     may move a blocked Spec deliberately (spec-258 dec-5).
//   * "Move back to <phase>" in the ⋯ menu (Build → Specify, Verify → Build), confirmed
//     the same way. Draft is never a target, and a Done Spec is reopened from its Done
//     view, which asks for the reason the server requires (spec-566 dec-9).
import { useEffect, useState } from 'react';
import { updateDocStatus } from '../api/client';
import { SPEC_STATUSES, type SpecStatus } from '../api/types';
import { PhaseDirective, type PhaseGate, type PhaseGateFacts } from '../components/PhaseDirective';
import { TagDialogShell } from '../components/TagDialogShell';
import { phaseDisplayName } from '../utils/phaseDisplay';

/** The forward move the gate box offers: the next phase, none from Done. */
export function nextPhase(phase: SpecStatus): SpecStatus | null {
  const i = SPEC_STATUSES.indexOf(phase);
  return i >= 0 && i < SPEC_STATUSES.length - 1 ? SPEC_STATUSES[i + 1] : null;
}

/** The ⋯ menu's backward move: one phase back, never to Draft, and none from Done. */
export function previousPhase(phase: SpecStatus): SpecStatus | null {
  if (phase === 'build') return 'specify';
  if (phase === 'verify') return 'build';
  return null;
}

/** What the confirmation warns with: the gate's own counts, plus criteria whose
 *  meaning changed since the narrative was consolidated (spec-569 dec-2). */
export interface PhaseMoveFacts {
  gate: PhaseGateFacts;
  staleCriterionCount: number;
}

interface BlockerPart {
  em: string;
  rest: string;
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** What still blocks the move OUT of `from` — empty when nothing does. */
export function moveBlockers(from: SpecStatus, { gate: f, staleCriterionCount }: PhaseMoveFacts): BlockerPart[] {
  const parts: BlockerPart[] = [];
  const hasAcs = f.activeAcCount > 0;
  if (from === 'specify') {
    if (f.decisionCount === 0) parts.push({ em: 'Decisions', rest: 'must be created' });
    else if (f.openDecisionCount > 0) parts.push({ em: plural(f.openDecisionCount, 'Decision'), rest: 'must be resolved' });
    // spec-196 dec-2: the prose is asked to catch up only once every decision is settled.
    else if (f.narrativeStaleFromDecisions) {
      parts.push({ em: 'The spec narrative', rest: 'must be updated to reflect the resolved decisions' });
    }
    if (!hasAcs) parts.push({ em: 'Acceptance Criteria (ACs)', rest: 'must be created' });
  } else if (from === 'build') {
    if (f.taskCount === 0) parts.push({ em: 'Tasks', rest: 'must be created and completed' });
    else if (f.openTaskCount > 0) parts.push({ em: plural(f.openTaskCount, 'Task'), rest: 'must be completed' });
  } else if (from === 'verify') {
    if (!hasAcs) parts.push({ em: 'Acceptance Criteria (ACs)', rest: 'must be created and verified' });
    else if (f.unverifiedAcCount > 0) {
      const em = f.unverifiedAcCount === 1 ? '1 Acceptance Criterion (AC)' : `${f.unverifiedAcCount} Acceptance Criteria (ACs)`;
      parts.push({ em, rest: 'must be verified' });
    }
  }
  // spec-569 dec-2 (b): a criterion that changed meaning asks for the prose in any phase
  // but draft (private authoring) and done (closed) — once, never beside the decisions one.
  if (staleCriterionCount > 0 && from !== 'draft' && from !== 'done' && !parts.some((p) => p.em === 'The spec narrative')) {
    parts.push({
      em: 'The spec narrative',
      rest:
        staleCriterionCount === 1
          ? 'must be updated to reflect the criterion that changed meaning'
          : 'must be updated to reflect the criteria that changed meaning',
    });
  }
  return parts;
}

/** "<blockers> before <Target>.", consecutive parts sharing a requirement merged. */
function BlockerSentence({ parts, target }: { parts: BlockerPart[]; target: SpecStatus }) {
  const groups: { ems: string[]; rest: string }[] = [];
  for (const part of parts) {
    const last = groups[groups.length - 1];
    if (last && last.rest === part.rest) last.ems.push(part.em);
    else groups.push({ ems: [part.em], rest: part.rest });
  }
  const narrativeBlocked = parts.some((b) => b.em === 'The spec narrative');
  return (
    <>
      {groups.map((g, gi) => (
        <span key={g.rest}>
          {gi > 0 && ' and '}
          {g.ems.map((em, ei) => (
            <span key={em}>
              {ei > 0 && ' and '}
              <strong className="font-semibold">{em}</strong>
            </span>
          ))}{' '}
          {g.rest}
        </span>
      ))}{' '}
      before {phaseDisplayName(target)}
      {narrativeBlocked ? ' — use the refresh action to generate the update prompt' : ''}.
    </>
  );
}

/** The gate line and, for a writer, the forward move it allows. */
export function GateBox({
  docId,
  phase,
  gate,
  facts,
  canWrite,
  onMoved,
}: {
  docId: string;
  phase: SpecStatus;
  gate: PhaseGate | null;
  facts: PhaseMoveFacts;
  canWrite: boolean;
  onMoved: () => void;
}) {
  const target = nextPhase(phase);
  const [confirming, setConfirming] = useState<{ from: SpecStatus; to: SpecStatus } | null>(null);
  // The phase is live: a move made elsewhere closes a confirmation chosen from the old phase.
  useEffect(() => {
    if (confirming && confirming.from !== phase) setConfirming(null);
  }, [phase, confirming]);
  if (!gate && !(canWrite && target)) return null;
  return (
    <div data-testid="gate-box" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2 [&>p]:mb-0">
      <PhaseDirective gate={gate} />
      {canWrite && target && (
        <button
          type="button"
          data-testid="gate-move"
          onClick={() => setConfirming({ from: phase, to: target })}
          className="verify-chip verify-chip-primary"
        >
          Move to {phaseDisplayName(target)}
        </button>
      )}
      {confirming && (
        <ConfirmPhaseMove
          docId={docId}
          from={confirming.from}
          to={confirming.to}
          facts={facts}
          onClose={() => setConfirming(null)}
          onMoved={() => {
            setConfirming(null);
            onMoved();
          }}
        />
      )}
    </div>
  );
}

/** Confirm one phase move; it writes only on confirm, and a failed write stays open. */
export function ConfirmPhaseMove({
  docId,
  from,
  to,
  facts,
  onClose,
  onMoved,
}: {
  docId: string;
  from: SpecStatus;
  to: SpecStatus;
  facts: PhaseMoveFacts;
  onClose: () => void;
  onMoved: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const backward = SPEC_STATUSES.indexOf(to) < SPEC_STATUSES.indexOf(from);
  // Backward moves never carry blockers.
  const blockers = backward ? [] : moveBlockers(from, facts);

  async function confirm() {
    setSubmitting(true);
    setError(null);
    try {
      await updateDocStatus(docId, to);
      onMoved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update phase');
      setSubmitting(false);
    }
  }

  return (
    <TagDialogShell
      title={backward ? `Move back to ${phaseDisplayName(to)}` : `Move to ${phaseDisplayName(to)}`}
      testId="phase-move-dialog"
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <button type="button" className="verify-chip" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="button" className="verify-chip verify-chip-primary" onClick={confirm} disabled={submitting}>
            {submitting ? 'Moving…' : `Move to ${phaseDisplayName(to)}`}
          </button>
        </>
      }
    >
      <p className="text-sm text-primary">
        Move this spec from {phaseDisplayName(from)} {backward ? 'back ' : ''}to {phaseDisplayName(to)}?
      </p>
      {blockers.length > 0 && (
        <p data-testid="phase-move-warnings" className="rounded-lg border border-edge bg-overlay px-3 py-2 text-sm text-status-warning-text">
          <BlockerSentence parts={blockers} target={to} />
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-status-danger-text">
          {error}
        </p>
      )}
    </TagDialogShell>
  );
}
