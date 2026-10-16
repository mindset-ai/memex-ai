// doc-12: shared spec-readiness logic.
//
// One canonical computation of "what's outstanding before a forward Spec
// phase transition" so both surfaces (React UI affordances + server's
// MCP/agent tool nudges) speak with one voice. Pure — no I/O, no globals.

export type SpecPhase = 'draft' | 'specify' | 'build' | 'verify' | 'done';

/**
 * The canonical forward order of the Spec pipeline — the single source of the
 * array `['draft','specify','build','verify','done']` that was previously
 * copy-pasted across the server and React UI (spec-355 dry-1 / dry-2). Index
 * position IS the phase ordinal, so `PHASE_ORDINAL` below is derived from it.
 * Behaviour-preserving: same five values in the same order everything assumed.
 */
export const PHASE_ORDER = ['draft', 'specify', 'build', 'verify', 'done'] as const satisfies readonly SpecPhase[];

const PHASE_ORDINAL: Record<SpecPhase, number> = {
  draft: 0,
  specify: 1,
  build: 2,
  verify: 3,
  done: 4,
};

export type DecisionStatusForReadiness = 'open' | 'resolved' | 'candidate' | 'rejected';

export type DecisionForReadiness = {
  id: string;
  createdAt: string | Date;
  resolvedAt: string | Date | null;
  // status is the source of truth for "is this an open decision blocking us?".
  // resolvedAt was the previous proxy and leaked candidate / rejected rows into
  // the unresolved count when their resolvedAt happened to be null.
  status: DecisionStatusForReadiness;
};

export type AcStatusForReadiness = 'proposed' | 'active' | 'rejected' | 'superseded';

/**
 * spec-569 dec-1. The narrative-freshness view of one acceptance criterion.
 * `updatedAt` alone cannot express the rule — it is stamped equally by
 * supersession, by `ac(verb: "update")`, and by the spec-188 manual-verification
 * overlay, all of which leave `status = 'active'`. Status is what separates a
 * criterion whose MEANING changed from a human clicking "verified by hand".
 */
export type AcForReadiness = {
  id: string;
  status: AcStatusForReadiness;
  updatedAt: string | Date;
  /**
   * spec-583 dec-5: when an accepted supersession last rewrote this criterion IN
   * PLACE; null when never. REQUIRED, not optional, for the reason `acs` is: a
   * missing field defaulting to "never revised" is a silent default that would hide
   * every revision from the freshness verdict [per std-50].
   */
  statementChangedAt: string | Date | null;
};

export type CommentTypeBreakdown = Partial<
  Record<'note' | 'question' | 'drift' | 'plan_revision', number>
>;

export type ReadinessInput = {
  currentPhase: SpecPhase;
  decisions: DecisionForReadiness[];
  openCommentCount: number;
  openCommentsByType?: CommentTypeBreakdown;
  narrativeLastConsolidatedAt: string | Date | null | undefined;
  /**
   * spec-569 dec-1: the Spec's acceptance criteria, for narrative freshness.
   * REQUIRED, deliberately — an optional field defaulting to `[]` is a silent
   * default on a value this computation depends on and another component owns
   * [per std-50], and it would reproduce this Spec's own defect: a surface
   * reporting "nothing changed" because it was not looking.
   */
  acs: AcForReadiness[];
  /**
   * spec-112 t-8: count of Issues that are still in flight (`open` + `converted`)
   * on this Spec. Resolved / wont_fix Issues are settled and don't count. Drives
   * a SOFT verify→done warning only (never a block) — closing a Spec with bugs or
   * todos still open is worth a second look, but it's the human's call (ac-17 /
   * ac-18). Optional so existing callers that don't yet thread Issue counts keep
   * working — absent / 0 means no issue warning.
   */
  openIssueCount?: number;
};

