// spec-303 — the user-scoped journey-state ENGINE (the "brain", dec-3/dec-4).
//
// This is generic: it loads a journey from the registry (packages/server/src/
// journeys) and derives the user's position. Position is DERIVED from the user's
// own real activity, never stored (dec-3) — so the journey self-heals (act
// anywhere and the canvas advances) with no cursor to persist, drift, or reset.
//
// Every journeyMilestone is USER-scoped — did THIS user do it — not workspace-scoped
// (dec-4), so a brand-new hire dropped into an already-busy org is still taught
// from the start. The journey is hard-gated and linear: the current step is the
// first step whose completing journeyMilestone the user has not yet met.
//
// Journey-state is a STATE SIGNAL, not an entitlement (dec-10): it reads only the
// user's own rows and touches no billing/entitlement store.

import { and, eq, sql } from "drizzle-orm";
import { db, runWithUserId, type Db } from "../db/connection.js";
import {
  documents,
  decisions,
  usageEvents,
  users,
  acs,
  tasks,
  memexes,
  namespaces,
  testEventLatest,
} from "../db/schema.js";
import { activeJourney, type JourneyDef, type JourneyMilestone } from "../journeys/index.js";

export type { JourneyMilestone } from "../journeys/index.js";

export type JourneyMilestones = Record<JourneyMilestone, boolean>;

// spec-336: the user's captured role placement on the developer/designer/PM triangle.
// Surfaced on the journey state so the Home Canvas can branch the journey by persona
// (builder vs non-builder) entirely UI-side — no is_builder column, no server persona
// port (spec-336 dec-3). Null until the identity step is completed.
export type RoleCoords = { dev: number; design: number; pm: number };

// Per-step attainment — the data a journey progress map renders. Reflects REAL
// state (so the map shows true progress even when an operator is previewing a
// different card). Because steps are independent, a later step can be attained
// while an earlier one is not (non-linear): the map makes that legible.
export interface JourneyStepStatus {
  id: string;
  attained: boolean;
}

export interface JourneyState {
  journeyMilestones: JourneyMilestones;
  // spec-336: the user's captured role placement (null until the identity step is done).
  // The Home Canvas branches the visible step set on this, UI-side.
  roleCoords: RoleCoords | null;
  currentStepId: string;
  steps: JourneyStepStatus[];
}

/** Each step's attainment from real journeyMilestones. The terminal step (no
 * `completedBy`) is attained once every journeyMilestone is met. */
export function stepStatuses(
  journeyMilestones: JourneyMilestones,
  journey: JourneyDef = activeJourney(),
): JourneyStepStatus[] {
  return journey.steps.map((s) => ({
    id: s.id,
    attained:
      s.completedBy === null
        ? journey.steps.every((st) => st.completedBy === null || journeyMilestones[st.completedBy])
        : journeyMilestones[s.completedBy],
  }));
}

/** The user's onboarding journeyMilestones — each a USER-scoped count over the acting
 * user's own rows (dec-4), with handhold demo content excluded (spec-178). */
export async function getUserJourneyMilestones(
  userId: string,
  conn: Db = db,
): Promise<JourneyMilestones> {
  // RLS (spec-199): these counts are USER-scoped and CROSS-memex, so there is no
  // single app.memex_id to set — and /api/me/journey-state runs with none. Under
  // the runtime role `memex_app` the memex-only isolation policy would filter
  // every documents/acs/decisions count to ZERO (the grey-ticks bug). Setting
  // app.user_id activates the additive `*_owner_visibility` SELECT policies
  // (migration 0098), making the user's OWN authored rows visible across every
  // memex (reads only — writes stay memex-gated). Wrapped here so any caller
  // using the default db is correct-by-default; usage_events has no RLS policy.
  return runWithUserId(userId, () => collectUserJourneyMilestones(userId, conn));
}

