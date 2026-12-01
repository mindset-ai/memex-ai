import { Hono, type Context } from "hono";
import { type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { resolveReadableMemexId } from "./shared.js";
import { mountStandardSessionPolicy } from "./session-policy.js";
import {
  specsOverTime,
  specsByPhase,
  phaseDurations,
  pipelineFunnel,
  activityByActor,
  acVerification,
  acsOverTime,
  testRunVolume,
  specPhaseDurations,
  specLifecycleSummary,
  specTaskVelocity,
  specAcVerification,
  specActivityAudit,
} from "../services/analytics.js";
import { costPanel } from "../services/cost-panel.js";
import { costPanelEnabledFor } from "../services/cost-panel-flag.js";
import { standardsGraph, DEFAULT_SEMANTIC_THRESHOLD } from "../services/standards-graph.js";
import {
  knowledgeGraph,
  disciplineDecisions,
  DEFAULT_DECISION_FILTER,
  DISCIPLINE_DECISIONS_DEFAULT_LIMIT,
  DISCIPLINE_DECISIONS_MAX_LIMIT,
  type DecisionFilter,
} from "../services/knowledge-graph.js";
import { resolveDocId } from "../services/documents.js";
import { ValidationError } from "../types/errors.js";

// ── Spec analytics (spec-179) ────────────────────────────────────────────────
//
// GET /api/<ns>/<mx>/analytics/* — chart-shaped aggregates for the Insights
// page. Read-only; aggregation happens in SQL (services/analytics.ts) so the
// browser never sees raw document rows.
//
// Tenancy mirrors routes/activity.ts (deleted): memexResolver + the permissive public
// session resolve the memexId (public Memexes readable, private → 404 per
// std-7). Mutating verbs (none today) stay strict so a future write can never
// be reached anonymously.

type Env = MemexResolverEnv & SessionEnv;
const analytics = new Hono<Env>();

// spec-377 — the standard per-verb session policy (see session-policy.ts).
mountStandardSessionPolicy(analytics);

// Parse a present-but-optional integer query param; throw 400 on a bad value so a
// typo surfaces instead of silently defaulting. Absent → undefined.
function parsePositiveInt(raw: string | undefined, field: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
    throw new ValidationError(`Query param '${field}' must be a positive integer`);
  }
  return n;
}
function parseNonNegativeInt(raw: string | undefined, field: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new ValidationError(`Query param '${field}' must be a non-negative integer`);
  }
  return n;
}

// GET /analytics/specs-over-time — per-day created + cumulative (ac-1).
analytics.get("/specs-over-time", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json({ points: await specsOverTime(memexId) });
});

// GET /analytics/cost-panel — what Memex sent this Memex's agents (spec-552 t-3).
//
// ⚠ THIS ROUTE IS DELIBERATELY STRICTER THAN ITS EIGHT SIBLINGS. Do not "fix"
// it to match them. (dec-9)
//
// The siblings resolve tenancy with resolveReadableMemexId alone, whose
// fall-through to canReadMemex (mcp/auth.ts:377) returns true for ANY public
// memex BEFORE it checks whether the caller is anonymous. That is correct for
// them — their payloads describe the Memex's own published content. It is wrong
// here: these figures describe what our platform costs the team using it, which
// is billing-adjacent, not published. Mounted the sibling way, this endpoint
// would publish the cost figures of every public Memex to anyone with the URL.
//
// So TWO LAYERS, and neither alone is correct:
//
//   1. READABILITY decides the 404. resolveReadableMemexId first, exactly as
//      the siblings do. A caller who cannot see the Memex at all (private,
//      non-member) gets 404 — indistinguishable from nonexistent [per std-7
//      cl-2]. Answering 200 here would confirm a private Memex exists.
//
//   2. MEMBERSHIP decides the figures. A caller who CAN read the Memex but is
//      not a member gets 200 with none. NOT a 404: Insights.tsx runs
//      Promise.all over every /analytics/* call, so one rejection would blank
//      the entire page — all eight existing cards — for any anonymous visitor
//      to a public Memex. A guard that destroys working function is a
//      regression, not a protection.
//
// The two closed states — "not a member" and "not on the rollout allowlist" —
// are byte-identical by construction, so this endpoint cannot be probed to
// enumerate which Memexes are on the allowlist.
analytics.get("/cost-panel", async (c) => {
  const memexId = await resolveReadableMemexId(c);

  const isMember = c.get("currentMemexId") === memexId;
  const namespace = c.get("namespace");
  const memex = c.get("memex");
  const enabled =
    isMember &&
    !!namespace &&
    !!memex &&
    costPanelEnabledFor(namespace.slug, memex.slug);

  // One shape for both closed states. Keep it exactly this, or the allowlist
  // becomes enumerable by comparing responses.
  if (!enabled) return c.json({ available: false });

  return c.json({ available: true, ...(await costPanel(memexId)) });
});

