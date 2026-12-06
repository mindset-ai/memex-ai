// spec-354 sol-2: carved out of the former all-domains api/client.ts (which
// is now a barrel re-exporting this module). Behaviour-preserving move only.

import type { SpecPhase } from '@memex/shared';
import { fetchJson as fetchJsonRaw } from './fetchJson';
import { fetchWithRetry } from './http';
import { tBase } from './internal';

// ── Spec analytics (spec-179 — the Insights page) ─────────────────────────────
// Thin typed clients over the read-only /analytics/* aggregates. Shapes mirror
// packages/server/src/services/analytics.ts + standards-graph.ts exactly.

export interface SpecsOverTimePoint {
  day: string;
  created: number;
  cumulative: number;
}

export interface SpecsByPhasePoint {
  day: string;
  specify: number;
  build: number;
  verify: number;
  done: number;
}

export interface InPhaseDuration {
  phase: SpecPhase;
  n: number;
  avgDays: number;
  medianDays: number;
  maxDays: number;
}

export interface CycleTimeStats {
  n: number;
  avgDays: number | null;
  medianDays: number | null;
  p25Days: number | null;
  p75Days: number | null;
  maxDays: number | null;
  valuesDays: number[];
}

export interface PhaseDurations {
  inPhase: InPhaseDuration[];
  cycleTime: CycleTimeStats;
}

export async function fetchSpecsOverTime(): Promise<SpecsOverTimePoint[]> {
  const { points } = await fetchJsonRaw<{ points: SpecsOverTimePoint[] }>(
    fetchWithRetry,
    `${tBase()}/analytics/specs-over-time`,
  );
  return points;
}

export async function fetchSpecsByPhase(): Promise<SpecsByPhasePoint[]> {
  const { points } = await fetchJsonRaw<{ points: SpecsByPhasePoint[] }>(
    fetchWithRetry,
    `${tBase()}/analytics/specs-by-phase`,
  );
  return points;
}

export async function fetchPhaseDurations(): Promise<PhaseDurations> {
  return fetchJsonRaw<PhaseDurations>(fetchWithRetry, `${tBase()}/analytics/phase-durations`);
}

// Edge shapes shared with the knowledge graph below (they mirror
// packages/server/src/services/standards-graph.ts).
export interface StandardsGraphMentionEdge {
  sourceDocId: string;
  targetDocId: string;
  count: number;
  evidence: Array<{ clauseSeq: number | null; snippet: string | null }>;
}

export interface StandardsGraphSemanticEdge {
  sourceDocId: string;
  targetDocId: string;
  similarity: number;
}

// ── Knowledge graph (spec-497 — the multi-type "whole vault" graph) ───────────
// Shapes mirror packages/server/src/services/knowledge-graph.ts exactly. Feeds the
// spec-496 renderer's multi-type mode: facet / standard / spec / decision nodes,
// typed edges, and drift. Node ids are stable DB uuids so refetches diff cleanly.

export type KnowledgeGraphDecisionFilter = 'resolved' | 'all' | 'none';

export interface KnowledgeGraphFacetNode {
  id: string;
  key: string;
  name: string | null;
  description: string;
  ord: number;
  standardCount: number;
  decisionCount: number;
  /** spec-650: every resolved decision balloted to this discipline, filter-independent. */
  resolvedDecisionCount: number;
}

export interface KnowledgeGraphStandardNode {
  docId: string;
  handle: string;
  title: string;
  clauseCount: number;
  taggedClauseCount: number;
  openDriftCount: number;
  /** spec-669 dec-8 (ac-29): open rule changes proposed against this Standard. */
  openRuleChangeCount: number;
  /** spec-650: distinct names its open drift is assigned to (sorted; never emails). */
  driftAssignees: string[];
  /** spec-650: open drift on this Standard with no assignee. */
  unassignedDriftCount: number;
}

export interface KnowledgeGraphSpecNode {
  docId: string;
  handle: string;
  title: string;
  status: string;
  decisionCount: number;
}

export interface KnowledgeGraphDecisionNode {
  id: string;
  handle: string;
  title: string;
  status: string;
  resolvedAt: string | null;
}

export interface KnowledgeGraphStandardFacetEdge {
  standardDocId: string;
  facetId: string;
  clauseCount: number;
  evidence: Array<{ clauseHandle: string; snippet: string }>;
}

