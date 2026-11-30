// spec-647 — what the Specs list shows, as pure functions over the board payload.
//
// The list and the board read the same one fetch. The board keeps the team's shared
// hand order (spec-455, boardOrder.ts). spec-664 (ac-12): the list shows that same
// priority order by default — one order across every phase, Done by completion date
// last — and a person can switch it to most recent activity first. Phase tabs count the
// rows AFTER the filters, so a tab's count always equals what it shows.

import { type DocSummary } from '../../api/types';
import { phaseDisplayName } from '../../utils/phaseDisplay';
import { columnOf, orderColumn } from './boardOrder';
import { type SpecKanbanStatus } from './types';

// spec-664 (dec-1): 'draft' is a tab, not a phase — it lists the Specs FLAGGED draft, in
// any phase. The phase tabs count by phase only.
export type PhaseTab = 'active' | 'draft' | SpecKanbanStatus;

// Phase names come from the one display layer (spec-181), so a tab reads exactly as the
// board's column does. "Active" is every phase but Done.
const PHASES: SpecKanbanStatus[] = ['specify', 'build', 'verify', 'done'];
export const PHASE_TABS: { id: PhaseTab; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'draft', label: 'Draft' },
  ...PHASES.map((id) => ({ id, label: phaseDisplayName(id) })),
];

export function isPhaseTab(v: string | null): v is PhaseTab {
  return PHASE_TABS.some((t) => t.id === v);
}

/** The person a row names as its owner: the first assignee, else the creator. */
export interface SpecOwner {
  name: string | null;
  email: string | null;
  avatarLabel?: string | null;
  avatarColor?: string | null;
}

export function ownerOf(doc: Pick<DocSummary, 'assignees' | 'creator'>): SpecOwner | null {
  const first = doc.assignees?.[0];
  if (first) return first;
  return doc.creator ?? null;
}

export function ownerLabel(owner: SpecOwner | null): string {
  return owner?.name?.trim() || owner?.email?.trim() || 'Unassigned';
}

/** When the Spec was last active: its newest logged change, else its last phase move, else its creation. */
export function lastActiveAt(doc: Pick<DocSummary, 'lastActivity' | 'statusChangedAt' | 'createdAt'>): string {
  return doc.lastActivity?.at ?? doc.statusChangedAt ?? doc.createdAt;
}

/** dec-2: most recently active first. Ties break on handle so the order is stable. */
export function sortByActivity<T extends Pick<DocSummary, 'lastActivity' | 'statusChangedAt' | 'createdAt' | 'handle'>>(
  docs: T[],
): T[] {
  return [...docs].sort((a, b) => {
    const ta = Date.parse(lastActiveAt(a)) || 0;
    const tb = Date.parse(lastActiveAt(b)) || 0;
    if (tb !== ta) return tb - ta;
    return a.handle.localeCompare(b.handle);
  });
}

/** spec-664 (ac-12): how the list orders its rows. */
export type SpecsSort = 'priority' | 'recent';

/**
 * The team's priority order — the board's, as one list: every Spec not Done in the one
 * shared board order (spec-455, across phases, so the Active tab reads as the board read
 * left to right as one queue), then Done by completion date, newest first.
 */
export function sortByPriority(docs: DocSummary[]): DocSummary[] {
  const open = docs.filter((d) => columnOf(d.status) !== 'done');
  const done = docs.filter((d) => columnOf(d.status) === 'done');
  // orderColumn sorts any column but 'done' by board order; 'specify' just names one.
  return [...orderColumn('specify', open), ...orderColumn('done', done)];
}

/** The rows of one tab, in the chosen order. */
export function sortSpecs(docs: DocSummary[], sort: SpecsSort): DocSummary[] {
  return sort === 'recent' ? sortByActivity(docs) : sortByPriority(docs);
}

/** spec-664 (ac-15): a long list shows this many rows, then "Show N more". */
export const LIST_PAGE_SIZE = 10;

/** "Mine": assigned to me, or created by me. Matched by email — the session carries no user id. */
export function isMine(doc: Pick<DocSummary, 'assignees' | 'creator'>, myEmail: string | null | undefined): boolean {
  if (!myEmail) return false;
  if (doc.assignees?.some((a) => a.email === myEmail)) return true;
  return doc.creator?.email === myEmail;
}

export function inTab(doc: Pick<DocSummary, 'status' | 'draftAt'>, tab: PhaseTab): boolean {
  const column = columnOf(doc.status);
  if (!column) return false;
  if (tab === 'draft') return Boolean(doc.draftAt);
  if (tab === 'active') return column !== 'done';
  return column === tab;
}

export function tabCounts(docs: Pick<DocSummary, 'status' | 'draftAt'>[]): Record<PhaseTab, number> {
  const counts = Object.fromEntries(PHASE_TABS.map((t) => [t.id, 0])) as Record<PhaseTab, number>;
  for (const d of docs) {
    for (const t of PHASE_TABS) if (inTab(d, t.id)) counts[t.id] += 1;
  }
  return counts;
}

/** "3m ago" / "5h ago" / "2d ago" / a date past a month. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 31) return `${d}d ago`;
  return new Date(t).toLocaleDateString();
}