export type OutstandingItem =
  | { kind: 'unresolved_comments'; count: number; label: string; cta: string }
  | { kind: 'unresolved_decisions'; count: number; label: string; cta: string }
  | {
      kind: 'stale_narrative';
      staleDecisionCount: number;
      staleAcCount: number;
      label: string;
      cta: string;
    }
  // spec-112 t-8: open + converted Issues outstanding at the verify→done gate.
  // SOFT signal — surfaced as a warning, never a hard block (ac-17 / ac-18).
  | { kind: 'open_issues'; count: number; label: string; cta: string };

export type SpecReadiness = {
  outstandingItems: OutstandingItem[];
  isClean: boolean;
};

const RESOLVE_COMMENTS_CTA =
  'Use the "Resolve Comments" button to walk them with the agent.';
// spec-196 dec-3/dec-1: human-facing copy says "spec narrative"; the live
// affordance is the opening-turn "Update spec narrative" helper (spec-123),
// not the retired top-bar button.
const REFRESH_SPEC_CTA =
  'Use the "Update spec narrative" helper to consolidate.';
const RESOLVE_DECISIONS_CTA =
  'Resolve them on the Decisions tab — tasks are first-class only once decisions are settled.';
const OPEN_ISSUES_CTA =
  'Resolve, convert, or mark them wont_fix on the Issues tab before closing the Spec — or close anyway if this was intentional.';

