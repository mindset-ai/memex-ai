// spec-630: which optional features a Memex shows. The state lives on
// memexes.feature_state; NULL means every feature is on, which is every existing Memex.
//
// Off is a display choice. Nothing here gates a route or an MCP tool.
//
// A feature comes on three ways: its first content appears (`used`), a first-run milestone
// unlocks it (`unlocked`), or an admin switches it (`manual`). Automatic changes only turn
// features on, and they leave alone anything an admin has switched off.
//
// Content events reach this module through a localOnly bus subscriber, after the content
// has committed. A failure here is logged and costs only a delayed switch-on, which the
// bounded repair check picks up the next time the Memex is opened (std-53, std-39).

import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import {
  MEMEX_FEATURE_SLUGS,
  isQaReportSectionType,
  type FeatureVia,
  type FirstAgentResult,
  type MemexFeatureSlug,
  type MemexFeatureState,
} from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { afterCommit } from "./after-commit.js";
import { bus, type ChangeEvent, type Unsubscribe } from "./bus.js";
import { recordFeatureEnabled } from "./funnel-events.js";
import { mutate, type Mutated, type RequestCtx } from "./mutate.js";

/** One feature's change, as carried on the `memex/updated` event's `featureChanges`. */
export interface FeatureChange {
  slug: MemexFeatureSlug;
  on: boolean;
  via?: FeatureVia;
}

export interface FeatureStateResult {
  state: MemexFeatureState | null;
  changes: FeatureChange[];
}

/** Which features already have the content that would turn them on. */
export type FeatureContent = Record<MemexFeatureSlug, boolean>;

interface Plan {
  state: MemexFeatureState;
  changes: FeatureChange[];
}

const DRIFT_COMMENT_TYPES = ["drift", "plan_revision"];
const AGENT_RESULT_FEATURES: readonly MemexFeatureSlug[] = ["trails", "skills"];
const VERIFIED_AC_FEATURES: readonly MemexFeatureSlug[] = ["pulse", "insights"];
const SPEC_AC_REF = /^[^/]+\/[^/]+\/specs\/[^/]+\/acs\/[^/]+$/;

// Milestones keeps memexes.milestones_enabled, which also drives MCP, search and tags.
const SWITCHABLE_FEATURES: readonly MemexFeatureSlug[] = MEMEX_FEATURE_SLUGS.filter(
  (slug) => slug !== "milestones",
);

const REPAIR_WINDOW_MS = 5 * 60_000;
const MAX_TRACKED_MEMEXES = 5_000;
const MAX_CONCURRENT_REPAIRS = 2;

// ── Pure state changes ────────────────────────────────────────────────────────

function withFeaturesOn(
  state: MemexFeatureState,
  slugs: readonly MemexFeatureSlug[],
  via: FeatureVia,
  at: string,
): Plan {
  const features = { ...state.features };
  const changes: FeatureChange[] = [];
  for (const slug of slugs) {
    if (features[slug] || state.off?.[slug]) continue;
    features[slug] = { via, at };
    changes.push({ slug, on: true, via });
  }
  return { state: { ...state, features }, changes };
}

function withFirstAgentResult(
  state: MemexFeatureState,
  at: string,
  result: FirstAgentResult | null,
): Plan | null {
  if (state.firstAgentResultAt) return null;
  const plan = withFeaturesOn(state, AGENT_RESULT_FEATURES, "unlocked", at);
  return {
    ...plan,
    state: {
      ...plan.state,
      firstAgentResultAt: at,
      ...(result ? { firstAgentResult: result } : {}),
    },
  };
}

function withFirstVerifiedAc(state: MemexFeatureState, at: string): Plan | null {
  if (state.firstVerifiedAcAt) return null;
  const plan = withFeaturesOn(state, VERIFIED_AC_FEATURES, "unlocked", at);
  return { ...plan, state: { ...plan.state, firstVerifiedAcAt: at } };
}

function withUsedFeature(state: MemexFeatureState, slug: MemexFeatureSlug, at: string): Plan | null {
  const plan = withFeaturesOn(state, [slug], "used", at);
  return plan.changes.length > 0 ? plan : null;
}

