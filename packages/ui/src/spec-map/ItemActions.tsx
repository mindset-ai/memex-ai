// spec-578 t-6 — "What you can do here" for the item open in the map's detail panel.
//
// Exactly the tabbed page's web actions, under the tabbed page's conditions (ac-41):
//   open decision    choose an option (persists on select, spec-247 dec-5)
//   resolved one     pick another option to change the answer (the tabbed re-select)
//   candidate        nothing — view-only on the web (spec-247 dec-6); rejected: nothing
//   AC               Mark as accepted / Un-accept (spec-188) — the tabbed toggle itself
//   open issue       Resolve, Won't fix, and Convert to Task in build only (spec-188 dec-4)
//   task             nothing (spec-247)
// Decision and issue actions need an editor with write access (spec-182 dec-4); the AC
// toggle needs write access alone, since AcPanel shows it in either posture.
// Every control carries the tabbed control's data-testid, which is what the ac-41 guard
// checks against the panel sources; every write is the panel's own API call (ac-20).
//
// Focus chat (ac-21) adds the panels' own context chip and sends nothing; like the
// panels, it is offered on resolved decisions, tasks and issues — never on an AC or an
// open decision.
import { useEffect, useState } from 'react';
import { convertIssueToTaskApi, resolveDecisionApi, updateIssueStatusApi } from '../api/client';
import type { AcWithVerification } from '../api/acs';
import type { Decision, DocStatus, Issue, Task } from '../api/types';
import { AcProposalMarker } from '../components/AcProposalMarker';
import { MarkdownText } from '../components/chat/MarkdownText';
import { useChat } from '../components/ChatContext';
import { useLeftColumn } from '../components/LeftColumn';
import { PromptButton } from '../components/PromptButton';
import type { GuidanceBlock } from '@memex/shared';
import { decisionChip, issueChip, taskChip, toggleAcAcceptance } from '../components/specItemActions';

export type ActionTarget =
  | { kind: 'decision'; decision: Decision }
  | { kind: 'ac'; row: AcWithVerification }
  | { kind: 'task'; task: Task }
  | { kind: 'issue'; issue: Issue };

interface Props {
  target: ActionTarget;
  /** Write access to the Memex — the one permission level (spec-645 dec-2). */
  canWrite: boolean;
  phase: DocStatus;
  onChanged: () => void;
  /** The Spec's handoff context, for the candidate-review prompt (spec-247 ac-21). */
  handoff?: { context: Record<string, unknown>; orgBlocks: readonly GuidanceBlock[] };
}

