// spec-578 t-5 — where every item of the build map sits (dec-2: structured columns).
//
// Decisions → ACs → Tasks → Issues, each in its own column (ac-14). The order inside a
// column follows the links so a reader's eye runs left to right along them:
//   decisions  by seq
//   ACs        under the first decision that parents them (decision order), then the
//              ACs no decision parents, by seq
//   tasks      by the first AC they serve (AC order), then unlinked tasks, by seq
//   issues     by the task they came from (task order), then the rest, by seq
// Everything is derived from ids and seqs, never from input order, so the same Spec
// always lands in the same places — the property ac-14 states.
//
// A long column folds what is finished (ac-5): past COLLAPSE_THRESHOLD items, complete
// tasks, dealt-with issues and retired ACs move into a `folded` group the reader can
// open. Decisions never fold: they are the anchors every other column hangs from.
import type { AcWithVerification } from '../api/acs';
import type { Decision, Issue, Task } from '../api/types';
import type { SpecLink } from './specViewModel';

export const COLLAPSE_THRESHOLD = 12;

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
  finished: boolean;
}

export interface MapColumn {
  kind: ItemKind;
  items: MapItem[];
  folded: MapItem[];
}

export interface BuildMapInput {
  decisions: Decision[];
  acs: AcWithVerification[];
  tasks: Task[];
  issues: Issue[];
  links: SpecLink[];
}

const bySeq = <T extends { seq: number }>(a: T, b: T) => a.seq - b.seq;

// spec-578 t-14 (ac-44): the validated prototype's state rules and state text (v9), so
// colour, symbol and label say the same thing on the map as in the design readers saw.
// Statuses the prototype never had are placed by the same logic: a candidate decision
// is not settled yet (pending); a rejected one, like a superseded AC, no longer counts
// (ghost); a manually accepted AC is settled.

function decisionItem(d: Decision): MapItem {
  const state: ItemState =
    d.status === 'resolved' ? 'settled' : d.status === 'open' ? 'active' : d.status === 'rejected' ? 'ghost' : 'pending';
  const stateLabel = d.status === 'resolved' ? 'Resolved' : d.status === 'open' ? 'Open' : d.status === 'rejected' ? 'Rejected' : 'Candidate';
  return { id: d.id, kind: 'decision', handle: `dec-${d.seq}`, title: d.title, state, stateLabel, finished: false };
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
    finished: retired,
  };
}

const TASK_TEXT: Record<string, string> = { complete: 'Complete', in_progress: 'In progress', not_started: 'Not started' };

function taskItem(t: Task): MapItem {
  const state: ItemState =
    t.status === 'complete' ? 'settled' : t.blocked ? 'blocking' : t.status === 'in_progress' ? 'active' : 'pending';
  const stateLabel = t.status !== 'complete' && t.blocked ? 'Blocked' : (TASK_TEXT[t.status] ?? t.status);
  return { id: t.id, kind: 'task', handle: `t-${t.seq}`, title: t.title, state, stateLabel, finished: t.status === 'complete' };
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
  return { id: i.id, kind: 'issue', handle: `issue-${i.seq}`, title: i.title, state, stateLabel: `${status}${severity}`, finished: !open };
}

/** Order `rows` by the earliest position of any `anchor` they link to; unlinked last, by seq. */
function orderBy<T extends { id: string; seq: number }>(
  rows: T[],
  anchorRank: Map<string, number>,
  anchorsOf: (id: string) => string[],
): T[] {
  const rank = (row: T) => {
    const ranks = anchorsOf(row.id).map((a) => anchorRank.get(a)).filter((r): r is number => r !== undefined);
    return ranks.length > 0 ? Math.min(...ranks) : Number.POSITIVE_INFINITY;
  };
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
}

function fold(kind: ItemKind, ordered: MapItem[]): MapColumn {
  if (kind === 'decision' || ordered.length <= COLLAPSE_THRESHOLD) return { kind, items: ordered, folded: [] };
  return { kind, items: ordered.filter((i) => !i.finished), folded: ordered.filter((i) => i.finished) };
}

export function layoutBuildMap({ decisions, acs, tasks, issues, links }: BuildMapInput): { columns: MapColumn[] } {
  const anchorsOf = (kind: SpecLink['kind']) => (id: string) =>
    links.filter((l) => l.kind === kind && l.to === id).map((l) => l.from);

  const decs = [...decisions].sort(bySeq);
  const decRank = new Map(decs.map((d, i) => [d.id, i]));

  const acRows = acs.map((r) => ({ id: r.ac.id, seq: r.ac.seq, row: r }));
  const acOrder = orderBy(acRows, decRank, anchorsOf('decision-ac'));
  const acRank = new Map(acOrder.map((a, i) => [a.id, i]));

  const taskOrder = orderBy(tasks, acRank, anchorsOf('ac-task'));
  const taskRank = new Map(taskOrder.map((t, i) => [t.id, i]));

  const issueOrder = orderBy(issues, taskRank, anchorsOf('task-issue'));

  return {
    columns: [
      fold('decision', decs.map(decisionItem)),
      fold('ac', acOrder.map((a) => acItem(a.row))),
      fold('task', taskOrder.map(taskItem)),
      fold('issue', issueOrder.map(issueItem)),
    ],
  };
}
