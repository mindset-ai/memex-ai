// spec-645 — the Build view's four groups (supersedes spec-578 t-5's link-ordered columns).
//
// Tasks, Acceptance criteria, Decisions and Issues, in that order (ac-3). Inside a group
// the items that still ask something of the reader come first — blocking, then in hand,
// then not started — each by seq; what is settled (finished or no longer counting) is
// kept apart so the view can fold it. Derived from states and seqs only, never from
// input order, so the same Spec always lands in the same places.
import type { AcWithVerification } from '../api/acs';
import type { Decision, Issue, Task } from '../api/types';

export type ItemKind = 'decision' | 'ac' | 'task' | 'issue';
/** What the item asks of the reader: settled · active (in hand) · pending (not started
 *  / retired) · blocking (open decision, failing AC, blocked task, open issue). */
/** spec-578 t-14 (ac-44): the prototype's five states. `ghost` is what no longer counts —
 *  a superseded or rejected AC, a rejected decision, a won't-fix issue. */
export type ItemState = 'settled' | 'active' | 'blocking' | 'pending' | 'ghost';

export interface MapItem {
  id: string;
  kind: ItemKind;
  handle: string;
  title: string;
  state: ItemState;
  /** Shown beside the colour, so state never rests on colour alone. */
  stateLabel: string;
  seq: number;
}

export interface BuildGroup {
  kind: ItemKind;
  /** Still asking something of the reader, most urgent first. */
  open: MapItem[];
  /** Settled or no longer counting: folded by default. */
  settled: MapItem[];
}

export interface BuildGroupsInput {
  decisions: Decision[];
  acs: AcWithVerification[];
  tasks: Task[];
  issues: Issue[];
}

// spec-578 t-14 (ac-44): the validated prototype's state rules and state text (v9), so
// colour, symbol and label say the same thing on the map as in the design readers saw.
// Statuses the prototype never had are placed by the same logic: a candidate decision
// is not settled yet (pending); a rejected one, like a superseded AC, no longer counts
// (ghost); a manually accepted AC is settled.

function decisionItem(d: Decision): MapItem {
  const state: ItemState =
    d.status === 'resolved' ? 'settled' : d.status === 'open' ? 'active' : d.status === 'rejected' ? 'ghost' : 'pending';
  const stateLabel = d.status === 'resolved' ? 'Resolved' : d.status === 'open' ? 'Open' : d.status === 'rejected' ? 'Rejected' : 'Candidate';
  return { id: d.id, kind: 'decision', handle: `dec-${d.seq}`, title: d.title, state, stateLabel, seq: d.seq };
}

const AC_STATE: Record<string, ItemState> = { verified: 'settled', accepted: 'settled', failing: 'blocking', stale: 'active', untested: 'pending' };
const AC_TEXT: Record<string, string> = { verified: 'Verified', accepted: 'Accepted', failing: 'Failing', stale: 'Stale', untested: 'Untested' };

function acItem(r: AcWithVerification): MapItem {
  const retired = r.ac.status !== 'active';
  const v = r.verificationState;
  return {
    id: r.ac.id,
    kind: 'ac',
    handle: `ac-${r.ac.seq}`,
    title: r.ac.statement,
    state: retired ? 'ghost' : (AC_STATE[v] ?? 'pending'),
    stateLabel: retired ? r.ac.status[0].toUpperCase() + r.ac.status.slice(1) : (AC_TEXT[v] ?? v),
    seq: r.ac.seq,
  };
}

const TASK_TEXT: Record<string, string> = { complete: 'Complete', in_progress: 'In progress', not_started: 'Not started' };

function taskItem(t: Task): MapItem {
  const state: ItemState =
    t.status === 'complete' ? 'settled' : t.blocked ? 'blocking' : t.status === 'in_progress' ? 'active' : 'pending';
  const stateLabel = t.status !== 'complete' && t.blocked ? 'Blocked' : (TASK_TEXT[t.status] ?? t.status);
  return { id: t.id, kind: 'task', handle: `t-${t.seq}`, title: t.title, state, stateLabel, seq: t.seq };
}

/** Severity is free text ("low/medium/high/critical"), so it is read case-insensitively
 *  and ranked: an open issue at high or worse blocks (#765 review M1). */
const BLOCKING_SEVERITY = new Set(['high', 'critical']);

function issueItem(i: Issue): MapItem {
  const open = i.status === 'open';
  const blocks = BLOCKING_SEVERITY.has((i.severity ?? '').trim().toLowerCase());
  const state: ItemState = open ? (blocks ? 'blocking' : 'active') : i.status === 'wont_fix' ? 'ghost' : 'settled';
  const status = open ? 'Open' : i.status === 'wont_fix' ? "Won't fix" : i.status[0].toUpperCase() + i.status.slice(1);
  const severity = i.severity ? ` · ${i.severity === 'medium' ? 'med' : i.severity}` : '';
  return { id: i.id, kind: 'issue', handle: `issue-${i.seq}`, title: i.title, state, stateLabel: `${status}${severity}`, seq: i.seq };
}

/** Most urgent first; anything settled or ghosted is folded. */
const OPEN_RANK: Partial<Record<ItemState, number>> = { blocking: 0, active: 1, pending: 2 };

function group(kind: ItemKind, items: MapItem[]): BuildGroup {
  const settled = (i: MapItem) => i.state === 'settled' || i.state === 'ghost';
  const bySeqOf = (a: MapItem, b: MapItem) => a.seq - b.seq;
  return {
    kind,
    open: items
      .filter((i) => !settled(i))
      .sort((a, b) => (OPEN_RANK[a.state] ?? 3) - (OPEN_RANK[b.state] ?? 3) || bySeqOf(a, b)),
    settled: items.filter(settled).sort(bySeqOf),
  };
}

export function groupBuildItems({ decisions, acs, tasks, issues }: BuildGroupsInput): BuildGroup[] {
  return [
    group('task', tasks.map(taskItem)),
    group('ac', acs.map(acItem)),
    group('decision', decisions.map(decisionItem)),
    group('issue', issues.map(issueItem)),
  ];
}
