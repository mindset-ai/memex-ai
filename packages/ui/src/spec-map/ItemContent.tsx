// spec-578 t-15 — what an item IS, in the new Spec page's Detail panel: the content the
// tabbed page's panels show for it, beside the map's own facts (handle, state, links).
//
//   decision (ac-47)  its context, every option with its trade-offs (the chosen one
//                     marked), its resolution, the ACs it spawned with their state, its
//                     facet pills — for every reader. A reader with write access picks
//                     among the options in "What you can do here" (ItemActions), which
//                     then carries them: they are listed here only when that picker is
//                     absent, so no option reads twice.
//   issue (ac-49)     its body, its type badge (red only while open), status, severity,
//                     and a meta line with when it was raised.
//   ac (ac-50)        its kind, its statement as markdown, the tasks serving it, its test
//                     meta and acceptance provenance (AcRowMeta, shared with AcPanel),
//                     where it came from (its decision; on a superseded AC, the decision
//                     that superseded it and its successor), and its test history,
//                     fetched only when unfolded.
//   task (ac-48)      its description in full, its checklist, its facet pills, its
//                     section, the ACs it serves, what blocks it (decisions and tasks),
//                     and its execution-plan badge when it has a plan.
//
// Every field is already in the view model. The one fetch is a task's plan readiness,
// read only when a task that HAS a plan is opened (TaskPanel batches it for its list).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AcWithVerification } from '../api/acs';
import { fetchPlanReadiness } from '../api/client';
import type { Decision, Issue, PlanReadinessEntry, Task } from '../api/types';
import { ExecutionPlanModal, PLAN_STATE_CLASSES, derivePlanBadgeState, planStateLabel } from '../components/ExecutionPlanModal';
import { LinkChips } from '../components/LinkChips';
import { TaskChecklist } from '../components/TaskChecklist';
import { IssueBadges, IssueMeta } from '../components/IssueBadges';
import { AcRowMeta, KindBadge } from '../components/AcRowMeta';
import { AcMatrixCollapsible } from '../components/AcMatrixCollapsible';
import { useChat } from '../components/ChatContext';
import { useLeftColumn } from '../components/LeftColumn';
import { Badge } from '../components/ui';
import { DecisionAcStrip } from '../components/DecisionAcStrip';
import { DecisionMarkdown } from '../components/DecisionMarkdown';
import { FacetPills } from '../components/FacetPills';
import { MarkdownText } from '../components/chat/MarkdownText';
import { decisionPickable, type ActionTarget } from './ItemActions';

interface Props {
  target: ActionTarget;
  /** The Spec's ACs: a decision's spawned ones are read from their parents. */
  acs: AcWithVerification[];
  gateOverrides?: number;
  reopens?: number;
  canWrite: boolean;
  /** Open another item (a spawned AC, a blocker) on the map. */
  onOpenItem: (id: string) => void;
  /** Something the item's content changed (a plan approved): re-read the Spec. */
  onChanged?: () => void;
  /** The map's handle for an item id (`dec-3`, `ac-1`), for links to other items. */
  handleOf: (id: string) => string | undefined;
}

export function ItemContent({ target, acs, gateOverrides, reopens, canWrite, onOpenItem, onChanged, handleOf }: Props) {
  if (target.kind === 'task') return <TaskContent task={target.task} canWrite={canWrite} onOpenItem={onOpenItem} onChanged={onChanged} />;
  if (target.kind === 'issue') return <IssueContent issue={target.issue} />;
  if (target.kind === 'ac') return <AcContent row={target.row} onOpenItem={onOpenItem} handleOf={handleOf} />;
  if (target.kind !== 'decision') return null;
  return (
    <DecisionContent
      decision={target.decision}
      acs={acs}
      gateOverrides={gateOverrides}
      reopens={reopens}
      showOptions={!decisionPickable(target.decision, canWrite)}
      onOpenItem={onOpenItem}
    />
  );
}

