// spec-page redesign — "your job" in each phase, worked out once from the Spec.
//
// The page has one layout in every phase; only these words change. Each phase names
// the job in one sentence, the steps that make it up (each with a count and, where the
// agent can help, a prompt), and what happens next. A step's state says whether
// something is waiting on it: `todo` and `bad` are waiting on you, `you` is a call only
// you can make, `done` is finished, `wait` is waiting on the agent, and `info` is one
// Memex cannot judge (only you and your agent can tell if the criteria cover every
// outcome).
//
// spec-664: draft is not a phase. A Spec marked as draft shows a Draft pill beside its
// title (DraftControl) and keeps its phase's job.
import type { Comment, Issue, SpecStatus } from '../api/types';
import type { AcWithVerification } from '../api/acs';
import type { SpecViewModel } from '../spec-map/specViewModel';
import type { PromptKey, PromptVars } from './prompts';
import { quote } from './prompts';
import { phaseGateFacts } from '../components/PhaseDirective';
import { countStaleAcs } from '@memex/shared';

export type JobPhase = 'specify' | 'build' | 'verify' | 'done';
export const JOB_PHASES: readonly JobPhase[] = ['specify', 'build', 'verify', 'done'];
export const PHASE_NAMES: Record<JobPhase, string> = { specify: 'Specify', build: 'Build', verify: 'Verify', done: 'Done' };

export type StepState = 'done' | 'todo' | 'bad' | 'you' | 'wait' | 'info';

export interface JobStep {
  state: StepState;
  title: string;
  detail: string;
  prompt?: { key: PromptKey; vars?: PromptVars };
  /** The element id the step's title links to. */
  target?: string;
}

export interface Job {
  phase: JobPhase;
  head: string;
  why: string;
  steps: JobStep[];
  next: { text: string; prompt?: { key: PromptKey; waiting: boolean } };
  /** Whether the phase's own prompt is the thing to do next (filled in the bar). */
  phasePromptWaiting: boolean;
  /** Everything the phase needs is done: the bar offers the move instead (Specify). */
  readyToMove?: boolean;
}

export function jobPhaseOf(status: SpecStatus): JobPhase {
  return status as JobPhase;
}

/** A criterion that counts: live (not superseded, rejected or merely proposed). */
export function liveCriteria(model: SpecViewModel): AcWithVerification[] {
  return model.acs.filter((a) => a.ac.status === 'active');
}

export type CriterionResult = 'Passing' | 'Failing' | 'Stale' | 'Untested';

export function criterionResult(a: AcWithVerification): CriterionResult {
  switch (a.verificationState) {
    case 'verified':
    case 'accepted':
      return 'Passing';
    case 'failing':
      return 'Failing';
    case 'stale':
      return 'Stale';
    default:
      return 'Untested';
  }
}

export function isOpenDecision(status: string): boolean {
  return status === 'open' || status === 'candidate';
}

export const isWaiting = (s: StepState) => s === 'todo' || s === 'bad' || s === 'you';

/** A criterion changed meaning after the Spec's text was last brought up to date
 *  (spec-569): the prose may now describe the old criterion. */
export function textBehindCriteria(model: SpecViewModel): boolean {
  return (
    countStaleAcs(
      model.doc.narrativeLastConsolidatedAt ?? null,
      model.acs.map((a) => ({ id: a.ac.id, status: a.ac.status, updatedAt: a.ac.updatedAt, statementChangedAt: a.ac.statementChangedAt })),
    ) > 0
  );
}

/** The Spec's open issues, bugs first. */
export function openIssues(model: SpecViewModel): Issue[] {
  return model.issues.filter((i) => i.status === 'open').sort((a, b) => (a.type === b.type ? a.seq - b.seq : a.type === 'bug' ? -1 : 1));
}

/** An agent's plan or progress note on a task. It reports, it does not ask: shown under
 *  its task, never counted as a comment waiting on anyone. */
export function isAgentNote(c: Comment): boolean {
  return !!c.taskId && (c.commentType === 'progress' || c.commentType === 'plan');
}

/** The Spec's comments for people on its live items: its sections (QA reports too),
 *  its decisions that are not rejected, its active criteria and its tasks. A comment on
 *  a rejected decision or a retired criterion can no longer be acted on, so it neither
 *  holds the Spec back nor becomes a "waiting" link. Agent task notes are not comments. */
export function discussionComments(model: SpecViewModel): Comment[] {
  const live = new Set<string>([...model.sections, ...model.qaReports].map((x) => x.id));
  for (const d of model.decisions) if (d.status !== 'rejected') live.add(d.id);
  for (const a of liveCriteria(model)) live.add(a.ac.id);
  for (const t of model.tasks) live.add(t.id);
  return [...model.commentsByItemId.entries()].filter(([id]) => live.has(id)).flatMap(([, list]) => list.filter((c) => !isAgentNote(c)));
}

