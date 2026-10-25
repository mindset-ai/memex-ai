// spec-592 t-9 — which Specs the pause and unpause dialogs offer (dec-5 §2, ac-18), from the
// milestone read the page already holds (or the row's dialog fetches):
//   - pause:   every member Spec not Done and not already paused, any phase, board order;
//   - unpause: the Specs paused with the milestone that are still paused — the server's
//              `paused.specs` (list-reads.ts), shown with the title and phase the read carries.
// The server stays the judge: a Spec that changed since the read is refused in its words.

import type { SpecPhase } from '@memex/shared';
import type { MilestoneDetail } from '../../../../api/milestones';

/** One checkbox in a pause dialog. */
export interface OfferedSpec {
  handle: string;
  /** Null when the read no longer lists the Spec (the handle is still shown). */
  title: string | null;
  phase: SpecPhase | null;
}

type OfferSource = Pick<MilestoneDetail, 'specs' | 'paused'>;

export function pauseOffer(milestone: OfferSource): OfferedSpec[] {
  return milestone.specs
    .filter((s) => s.pausedAt === null && s.phase !== 'done')
    .map((s) => ({ handle: s.handle, title: s.title, phase: s.phase }));
}

export function unpauseOffer(milestone: OfferSource): OfferedSpec[] {
  const byHandle = new Map(milestone.specs.map((s) => [s.handle, s]));
  return (milestone.paused?.specs ?? []).map((handle) => {
    const spec = byHandle.get(handle);
    return { handle, title: spec?.title ?? null, phase: spec?.phase ?? null };
  });
}

/** dec-6: "2 Specs aren't paused: spec-441, spec-442" / "1 Spec isn't paused: spec-441". */
export function notPausedText(handles: readonly string[]): string {
  const lead = handles.length === 1 ? "1 Spec isn't paused" : `${handles.length} Specs aren't paused`;
  return `${lead}: ${handles.join(', ')}`;
}

/**
 * Whether a writer is offered Pause milestone / Unpause on this milestone (Design & UX §
 * Pausing a milestone, "Where"): hidden on Done and archived milestones. Read-only visitors
 * are the caller's check (canWrite).
 */
export function offersPauseActions(milestone: { stage: MilestoneDetail['stage']; archivedAt?: string | null }): boolean {
  return milestone.stage !== 'done' && !milestone.archivedAt;
}