function DecisionContent({
  decision,
  acs,
  gateOverrides,
  reopens,
  showOptions,
  onOpenItem,
}: {
  decision: Decision;
  acs: AcWithVerification[];
  gateOverrides?: number;
  reopens?: number;
  showOptions: boolean;
  onOpenItem: (id: string) => void;
}) {
  const options = decision.options ?? [];
  const chosen = decision.status === 'resolved' ? decision.chosenOptionIndex : null;
  return (
    <div className="mt-3 space-y-3 text-sm">
      <FacetPills facetKeys={decision.facetKeys} />
      {decision.context && (
        <Block label="Context" testid="decision-context">
          <DecisionMarkdown>{decision.context}</DecisionMarkdown>
        </Block>
      )}
      {decision.resolution && (
        <Block label="Decision" testid="decision-resolution">
          <DecisionMarkdown>{decision.resolution}</DecisionMarkdown>
        </Block>
      )}
      {showOptions && options.length > 0 && (
        <Block label="Options">
          <ul className="space-y-1.5">
            {options.map((opt, idx) => (
              <li
                key={idx}
                data-testid="decision-option"
                data-chosen={idx === chosen ? 'true' : undefined}
                className={`rounded-md border px-2 py-1.5 ${idx === chosen ? 'border-edge-strong bg-overlay' : 'border-edge-subtle'}`}
              >
                <p className="text-primary">
                  {opt.label}
                  {idx === chosen && <span className="ml-1.5 text-xs text-muted">· chosen</span>}
                </p>
                {opt.trade_offs && (
                  <MarkdownText inline={false} className="item-md mt-0.5 text-xs text-muted">
                    {opt.trade_offs}
                  </MarkdownText>
                )}
              </li>
            ))}
          </ul>
        </Block>
      )}
      <DecisionAcStrip
        acs={acs}
        decisionId={decision.id}
        gateOverrides={gateOverrides}
        reopens={reopens}
        onJumpToAc={onOpenItem}
      />
    </div>
  );
}

function TaskContent({ task, canWrite, onOpenItem, onChanged }: { task: Task; canWrite: boolean; onOpenItem: (id: string) => void; onChanged?: () => void }) {
  const blockers = task.blocked
    ? [
        ...(task.blockedByDecisions ?? []).map((d) => ({ id: d.id, handle: `dec-${d.seq}` })),
        ...(task.blockedByTasks ?? []).map((t) => ({ id: t.id, handle: `t-${t.seq}` })),
      ]
    : [];
  return (
    <div className="mt-3 space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        {task.sectionRef && <Badge status="archived" label={task.sectionRef} />}
        <FacetPills facetKeys={task.facetKeys} />
        {task.executionPlanDocId && <PlanBadge task={task} planDocId={task.executionPlanDocId} canWrite={canWrite} onChanged={onChanged} />}
      </div>
      {task.description && (
        <Block label="Description" testid="task-description">
          <MarkdownText inline={false} className="item-md text-sm text-primary">
            {task.description}
          </MarkdownText>
        </Block>
      )}
      {(task.acceptanceCriteria?.length ?? 0) > 0 && (
        <Block label="Checklist">
          <TaskChecklist items={task.acceptanceCriteria} />
        </Block>
      )}
      <div data-testid="task-serves">
        <LinkChips label="Serves" handles={(task.servesAcSeqs ?? []).map((n) => `ac-${n}`)} testId="task-serves-chips" />
      </div>
      {blockers.length > 0 && (
        <Block label="Blocked by" testid="task-blockers">
          <div className="flex flex-wrap gap-1.5">
            {blockers.map((b) => (
              <button key={b.id} type="button" onClick={() => onOpenItem(b.id)} className="verify-chip">
                {b.handle}
              </button>
            ))}
          </div>
        </Block>
      )}
    </div>
  );
}

/** The task's execution-plan badge, as TaskPanel shows it, opening the plan. Readiness
 *  is read for this one task when it is opened. */
