import { useState } from 'react';
import { updateDocStatus } from '../api/client';
import { SPEC_STATUSES, type SpecStatus } from '../api/types';
import { phaseDisplayName } from '../utils/phaseDisplay';
import { Button } from './ui';

// spec-159 t-3: the Rubicon line — the single sentence beneath the phase tabs
// that always states the EXACT condition of the readiness rubric (dec-4, second
// amendment, 2026-06-04; shortened 2026-06-04: the "This spec is currently in
// {phase}." lead is gone — the tab bar's filled current-phase pill already
// says where we are).
//
// Three shapes, keyed on what the user is viewing:
//
//   1. CURRENT tab → STATUS-ONLY (spec-282/dec-4). The standing advancement
//      offer is GONE from the current phase tab: a clean rubric renders nothing,
//      and a blocked rubric renders the outstanding work as a plain statement —
//      no question, no button.
//      "**4 Decisions** must be resolved and **Acceptance Criteria (ACs)**
//       must be created before this spec can move to Build."
//      The ONE current-tab offer that survives is the DRAFT publish moment:
//      draft has no tab of its own, so viewing the Specify tab while in draft is
//      the single "publish this spec to Specify?" gate and keeps its [Yes].
//   2. (folded into 1) — there is no longer a distinct clean-vs-blocked OFFER on
//      the current tab; both are status-only for specify/build/verify.
//   3. BROWSING another tab → an explicit confirm: [Yes] [No]. Forward+blocked
//      leads with the blocker summary (which names the target) and asks "Move
//      this spec anyway?" — the deliberate-friction escape hatch AND the
//      relocated home of the editor's force-forward capability (spec-258/dec-5):
//      an editor advances a blocked spec by clicking the forward phase pill and
//      pressing [Yes] here. No returns the view to the current phase's tab.
//      Backward moves never carry blockers.
//
// Posture (spec-182 issue-1): the Rubicon is STATUS-ONLY for non-editors.
// When `canTransition` is false the blocker statements still render — they are
// the page's phase status — but the questions ("Do you wish…?", "Are you
// sure…?", "Move anyway?") never appear without the power to act, and a
// ready-to-advance spec renders nothing at all. Pressing Yes is the only
// thing that moves the phase, anywhere on the page.

// `draft` is treated as "before specify": its home is the Specify tab, draft →
// specify is never gated, and the forward target of every phase is simply the
// next entry in SPEC_STATUSES.
function nextPhase(phase: SpecStatus): SpecStatus | null {
  const idx = SPEC_STATUSES.indexOf(phase);
  return idx >= 0 && idx < SPEC_STATUSES.length - 1 ? SPEC_STATUSES[idx + 1] : null;
}