export interface KnowledgeGraphData {
  nodes: {
    facets: KnowledgeGraphFacetNode[];
    standards: KnowledgeGraphStandardNode[];
    specs: KnowledgeGraphSpecNode[];
    decisions: KnowledgeGraphDecisionNode[];
  };
  edges: {
    specDecision: Array<{ specDocId: string; decisionId: string }>;
    standardFacet: KnowledgeGraphStandardFacetEdge[];
    decisionFacet: Array<{ decisionId: string; facetId: string }>;
    mentions: StandardsGraphMentionEdge[];
    semantic: StandardsGraphSemanticEdge[];
    drift: Array<{
      decisionId: string;
      standardDocId: string;
      sectionId: string;
      commentId: string;
      openedAt: string;
    }>;
  };
  meta: {
    decisionFilter: KnowledgeGraphDecisionFilter;
    truncated: boolean;
    counts: { facets: number; standards: number; specs: number; decisions: number };
  };
}

export async function fetchKnowledgeGraph(
  opts: { decisions?: KnowledgeGraphDecisionFilter; semanticThreshold?: number; semantic?: boolean } = {},
): Promise<KnowledgeGraphData> {
  const params = new URLSearchParams();
  if (opts.decisions) params.set('decisions', opts.decisions);
  if (opts.semantic === false) params.set('semantic', 'false');
  if (opts.semanticThreshold !== undefined) params.set('semanticThreshold', String(opts.semanticThreshold));
  const qs = params.toString();
  return fetchJsonRaw<KnowledgeGraphData>(
    fetchWithRetry,
    `${tBase()}/analytics/knowledge-graph${qs ? `?${qs}` : ''}`,
  );
}

// spec-650 — the Drift map's discipline drill-in: one discipline's most recently
// resolved decisions, capped, with the total (mirrors disciplineDecisions() on the server).
export interface DisciplineDecisionsData {
  discipline: { id: string; key: string; name: string | null };
  total: number;
  limit: number;
  decisions: Array<{
    id: string;
    handle: string;
    title: string;
    specHandle: string;
    specTitle: string;
    resolvedAt: string | null;
    drifted: boolean;
  }>;
}

export async function fetchDisciplineDecisions(key: string, limit?: number): Promise<DisciplineDecisionsData> {
  const qs = limit !== undefined ? `?limit=${limit}` : '';
  return fetchJsonRaw<DisciplineDecisionsData>(
    fetchWithRetry,
    `${tBase()}/analytics/knowledge-graph/disciplines/${encodeURIComponent(key)}/decisions${qs}`,
  );
}

export interface FunnelStage {
  phase: SpecPhase;
  count: number;
}

export async function fetchPipelineFunnel(): Promise<FunnelStage[]> {
  const { stages } = await fetchJsonRaw<{ stages: FunnelStage[] }>(
    fetchWithRetry,
    `${tBase()}/analytics/pipeline-funnel`,
  );
  return stages;
}

export interface ActivityByActorPoint {
  day: string;
  human: number;
  mcp_agent: number;
  in_app_agent: number;
}

export async function fetchActivityByActor(): Promise<ActivityByActorPoint[]> {
  const { points } = await fetchJsonRaw<{ points: ActivityByActorPoint[] }>(
    fetchWithRetry,
    `${tBase()}/analytics/activity-by-actor`,
  );
  return points;
}

export interface AcVerificationSummary {
  total: number;
  verified: number;
  failing: number;
  untested: number;
}

export async function fetchAcVerification(): Promise<AcVerificationSummary> {
  return fetchJsonRaw<AcVerificationSummary>(fetchWithRetry, `${tBase()}/analytics/ac-verification`);
}

export interface AcsOverTimePoint {
  day: string;
  created: number;
  verified: number;
}

export async function fetchAcsOverTime(): Promise<AcsOverTimePoint[]> {
  const { points } = await fetchJsonRaw<{ points: AcsOverTimePoint[] }>(
    fetchWithRetry,
    `${tBase()}/analytics/acs-over-time`,
  );
  return points;
}

export interface TestRunVolumePoint {
  day: string;
  pass: number;
  fail: number;
  error: number;
}

export async function fetchTestRunVolume(): Promise<TestRunVolumePoint[]> {
  const { points } = await fetchJsonRaw<{ points: TestRunVolumePoint[] }>(
    fetchWithRetry,
    `${tBase()}/analytics/test-run-volume`,
  );
  return points;
}

// ── Per-spec stats (spec-406 — the Stats tab) ─────────────────────────────────
// Spec-scoped siblings of the aggregates above. Shapes mirror the new functions
// in packages/server/src/services/analytics.ts exactly. `specRef` is the spec
// handle (spec-N) or UUID — it becomes the `/analytics/spec/<ref>/…` path segment.

export interface PhaseSegment {
  phase: SpecPhase;
  start: string;
  /** null = the open current phase, running to now. */
  end: string | null;
}

export interface SpecPhaseDurations {
  segments: PhaseSegment[];
  totals: Array<{ phase: SpecPhase; days: number }>;
  hasTransitionHistory: boolean;
  fullHistory: boolean;
  caveat: string | null;
}