function PlanBadge({ task, planDocId, canWrite, onChanged }: { task: Task; planDocId: string; canWrite: boolean; onChanged?: () => void }) {
  const [entry, setEntry] = useState<PlanReadinessEntry | null>(null);
  const [open, setOpen] = useState(false);
  // Only the answer for the task on screen, and only while it is: a read still in flight
  // when the reader moves on must not paint the next task's badge (#768 review L1). Each
  // effect run owns its own `cancelled` flag, as TaskPanel does, so StrictMode's
  // effect → cleanup → effect leaves the second run live (#768 review round 2).
  const mounted = useRef(false);
  const read = (taskId: string, isLive: () => boolean) =>
    fetchPlanReadiness([taskId])
      .then((entries) => {
        if (isLive()) setEntry(entries.find((e) => e.taskId === taskId) ?? null);
      })
      .catch((err) => console.warn('Failed to load plan readiness:', err));
  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    void read(task.id, () => !cancelled);
    return () => {
      cancelled = true;
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);
  const state = derivePlanBadgeState(entry?.planStatus ? { status: entry.planStatus } : null, entry?.readinessContent ?? null);
  return (
    <>
      <button
        type="button"
        data-testid="plan-trigger"
        data-plan-state={state}
        onClick={() => setOpen(true)}
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium transition-colors ${PLAN_STATE_CLASSES[state]}`}
        title="Open execution plan"
      >
        Plan: {planStateLabel(state)}
      </button>
      {open && (
        <ExecutionPlanModal
          task={task}
          planDocId={planDocId}
          canWrite={canWrite}
          onClose={() => setOpen(false)}
          onUpdate={() => {
            void read(task.id, () => mounted.current);
            onChanged?.();
          }}
        />
      )}
    </>
  );
}

function AcContent({
  row,
  onOpenItem,
  handleOf,
}: {
  row: AcWithVerification;
  onOpenItem: (id: string) => void;
  handleOf: (id: string) => string | undefined;
}) {
  const chat = useChat();
  const { showTab } = useLeftColumn();
  // Where it came from: its decision, or — superseded — the decision that superseded it
  // and its successor. Only items the map holds are linked; with none, no block (#768).
  const originIds = row.supersession
    ? [row.supersession.byDecisionId, row.supersession.successorAcId]
    : row.parents.filter((p) => p.kind === 'decision').map((p) => p.id);
  const origin = originIds.flatMap((id) => {
    const handle = id ? handleOf(id) : undefined;
    return id && handle ? [{ id, handle }] : [];
  });
  return (
    <div className="mt-3 space-y-3 text-sm">
      <span data-testid="ac-kind" data-ac-kind={row.ac.kind} className="inline-flex">
        <KindBadge kind={row.ac.kind} />
      </span>
      <Block label="Statement" testid="ac-statement">
        <MarkdownText inline={false} className="item-md text-sm text-primary">
          {row.ac.statement}
        </MarkdownText>
      </Block>
      <LinkChips label="Served by" handles={(row.servedByTaskSeqs ?? []).map((n) => `t-${n}`)} testId="ac-served-by" />
      <AcRowMeta
        row={row}
        onInvestigate={(r) => {
          chat.addContextChip({ type: 'ac', id: r.ac.id, label: `ac-${r.ac.seq}` });
          showTab('assistant');
        }}
      />
      {origin.length > 0 && (
        <Block label={row.supersession ? 'Superseded' : 'From'} testid="ac-origin">
          <div className="flex flex-wrap gap-1.5">
            {origin.map((o) => (
              <button key={o.id} type="button" onClick={() => onOpenItem(o.id)} className="verify-chip">
                {o.handle}
              </button>
            ))}
          </div>
        </Block>
      )}
      <AcMatrixCollapsible acId={row.ac.id} testCount={row.tests.length} canDelete={false} />
    </div>
  );
}

function IssueContent({ issue }: { issue: Issue }) {
  return (
    <div className="mt-3 space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        <IssueBadges issue={issue} />
      </div>
      {issue.body && (
        <Block label="Description" testid="issue-body">
          <MarkdownText inline={false} className="item-md text-sm text-primary">
            {issue.body}
          </MarkdownText>
        </Block>
      )}
      <IssueMeta issue={issue} />
    </div>
  );
}

function Block({ label, testid, children }: { label: string; testid?: string; children: ReactNode }) {
  return (
    <section data-testid={testid}>
      <h4 className="map-colhead font-game">{label}</h4>
      {children}
    </section>
  );
}