/** A task's agent notes, newest first. */
export function agentNotes(model: SpecViewModel, taskId: string): Comment[] {
  return (model.commentsByItemId.get(taskId) ?? []).filter(isAgentNote).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function openSummary(decisions: number, comments: number): string {
  const parts: string[] = [];
  if (decisions) parts.push(plural(decisions, 'decision', 'decisions'));
  if (comments) parts.push(plural(comments, 'comment', 'comments'));
  return `${parts.join(' and ')} waiting on you`;
}

export function jobFor(model: SpecViewModel): Job {
  const phase = jobPhaseOf(model.doc.status as SpecStatus);
  const decisions = model.decisions.filter((d) => d.status !== 'rejected');
  const openDecs = decisions.filter((d) => isOpenDecision(d.status));
  const openComments = discussionComments(model).filter((c) => !c.resolvedAt);
  const criteria = liveCriteria(model);
  const passing = criteria.filter((a) => criterionResult(a) === 'Passing').length;
  const failing = criteria.filter((a) => criterionResult(a) === 'Failing');
  const notYet = criteria.length - passing - failing.length;
  const tasks = model.tasks;
  const tasksDone = tasks.filter((t) => t.status === 'complete').length;
  const tasksLeft = tasks.length - tasksDone;
  const qaWritten = model.qaReports.length > 0;

  const firstOpen = openDecs.length ? `dec-${openDecs[0].seq}` : openComments.length ? `comment-${openComments[0].id}` : undefined;
  const openStep = (doneTitle: string, doneDetail: string): JobStep =>
    openDecs.length || openComments.length
      ? { state: 'todo', title: 'Resolve the decisions and comments', detail: openSummary(openDecs.length, openComments.length), prompt: { key: 'spec-settle-open' }, target: firstOpen }
      : { state: 'done', title: doneTitle, detail: doneDetail };
  const issues = openIssues(model);
  const issueStep = (): JobStep[] =>
    issues.length
      ? [
          {
            state: issues.some((i) => i.type === 'bug') ? 'bad' : 'todo',
            title: 'Fix the open issues',
            detail: `${plural(issues.length, 'open issue', 'open issues')}: ${issues
              .slice(0, 2)
              .map((i) => `issue-${i.seq} ${i.title}`)
              .join('; ')}${issues.length > 2 ? '…' : ''}`,
            prompt: { key: 'spec-fix-issues' },
            target: `issue-${issues[0].seq}`,
          },
        ]
      : [];
  const staleText = textBehindCriteria(model);
  const textStep = (): JobStep[] =>
    staleText
      ? [
          {
            state: 'todo',
            title: 'Bring the text up to date',
            detail: 'A criterion changed meaning after the text was written, so the text may now be out of date.',
            prompt: { key: 'spec-update-text' },
            target: 'criteria',
          },
        ]
      : [];
  const fixStep = (title: string): JobStep => {
    const f = failing[0];
    return {
      state: 'bad',
      title,
      detail: failing.length === 1 ? `ac-${f.ac.seq} is failing: ${f.ac.statement}` : `${failing.length} failing: ${failing.map((a) => `ac-${a.ac.seq}`).join(', ')}`,
      prompt: { key: 'spec-fix-criterion', vars: { itemHandle: `ac-${f.ac.seq}`, itemText: quote(f.ac.statement), itemPath: `acs/ac-${f.ac.seq}` } },
      target: `ac-${f.ac.seq}`,
    };
  };

  if (phase === 'specify') {
    // The Rubicon gate (PhaseDirective's phaseGateFacts, spec-159/196) decides what
    // blocks the move to Build; the steps read the same facts, so the page and the move
    // can never disagree. Open comments are added on top: the gate does not count them.
    const gate = phaseGateFacts({
      phase: model.doc.status,
      narrativeLastConsolidatedAt: model.doc.narrativeLastConsolidatedAt ?? null,
      decisions: model.decisions,
      acs: model.acs,
      tasks: model.tasks,
    });
    const narrativeBehind = decisions.length > 0 && openDecs.length === 0 && gate.narrativeStaleFromDecisions;
    const unresolved: string[] = [];
    if (openDecs.length) unresolved.push(`${openDecs.length} of ${plural(decisions.length, 'decision', 'decisions')} unresolved`);
    if (openComments.length) unresolved.push(plural(openComments.length, 'open comment', 'open comments'));
    if (narrativeBehind) unresolved.push('the text needs updating to match the decisions');
    else if (staleText) unresolved.push('the text needs updating to match a changed criterion');
    const steps: JobStep[] = [
      decisions.length === 0
        ? {
            state: 'todo',
            title: '1. Shape the Spec and bring out its decisions',
            detail: 'No decisions yet. Your agent finds the choices the Spec leaves open. Use Share at the top to get colleagues reviewing it.',
            prompt: { key: 'spec-find-decisions' },
          }
        : {
            state: 'done',
            title: '1. Shape the Spec and bring out its decisions',
            detail: `${plural(decisions.length, 'decision', 'decisions')} so far. Use Share at the top to get colleagues reviewing it.`,
            prompt: { key: 'spec-find-decisions' },
            target: 'decisions',
          },
      decisions.length === 0 && !openComments.length
        ? { state: 'wait', title: '2. Resolve the decisions and comments', detail: 'Nothing to resolve yet.', prompt: { key: 'spec-settle-open' } }
        : unresolved.length
          ? { state: 'todo', title: '2. Resolve the decisions and comments', detail: `${unresolved.join(', ')}.`, prompt: { key: 'spec-settle-open' }, target: firstOpen ?? 'decisions' }
          : { state: 'done', title: '2. Resolve the decisions and comments', detail: `All ${plural(decisions.length, 'decision', 'decisions')} resolved, no open comments.`, prompt: { key: 'spec-settle-open' } },
      criteria.length === 0
        ? {
            state: 'todo',
            title: '3. Cover the work with acceptance criteria',
            detail: 'No acceptance criteria yet. Each one says how you will know the Spec works.',
            prompt: { key: 'spec-check-criteria' },
            target: 'criteria',
          }
        : {
            state: 'done',
            title: '3. Cover the work with acceptance criteria',
            detail: `${plural(criteria.length, 'acceptance criterion', 'acceptance criteria')} defined. Check they cover everything the Spec promises.`,
            prompt: { key: 'spec-check-criteria' },
            target: 'criteria',
          },
    ];
    const ready = decisions.length > 0 && openDecs.length === 0 && !narrativeBehind && !staleText && criteria.length > 0 && openComments.length === 0;
    return {
      phase,
      head: 'Your job: agree what gets built',
      why: 'Before anything is built, the three steps below need doing. Each button copies a prompt for your coding agent: it does the work and asks you whenever a choice is yours. Share copies this Spec’s link, so colleagues can read it and comment.',
      steps,
      next: ready
        ? { text: 'All three are done. Use “Get ready to build” at the top: your agent checks the Spec, then moves it to Build once you say yes.' }
        : { text: 'When all three are done, the Spec is ready to move to Build.' },
      phasePromptWaiting: false,
      readyToMove: ready,
    };
  }

  if (phase === 'build') {
    return {
      phase,
      head: 'Your job: let your agent build it, and unblock it',
      why: 'Your agent breaks the Spec into tasks, builds them and proves each criterion with a test. You answer its questions and keep an eye on progress.',
      steps: [
        tasks.length
          ? { state: tasksLeft ? 'wait' : 'done', title: 'Tasks', detail: `${tasksDone} of ${tasks.length} done`, target: 'tasks' }
          : { state: 'wait', title: 'Tasks', detail: 'None yet. Your agent adds them when it starts building.', target: 'tasks' },
        failing.length ? fixStep('Criteria') : { state: passing === criteria.length && criteria.length ? 'done' : 'wait', title: 'Criteria', detail: `${passing} of ${criteria.length} passing`, target: 'criteria' },
        ...issueStep(),
        ...textStep(),
        openStep('Questions for you', 'Nothing waiting on you'),
      ],
      next: { text: 'Then: your agent moves it to Verify when every task is done.' },
      phasePromptWaiting: tasks.length === 0 || tasksLeft > 0,
    };
  }

  if (phase === 'verify') {
    const signOffReady = criteria.length > 0 && !failing.length && notYet === 0 && qaWritten && issues.length === 0;
    const steps: JobStep[] = [
      criteria.length === 0
        ? { state: 'todo', title: 'Every criterion passing', detail: 'No acceptance criteria yet, so nothing proves it works. The Spec cannot be signed off without them.', prompt: { key: 'spec-check-criteria' }, target: 'criteria' }
        : failing.length
        ? fixStep('Every criterion passing')
        : notYet
          ? { state: 'wait', title: 'Every criterion passing', detail: `${plural(notYet, 'criterion', 'criteria')} without a passing test yet`, target: 'criteria' }
          : { state: 'done', title: 'Every criterion passing', detail: `All ${criteria.length} passing` },
      qaWritten
        ? { state: 'done', title: 'QA report', detail: 'Written. Read it before you sign off.', target: 'qa-report' }
        : { state: failing.length ? 'wait' : 'todo', title: 'QA report', detail: 'Not written yet', prompt: { key: 'spec-write-qa-report' } },
      signOffReady
        ? { state: 'you', title: 'Your sign-off', detail: 'Read the QA report, then tell your agent to mark it done.', prompt: { key: 'spec-mark-done' }, target: 'qa-report' }
        : {
            state: 'wait',
            title: 'Your sign-off',
            detail: issues.length
              ? 'Once the open issues are fixed.'
              : criteria.length === 0
                ? 'Once the Spec has acceptance criteria and they pass.'
                : 'Once every criterion passes and the QA report is written.',
          },
    ];
    steps.splice(2, 0, ...issueStep(), ...textStep());
    if (openDecs.length || openComments.length) steps.push(openStep('', ''));
    return {
      phase,
      head: 'Your job: check it really works, then close it',
      why: 'Your agent tests everything against the running system and writes the QA report. Reading the report and signing off is yours.',
      steps,
      next: { text: 'Done is yours. Memex never closes a Spec without a person saying so.' },
      phasePromptWaiting: !qaWritten && !failing.length,
    };
  }

  return {
    phase,
    head: 'Done. This page is the record.',
    why: 'Built, verified and signed off. Everything below stays as the record of what was built and why.',
    steps: [
      { state: 'done', title: 'Decisions', detail: `All ${decisions.length} decided` },
      failing.length ? fixStep('Criteria') : { state: 'done', title: 'Criteria', detail: `${passing} of ${criteria.length} passing` },
      qaWritten ? { state: 'done', title: 'QA report', detail: 'Written', target: 'qa-report' } : { state: 'info', title: 'QA report', detail: 'None on record' },
    ],
    next: { text: 'Need to change it? Reopening moves it back to Build, with a reason on the record.', prompt: { key: 'spec-reopen', waiting: false } },
    phasePromptWaiting: false,
  };
}

/** One thing waiting on someone: the chips the job panel shows when it is closed. */
export interface Attention {
  text: string;
  tone: 'warn' | 'bad';
  /** The element id the chip links to. */
  target?: string;
}

/** Everything on the Spec that earns a dot: what is open, unresolved, failing or
 *  missing for this phase. Empty when nothing is waiting on anyone. */
export function attentionFor(model: SpecViewModel): Attention[] {
  const phase = jobPhaseOf(model.doc.status as SpecStatus);
  const out: Attention[] = [];
  const decisions = model.decisions.filter((d) => d.status !== 'rejected');
  const openDecs = decisions.filter((d) => isOpenDecision(d.status));
  const comments = discussionComments(model).filter((c) => !c.resolvedAt);
  const criteria = liveCriteria(model);
  const failing = criteria.filter((a) => criterionResult(a) === 'Failing');
  if (phase === 'specify' && decisions.length === 0) out.push({ text: 'No decisions yet', tone: 'warn', target: 'decisions' });
  if (openDecs.length) out.push({ text: plural(openDecs.length, 'open decision', 'open decisions'), tone: 'warn', target: `dec-${openDecs[0].seq}` });
  if (comments.length) out.push({ text: plural(comments.length, 'unresolved comment', 'unresolved comments'), tone: 'warn', target: `comment-${comments[0].id}` });
  if (phase === 'specify') {
    const gate = phaseGateFacts({
      phase: model.doc.status,
      narrativeLastConsolidatedAt: model.doc.narrativeLastConsolidatedAt ?? null,
      decisions: model.decisions,
      acs: model.acs,
      tasks: model.tasks,
    });
    if (decisions.length > 0 && openDecs.length === 0 && gate.narrativeStaleFromDecisions) {
      out.push({ text: 'Text behind the decisions', tone: 'warn', target: 'decisions' });
    }
  }
  if ((phase === 'specify' || phase === 'verify') && criteria.length === 0) out.push({ text: 'No acceptance criteria yet', tone: 'warn', target: 'criteria' });
  if (phase !== 'done' && textBehindCriteria(model)) {
    out.push({ text: 'Text behind a changed criterion', tone: 'warn', target: 'criteria' });
  }
  const issues = openIssues(model);
  if (issues.length) {
    out.push({
      text: plural(issues.length, 'open issue', 'open issues'),
      tone: issues.some((i) => i.type === 'bug') ? 'bad' : 'warn',
      target: `issue-${issues[0].seq}`,
    });
  }
  if (failing.length) {
    out.push({ text: failing.length === 1 ? `ac-${failing[0].ac.seq} failing` : `${failing.length} criteria failing`, tone: 'bad', target: `ac-${failing[0].ac.seq}` });
  }
  if (phase === 'verify') {
    if (model.qaReports.length === 0) out.push({ text: 'No QA report yet', tone: 'warn' });
    else if (criteria.length > 0 && !failing.length && !issues.length && criteria.every((a) => criterionResult(a) === 'Passing')) out.push({ text: 'Waiting for your sign-off', tone: 'warn', target: 'qa-report' });
  }
  return out;
}