/** Everything the content in a Memex calls for. Null when the state already reflects it. */
function withContent(
  state: MemexFeatureState,
  content: ContentScan,
  at: string,
  agentDoc: FirstAgentResult | null,
): Plan | null {
  let current = state;
  const changes: FeatureChange[] = [];
  const apply = (plan: Plan | null) => {
    if (!plan) return;
    current = plan.state;
    changes.push(...plan.changes);
  };
  for (const slug of ["drift", "issues", "qa-reports", "skills"] as const) {
    if (content[slug]) apply(withUsedFeature(current, slug, at));
  }
  if (content.agentResult) apply(withFirstAgentResult(current, at, agentDoc));
  if (content.verifiedAc) apply(withFirstVerifiedAc(current, at));
  return current === state ? null : { state: current, changes };
}

function withManualSwitch(
  current: MemexFeatureState | null,
  slug: MemexFeatureSlug,
  enabled: boolean,
  at: string,
): Plan | null {
  // A NULL Memex has everything on, so its first switch writes that out explicitly.
  const state: MemexFeatureState = current ?? {
    features: Object.fromEntries(SWITCHABLE_FEATURES.map((s) => [s, { via: "manual", at }])),
  };
  const settled = enabled ? state.features[slug] != null : state.off?.[slug] != null;
  if (settled && current) return null;
  const features = { ...state.features };
  const off = { ...state.off };
  if (enabled) {
    features[slug] = { via: "manual", at };
    delete off[slug];
  } else {
    delete features[slug];
    off[slug] = { at };
  }
  const { off: _previous, ...rest } = state;
  return {
    state: { ...rest, features, ...(Object.keys(off).length > 0 ? { off } : {}) },
    changes: [{ slug, on: enabled, ...(enabled ? { via: "manual" as const } : {}) }],
  };
}

// ── Reads ─────────────────────────────────────────────────────────────────────

async function readFeatureState(memexId: string): Promise<MemexFeatureState | null> {
  const [row] = await db
    .select({ featureState: memexes.featureState })
    .from(memexes)
    .where(eq(memexes.id, memexId));
  return (row?.featureState as MemexFeatureState | null | undefined) ?? null;
}

// A document counts as the agent's when its first section came over MCP. Default Standards
// are written by the server, and an agent later editing one does not make it the agent's.
const agentAuthoredDoc = sql`
  d.is_demo = false AND (
    SELECT s.channel FROM doc_sections s WHERE s.doc_id = d.id ORDER BY s.seq ASC LIMIT 1
  ) = 'mcp'`;

/** The document to link from Home: the one named, or the earliest the agent wrote. */
async function readAgentResultDoc(
  memexId: string,
  docId?: string,
): Promise<FirstAgentResult | null> {
  return runWithMemexId(memexId, async () => {
    const rows = await db.execute<{ doc_type: string; handle: string }>(
      docId
        ? sql`SELECT d.doc_type, d.handle FROM documents d
              WHERE d.id = ${docId} AND d.memex_id = ${memexId}`
        : sql`SELECT d.doc_type, d.handle FROM documents d
              WHERE d.memex_id = ${memexId} AND ${agentAuthoredDoc}
              ORDER BY d.created_at ASC LIMIT 1`,
    );
    const row = rows[0];
    return row ? { docType: row.doc_type, handle: row.handle } : null;
  });
}

type ContentScan = Record<"drift" | "issues" | "qa-reports" | "skills" | "agentResult" | "verifiedAc", boolean>;

/** One statement of EXISTS probes, each stopping at its first row (std-39). */
async function scanContent(memexId: string): Promise<ContentScan> {
  return runWithMemexId(memexId, async () => {
    const [row] = await db
      .select({
        // Written with explicit aliases: a select list renders Drizzle columns unqualified.
        drift: sql<boolean>`EXISTS (
          SELECT 1 FROM doc_comments c
          WHERE c.memex_id = ${memexId} AND c.comment_type IN ('drift', 'plan_revision'))`,
        issues: sql<boolean>`EXISTS (SELECT 1 FROM issues i WHERE i.memex_id = ${memexId})`,
        qaReports: sql<boolean>`EXISTS (
          SELECT 1 FROM documents d
          JOIN doc_sections s ON s.doc_id = d.id
          WHERE d.memex_id = ${memexId}
            AND (s.section_type = 'qa_report' OR s.section_type ~ '^qa_report-[0-9]+$'))`,
        skills: sql<boolean>`EXISTS (
          SELECT 1 FROM documents d WHERE d.memex_id = ${memexId} AND d.doc_type = 'skill')`,
        agentResult: sql<boolean>`EXISTS (
          SELECT 1 FROM documents d WHERE d.memex_id = ${memexId} AND ${agentAuthoredDoc})`,
        verifiedAc: sql<boolean>`EXISTS (
          SELECT 1 FROM ac_first_verified v
          WHERE v.memex_id = ${memexId}
            AND v.subject_ref ~ '^[^/]+/[^/]+/specs/[^/]+/acs/[^/]+$')`,
      })
      .from(memexes)
      .where(eq(memexes.id, memexId));
    if (!row) throw new NotFoundError(`Memex ${memexId} not found`);
    return {
      drift: row.drift,
      issues: row.issues,
      "qa-reports": row.qaReports,
      skills: row.skills,
      agentResult: row.agentResult,
      verifiedAc: row.verifiedAc,
    };
  });
}