export function ItemActions({ target, canWrite, phase, onChanged, handoff }: Props) {
  const chat = useChat();
  // dec-7: from the Detail tab, focusing the chat brings the Assistant tab forward.
  const { showTab } = useLeftColumn();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (write: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await write();
      onChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const chip =
    target.kind === 'decision' && target.decision.status === 'resolved'
      ? decisionChip(target.decision)
      : target.kind === 'task'
        ? taskChip(target.task)
        : target.kind === 'issue'
          ? issueChip(target.issue)
          : null;

  return (
    <div data-testid="item-actions" className="mt-4 space-y-3">
      {/* Only open and resolved decisions take a pick, as in DecisionPanel: candidates are
          view-only on the web (spec-247 dec-6) and a rejected one is history. */}
      {/* spec-247 dec-6 / ac-21 — the boundary marker: candidate review (approve /
          reject) is coding-agent work, and the surface says so instead of offering web
          buttons that half-implement it. */}
      {target.kind === 'decision' && target.decision.status === 'candidate' && handoff && (
        <div data-testid="candidate-mcp-marker" className="rounded-md border border-edge-subtle bg-overlay px-3 py-2">
          <PromptButton
            buttonId="review-candidates"
            context={handoff.context}
            orgBlocks={handoff.orgBlocks}
            linkText="Review the candidate decisions"
            sentence="— copy this prompt into your coding agent. Approving or rejecting candidates happens there, not in the browser."
            sentenceLabel="Review the candidate decisions — copy this prompt into your coding agent. Approving or rejecting candidates happens there, not in the browser."
          />
        </div>
      )}
      {target.kind === 'decision' && decisionPickable(target.decision, canWrite) && (
        <DecisionOptions decision={target.decision} busy={busy} onPick={(idx) => run(() => resolveDecisionApi(target.decision.id, undefined, idx))} />
      )}

      {target.kind === 'ac' && (
        <div>
          {/* std-34 cl-5: the human action is labelled as one, beside the state the
              coding agent's tests set. */}
          <p className="text-xs text-muted">Verification state is set by tests from your coding agent.</p>
          {/* spec-623 (ac-8): the same pending-proposal marker as the tabbed AC row. */}
          <AcProposalMarker row={target.row} />
          {canWrite && (
            <AcAcceptToggle
              row={target.row}
              onToggle={async (row) => {
                await toggleAcAcceptance(row);
                onChanged();
              }}
            />
          )}
        </div>
      )}

      {target.kind === 'issue' && canWrite && target.issue.status === 'open' && (
        <div className="flex flex-wrap gap-2">
          {phase === 'build' && (
            <ActionButton testid="issue-convert" disabled={busy} onClick={() => run(() => convertIssueToTaskApi(target.issue.id))}>
              Convert to Task
            </ActionButton>
          )}
          <ActionButton testid="issue-resolve" primary disabled={busy} onClick={() => run(() => updateIssueStatusApi(target.issue.id, 'resolved'))}>
            Resolve
          </ActionButton>
          <ActionButton testid="issue-wontfix" disabled={busy} onClick={() => run(() => updateIssueStatusApi(target.issue.id, 'wont_fix'))}>
            Won&apos;t fix
          </ActionButton>
        </div>
      )}

      {chip && (
        <div>
          <button
            type="button"
            data-testid="focus-chat"
            onClick={() => {
              chat.addContextChip(chip);
              showTab('assistant');
            }}
            className="verify-chip act-focus"
          >
            {/* t-14: the prototype's chat-bubble icon. */}
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 5h16v11H9l-5 4z" />
            </svg>
            Focus chat on this {target.kind === 'ac' ? 'criterion' : target.kind}
          </button>
          <p className="mt-1.5 text-xs text-muted">Adds this item to the assistant as context. It sends nothing.</p>
        </div>
      )}

      {error && <p className="text-xs text-status-danger-text">{error}</p>}
    </div>
  );
}

/** Whether this reader picks the decision's answer here: an editor, on an open or
 *  resolved decision that has options (DecisionPanel's rule). When they do, the picker
 *  carries the options and their trade-offs; otherwise the Detail lists them read-only
 *  (ItemContent), so an option is never shown twice (spec-578 t-15). */
export function decisionPickable(decision: Decision, canWrite: boolean): boolean {
  return canWrite && (decision.status === 'open' || decision.status === 'resolved') && (decision.options?.length ?? 0) > 0;
}

function DecisionOptions({
  decision,
  busy,
  onPick,
}: {
  decision: Decision;
  busy: boolean;
  onPick: (idx: number) => Promise<boolean>;
}) {
  const open = decision.status === 'open';
  const prefix = open ? 'open-option-' : 'resolved-option-';
  // Optimistic pick, as DecisionPanel does: the radio answers the click at once, and
  // the re-read Spec confirms it. Cleared when the decision's stored answer moves.
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => setPicked(null), [decision.chosenOptionIndex, decision.status]);
  const shown = picked ?? decision.chosenOptionIndex;
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1 text-xs text-secondary">
        {open ? 'Choose an option to answer this decision' : 'Options — pick another to change the answer'}
      </legend>
      {(decision.options ?? []).map((opt, idx) => (
        <label key={idx} className="flex cursor-pointer items-start gap-2 rounded-md border border-border px-2 py-1.5 text-sm">
          <input
            type="radio"
            name={`map-decision-${decision.id}`}
            data-testid={`${prefix}${idx}`}
            checked={shown === idx}
            disabled={busy}
            onChange={() => {
              setPicked(idx);
              // A failed write rolls the optimistic pick back (the error shows below).
              void onPick(idx).then((ok) => !ok && setPicked(null));
            }}
            className="mt-1"
          />
          <span className="min-w-0">
            <span className="block text-primary">{opt.label}</span>
            {opt.trade_offs && (
              <MarkdownText inline={false} className="item-md mt-0.5 text-xs text-muted">
                {opt.trade_offs}
              </MarkdownText>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function ActionButton({
  testid,
  primary = false,
  disabled,
  onClick,
  children,
}: {
  testid: string;
  primary?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testid}
      disabled={disabled}
      onClick={onClick}
      className={`verify-chip disabled:opacity-50 ${primary ? 'verify-chip-primary' : ''}`}
    >
      {children}
    </button>
  );
}

// spec-188 (ac-1 / ac-10): "Mark as accepted" / "Un-accept" — the manual
// verification override for ACs a digital test can't exercise. The button
// reflects whether an acceptance RECORD exists (ac.acceptedAt), not the
// derived state — an accepted-but-suppressed AC (failing evidence) still
// shows "Un-accept" so the override stays discoverable and revocable.
function AcAcceptToggle({
  row,
  onToggle,
}: {
  row: AcWithVerification;
  onToggle: (row: AcWithVerification) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Loose `!= null` so a payload missing the field (older fixture/cached
  // response) reads as "no acceptance", never as an accepted AC.
  const hasAcceptance = row.ac.acceptedAt != null;

  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onToggle(row);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 shrink-0 text-right">
      {/* spec-247 dec-4 / ac-14: this is the one HUMAN-clickable state change
          on an AC row — everything else (verified / failing / stale) is fed by
          tests from the coding agent and can't be changed here. The person
          glyph marks the boundary visually; the title says it in words. */}
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={busy}
        data-testid={hasAcceptance ? 'ac-unaccept-button' : 'ac-accept-button'}
        title={
          hasAcceptance
            ? 'Human action: revoke the manual acceptance and restore the test-derived state (test states themselves are set by tests from your coding agent)'
            : "Human action: record an acceptance for a criterion a digital test can't verify. Test-derived states (verified / failing / stale) are set by tests from your coding agent, not here."
        }
        className="inline-flex items-center gap-1 text-xs text-sky-600 dark:text-sky-400 hover:underline disabled:opacity-50"
      >
        <svg
          className="w-3 h-3"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
        {busy ? '…' : hasAcceptance ? 'Un-accept' : 'Mark as accepted'}
      </button>
      {error && (
        <div className="mt-1 text-xs text-rose-600 dark:text-rose-400">{error}</div>
      )}
    </div>
  );
}