function toMillis(value: string | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function decisionLastTouched(d: DecisionForReadiness): number {
  const created = toMillis(d.createdAt) ?? 0;
  const resolved = toMillis(d.resolvedAt) ?? 0;
  return Math.max(created, resolved);
}

/**
 * Count decisions whose last-touched timestamp is newer than the consolidation
 * anchor. If `narrativeLastConsolidatedAt` is null/undefined every existing
 * decision counts as stale (the narrative has never captured them).
 */
export function countStaleDecisions(
  narrativeLastConsolidatedAt: string | Date | null | undefined,
  decisions: DecisionForReadiness[],
): number {
  if (decisions.length === 0) return 0;
  const consolidatedAt = toMillis(narrativeLastConsolidatedAt);
  if (consolidatedAt === null) return decisions.length;
  return decisions.filter((d) => decisionLastTouched(d) > consolidatedAt).length;
}

/**
 * The AC statuses that mean a criterion's MEANING changed, so prose describing
 * it is false by construction (spec-569 dec-1, option b).
 *
 * `superseded` — retired and replaced; its whole purpose is that the meaning moved.
 * `rejected`   — killed outright; the prose describes a commitment that no longer exists.
 *
 * Deliberately EXCLUDED: `ac(verb: "update")` (a rewritten statement does invalidate
 * prose, but it is indistinguishable at the column level from the routine
 * acceptance writes, and separating it costs a new column plus a migration —
 * its own Spec), and every spec-188 acceptance-overlay write, which is the
 * ordinary act of marking a criterion verified by hand and changes no prose.
 */
const MEANING_CHANGED_STATUSES: readonly AcStatusForReadiness[] = ['superseded', 'rejected'];

/**
 * The single definition of "this criterion's meaning changed". Exported so the
 * server's fact-sheet projection classifies rows the same way the verdict does
 * — a second hardcoded list of statuses would be the very class of divergence
 * this Spec exists to close.
 */
export function isMeaningChangedAcStatus(status: AcStatusForReadiness): boolean {
  return MEANING_CHANGED_STATUSES.includes(status);
}

/**
 * Count criteria whose meaning changed after the consolidation anchor. Mirrors
 * `countStaleDecisions`: a null anchor means the narrative has never captured
 * anything, so every meaning-changed criterion counts.
 */
export function countStaleAcs(
  narrativeLastConsolidatedAt: string | Date | null | undefined,
  acs: AcForReadiness[],
): number {
  return acs.filter((a) => isMeaningChangedSince(a, narrativeLastConsolidatedAt)).length;
}

/**
 * The single per-criterion answer to "did this criterion's MEANING change after
 * the anchor?" — shared by the verdict above and the server's fact-sheet rows, so
 * the two cannot classify a criterion differently.
 *
 * Two ways a meaning changes:
 *   • its status moved to one of MEANING_CHANGED_STATUSES (timed by `updatedAt`);
 *   • since spec-583 dec-5, an accepted supersession rewrote its statement IN PLACE
 *     (timed by `statementChangedAt`). The criterion stays 'active', so the status
 *     arm alone would never see it.
 *
 * A null anchor means the narrative has never captured anything, so any
 * meaning change counts. Still excluded, unchanged: a plain `update_ac` edit and
 * every acceptance-overlay write — neither stamps `statementChangedAt`.
 */
export function isMeaningChangedSince(
  ac: AcForReadiness,
  narrativeLastConsolidatedAt: string | Date | null | undefined,
): boolean {
  const anchor = toMillis(narrativeLastConsolidatedAt);
  const after = (at: string | Date | null | undefined) => {
    // `== null`, not `=== null`: the field is required in the type, but a payload
    // from a reader that predates spec-583 (or a fixture) arrives WITHOUT it, and
    // `undefined` must read as "never revised" — reading it as a revision lit the
    // stale-narrative signal on every never-consolidated Spec.
    if (at == null) return false;
    return anchor === null || (toMillis(at) ?? 0) > anchor;
  };
  return (isMeaningChangedAcStatus(ac.status) && after(ac.updatedAt)) || after(ac.statementChangedAt);
}

/**
 * True when at least one decision OR one meaning-changed criterion is newer
 * than the last consolidation (or the Spec has never been consolidated and has
 * either). spec-569: `acs` is a REQUIRED third input, not an optional one —
 * every caller must answer where its criteria come from rather than defaulting
 * to none [per std-50].
 */
export function isSpecNarrativeStale(
  narrativeLastConsolidatedAt: string | Date | null | undefined,
  decisions: DecisionForReadiness[],
  acs: AcForReadiness[],
): boolean {
  return (
    countStaleDecisions(narrativeLastConsolidatedAt, decisions) > 0 ||
    countStaleAcs(narrativeLastConsolidatedAt, acs) > 0
  );
}

export function isForwardTransition(from: SpecPhase, to: SpecPhase): boolean {
  return PHASE_ORDINAL[to] > PHASE_ORDINAL[from];
}

export function isBackwardTransition(from: SpecPhase, to: SpecPhase): boolean {
  return PHASE_ORDINAL[to] < PHASE_ORDINAL[from];
}

/** True only for forward transitions when there are outstanding items. */
export function shouldBlockForwardTransition(
  readiness: SpecReadiness,
  from: SpecPhase,
  to: SpecPhase,
): boolean {
  if (!isForwardTransition(from, to)) return false;
  return !readiness.isClean;
}

/** Count decisions that are still open (status === 'open'). Candidates,
 * resolved, and rejected decisions are intentionally excluded — only an
 * `open` decision is an active blocker for a forward phase transition. */
export function countUnresolvedDecisions(decisions: DecisionForReadiness[]): number {
  return decisions.filter((d) => d.status === 'open').length;
}

/** Pure computation. Same inputs → same outputs. */
export function computeSpecReadiness(input: ReadinessInput): SpecReadiness {
  const items: OutstandingItem[] = [];

  // Unresolved decisions block first — moving forward (especially into `build`
  // where tasks are first-class) without settling decisions makes any task a
  // guess pretending to be a commitment. Per dec-1 of doc-12 + the "tasks only
  // in build" non-negotiable rule.
  const unresolvedDecisions = countUnresolvedDecisions(input.decisions);
  if (unresolvedDecisions > 0) {
    const noun = unresolvedDecisions === 1 ? 'unresolved decision' : 'unresolved decisions';
    items.push({
      kind: 'unresolved_decisions',
      count: unresolvedDecisions,
      label: `${unresolvedDecisions} ${noun}`,
      cta: RESOLVE_DECISIONS_CTA,
    });
  }

  if (input.openCommentCount > 0) {
    const noun = input.openCommentCount === 1 ? 'open comment' : 'open comments';
    items.push({
      kind: 'unresolved_comments',
      count: input.openCommentCount,
      label: `${input.openCommentCount} ${noun}`,
      cta: RESOLVE_COMMENTS_CTA,
    });
  }

  const staleCount = countStaleDecisions(
    input.narrativeLastConsolidatedAt,
    input.decisions,
  );
  const staleAcCount = countStaleAcs(input.narrativeLastConsolidatedAt, input.acs);
  if (staleCount > 0 || staleAcCount > 0) {
    // spec-569 ac-4/ac-8: the sentence names what it actually counted. A zero
    // count is omitted, never rendered — "0 decisions and 1 criterion" would be
    // the same class of lie as reporting criteria under the word "decisions".
    const parts: string[] = [];
    if (staleCount > 0) {
      parts.push(`${staleCount} ${staleCount === 1 ? 'decision' : 'decisions'}`);
    }
    if (staleAcCount > 0) {
      parts.push(`${staleAcCount} ${staleAcCount === 1 ? 'criterion' : 'criteria'}`);
    }
    items.push({
      kind: 'stale_narrative',
      staleDecisionCount: staleCount,
      staleAcCount,
      label: `${parts.join(' and ')} not yet reflected in the narrative`,
      cta: REFRESH_SPEC_CTA,
    });
  }

  // spec-112 t-8: open + converted Issues are a verify→done concern only. An
  // Issue that's still `open` (the bug/todo isn't fixed) or `converted` (its
  // satisfying Task hasn't proven green) means there's in-flight work the Spec
  // claims to be done about. We surface it ONLY when the Spec is sitting in
  // `verify` — the phase you transition to `done` FROM — so it never noises up
  // the earlier specify→build / build→verify gates. SOFT: it adds a warning item
  // but `done` is never blocked on it (ac-17 / ac-18). `resolved` / `wont_fix`
  // Issues are settled and were already excluded by the caller's count.
  const openIssueCount = input.openIssueCount ?? 0;
  if (input.currentPhase === 'verify' && openIssueCount > 0) {
    const noun = openIssueCount === 1 ? 'open or converted Issue' : 'open or converted Issues';
    items.push({
      kind: 'open_issues',
      count: openIssueCount,
      label: `${openIssueCount} ${noun}`,
      cta: OPEN_ISSUES_CTA,
    });
  }

  return {
    outstandingItems: items,
    isClean: items.length === 0,
  };
}

/**
 * Convenience: human-readable lines for a confirm dialog or MCP response.
 * One line per outstanding item, formatted like:
 *   `3 decisions not yet reflected in the narrative — Use the "Update spec narrative" helper to consolidate.`
 */
export function blockerLines(readiness: SpecReadiness): string[] {
  return readiness.outstandingItems.map((item) => `${item.label} — ${item.cta}`);
}

// ---------------------------------------------------------------------------
// spec-464 dec-1: traffic-driven phase advancement (spec-189) has been REMOVED.
//
// A Spec's phase now changes ONLY via an explicit publish_spec/update_doc call
// or a human web-UI move — no tool call moves a Spec as a side effect. The pure
// transition function `nextPhaseForTraffic` and its (current × traffic) matrix
// are gone. The manifest classification it used to consume is repurposed as
// `homePhase` (tool-manifest.ts) — the phase in which a tool is in-phase — which
// now drives ahead-of-phase REFUSAL at the tool seam (runToolWithSpecTraffic,
// spec-464 dec-2) instead of silent advancement.

/**
 * How a tool reads against the Spec lifecycle — the phase in which the tool is
 * in-phase (its "home"). Values mirror the SpecPhase names; `null` is
 * never-gated: read-only tools plus lifecycle / narrative / cross-cutting
 * mutators. Consumed by the phase gate, not by any auto-advance path.
 */
export type HomePhase = 'specify' | 'build' | 'verify' | null;