// GET /analytics/specs-by-phase — cumulative per current phase, stacked (ac-2).
analytics.get("/specs-by-phase", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json({ points: await specsByPhase(memexId) });
});

// GET /analytics/phase-durations — in-phase ages + creation→done cycle time (ac-2).
analytics.get("/phase-durations", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json(await phaseDurations(memexId));
});

// GET /analytics/pipeline-funnel — specs at-or-beyond each phase.
analytics.get("/pipeline-funnel", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json({ stages: await pipelineFunnel(memexId) });
});

// GET /analytics/activity-by-actor — per-day Pulse activity split by actor
// kind (reads + test-event spam excluded; see services/analytics.ts).
analytics.get("/activity-by-actor", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json({ points: await activityByActor(memexId) });
});

// GET /analytics/ac-verification — memex-wide AC verification rollup.
analytics.get("/ac-verification", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json(await acVerification(memexId));
});

// GET /analytics/acs-over-time — cumulative ACs created vs first-verified.
analytics.get("/acs-over-time", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json({ points: await acsOverTime(memexId) });
});

// GET /analytics/test-run-volume — per-day test emissions by status.
analytics.get("/test-run-volume", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  return c.json({ points: await testRunVolume(memexId) });
});

// GET /analytics/standards-graph — nodes + mention edges (clause_refs joins,
// ac-11) + semantic-similarity edges from the standards-section embeddings
// (ac-13). `semanticThreshold` (0..1, default 0.5) floors the overlay.
analytics.get("/standards-graph", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const raw = c.req.query("semanticThreshold");
  let semanticThreshold = DEFAULT_SEMANTIC_THRESHOLD;
  if (raw !== undefined) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      throw new ValidationError("Query param 'semanticThreshold' must be a number in [0, 1]");
    }
    semanticThreshold = n;
  }
  return c.json(await standardsGraph(memexId, { semanticThreshold }));
});

// GET /analytics/knowledge-graph — the whole-vault graph (spec-497): facet / standard /
// spec / decision nodes + typed edges (spec→decision, standard→facet, decision→facet,
// mentions, semantic, drift). Read-only, SQL-aggregated, memex-scoped (404 on a private
// memex per std-7). `decisions` (resolved|all|none, default resolved) bounds the
// unbounded decision axis; `semanticThreshold` (0..1) matches standards-graph.
const DECISION_FILTERS: readonly DecisionFilter[] = ["resolved", "all", "none"];
analytics.get("/knowledge-graph", async (c) => {
  const memexId = await resolveReadableMemexId(c);

  const rawThreshold = c.req.query("semanticThreshold");
  let semanticThreshold = DEFAULT_SEMANTIC_THRESHOLD;
  if (rawThreshold !== undefined) {
    const n = Number(rawThreshold);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      throw new ValidationError("Query param 'semanticThreshold' must be a number in [0, 1]");
    }
    semanticThreshold = n;
  }

  const rawDecisions = c.req.query("decisions");
  let decisions: DecisionFilter = DEFAULT_DECISION_FILTER;
  if (rawDecisions !== undefined) {
    if (!DECISION_FILTERS.includes(rawDecisions as DecisionFilter)) {
      throw new ValidationError(
        `Query param 'decisions' must be one of: ${DECISION_FILTERS.join(", ")}`,
      );
    }
    decisions = rawDecisions as DecisionFilter;
  }

  // spec-650: semantic=false skips the pairwise standards similarity query (the Drift
  // map never draws semantic edges). Absent/true keeps the spec-497 default.
  const rawSemantic = c.req.query("semantic");
  if (rawSemantic !== undefined && rawSemantic !== "true" && rawSemantic !== "false") {
    throw new ValidationError("Query param 'semantic' must be 'true' or 'false'");
  }
  const semantic = rawSemantic !== "false";

  return c.json(await knowledgeGraph(memexId, { decisions, semanticThreshold, semantic }));
});