function phaseOrder(phase: SpecStatus): number {
  return SPEC_STATUSES.indexOf(phase);
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** One blocker = an emphasised entity + its "must be …" requirement. Fragments
 * sharing the same requirement merge their entities: "Decisions and Acceptance
 * Criteria (ACs) must be created…" rather than repeating the verb. */
interface BlockerPart {
  em: string;
  rest: string;
}

export interface TransitionSentenceProps {
  /** The Spec being transitioned — only its id is needed for the API call. */
  doc: { id: string };
  /** The Spec's live phase. */
  currentPhase: SpecStatus;
  /** The tab the user is currently looking at. draft's home tab is `specify`. */
  viewedTab: SpecStatus;
  /**
   * Whether the viewer may actually move the phase (org write access — spec-651
   * removed per-Spec roles). When false the Rubicon is status-only: blocker statements render
   * (they're the page's phase status) but the transition questions and Yes/No
   * buttons never appear (spec-182 issue-1).
   */
  canTransition: boolean;
  /** Total decisions on the Spec — distinguishes "none created" from "open". */
  totalDecisionCount?: number;
  /** Unresolved decisions (shared countUnresolvedDecisions semantics). */
  openDecisionCount?: number;
  /** Whether any active acceptance criteria exist (specify→build AND verify→done axes). */
  hasAcceptanceCriteria?: boolean;
  /** Total tasks on the Spec — distinguishes "none created" from "open" (build axis). */
  totalTaskCount?: number;
  /** Still-open tasks (build→verify axis). */
  openTaskCount?: number;
  /** Active-but-unverified ACs (verify→done axis). */
  unverifiedAcCount?: number;
  /**
   * spec-196 dec-2: whether the spec narrative is stale relative to the
   * decisions graph (shared `isSpecNarrativeStale` semantics — any decision
   * modified after `narrativeLastConsolidatedAt`). On the specify→build axis,
   * once every decision is resolved, a stale narrative blocks the advancement
   * offer: the prose must reflect the resolutions before build.
   */
  narrativeStale?: boolean;
  /**
   * spec-569 dec-2 (b): how many acceptance criteria have changed MEANING
   * (superseded / rejected) since the last consolidation. Its own path,
   * deliberately separate from `narrativeStale`: spec-196 dec-2 gated the
   * decision blocker to `specify` with every decision resolved because an open
   * decision is going to move again, so demanding the prose catch up now buys
   * work that will be undone. A superseded criterion will not move again, so
   * that reasoning does not reach it and this fires in ANY phase — including
   * `build` and `verify`, which is where spec-524 actually happened.
   */
  staleCriterionCount?: number;
  /** Fired after a successful transition so the parent can refetch / re-render. */
  onTransitioned?: (newPhase: SpecStatus) => void;
  /** The browse-confirm's [No]: return the view to the current phase's tab. */
  onCancelBrowse?: () => void;
}

/**
 * The rubric's outstanding work for advancing OUT of `currentPhase`. Empty =
 * ready to advance. Each part reads "<entity> must be <verbed>"; the renderer
 * merges parts that share a requirement. Exported for the new Spec page's state
 * select (spec-578 dec-18), which warns in exactly these words.
 */
export function blockerFragments(p: {
  currentPhase: SpecStatus;
  totalDecisionCount: number;
  openDecisionCount: number;
  hasAcceptanceCriteria: boolean;
  totalTaskCount: number;
  openTaskCount: number;
  unverifiedAcCount: number;
  narrativeStale: boolean;
  staleCriterionCount: number;
}): BlockerPart[] {
  const parts: BlockerPart[] = [];
  if (p.currentPhase === 'specify') {
    if (p.totalDecisionCount === 0) {
      parts.push({ em: 'Decisions', rest: 'must be created' });
    } else if (p.openDecisionCount > 0) {
      parts.push({ em: plural(p.openDecisionCount, 'Decision'), rest: 'must be resolved' });
    } else if (p.narrativeStale) {
      // spec-196 dec-2: decisions are settled but the prose hasn't caught up.
      // Only fires once every decision is resolved — while decisions are still
      // open, consolidating would be premature (the narrative will go stale
      // again as they resolve), so the decisions blocker leads alone.
      parts.push({
        em: 'The spec narrative',
        rest: 'must be updated to reflect the resolved decisions',
      });
    }
    if (!p.hasAcceptanceCriteria) {
      parts.push({ em: 'Acceptance Criteria (ACs)', rest: 'must be created' });
    }
  } else if (p.currentPhase === 'build') {
    // A build with NO tasks at all hasn't built anything — that's as blocked
    // as open tasks (the zero-task hole let an empty build offer verify).
    if (p.totalTaskCount === 0) {
      parts.push({ em: 'Tasks', rest: 'must be created and completed' });
    } else if (p.openTaskCount > 0) {
      parts.push({ em: plural(p.openTaskCount, 'Task'), rest: 'must be completed' });
    }
  } else if (p.currentPhase === 'verify') {
    // Same hole: a verify with no active ACs has nothing to verify against.
    if (!p.hasAcceptanceCriteria) {
      parts.push({ em: 'Acceptance Criteria (ACs)', rest: 'must be created and verified' });
    } else if (p.unverifiedAcCount > 0) {
      const em =
        p.unverifiedAcCount === 1
          ? '1 Acceptance Criterion (AC)'
          : `${p.unverifiedAcCount} Acceptance Criteria (ACs)`;
      parts.push({ em, rest: 'must be verified' });
    }
  }
  // draft → specify and done have no rubric gate.
  // spec-569 dec-2 (b) — the criterion path, outside the phase chain above on
  // purpose. Guarded against the decision fragment rather than added blindly:
  // the sentence would name "The spec narrative" twice with two different
  // requirements, and one blocker is the honest count once the decision path
  // has already said the prose is behind.
  //
  // (An earlier version of this comment claimed the two would also collide on
  // React keys. They would not — `renderBlockers` keys groups by `rest`, and
  // the two fragments carry different `rest`. Corrected in review; the reading
  // problem above is the whole reason.)
  //
  // Excluded: `draft` (private authoring — nobody else is reading the prose
  // yet) and `done` (read-only; a closed Spec has nothing to update). Same
  // posture RefreshSpecButton documents for the decision path, arrived at
  // independently: "any phase" in dec-2 (b) meant "not gated on `specify`",
  // never "including the two phases where the affordance is meaningless".
  //
  // The `done` half is DEFENCE-IN-DEPTH, not a live gate, and no test pins it
  // because none honestly can: from `done` the blocker line is unreachable —
  // its own tab exits at `if (!target) return null` (nextPhase('done') is
  // null) and every other tab is a backward move, so the blocker branch is
  // never taken. Measured in review across all four tabs × canTransition.
  // Kept because it costs nothing and survives a phase being added after
  // `done`; the test below asserts what IS falsifiable there instead.
  if (
    p.staleCriterionCount > 0 &&
    p.currentPhase !== 'draft' &&
    p.currentPhase !== 'done' &&
    !parts.some((part) => part.em === 'The spec narrative')
  ) {
    parts.push({
      em: 'The spec narrative',
      rest:
        p.staleCriterionCount === 1
          ? 'must be updated to reflect the criterion that changed meaning'
          : 'must be updated to reflect the criteria that changed meaning',
    });
  }

  return parts;
}

/** Render blocker parts, merging consecutive parts that share a requirement:
 * [Decisions|created] + [ACs|created] → "**Decisions** and **ACs** must be
 * created" (entities bold). Parts with different requirements join with "and". */
function renderBlockers(parts: BlockerPart[]) {
  const groups: { ems: string[]; rest: string }[] = [];
  for (const part of parts) {
    const last = groups[groups.length - 1];
    if (last && last.rest === part.rest) last.ems.push(part.em);
    else groups.push({ ems: [part.em], rest: part.rest });
  }
  return groups.map((g, gi) => (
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
  ));
}

/**
 * "<blockers> before <Target>." — the warning the tabbed page states before a forward
 * move, with the narrative refresh hint when the prose is what blocks. Shared with the
 * new Spec page's state select (spec-578 dec-18), so both pages warn in one sentence.
 */
export function blockerSummary(parts: BlockerPart[], target: SpecStatus) {
  // spec-196 dec-3: when the staleness blocker is present, the sentence carries
  // the how-to tail — the user shouldn't have to know where the refresh lives.
  const narrativeBlocked = parts.some((b) => b.em === 'The spec narrative');
  return (
    <>
      {renderBlockers(parts)} before {phaseDisplayName(target)}
      {narrativeBlocked ? ' — use the refresh action to generate the update prompt' : ''}.
    </>
  );
}

export function TransitionSentence({
  doc,
  currentPhase,
  viewedTab,
  canTransition,
  totalDecisionCount = 0,
  openDecisionCount = 0,
  hasAcceptanceCriteria = false,
  totalTaskCount = 0,
  openTaskCount = 0,
  unverifiedAcCount = 0,
  narrativeStale = false,
  staleCriterionCount = 0,
  onTransitioned,
  onCancelBrowse,
}: TransitionSentenceProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The target phase the sentence is about. When the viewed tab is the current
  // phase's home, the offer is the standard forward step (draft's home is the
  // Specify tab → draft offers specify). Otherwise the offer targets the viewed
  // tab's own phase.
  const viewingCurrentTab =
    viewedTab === currentPhase ||
    // draft has no tab of its own — viewing the Specify tab while in draft is "current".
    (currentPhase === 'draft' && viewedTab === 'specify');

  const target: SpecStatus | null = viewingCurrentTab ? nextPhase(currentPhase) : viewedTab;
  const backward = target !== null && phaseOrder(target) < phaseOrder(currentPhase);

  const blockers = blockerFragments({
    currentPhase,
    totalDecisionCount,
    openDecisionCount,
    hasAcceptanceCriteria,
    totalTaskCount,
    openTaskCount,
    unverifiedAcCount,
    narrativeStale,
    staleCriterionCount,
  });

  // spec-196 dec-3: when the staleness blocker is present, the sentence carries
  // the how-to tail — the user shouldn't have to know where the refresh lives.
  const narrativeBlocked = blockers.some((b) => b.em === 'The spec narrative');
  const refreshTail = narrativeBlocked
    ? ' — use the refresh action to generate the update prompt'
    : '';

  async function handleYes() {
    if (!target) return;
    setSubmitting(true);
    setError(null);
    try {
      await updateDocStatus(doc.id, target);
      setSubmitting(false);
      onTransitioned?.(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update phase');
      setSubmitting(false);
    }
  }

  // The question shapes below only render when canTransition is true, so the
  // buttons need no further gate of their own.
  const yesButton = (
    <Button type="button" size="sm" variant="primary" onClick={handleYes} disabled={submitting}>
      {submitting ? 'Moving…' : 'Yes'}
    </Button>
  );
  const noButton = (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      onClick={() => onCancelBrowse?.()}
      disabled={submitting}
    >
      No
    </Button>
  );
  const errorNote = error && (
    <span className="ml-2 text-status-danger-text" role="alert">
      {error}
    </span>
  );

  // No target at all (e.g. done with nothing further) → nothing to say; the
  // tab bar already carries the phase (and `done` collapses the whole block
  // into the DoneSummary anyway).
  if (!target) {
    return null;
  }

  // Shape 1 — viewing the current phase's own tab.
  if (viewingCurrentTab) {
    // spec-282/dec-4: the standing advance offer is removed from the current
    // phase tab. For specify/build/verify the current-tab line is STATUS-ONLY —
    // blocked → the rubric statement alone (no question, no button); clean →
    // nothing (the filled phase pill already carries the phase). The editor's
    // force-forward capability (spec-258/dec-5) is NOT lost: it relocates to
    // browsing the forward phase tab (Shape 3 below), where "Move this spec
    // anyway? [Yes]" still forces a blocked move.
    if (currentPhase !== 'draft') {
      if (blockers.length === 0) {
        // spec-259 ac-5 (additive): with a CLEAN rubric at specify, the standing
        // line is the comments-aware ADVISORY — the web is a viewing + low-friction
        // surface and does NOT hard-gate the specify→build move (spec-247 / std-34;
        // comments flag, never gate, per dec-1/ac-6). It reflects comments as a
        // rubric item without overriding the spec-282/196 blocker reporting, which
        // still leads while the rubric is blocked (below). Other phases keep the
        // spec-282 "nothing when clean".
        if (currentPhase === 'specify') {
          return (
            <p className="text-sm text-secondary" data-testid="transition-sentence">
              You can advance to Build when all open decisions are resolved and all
              comments are addressed.
            </p>
          );
        }
        return null;
      }
      // Blocked: spec-282/196 status-only blocker reporting (unchanged).
      return (
        <p className="text-sm text-secondary" data-testid="transition-sentence">
          {renderBlockers(blockers)} before this spec can move to {phaseDisplayName(target)}
          {refreshTail}.
        </p>
      );
    }
    // The draft → specify publish moment — the single current-tab offer that
    // survives. draft → specify is never gated, so there is no blocker branch.
    // Editors only: a non-editor has nothing to act on (spec-182 issue-1).
    if (!canTransition) {
      return null;
    }
    const verb = target === 'verify' || target === 'done' ? 'Do you want' : 'Do you wish';
    return (
      <p className="text-sm text-secondary" data-testid="transition-sentence">
        {verb} to move this spec to {phaseDisplayName(target)}? {yesButton}
        {errorNote}
      </p>
    );
  }

  // Shape 3 — browsing another tab: an explicit confirm with [Yes] [No]; No
  // returns to the current tab. Forward+blocked leads with the blocker summary
  // (which already names the target) and asks "Move this spec anyway?" —
  // naming the target once, with the friction carried by "anyway".
  const showSummary = !backward && blockers.length > 0;
  if (!canTransition) {
    // Non-editor browsing: status only (spec-182 issue-1). Forward+blocked
    // still states the rubric's outstanding work; otherwise there is no
    // question to ask someone who can't press Yes.
    if (!showSummary) {
      return null;
    }
    return (
      <p className="text-sm text-secondary" data-testid="transition-sentence">
        {blockerSummary(blockers, target)}
      </p>
    );
  }
  const question = backward
    ? `Do you want to move this spec back to ${phaseDisplayName(target)}?`
    : showSummary
      ? 'Move this spec anyway?'
      : `Are you sure you want to move this spec to ${phaseDisplayName(target)}?`;
  return (
    <p className="text-sm text-secondary" data-testid="transition-sentence">
      {showSummary && (
        <>
          {blockerSummary(blockers, target)}{' '}
        </>
      )}
      {question} {yesButton} {noButton}
      {errorNote}
    </p>
  );
}