/** Which features have content, for the page shown on a direct visit to an off feature. */
export async function getFeatureContent(memexId: string): Promise<FeatureContent> {
  const content = await scanContent(memexId);
  return {
    trails: content.agentResult,
    skills: content.skills,
    milestones: false,
    drift: content.drift,
    issues: content.issues,
    "qa-reports": content["qa-reports"],
    pulse: content.verifiedAc,
    insights: content.verifiedAc,
  };
}

// ── The one write path ────────────────────────────────────────────────────────

function narrativeFor(changes: FeatureChange[]): string {
  if (changes.length === 0) return "checked Memex features";
  const on = changes.filter((c) => c.on).map((c) => c.slug);
  const off = changes.filter((c) => !c.on).map((c) => c.slug);
  return [on.length ? `turned on ${on.join(", ")}` : "", off.length ? `turned off ${off.join(", ")}` : ""]
    .filter(Boolean)
    .join("; ");
}

/**
 * Re-plan under a row lock and store the result, so concurrent triggers each see the last
 * one's state and a change is recorded once. FOR NO KEY UPDATE on one row, held only for
 * the plan and one UPDATE; foreign-key checks on memexes are not blocked (std-39).
 *
 * This is also the one place feature.enabled is reported (spec-632), so a feature counts once
 * however many triggers raced for it. A Memex with no state already shows everything, so
 * writing its first state turns nothing on.
 */
async function writeFeatureState(
  memexId: string,
  ctx: RequestCtx,
  plan: (current: MemexFeatureState | null) => Plan | null,
): Promise<Mutated<FeatureStateResult>> {
  let hadState = false;
  const result = await mutate(
    ctx,
    (written: FeatureStateResult) => ({
      memexId,
      entity: "memex" as const,
      action: "updated" as const,
      narrative: narrativeFor(written.changes),
      payload: { featureChanges: written.changes },
    }),
    () =>
      db.transaction(async (tx): Promise<FeatureStateResult> => {
        const [row] = await tx
          .select({ state: memexes.featureState })
          .from(memexes)
          .where(eq(memexes.id, memexId))
          .for("no key update");
        if (!row) throw new NotFoundError(`Memex ${memexId} not found`);
        const current = row.state as MemexFeatureState | null;
        hadState = current !== null;
        const next = plan(current);
        if (!next) return { state: current, changes: [] };
        await tx
          .update(memexes)
          .set({ featureState: next.state, updatedAt: new Date() })
          .where(eq(memexes.id, memexId));
        return { state: next.state, changes: next.changes };
      }),
  );
  if (hadState) {
    for (const { slug, on, via } of result.changes) {
      if (on && via) {
        void recordFeatureEnabled({
          userId: ctx.actorUserId ?? null,
          memexId,
          feature: slug,
          how: via,
        });
      }
    }
  }
  return result;
}

/** An automatic change: skipped without a write when the unlocked read shows nothing to do. */
async function applyAutomatic(
  memexId: string,
  ctx: RequestCtx,
  plan: (state: MemexFeatureState, at: string) => Plan | null,
): Promise<Mutated<FeatureStateResult> | null> {
  const at = new Date().toISOString();
  const current = await readFeatureState(memexId);
  if (!current || !plan(current, at)) return null;
  return writeFeatureState(memexId, ctx, (locked) => (locked ? plan(locked, at) : null));
}

// ── Operations for the rest of the product ────────────────────────────────────

/**
 * Give a Memex the cut-down starting state, with whatever its existing content needs
 * already on. For a new user's Memex, or the Memex of an owner who has become returning;
 * the caller decides that. Does nothing when the Memex already has a state, so an existing fully-on Memex cannot be cut down twice over.
 */
