// spec-664 (dec-1, dec-3) — the quiet "Draft" label: the one definition, drawn on the board
// card, on the Specs list row, and (inside the Spec page's own control) by the title.
//
// Draft is a flag beside the phase, like a draft pull request: it never replaces the phase
// and it gates nothing, so the marker is a small neutral pill — no banner, no colour that
// competes with the phase. A plain span, never a control: on the board and the list it
// sits inside the row's <Link>, where a button is invalid. Who marked it, and when, is a
// hover tooltip only.

import type { DocSummary } from '../api/types';

export type DraftFields = Pick<DocSummary, 'draftAt' | 'draftByName'>;

/** "Marked as draft by Ana on 3 Dec 2026" — or less, when who / when are unknown. */
export function draftSummary(doc: DraftFields): string {
  const by = doc.draftByName ? ` by ${doc.draftByName}` : '';
  const at = doc.draftAt ? new Date(doc.draftAt) : null;
  const on = at && Number.isFinite(at.getTime()) ? ` on ${at.toLocaleDateString(undefined, { dateStyle: 'medium' })}` : '';
  return `Marked as draft${by}${on}`;
}

export const DRAFT_PILL_CLASS =
  'inline-flex flex-none items-center rounded-full border border-status-neutral-border bg-status-neutral-bg px-2 py-0.5 text-[11px] font-medium leading-none text-status-neutral-text';

export function DraftPill({ doc, testId = 'spec-row-draft' }: { doc: DraftFields; testId?: string }) {
  if (!doc.draftAt) return null;
  return (
    <span data-testid={testId} title={draftSummary(doc)} className={DRAFT_PILL_CLASS}>
      Draft
    </span>
  );
}