// GET /analytics/knowledge-graph/disciplines/:key/decisions — the Drift map's discipline
// drill-in (spec-650 dec-3): the most recently resolved decisions balloted to one
// discipline, capped (`limit`, default 12, max 50), plus the total. Unknown key → 404.
analytics.get("/knowledge-graph/disciplines/:key/decisions", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const limit = parsePositiveInt(c.req.query("limit"), "limit") ?? DISCIPLINE_DECISIONS_DEFAULT_LIMIT;
  if (limit > DISCIPLINE_DECISIONS_MAX_LIMIT) {
    throw new ValidationError(`Query param 'limit' must be at most ${DISCIPLINE_DECISIONS_MAX_LIMIT}`);
  }
  return c.json(await disciplineDecisions(memexId, c.req.param("key"), limit));
});

// ── Per-spec stats (spec-406) ────────────────────────────────────────────────
//
// GET /api/<ns>/<mx>/analytics/spec/<id>/* — the spec-scoped siblings powering
// the Stats tab. `id` is a spec handle (spec-N) or UUID; resolveDocId resolves it
// scoped to this memex and 404s an unknown/cross-tenant id (std-7 — dec-6).
// Ungated: read-only, public-readable wherever the
// memex is (resolveReadableMemexId).

/** Resolve the readable memexId + the spec's canonical id from the `:id` ref. */
async function resolveSpec(c: Context<Env>): Promise<{ memexId: string; docId: string }> {
  const memexId = await resolveReadableMemexId(c);
  // Only the id is needed: the full doc read (sections, creator, lifecycle counts…) was
  // a dozen queries per call, and the Spec page's activity panel calls this on every view.
  const docId = await resolveDocId(memexId, c.req.param("id")!, { asGetDoc: true });
  return { memexId, docId };
}

// GET /analytics/spec/:id/phase-durations — event-series time-in-phase (dec-1, dec-4).
analytics.get("/spec/:id/phase-durations", async (c) => {
  const { memexId, docId } = await resolveSpec(c);
  return c.json(await specPhaseDurations(memexId, docId));
});

// GET /analytics/spec/:id/summary — the lifecycle summary strip (dec-5).
analytics.get("/spec/:id/summary", async (c) => {
  const { memexId, docId } = await resolveSpec(c);
  return c.json(await specLifecycleSummary(memexId, docId));
});

// GET /analytics/spec/:id/task-velocity — created/started/completed + status split.
analytics.get("/spec/:id/task-velocity", async (c) => {
  const { memexId, docId } = await resolveSpec(c);
  return c.json(await specTaskVelocity(memexId, docId));
});

// GET /analytics/spec/:id/ac-verification — spec-scoped donut.
analytics.get("/spec/:id/ac-verification", async (c) => {
  const { memexId, docId } = await resolveSpec(c);
  return c.json(await specAcVerification(memexId, docId));
});

// GET /analytics/spec/:id/activity?showAll&limit&offset — the who/what/when audit (dec-3).
analytics.get("/spec/:id/activity", async (c) => {
  const { memexId, docId } = await resolveSpec(c);
  const rawShow = c.req.query("showAll");
  const showAll = rawShow === "1" || rawShow === "true";
  const limit = parsePositiveInt(c.req.query("limit"), "limit");
  const offset = parseNonNegativeInt(c.req.query("offset"), "offset");
  return c.json(await specActivityAudit(memexId, docId, { showAll, limit, offset }));
});

export { analytics };
