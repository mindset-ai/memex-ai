// spec-647 — what the Specs list shows, as pure functions over the board payload.
//
// The list and the board read the same one fetch. The board keeps the team's shared
// hand order (spec-455, boardOrder.ts); the list sorts by last activity (dec-2). Phase
// tabs count the rows AFTER the filters, so a tab's count always equals what it shows.

import { type DocSummary } from '../../api/types';
import { phaseDisplayName } from '../../utils/phaseDisplay';
import { columnOf } from './boardOrder';
import { type SpecKanbanStatus } from './types';

export type PhaseTab = 'active' | SpecKanbanStatus;

// Phase names come from the one display layer (spec-181), so a tab reads exactly as the
// board's column does. "Active" is every phase but Done.
const PHASES: SpecKanbanStatus[] = ['draft', 'specify', 'build', 'verify', 'done'];
export const PHASE_TABS: { id: PhaseTab; label: string }[] = [
  { id: 'active', label: 'Active' },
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

/** "Mine": assigned to me, or created by me. Matched by email — the session carries no user id. */
export function isMine(doc: Pick<DocSummary, 'assignees' | 'creator'>, myEmail: string | null | undefined): boolean {
  if (!myEmail) return false;
  if (doc.assignees?.some((a) => a.email === myEmail)) return true;
  return doc.creator?.email === myEmail;
}

export function inTab(doc: Pick<DocSummary, 'status'>, tab: PhaseTab): boolean {
  const column = columnOf(doc.status);
  if (!column) return false;
  if (tab === 'active') return column !== 'done';
  return column === tab;
}

export function tabCounts(docs: Pick<DocSummary, 'status'>[]): Record<PhaseTab, number> {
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