export async function fetchSpecPhaseDurations(specRef: string): Promise<SpecPhaseDurations> {
  return fetchJsonRaw<SpecPhaseDurations>(
    fetchWithRetry,
    `${tBase()}/analytics/spec/${encodeURIComponent(specRef)}/phase-durations`,
  );
}

export interface SpecLifecycleSummary {
  createdAt: string;
  currentPhase: SpecPhase;
  ageDays: number;
  timeInCurrentPhaseDays: number;
  tasks: { total: number; complete: number };
  /** `total` is the live set (the server filters to `status = 'active'`);
   *  `superseded` is the retired count rendered beside it (spec-566 dec-2). */
  acs: {
    total: number;
    verified: number;
    failing: number;
    covered: number;
    superseded: number;
    /** spec-566 dec-7 — done-gate overrides on this Spec (ac-22). */
    overrides: number;
    /** spec-566 dec-9 — reopens on this Spec (t-8). */
    reopens: number;
    /** spec-583 dec-5 point 7 — live criteria revised in place and not re-proven. */
    revised: number;
  };
}

export async function fetchSpecSummary(specRef: string): Promise<SpecLifecycleSummary> {
  return fetchJsonRaw<SpecLifecycleSummary>(
    fetchWithRetry,
    `${tBase()}/analytics/spec/${encodeURIComponent(specRef)}/summary`,
  );
}

export interface SpecTaskVelocityPoint {
  day: string;
  created: number;
  started: number;
  completed: number;
}

export interface SpecTaskVelocity {
  points: SpecTaskVelocityPoint[];
  statusBreakdown: { not_started: number; in_progress: number; complete: number };
}

export async function fetchSpecTaskVelocity(specRef: string): Promise<SpecTaskVelocity> {
  return fetchJsonRaw<SpecTaskVelocity>(
    fetchWithRetry,
    `${tBase()}/analytics/spec/${encodeURIComponent(specRef)}/task-velocity`,
  );
}

export async function fetchSpecAcVerification(specRef: string): Promise<AcVerificationSummary> {
  return fetchJsonRaw<AcVerificationSummary>(
    fetchWithRetry,
    `${tBase()}/analytics/spec/${encodeURIComponent(specRef)}/ac-verification`,
  );
}

export interface SpecActivityRow {
  at: string;
  actorName: string | null;
  channel: string | null;
  kind: string;
  action: string | null;
  narrative: string | null;
  entityId: string | null;
}

export interface SpecActivityAudit {
  rows: SpecActivityRow[];
  hasMore: boolean;
}

export async function fetchSpecActivity(
  specRef: string,
  opts: { showAll?: boolean; limit?: number; offset?: number } = {},
): Promise<SpecActivityAudit> {
  const q = new URLSearchParams();
  if (opts.showAll) q.set('showAll', '1');
  if (opts.limit != null) q.set('limit', String(opts.limit));
  if (opts.offset != null) q.set('offset', String(opts.offset));
  const qs = q.toString();
  return fetchJsonRaw<SpecActivityAudit>(
    fetchWithRetry,
    `${tBase()}/analytics/spec/${encodeURIComponent(specRef)}/activity${qs ? `?${qs}` : ''}`,
  );
}

// ── Cost panel (spec-552 t-3/t-5 — the ninth Insights card) ──────────────────
// Mirrors packages/server/src/services/cost-panel.ts exactly. CHARACTERS
// throughout: the server stores lengths and the chars→tokens conversion is a
// display concern this package owns (dec-5, components/insights/tokenEstimate).

export interface CostPanelOperation {
  /** The wire tool name. */
  tool: string;
  /** The operation within that tool — null until tools are verb-dispatched. */
  verb: string | null;
  /** Calls carrying a measurable length (rows predating the column are excluded). */
  calls: number;
  medianChars: number;
  p90Chars: number;
  /** Platform guidance across those calls. */
  guidanceChars: number;
  /** Whole responses across those calls. */
  totalChars: number;
}

export interface CostPanelTotals {
  calls: number;
  totalChars: number;
  guidanceChars: number;
}

/**
 * `available: false` is NOT an error — it is the answer for a Memex outside the
 * rollout allowlist, and for a caller who may read the Memex but is not a
 * member (dec-9). The card renders nothing in that case and the page is
 * unchanged; a rejection here would blank every other card, since the page
 * fetches them all with Promise.all.
 */
export type CostPanelResponse =
  | { available: false }
  | {
      available: true;
      windowDays: number;
      totals: CostPanelTotals;
      operations: CostPanelOperation[];
    };

export async function fetchCostPanel(): Promise<CostPanelResponse> {
  return fetchJsonRaw<CostPanelResponse>(
    fetchWithRetry,
    `${tBase()}/analytics/cost-panel`,
  );
}