async function collectUserJourneyMilestones(
  userId: string,
  conn: Db,
): Promise<JourneyMilestones> {
  // identityConfirmed (captured, dec-4): the user completed the identity step —
  // i.e. they placed themselves on the developer/designer/PM triangle. The signal is
  // `role_coords` being set, NOT `identity_confirmed_at`: spec-305 backfilled
  // identity_confirmed_at for every pre-existing user (so they were never force-routed
  // through onboarding), which would light this tick green without the user ever doing
  // the step. role_coords is null for those backfilled users and is written the moment
  // the identity step is completed (placing yourself, or skipping to the centered
  // default), so it faithfully means "I saved my role on the triangle" (spec-307).
  const userRead = conn
    .select({ roleCoords: users.roleCoords })
    .from(users)
    .where(eq(users.id, userId));

  const specAny = conn
    .select({ one: sql<number>`1` })
    .from(documents)
    .where(
      and(
        eq(documents.createdByUserId, userId),
        eq(documents.docType, "spec"),
        eq(documents.isDemo, false),
      ),
    )
    .limit(1);

  // A RESOLVED decision the user authored (dec-8) — not merely created.
  const resolvedDecisionAny = conn
    .select({ one: sql<number>`1` })
    .from(decisions)
    .where(and(eq(decisions.actorUserId, userId), eq(decisions.status, "resolved")))
    .limit(1);

  // An acceptance criterion the user authored (dec-8).
  const acAny = conn
    .select({ one: sql<number>`1` })
    .from(acs)
    .where(eq(acs.actorUserId, userId))
    .limit(1);

  const connectedAny = conn
    .select({ one: sql<number>`1` })
    .from(usageEvents)
    .where(
      and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "mcp.connected")),
    )
    .limit(1);

  // Non-gating (spec-305 dec-7): the user's first MCP tool call drives the
  // connect-agent reward's auto-dismiss; no step gates on it.
  const toolAny = conn
    .select({ one: sql<number>`1` })
    .from(usageEvents)
    .where(
      and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "mcp.tool_called")),
    )
    .limit(1);

  // acVerified (dec-8): one of the user's ACs has a latest test event of 'pass'.
  // Join the AC to its canonical ref (namespace/memex/specs/handle/acs/ac-seq —
  // identical to acs.buildAcRef) and match test_event_latest.subject_ref, the SAME key
  // the AC tab uses, so "green here" means exactly "green in the spec".
  const verifiedAny = conn
    .select({ one: sql<number>`1` })
    .from(acs)
    .innerJoin(documents, eq(acs.briefId, documents.id))
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .innerJoin(
      testEventLatest,
      eq(
        testEventLatest.subjectRef,
        sql`${namespaces.slug} || '/' || ${memexes.slug} || '/specs/' || ${documents.handle} || '/acs/ac-' || ${acs.seq}`,
      ),
    )
    .where(and(eq(acs.actorUserId, userId), eq(testEventLatest.latestStatus, "pass")))
    .limit(1);

  // planGrounded (spec-337 dec-1): the codebase-grounding signal — the user has both
  // broken the work into TASKS and has a TEST behind at least one of their ACs. Two
  // user-scoped, demo-excluded counts, ANDed. Mirrors the existing journeyMilestones (counts
  // over the acting user's own rows; demo content excluded, spec-178).
  //   (1) a task the user authored on a non-demo spec
  const taskAny = conn
    .select({ one: sql<number>`1` })
    .from(tasks)
    .innerJoin(documents, eq(tasks.docId, documents.id))
    .where(and(eq(tasks.actorUserId, userId), eq(documents.isDemo, false)))
    .limit(1);
  //   (2) a test event exists for one of the user's ACs — ANY latest status (a test
  //       was WRITTEN, not necessarily green). Same ac_uid join acVerified uses.
  const acTestAny = conn
    .select({ one: sql<number>`1` })
    .from(acs)
    .innerJoin(documents, eq(acs.briefId, documents.id))
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .innerJoin(
      testEventLatest,
      eq(
        testEventLatest.subjectRef,
        sql`${namespaces.slug} || '/' || ${memexes.slug} || '/specs/' || ${documents.handle} || '/acs/ac-' || ${acs.seq}`,
      ),
    )
    .where(and(eq(acs.actorUserId, userId), eq(documents.isDemo, false)))
    .limit(1);

  // Every journeyMilestone is an "is there at least one" question, so each read stops at
  // its first row (LIMIT 1, not count(*)) — on a large Memex the AC↔test-event joins
  // otherwise count every one of the user's criteria — and they all go out at once:
  // this read runs on every Spec page view (useMcpToolCalled), where each query is a
  // round trip (waves pinned by routes/spec-page-load.perf.test.ts).
  const [
    [userRow],
    hasSpec,
    hasResolvedDecision,
    hasAc,
    mcpConnected,
    mcpToolCalled,
    acVerified,
    hasTask,
    hasAcTest,
  ] = await Promise.all([
    userRead,
    ...[specAny, resolvedDecisionAny, acAny, connectedAny, toolAny, verifiedAny, taskAny, acTestAny].map((q) =>
      q.then((rows) => rows.length > 0),
    ),
  ] as const);

  return {
    identityConfirmed: userRow?.roleCoords != null,
    mcpConnected,
    mcpToolCalled,
    hasSpec,
    hasResolvedDecision,
    hasAc,
    acVerified,
    planGrounded: hasTask && hasAcTest,
  };
}

/** Derive the current step from real journeyMilestones (dec-3): the first step whose
 * completing journeyMilestone is unmet. Hard-gated + linear, so a later step never
 * appears before its predecessor's journeyMilestone is reached. */
export function deriveCurrentStep(
  journeyMilestones: JourneyMilestones,
  journey: JourneyDef = activeJourney(),
): string {
  for (const step of journey.steps) {
    if (step.completedBy === null) return step.id; // terminal, all journeyMilestones met
    if (!journeyMilestones[step.completedBy]) return step.id;
  }
  return journey.steps[journey.steps.length - 1].id;
}

export async function getUserJourneyState(
  userId: string,
  conn: Db = db,
): Promise<JourneyState> {
  // spec-336: surface the captured role placement so the Home Canvas can branch the
  // journey by persona UI-side. Read under the acting user's RLS context, like the
  // journeyMilestones (the same owner-visibility seam the counts rely on) — and
  // alongside them, not after.
  const [journeyMilestones, roleCoords] = await Promise.all([
    getUserJourneyMilestones(userId, conn),
    runWithUserId(userId, async () => {
      const [row] = await conn
        .select({ roleCoords: users.roleCoords })
        .from(users)
        .where(eq(users.id, userId));
      return row?.roleCoords ?? null;
    }),
  ]);
  const journey = activeJourney();
  return {
    journeyMilestones,
    roleCoords,
    currentStepId: deriveCurrentStep(journeyMilestones, journey),
    steps: stepStatuses(journeyMilestones, journey),
  };
}

export function isValidStepId(
  id: string,
  journey: JourneyDef = activeJourney(),
): boolean {
  return journey.steps.some((s) => s.id === id);
}