export async function initialiseCutDownFeatures(
  memexId: string,
  ctx: RequestCtx = {},
): Promise<Mutated<FeatureStateResult> | null> {
  if (await readFeatureState(memexId)) return null;
  const content = await scanContent(memexId);
  const agentDoc = content.agentResult ? await readAgentResultDoc(memexId) : null;
  const at = new Date().toISOString();
  return writeFeatureState(memexId, ctx, (current) => {
    if (current) return null;
    const empty: MemexFeatureState = { features: {} };
    return withContent(empty, content, at, agentDoc) ?? { state: empty, changes: [] };
  });
}

export interface DeriveFeatureStatesResult {
  /** Memexes that had no state when they were reached. */
  scanned: number;
  /** Memexes given a state (0 on a dry run). */
  written: number;
  /** Per Memex, the features its content turned on. */
  derived: Array<{ memexId: string; on: MemexFeatureSlug[] }>;
}

const DERIVE_PAGE_SIZE = 200;

/**
 * spec-649: give every Memex with no feature state one derived from its content, the same
 * scan initialiseCutDownFeatures runs for a new Memex: a feature with content is on, the
 * rest are off. A Memex that already has a state is never touched, so a second run writes
 * nothing. Walks memexes by id in bounded pages (std-39); each write is its own short
 * mutate() under a one-row lock. `dryRun` reports what would come on without writing.
 *
 * One-off and operator-run (scripts/derive-feature-state.ts), int first. Nobody is told.
 */
export async function deriveMissingFeatureStates(
  opts: { dryRun?: boolean; pageSize?: number; onlyMemexIds?: readonly string[] } = {},
): Promise<DeriveFeatureStatesResult> {
  const pageSize = opts.pageSize ?? DERIVE_PAGE_SIZE;
  const only = opts.onlyMemexIds ? new Set(opts.onlyMemexIds) : null;
  const result: DeriveFeatureStatesResult = { scanned: 0, written: 0, derived: [] };
  let after: string | null = null;
  for (;;) {
    const page: Array<{ id: string }> = await db
      .select({ id: memexes.id })
      .from(memexes)
      .where(and(isNull(memexes.featureState), after ? gt(memexes.id, after) : undefined))
      .orderBy(asc(memexes.id))
      .limit(pageSize);
    if (page.length === 0) break;
    after = page[page.length - 1]!.id;
    for (const { id } of page) {
      if (only && !only.has(id)) continue;
      result.scanned++;
      if (opts.dryRun) {
        const content = await scanContent(id);
        const planned = withContent({ features: {} }, content, new Date().toISOString(), null);
        result.derived.push({ memexId: id, on: (planned?.changes ?? []).map((c) => c.slug) });
        continue;
      }
      const written = await initialiseCutDownFeatures(id, { channel: "server" });
      if (!written) continue; // Someone gave it a state since the page was read.
      result.written++;
      result.derived.push({ memexId: id, on: written.changes.filter((c) => c.on).map((c) => c.slug) });
    }
    if (page.length < pageSize) break;
  }
  return result;
}

/**
 * The agent's first result: unlocks Trails and Skills and ends the Home phase. `docId` names
 * the document, so Home can link to it.
 */
export async function recordFirstAgentResult(
  memexId: string,
  ctx: RequestCtx = {},
  docId?: string,
): Promise<Mutated<FeatureStateResult> | null> {
  const current = await readFeatureState(memexId);
  if (!current || current.firstAgentResultAt) return null;
  const result = docId ? await readAgentResultDoc(memexId, docId) : null;
  return applyAutomatic(memexId, ctx, (state, at) => withFirstAgentResult(state, at, result));
}

/** The first verified acceptance criterion: unlocks Insights and Pulse. */
export function recordFirstVerifiedAc(
  memexId: string,
  ctx: RequestCtx = {},
): Promise<Mutated<FeatureStateResult> | null> {
  return applyAutomatic(memexId, ctx, withFirstVerifiedAc);
}

/** An admin's switch. Authorization is the route's adminGate. */
export async function setFeatureEnabled(
  memexId: string,
  slug: MemexFeatureSlug,
  enabled: boolean,
  ctx: RequestCtx = {},
): Promise<Mutated<FeatureStateResult>> {
  if (!SWITCHABLE_FEATURES.includes(slug)) {
    throw new ValidationError("Milestones has its own switch in Memex settings");
  }
  const at = new Date().toISOString();
  return writeFeatureState(memexId, ctx, (current) => withManualSwitch(current, slug, enabled, at));
}

/** True for a slug this API can switch. */
export function isSwitchableFeature(value: string): value is MemexFeatureSlug {
  return (SWITCHABLE_FEATURES as readonly string[]).includes(value);
}

// ── Repair: catches events that were missed ───────────────────────────────────

/** Bring a cut-down Memex's state up to its content. A NULL Memex is left alone. */
export async function repairFeatureState(
  memexId: string,
  ctx: RequestCtx = { channel: "server" },
): Promise<Mutated<FeatureStateResult> | null> {
  const current = await readFeatureState(memexId);
  if (!current) return null;
  const content = await scanContent(memexId);
  const agentDoc =
    content.agentResult && !current.firstAgentResultAt ? await readAgentResultDoc(memexId) : null;
  return applyAutomatic(memexId, ctx, (state, at) => withContent(state, content, at, agentDoc));
}

const lastRepairAt = new Map<string, number>();
let repairsRunning = 0;

/**
 * Run the repair in the background when a cut-down Memex is opened: at most once per
 * Memex per window on this instance, and only a couple at a time.
 */
export function scheduleFeatureRepair(memexId: string): void {
  const now = Date.now();
  const last = lastRepairAt.get(memexId);
  if (last !== undefined && now - last < REPAIR_WINDOW_MS) return;
  if (repairsRunning >= MAX_CONCURRENT_REPAIRS) return;
  if (lastRepairAt.size >= MAX_TRACKED_MEMEXES) lastRepairAt.clear();
  lastRepairAt.set(memexId, now);
  repairsRunning++;
  void afterCommit("memex-features repair", () => repairFeatureState(memexId)).finally(() => {
    repairsRunning--;
  });
}

// ── Triggers ──────────────────────────────────────────────────────────────────

/** Called after a subject's first passing test event has committed. Never throws. */
export function noteVerifiedAcEvent(
  memexId: string,
  subjectRef: string,
  actorUserId?: string | null,
): void {
  if (!SPEC_AC_REF.test(subjectRef)) return;
  void afterCommit("memex-features first verified AC", () =>
    recordFirstVerifiedAc(memexId, {
      channel: "server",
      ...(actorUserId ? { actorUserId } : {}),
    }),
  );
}

function ctxFromEvent(event: ChangeEvent): RequestCtx {
  return {
    channel: event.channel ?? "server",
    ...(event.actorUserId ? { actorUserId: event.actorUserId } : {}),
    ...(event.actorName ? { actorName: event.actorName } : {}),
  };
}

function triggerFor(event: ChangeEvent): (() => Promise<unknown>) | null {
  const { memexId } = event;
  const ctx = ctxFromEvent(event);
  const used = (slug: MemexFeatureSlug) => () =>
    applyAutomatic(memexId, ctx, (state, at) => withUsedFeature(state, slug, at));

  switch (event.entity) {
    case "comment":
      return DRIFT_COMMENT_TYPES.includes(String(event.payload?.commentType)) ? used("drift") : null;
    case "issue":
      return used("issues");
    case "section":
      return isQaReportSectionType(String(event.payload?.sectionType ?? "")) ? used("qa-reports") : null;
    case "document": {
      const isSkill = event.payload?.doc_type === "skill";
      // Default seeds carry no channel, so only a coding agent's document counts here.
      const isAgentResult = event.channel === "mcp";
      if (!isSkill && !isAgentResult) return null;
      return async () => {
        if (isSkill) await used("skills")();
        if (isAgentResult) await recordFirstAgentResult(memexId, ctx, event.docId);
      };
    }
    default:
      return null;
  }
}

let unsubscribeTriggers: Unsubscribe | null = null;

/** Wire content events to feature state. localOnly, so each event is handled once. */
export function startMemexFeatureTriggers(): Unsubscribe {
  if (unsubscribeTriggers) return unsubscribeTriggers;
  const unsubscribe = bus.subscribe(
    { actions: ["created"] },
    (event) => {
      if (!event.memexId) return;
      const trigger = triggerFor(event);
      if (trigger) void afterCommit(`memex-features ${event.entity} trigger`, trigger);
    },
    { localOnly: true },
  );
  unsubscribeTriggers = () => {
    unsubscribe();
    unsubscribeTriggers = null;
  };
  return unsubscribeTriggers;
}
