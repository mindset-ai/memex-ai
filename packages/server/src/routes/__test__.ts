// Test-only HTTP endpoints — mounted ONLY when MEMEX_ANTHROPIC_FAKE=1 is set. Lets an
// out-of-process test runner (Playwright) drive the Anthropic fake queue over HTTP.
//
// Never mount this in production. The env-flag check in app.ts is the only gate.

import { Hono } from "hono";
import { z } from "zod/v4";
// spec-566 t-11 — the real supersession verb, so a seeded proposal carries the
// shape the accept parses and the done-gate reads.
import {
  proposeAcSupersession,
  acceptAcSupersession,
} from "../services/ac-supersession.js";
import { eq, and, asc, gte, inArray, isNull, or } from "drizzle-orm";
import { compareBoardOrder } from "@memex/shared";
import {
  clearFakeQueue,
  enqueueFakeResponse,
  peekFakeQueueLength,
  type QueuedFakeResponse,
} from "../agent/anthropic-fake.js";
import { db, runWithMemexId } from "../db/connection.js";
import { initialiseCutDownFeatures, recordFirstVerifiedAc } from "../services/memex-features.js";
import { unsubscribeUrl } from "../services/email/unsubscribe-token.js";
import { isLifecycleEmailUnsubscribed, setAvatar } from "../services/users.js";
import {
  users,
  namespaces,
  memexes,
  orgMemberships,
  orgs,
  documents,
  decisions,
  whatsNewEntries,
} from "../db/schema.js";
import {
  getUserByEmail,
  upsertUserByEmail,
  updateUserProfile,
  markEmailVerified,
  createUserWithPassword,
} from "../services/users.js";
import {
  ensureUserNamespace,
  ensurePersonalWorkspace,
  provisionUserMemex,
} from "../services/user-namespaces.js";
import { safeDestination } from "../services/new-experience.js";
import { signupExperience } from "../services/workspace-setup.js";
import { createDocDraft, updateDocStatus, archiveDoc } from "../services/documents.js";
import { supersedeSpec } from "../services/supersession.js";
import { markNarrativeConsolidated } from "../services/narrative.js";
import { publishEntry } from "../services/whats-new.js";
import { createDecision, resolveDecision } from "../services/decisions.js";
import { hashPassword } from "../services/passwords.js";
import { issueAuthToken } from "../services/auth-tokens.js";
import { mutate } from "../services/mutate.js";
import { createOrgWithMemexForUser } from "../services/__test__/seed-org.js";
import {
  mintEmissionKey,
  mintEphemeralEmissionKey,
  resolveMemexId,
} from "../services/emission-keys.js";
import { updateOrgSettings } from "../services/orgs.js";
import { createInviteToken } from "../services/invite-tokens.js";
import { createDomainVerificationToken } from "../services/domain-verification.js";
import { upsertVerifiedDomain } from "../services/verified-domains.js";
// spec-172 t-5: additive seed/read surface for the retained journeys (5, 11, 12).
import { createTask } from "../services/tasks.js";
// spec-423 t-8 journey — seed a facet vocabulary + a balloted task/decision so the
// journey can assert the facet pills render.
import { ownerForMemex } from "../services/shared/memex-ownership.js";
import { seedDefaultFacetsForOwner } from "../services/default-facets.js";
import { vocabForMemex } from "../services/facet-vocab.js";
import { castTaskBallot, castDecisionBallot } from "../services/facet-ballot.js";
// spec-188 t-5: seed surface for the verify-phase journey (ACs, issues,
// test-event emissions for the acceptance-precedence path).
import { createAc, buildAcRef } from "../services/acs.js";
import { createIssue } from "../services/issues.js";
import { testEvents, usageEvents, userAttributions } from "../db/schema.js";
import { applyEmissionToSummary } from "../services/test-event-latest.js";
import { applyEmissionToRollup } from "../services/test-run-daily.js";
import { createExecutionPlan } from "../services/execution_plans.js";
import { addTaskComment, addComment, addDecisionComment, addAnchoredComment } from "../services/comments.js";
// spec-320 t-5: seed comment @-mentions + assignment through the real services so
// spec-315's "where you're needed" home journey can build and verify in parallel.
import { addMentions, assignComment } from "../services/comment-mentions.js";
import { createShareToken, listShareTokensForDoc } from "../services/share-tokens.js";
import { addSection } from "../services/sections.js";
import { addClausesToSection } from "../services/clauses.js";
import { proposeStandardChange } from "../services/standards.js";
import { applyTagStrings, removeTagFromDoc } from "../services/tags.js";
import { listAssignees, assign } from "../services/doc-assignees.js";
import {
  updateMemexVisibility,
  setFeaturedDemo,
  applyMilestoneSettings,
  MilestoneSettingsClashError,
} from "../services/memexes.js";
import { disableMembership } from "../services/org-memberships.js";
import { persistEvent } from "../services/activity-log.js";
// spec-448 t-12: seed a version cut attributed to an actor OTHER than the
// caller's own browser session — backs the catch-up-on-reopen journey (see
// below).
import { cutVersion, CARRY_FORWARD_CLASSES } from "../services/versioning.js";
// spec-590 t-18: milestone seeding for journeys A and B, through the milestone service.
import {
  MILESTONE_REFERENCE_KINDS,
  REFERENCE_LIMITS,
  addMilestoneAc,
  createMilestone,
  getMilestone,
  listMilestones,
  rankMilestone,
  readBurnup,
  reorderMilestoneSpecs,
  startMilestone,
  updateMilestone,
  type MilestoneAcWritten,
  // spec-591 t-9: sign-off and Done seeding (journeys C and D, the Done tab).
  MILESTONES_DISABLED_CODE,
  MILESTONES_DISABLED_MESSAGE,
  changeMilestoneStage,
  editMilestoneAcEvidence,
  getMarkDoneCheck,
  milestonesEnabled,
  setMilestoneAcAcceptance,
  settleIssue,
  settleLeftoverSpec,
} from "../services/milestones/index.js";
import { pauseSpec } from "../services/spec-pause.js";
import type { MilestoneStage } from "@memex/shared";
// The milestone service's own field validators, run by /seed-milestone BEFORE its first
// write (std-53: validation hoisted above the write, never wrapped).
import {
  validateReferences,
  validateStatement,
  validateTargetDate,
  validateTitle,
} from "../services/milestones/input.js";

const contentBlockSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("tool_use"),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
  }),
]);

const queueSchema = z.object({
  textDeltas: z.array(z.string()),
  content: z.array(contentBlockSchema),
  stopReason: z.enum(["end_turn", "tool_use", "max_tokens", "stop_sequence"]),
  deltaDelayMs: z.number().int().nonnegative().optional(),
});

export const testOnlyRouter = new Hono();

testOnlyRouter.post("/anthropic-queue", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = queueSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid request", details: parsed.error.issues },
      400
    );
  }
  enqueueFakeResponse(parsed.data as QueuedFakeResponse);
  return c.json({ ok: true, queueLength: peekFakeQueueLength() });
});

testOnlyRouter.delete("/anthropic-queue", (c) => {
  clearFakeQueue();
  return c.json({ ok: true });
});

testOnlyRouter.get("/anthropic-queue", (c) =>
  c.json({ queueLength: peekFakeQueueLength() })
);

// ── e2e seed / read / cleanup surface (spec-172 dec-2) ───────────────────────
// The Playwright suite drives these over HTTP instead of writing raw SQL to the
// DB. Every mutation goes through the server's real services, so seeded rows
// emit on the unified bus [per std-8] and schema drift breaks the SERVER build
// loudly rather than rotting silently in the ui package (the failure mode that
// motivated the rebuild). Read-side and cleanup go through the same surface so
// no residual SQL lives in the e2e package.

// Resolve a user's personal memex (by email) → the slugs the path-based URL
// helpers build `/<ns>/<mx>/...` from, plus the memex id for seeding. Mirrors
// the old getPersonalMemexByEmail raw-SQL join, but reads the live schema.
testOnlyRouter.get("/personal-memex", async (c) => {
  const email = c.req.query("email");
  if (!email) return c.json({ error: "email query param required" }, 400);

  const user = await getUserByEmail(email);
  if (!user?.namespaceId) return c.json({ memex: null });

  const ns = await db.query.namespaces.findFirst({
    where: eq(namespaces.id, user.namespaceId),
  });
  if (!ns) return c.json({ memex: null });

  const mx = await db.query.memexes.findFirst({
    where: eq(memexes.namespaceId, ns.id),
  });
  if (!mx) return c.json({ memex: null });

  return c.json({
    memex: { memexId: mx.id, namespaceSlug: ns.slug, memexSlug: mx.slug },
  });
});

// Ensure a user exists (upsert + lazy namespace/memex), used by globalSetup and
// the per-test fixture to guarantee dev@memex.ai is provisioned on a cold DB.
testOnlyRouter.post("/ensure-user", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email() }).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const user = await upsertUserByEmail(parsed.data.email);
  if (!user.namespaceId) await ensureUserNamespace(user.id);
  return c.json({ ok: true, userId: user.id });
});

// Set (or clear) a user's display name. A non-empty name goes through
// updateUserProfile so the mutation emits on the bus [per std-8]; clearing the
// name (the onboarding journey's precondition) is a direct nulling because
// updateUserProfile rejects empty input by design.
const userNameSchema = z.object({
  email: z.string().email(),
  name: z.string().nullable(),
});
testOnlyRouter.post("/user-name", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = userNameSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { email, name } = parsed.data;
  const user = await getUserByEmail(email);
  if (!user) return c.json({ error: `User ${email} not found` }, 404);

  if (name === null || name.trim() === "") {
    await db
      .update(users)
      .set({ name: null, updatedAt: new Date() })
      .where(eq(users.id, user.id));
  } else {
    await updateUserProfile(user.id, { name });
  }
  return c.json({ ok: true });
});

// spec-574: set (or clear, with nulls) a user's avatar letters and colour, through the
// same setAvatar the profile route uses. The e2e fixture calls this with nulls before
// every test so a journey that chose an avatar for the shared dev user cannot leak it
// into journeys that read the dev user's initials.
const userAvatarSchema = z.object({
  email: z.string().email(),
  avatarLabel: z.string().nullable(),
  avatarColor: z.string().nullable(),
});
testOnlyRouter.post("/user-avatar", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = userAvatarSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { email, avatarLabel, avatarColor } = parsed.data;
  const user = await getUserByEmail(email);
  if (!user) return c.json({ error: `User ${email} not found` }, 404);
  await setAvatar(user.id, { avatarLabel, avatarColor });
  return c.json({ ok: true });
});

// spec-507 + spec-508: the /video-welcomed and /onboarding-greeted test surfaces are
// gone along with the first-run gates (welcome video, voice greeting) they suppressed.
// A helper that silently suppresses nothing is worse than no helper, so neither is kept.

// spec-305/307 — set/clear a user's identity state. needsOnboarding keys off
// identity_confirmed_at; the journey identity journeyMilestone keys off role_coords (spec-307:
// did the user place themselves on the triangle). Confirm/un-confirm sets/clears BOTH so
// they stay in lock-step — the onboarding journey un-confirms the dev user to land on the
// welcome step, and the fixture re-confirms afterwards so it can't leak into other journeys.
const identityConfirmedSchema = z.object({
  email: z.string().email(),
  confirmed: z.boolean(),
});
testOnlyRouter.post("/identity-confirmed", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = identityConfirmedSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { email, confirmed } = parsed.data;
  const user = await getUserByEmail(email);
  if (!user) return c.json({ error: `User ${email} not found` }, 404);
  await db
    .update(users)
    .set({
      identityConfirmedAt: confirmed ? new Date() : null,
      roleCoords: confirmed ? { dev: 0.34, design: 0.33, pm: 0.33 } : null,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));
  return c.json({ ok: true });
});

// Seed a Spec (documents row + first section) into a memex through the real
// createDocDraft service — so the bus emits a `document created` and the
// SSE-reactive UI sees it like any real Spec. The service mints the handle
// (`spec-N`); we return both the docId (for cleanup) and the handle (for the
// canonical path the journey navigates to).
const seedSpecSchema = z.object({
  memexId: z.string().uuid(),
  title: z.string(),
  purpose: z.string().optional(),
  createdByUserId: z.string().uuid().optional(),
  // spec-421: seed a DEMO spec (isDemo=true) so journeys can assert that demo specs
  // (spec-178 seeds 5 per Memex) do NOT count toward the hasSpec journeyMilestone / landing.
  isDemo: z.boolean().optional(),
});
// spec-515 t-10 / ac-2 — the one-click unsubscribe journey needs the real
// unsubscribe URL, and a Playwright test cannot mint it: the token is an HMAC over
// the userId signed with a server-side secret (services/email/unsubscribe-token.ts).
// Handing the URL out here is what lets the journey exercise the SAME link a mail
// client would follow, instead of a hand-rolled approximation that could pass while
// the real link stays broken — which is exactly the defect spec-515 is fixing.
const unsubscribeUrlSchema = z.object({ email: z.string() });
testOnlyRouter.post("/unsubscribe-url", async (c) => {
  const parsed = unsubscribeUrlSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ error: `User ${parsed.data.email} not found` }, 404);
  return c.json({ url: unsubscribeUrl(user.id) });
});

// The suppression state the unsubscribe is supposed to produce — the same column the
// pre-send gate reads (isLifecycleEmailUnsubscribed, consumed by sendLifecycleEmail at
// services/email/lifecycle-send.ts:38). Read through the service, not the column, so
// the journey asserts what the SEND PATH will see rather than a schema detail.
const unsubscribedStateSchema = z.object({ email: z.string() });
testOnlyRouter.post("/lifecycle-unsubscribed", async (c) => {
  const parsed = unsubscribedStateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ error: `User ${parsed.data.email} not found` }, 404);
  return c.json({ unsubscribed: await isLifecycleEmailUnsubscribed(user.id) });
});

testOnlyRouter.post("/seed-spec", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedSpecSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, title, purpose = "Seeded purpose.", createdByUserId, isDemo } = parsed.data;
  const result = await createDocDraft(
    memexId,
    title,
    purpose,
    "spec",
    undefined,
    isDemo ? { isDemo: true } : undefined,
    createdByUserId,
  );
  // The first (overview/purpose) section id — handy for journeys that mutate a
  // section over the API (e.g. the reactivity round-trips in journey-16).
  return c.json({ docId: result.id, handle: result.handle, sectionId: result.sections[0]?.id ?? null });
});

// spec-200 t-3/journey-22: seed a published What's New entry into the global feed
// (the env-gated equivalent of the deploy-time generation step). Idempotent on
// sourceSpecRef, like the real generation path.
const seedWhatsNewSchema = z.object({
  sourceSpecRef: z.string(),
  sourceSpecHandle: z.string(),
  title: z.string(),
  whatText: z.string(),
  whyText: z.string(),
  // spec-439 t-3: optional override so e2e tests can backdate entries to
  // before a fresh user's createdAt, which defaults to now() in the schema.
  publishedAt: z.string().datetime().optional(),
});
testOnlyRouter.post("/seed-whats-new", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedWhatsNewSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { publishedAt, ...entryFields } = parsed.data;
  const entry = await publishEntry(
    entryFields,
    publishedAt ? { publishedAt: new Date(publishedAt) } : undefined,
  );
  return c.json({ id: entry?.id ?? null });
});

// spec-200 journey-22: clear the global What's New feed so a seeded entry can't
// leak into other journeys (the feed is global, and each test gets a fresh
// browser context with no dismiss marker → the ribbon would otherwise show
// everywhere). Test-only truncate.
testOnlyRouter.delete("/whats-new", async (c) => {
  await db.delete(whatsNewEntries);
  return c.json({ ok: true });
});

// Hard-delete a seeded doc (cascades to its sections via the FK). Used by the
// per-test afterEach so the dev memex is left clean between runs. Wrapped in
// mutate() so the deletion emits on the bus [per std-8].
testOnlyRouter.delete("/doc/:id", async (c) => {
  const docId = c.req.param("id");
  const existing = await db.query.documents.findFirst({
    where: eq(documents.id, docId),
  });
  if (!existing) return c.json({ ok: true, deleted: false });

  await mutate(
    {},
    { memexId: existing.memexId, docId, entity: "document", action: "deleted" },
    async () => {
      await db.delete(documents).where(eq(documents.id, docId));
      return {};
    },
  );
  return c.json({ ok: true, deleted: true });
});

// Reset a user's team-membership state — drops every org membership so a stale
// row from a prior run can't alter the switcher/router. The user's personal
// namespace is untouched (it is not an org membership). The schema-current
// equivalent of the old clearMembershipsForEmail.
testOnlyRouter.post("/clear-org-memberships", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email() }).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ ok: true, cleared: 0 });
  const deleted = await db
    .delete(orgMemberships)
    .where(eq(orgMemberships.userId, user.id))
    .returning();
  return c.json({ ok: true, cleared: deleted.length });
});

// spec-421: delete every NON-DEMO spec a user authored, so the per-test dev baseline
// starts with hasSpec=false. The first-load landing now routes by the hasSpec journeyMilestone
// (spec-421 dec-5), so a real spec leaked by an earlier journey would otherwise send the
// shared dev user to the Specs board where a journey expects /home. Demo specs (spec-178)
// are left intact — they never count toward hasSpec.
testOnlyRouter.post("/clear-user-specs", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email() }).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ ok: true, cleared: 0 });
  const deleted = await db
    .delete(documents)
    .where(
      and(
        eq(documents.createdByUserId, user.id),
        eq(documents.docType, "spec"),
        eq(documents.isDemo, false),
      ),
    )
    .returning();
  return c.json({ ok: true, cleared: deleted.length });
});

// Tear down a namespace (and everything under it) that a test created. Accepts
// a namespace slug; deletes memexes → org memberships → orgs → the namespace,
// breaking the namespace↔org owner cycle first. Best-effort cleanup surface for
// the per-test resource tracker.
testOnlyRouter.post("/cleanup", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z
    .object({
      namespaceSlugs: z.array(z.string()).optional(),
      docIds: z.array(z.string().uuid()).optional(),
    })
    .safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { namespaceSlugs = [], docIds = [] } = parsed.data;

  for (const docId of docIds) {
    await db.delete(documents).where(eq(documents.id, docId));
  }

  for (const slug of namespaceSlugs) {
    const ns = await db.query.namespaces.findFirst({
      where: eq(namespaces.slug, slug),
    });
    if (!ns) continue;
    const memexIds = (
      await db.select({ id: memexes.id }).from(memexes).where(eq(memexes.namespaceId, ns.id))
    ).map((r) => r.id);
    for (const mxId of memexIds) {
      await db.delete(documents).where(eq(documents.memexId, mxId));
    }
    const orgIds = (
      await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.namespaceId, ns.id))
    ).map((r) => r.id);
    for (const orgId of orgIds) {
      await db.delete(orgMemberships).where(eq(orgMemberships.orgId, orgId));
    }
    await db.delete(memexes).where(eq(memexes.namespaceId, ns.id));
    // Break the namespace↔org owner cycle before deleting orgs.
    await db.update(namespaces).set({ ownerOrgId: null }).where(eq(namespaces.id, ns.id));
    await db.delete(orgs).where(eq(orgs.namespaceId, ns.id));
    await db.delete(namespaces).where(eq(namespaces.id, ns.id));
  }

  return c.json({ ok: true });
});

// Resolve a memex id from a (namespaceSlug, memexSlug) pair — the lifecycle-
// spine journey (t-7 / ac-13) creates its org + memex through the real UI, which
// only hands back slugs, but seed-spec / seed-open-decision are keyed by memexId.
// This is the slug→id lookup that bridges the two (no email key, unlike
// /personal-memex). Reads the live schema; returns null when either slug misses.
testOnlyRouter.get("/resolve-memex", async (c) => {
  const namespaceSlug = c.req.query("namespaceSlug");
  const memexSlug = c.req.query("memexSlug");
  if (!namespaceSlug || !memexSlug) {
    return c.json({ error: "namespaceSlug and memexSlug query params required" }, 400);
  }
  const ns = await db.query.namespaces.findFirst({
    where: eq(namespaces.slug, namespaceSlug),
  });
  if (!ns) return c.json({ memexId: null });
  const mx = await db.query.memexes.findFirst({
    where: and(eq(memexes.namespaceId, ns.id), eq(memexes.slug, memexSlug)),
  });
  return c.json({ memexId: mx?.id ?? null });
});

// Seed an OPEN decision (with structured options) onto a doc through the real
// createDecision service — so the bus emits `decision created` and the
// SSE-reactive DecisionPanel sees it like any agent-proposed-then-approved
// decision. createDecision writes status='open' but leaves `options` null; the
// DecisionPanel's resolve flow (open-option-N → decision-resolve →
// open-resolution-text → open-resolve-confirm) needs options to render the
// radio set, so we set the jsonb column directly after the service call. This
// is the lifecycle-spine journey's (t-7 / ac-13) "author + resolve a decision"
// precondition: candidate→approve is already covered by retained journey-14, so
// the spine seeds an OPEN decision and drives only the resolve half through the
// real UI.
const seedDecisionSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  title: z.string(),
  context: z.string().optional(),
  options: z
    .array(z.object({ label: z.string(), trade_offs: z.string().optional() }))
    .min(2),
  // spec-583 t-13: resolve it through the real service — a decision on another Spec
  // can supersede a criterion only once it is resolved (dec-6 point 2).
  resolution: z.string().optional(),
});
testOnlyRouter.post("/seed-open-decision", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, title, context, options } = parsed.data;
  const decision = await createDecision(memexId, docId, title, context, "human");
  // createDecision intentionally leaves options null (the direct/human path);
  // the candidate path populates them. Set them here so the open-decision
  // resolve UI has a radio set to pick from.
  await db
    .update(decisions)
    .set({ options })
    .where(eq(decisions.id, decision.id));
  if (parsed.data.resolution) await resolveDecision(memexId, decision.id, parsed.data.resolution);
  return c.json({ decisionId: decision.id, seq: decision.seq });
});

// spec-423 t-8 (dec-7) — seed a complete facet scenario for the pills journey: the
// owner's default facet vocabulary, a spec in build, and a task + a decision that each
// carry a cast ballot marking one facet true. Returns the spec handle + the facet key
// the pills should display.
const seedFacetScenarioSchema = z.object({
  memexId: z.string(),
  // spec-498 (dec-7): resolve the balloted decision through the real service so
  // the Brain journey's decision appears under the graph's resolved default.
  resolve: z.boolean().optional(),
});
testOnlyRouter.post("/seed-facet-scenario", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedFacetScenarioSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, resolve } = parsed.data;

  const owner = await ownerForMemex(memexId);
  if (!owner) return c.json({ error: "no owner for memex" }, 400);
  await seedDefaultFacetsForOwner(owner);
  const vocab = await vocabForMemex(memexId);
  const chosen = vocab[0].key;
  // A COMPLETE ballot: one facet true, the rest false.
  const verdict: Record<string, boolean> = {};
  for (const f of vocab) verdict[f.key] = f.key === chosen;
  const ballot = { verdict, none: false };

  const spec = await createDocDraft(memexId, "Facet Pills Spec", "Seeded for the pills journey.", "spec", undefined, undefined);
  await updateDocStatus(memexId, spec.id, "build", {
    source: "rest",
    // std-32: a seeded write is still an attributed write.
    ctx: { channel: "server", actorName: "e2e-seed" },
  });
  const task = await createTask(memexId, spec.id, "Harden the auth guard", "Seeded balloted task.", undefined, undefined, {});
  await castTaskBallot(memexId, spec.id, task.id, ballot, {});
  const decision = await createDecision(memexId, spec.id, "A balloted decision", undefined, "human");
  await castDecisionBallot(memexId, spec.id, decision.id, ballot, {});
  // spec-498 (dec-7): optionally resolve through the real service, so the
  // decision passes the knowledge graph's resolved default filter.
  if (resolve) {
    await resolveDecision(memexId, decision.id, "Resolved while seeding the scenario.");
  }

  // spec-498 (dec-4): the Brain journey links a drift comment to this decision
  // and asserts its node/deep-link, so the ids it already owns are returned.
  return c.json({ specHandle: spec.handle, facetKey: chosen, decisionId: decision.id, decisionSeq: decision.seq });
});

// Real native-auth signup [per std-13] that ALSO returns the raw email-
// verification token. The production signup handler (routes/auth/password.ts)
// emails the raw token and the auth_tokens table persists only its sha256 HASH
// (services/auth-tokens.ts) — so a test reading the table can never recover the
// raw token. This endpoint runs the same createUserWithPassword + issueAuthToken
// path the real handler does, but hands the raw token straight back to the test
// runner instead of to Postmark — Postmark is never contacted. It is the seam
// the lifecycle-spine journey's (t-7 / ac-13) signup leg needs.
//
// ⚠ BLOCKER (spec-172 t-7): this endpoint provisions the signed-up user and the
// raw token, but the journey still cannot AUTHENTICATE as that user. In the e2e
// stack GOOGLE_CLIENT_ID is unset → isDevMode() is true → session.ts's
// resolveBearerUser() short-circuits to dev@memex.ai BEFORE reading the
// Authorization header, shadowing any native-auth JWT the new user holds. The
// signup→verify→onboard arc is unrunnable as the new user without a server
// change (e.g. honour a presented session JWT even in dev mode). See t-7's
// returned blocker.
const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  destination: z.string().optional(),
});
// spec-633: turns an account into one last seen `days` ago, verified, named and with its
// Personal Memex seeded, so a journey can sign in as someone coming back. spec-649: the
// account is also made unclassified, as every account that predates spec-629 is; a signup
// is classified at once now that the release switch is gone.
testOnlyRouter.post("/make-dormant", async (c) => {
  const parsed = z
    .object({ email: z.string().email(), days: z.number().int().min(0) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ error: "User not found" }, 404);
  const { memexId } = await provisionUserMemex(user.id);
  await markEmailVerified(user.id);
  const at = new Date(Date.now() - parsed.data.days * 24 * 60 * 60 * 1000);
  await db
    .update(users)
    .set({ name: "Dormant User", identityConfirmedAt: at, createdAt: at, experience: null })
    .where(eq(users.id, user.id));
  await db.update(usageEvents).set({ occurredAt: at }).where(eq(usageEvents.actorUserId, user.id));
  return c.json({ userId: user.id, memexId });
});

testOnlyRouter.post("/signup-with-token", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = signupSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { email, password, destination } = parsed.data;
  const passwordHash = await hashPassword(password);
  const user = await createUserWithPassword({
    email,
    passwordHash,
    experience: await signupExperience(safeDestination(destination)),
  });
  await ensurePersonalWorkspace(user);
  const issued = await issueAuthToken({
    purpose: "email_verification",
    email: user.email,
    userId: user.id,
  });
  return c.json({ userId: user.id, verificationToken: issued.raw });
});

// spec-632: a raw verification token for an account the journey signed up through the
// real form, whose emailed token the test runner cannot read.
testOnlyRouter.post("/issue-verification-token", async (c) => {
  const parsed = z.object({ email: z.string().email() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ error: "User not found" }, 404);
  const issued = await issueAuthToken({ purpose: "email_verification", email: user.email, userId: user.id });
  return c.json({ verificationToken: issued.raw });
});

// ── tenancy seed surface (spec-172 t-6 / ac-5) ───────────────────────────────
// The tenancy journeys (org creation, invites, domains + auto-grouping,
// switching, member management, domain conflict) need to provision orgs,
// memberships, invite/verification tokens and verified domains WITHOUT touching
// Postmark or raw SQL. Each handler calls a real service (or the test-only
// seed-org helper, which itself calls createOrgForUser/createOrgWithOwner), so
// seeded rows are schema-current and (where the service emits) land on the bus
// [per std-8]. The verification-token read endpoint is the deliberate stand-in
// for the email a real user would receive — Postmark is never contacted.

// Mark a user's email verified — the precondition for creating an org
// (createOrgForUser rejects unverified users; the CreateOrgDialog gates the form
// on session.user.emailVerified). The dev-user bypass mints the dev user without
// emailVerifiedAt, so the org-creation journey calls this first.
// spec-632: the usage events a user produced, oldest first, plus the identifier-less
// pre-signup rows since `since`. The evidence chain's first link, read without raw SQL.
testOnlyRouter.get("/usage-events", async (c) => {
  const parsed = z
    .object({ email: z.string().email(), since: z.string().datetime() })
    .safeParse({ email: c.req.query("email"), since: c.req.query("since") });
  if (!parsed.success) return c.json({ error: "email and since are required" }, 400);
  const user = await getUserByEmail(parsed.data.email);
  const since = new Date(parsed.data.since);
  const rows = await db
    .select({
      name: usageEvents.name,
      props: usageEvents.props,
      experienceGroup: usageEvents.experienceGroup,
      actorUserId: usageEvents.actorUserId,
      occurredAt: usageEvents.occurredAt,
    })
    .from(usageEvents)
    .where(
      and(
        gte(usageEvents.occurredAt, since),
        user
          ? or(isNull(usageEvents.actorUserId), eq(usageEvents.actorUserId, user.id))
          : isNull(usageEvents.actorUserId),
      ),
    )
    .orderBy(asc(usageEvents.occurredAt))
    .limit(500);
  const attribution = user
    ? await db.query.userAttributions.findFirst({ where: eq(userAttributions.userId, user.id) })
    : undefined;
  return c.json({
    userId: user?.id ?? null,
    events: rows,
    source: attribution
      ? { utmSource: attribution.utmSource, utmCampaign: attribution.utmCampaign, capturedVia: attribution.capturedVia }
      : null,
  });
});

testOnlyRouter.post("/mark-email-verified", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email() }).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ error: `User ${parsed.data.email} not found` }, 404);
  await markEmailVerified(user.id);
  return c.json({ ok: true });
});

// Seed an Org + a default Memex with the named user as administrator. Backs the
// invites / settings / member-management / switching / conflict journeys, which
// need an org where the actor is already an admin (the org-creation journey
// itself drives the real CreateOrgForm instead). Returns the slugs the
// path-based URL helpers build `/<ns>/<mx>/...` from, plus the org/memex ids.
const seedOrgSchema = z.object({
  ownerEmail: z.string().email(),
  slug: z.string(),
  name: z.string().optional(),
  memexSlug: z.string().optional(),
  memexName: z.string().optional(),
});
testOnlyRouter.post("/seed-org", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedOrgSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const owner = await getUserByEmail(parsed.data.ownerEmail);
  if (!owner) return c.json({ error: `User ${parsed.data.ownerEmail} not found` }, 404);
  const seeded = await createOrgWithMemexForUser({
    slug: parsed.data.slug,
    name: parsed.data.name,
    userId: owner.id,
    memexSlug: parsed.data.memexSlug,
    memexName: parsed.data.memexName,
  });
  return c.json({
    orgId: seeded.org.id,
    namespaceSlug: seeded.namespace.slug,
    memexSlug: seeded.memex.slug,
    memexId: seeded.memex.id,
  });
});

// spec-630: put a seeded Memex into the cut-down state and drive its first-run milestones
// through the real services, so the bus and the live sidebar behave as they do in use.
const memexFeaturesSchema = z.object({
  memexId: z.string().uuid(),
  op: z.enum(["cut-down", "agent-document", "verified-ac"]),
});
testOnlyRouter.post("/memex-features", async (c) => {
  const parsed = memexFeaturesSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, op } = parsed.data;
  if (op === "cut-down") await initialiseCutDownFeatures(memexId, { channel: "server" });
  if (op === "verified-ac") await recordFirstVerifiedAc(memexId, { channel: "server" });
  if (op === "agent-document") {
    await runWithMemexId(memexId, () =>
      createDocDraft(memexId, "Written by the agent", "Why", "spec", undefined, undefined, undefined, {
        channel: "mcp",
        actorName: "e2e-agent",
      }),
    );
  }
  return c.json({ ok: true });
});

// spec-171 t-20 (ac-2): put a seeded org on a PAID Stripe tier so the
// Settings > Org > Billing seat-change UI renders (BillingTab gates the
// seat-change section on tier ∈ {premium, enterprise}; orgs.ts resolves tier to
// "free" unless BOTH stripeCustomerId AND planTier are set). The seat-change
// journey (journey-43) intercepts the preview GET and the seat-update PATCH at
// the browser, so no real Stripe call is made and stripeSubscriptionId is not
// required to render — it's optional here only for completeness. planTier is
// constrained to the same values the orgs_plan_tier_valid CHECK allows so a typo
// can't 500 past it; stripeCustomerId must be unique per the table constraint, so
// callers mint a unique `cus_test_<slug>`.
const setOrgBillingSchema = z.object({
  orgId: z.string().uuid(),
  stripeCustomerId: z.string().min(1),
  planTier: z.enum(["premium", "enterprise", "self-hosted-enterprise"]),
  seatsPurchased: z.number().int().min(1).optional(),
  stripeSubscriptionId: z.string().min(1).optional(),
});
testOnlyRouter.post("/set-org-billing", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = setOrgBillingSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { orgId, stripeCustomerId, planTier, seatsPurchased, stripeSubscriptionId } = parsed.data;
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) return c.json({ error: `Org ${orgId} not found` }, 404);
  await db
    .update(orgs)
    .set({
      stripeCustomerId,
      planTier,
      ...(seatsPurchased !== undefined ? { seatsPurchased } : {}),
      ...(stripeSubscriptionId !== undefined ? { stripeSubscriptionId } : {}),
    })
    .where(eq(orgs.id, orgId));
  return c.json({ ok: true });
});

// Add a member to an org (role/status default to active member). Backs the
// member-management + last-admin journeys (seed a peer user to promote/demote/
// remove) and the multi-org switching journey (put the actor in a second org).
const orgAddMemberSchema = z.object({
  orgId: z.string().uuid(),
  email: z.string().email(),
  role: z.enum(["member", "administrator"]).optional(),
  status: z.enum(["active", "disabled"]).optional(),
});
testOnlyRouter.post("/org-add-member", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = orgAddMemberSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const user = await getUserByEmail(parsed.data.email);
  if (!user) return c.json({ error: `User ${parsed.data.email} not found` }, 404);
  await db
    .insert(orgMemberships)
    .values({
      userId: user.id,
      orgId: parsed.data.orgId,
      role: parsed.data.role ?? "member",
      status: parsed.data.status ?? "active",
    })
    .onConflictDoNothing();
  return c.json({ ok: true, userId: user.id });
});

// Add a claimed email domain to an org (without verifying it). Backs the
// domain-conflict journey's losing side, where the second org must already claim
// the domain before its verify attempt 409s. Goes through updateOrgSettings so
// the change emits on the bus [per std-8].
const orgAddDomainSchema = z.object({
  orgId: z.string().uuid(),
  domain: z.string(),
});
testOnlyRouter.post("/org-add-domain", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = orgAddDomainSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const org = await db.query.orgs.findFirst({
    where: eq(orgs.id, parsed.data.orgId),
  });
  if (!org) return c.json({ error: `Org ${parsed.data.orgId} not found` }, 404);
  const existing = (org.emailDomains as unknown[]).map((d) => String(d));
  await updateOrgSettings(parsed.data.orgId, {
    emailDomains: [...existing, parsed.data.domain.trim().toLowerCase()],
  });
  return c.json({ ok: true });
});

// Mint an invite token for an org and return the raw token — the stand-in for
// the invite URL an admin would copy. Backs the invite-accept journey's accept
// step (navigate /invite/:token). createInviteToken is silent-allowed per
// std-8 §6; consumption fires org_membership.created.
testOnlyRouter.post("/create-invite", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ orgId: z.string().uuid() }).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const invite = await createInviteToken(parsed.data.orgId);
  return c.json({ token: invite.token, inviteId: invite.id });
});

// Mint a domain-verification token for an org's claimed domain and return the
// raw token — the deliberate stand-in for the email a postmaster@ recipient
// would receive (Postmark is never hit). Backs the domain-verification journey's
// VerifyDomain click-to-POST step (navigate /verify-domain/:token).
const createDomainVerificationSchema = z.object({
  orgId: z.string().uuid(),
  domain: z.string(),
});
testOnlyRouter.post("/create-domain-verification", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createDomainVerificationSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const created = await createDomainVerificationToken(
    parsed.data.orgId,
    parsed.data.domain,
  );
  return c.json({ token: created.token });
});

// Directly verify a domain for an org (server-side, no email round-trip). Backs
// the domain-conflict journey's WINNING side — pre-verify the domain for org A
// so org B's later verify attempt surfaces the 409. upsertVerifiedDomain throws
// ConflictError on a cross-org claim, mirroring the production guard.
const verifyDomainSchema = z.object({
  orgId: z.string().uuid(),
  domain: z.string(),
});
testOnlyRouter.post("/verify-domain", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = verifyDomainSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  await upsertVerifiedDomain(parsed.data.domain, parsed.data.orgId, "email");
  return c.json({ ok: true });
});

// ── spec-172 t-5 additive surface: retained-journey seeds/reads ──────────────
// These back the retained journeys re-based off raw SQL (dec-2): every mutation
// goes through a real service so it emits on the bus [per std-8], and reads
// replace the deleted raw-SQL DB-assertion crutches. Additive only — appended,
// never reordered (other agents touch this file).

// Seed a non-spec doc (standard / document) into a memex through createDocDraft,
// with the first section's content set to `body` so an FTS scan (e.g.
// scanForDecisionDrift's `[per dec-N]` match in journey-12) sees it. Returns the
// docId (cleanup) + handle (the canonical `/<ns>/<mx>/...` path).
const seedDocSchema = z.object({
  memexId: z.string().uuid(),
  title: z.string(),
  body: z.string().optional(),
  docType: z.enum(["standard", "document"]).default("standard"),
});
// spec-608: the WHO + HOW of a seeded section (std-32), as the other e2e seeds stamp theirs. A
// channel is required for a section written onto a started milestone's need (need-edits.ts).
const SEED_SECTION_CTX = { channel: "server", actorName: "e2e-seed" } as const;

testOnlyRouter.post("/seed-doc", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedDocSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, title, body: content = "Seeded body.", docType } = parsed.data;
  const result = await createDocDraft(memexId, title, content, docType);
  // A standard is born sectionless (createDocDraft, spec-161), so add a rule
  // section explicitly through addSection — journey-12's FTS `[per dec-N]` scan
  // and journey-16's drift-flagging both need a section carrying `content`.
  // A document keeps createDocDraft's overview section.
  let sectionId = result.sections[0]?.id ?? null;
  if (docType === "standard") {
    const section = await addSection(memexId, result.id, "rule", content, "Rule", undefined, SEED_SECTION_CTX);
    sectionId = section.id;
  }
  return c.json({ docId: result.id, handle: result.handle, sectionId });
});

// Read a doc's status (e.g. an execution plan flipping to 'approved' in
// journey-11). Replaces the journey's old raw-SQL poll on `documents.status`.
testOnlyRouter.get("/doc-status/:id", async (c) => {
  const docId = c.req.param("id");
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, docId),
  });
  if (!doc) return c.json({ error: `Document ${docId} not found` }, 404);
  return c.json({ status: doc.status });
});

// spec-455 t-7: a Memex's live Specs in the one board order (key, then id), with
// each Spec's phase and status_changed_at. The board journey reads this to check
// that a drag changed the STORED order, not just the rendered one, and that the
// Specs it completed carry strictly increasing completion times. Read-only, and
// bounded by one Memex's Spec count (std-39).
testOnlyRouter.get("/board-order", async (c) => {
  const memexId = c.req.query("memexId");
  if (!memexId) return c.json({ error: "memexId query param required" }, 400);
  const rows = await db.query.documents.findMany({
    where: and(
      eq(documents.memexId, memexId),
      eq(documents.docType, "spec"),
      isNull(documents.archivedAt),
    ),
    columns: {
      id: true,
      handle: true,
      title: true,
      status: true,
      boardKey: true,
      statusChangedAt: true,
    },
  });
  const specs = rows
    .filter((r): r is typeof r & { boardKey: string } => typeof r.boardKey === "string")
    .sort(compareBoardOrder)
    .map((r) => ({
      handle: r.handle,
      title: r.title,
      status: r.status,
      boardKey: r.boardKey,
      statusChangedAt: r.statusChangedAt.toISOString(),
    }));
  return c.json({ specs });
});

// spec-196 t-5: set a doc's status through the real updateDocStatus service
// (bus-emitted, SSE-visible). Journeys use this to seed a Spec in a phase the
// UI can't browse to (e.g. `done` for the DoneSummary read view) without
// driving every intermediate gate.
const setDocStatusSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  status: z.string(),
});
testOnlyRouter.post("/set-doc-status", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = setDocStatusSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, status } = parsed.data;
  // std-32: a seeded write is still an attributed write (a member Spec's move writes
  // milestone history, which refuses a missing channel, spec-592 dec-4).
  const result = await updateDocStatus(memexId, docId, status, { ctx: { channel: "server", actorName: "e2e-seed" } });
  return c.json({ docId: result.id, status: result.status });
});

// spec-521 t-4/t-5 (std-28 cl-5): seed archive + supersession state through the REAL
// services, so a journey can set up a precondition the UI deliberately offers no
// control for. Supersession is MCP-only by dec-4, and archiving-with-a-reason is a
// human action the journey exercises through the real dialog — but journey 3 needs a
// Spec that is ALREADY superseded to assert the banner, and the web has no way to make
// one. Seeding it here (not with raw SQL) keeps the bus emission and every guard live.
const seedSupersedeSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  supersededByDocId: z.string().uuid().nullable(),
  note: z.string().optional(),
});

testOnlyRouter.post("/seed-supersede", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedSupersedeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, supersededByDocId, note } = parsed.data;
  const result = await supersedeSpec(memexId, docId, supersededByDocId, note ?? null, {
    channel: "mcp",
  });
  return c.json({ docId: result.id, supersededByDocId: result.supersededByDocId });
});

const seedArchiveSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  reason: z.string().optional(),
});

testOnlyRouter.post("/seed-archive", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedArchiveSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, reason } = parsed.data;
  const result = await archiveDoc(memexId, docId, { channel: "rest_ui" }, reason);
  return c.json({ docId: result.id, archivedAt: result.archivedAt });
});

// spec-196 t-5: stamp `narrativeLastConsolidatedAt = now()` through the real
// markNarrativeConsolidated service — what `assess_spec({mode:'consolidate'})`
// does, reachable for journeys (the MCP surface isn't drivable from Playwright).
const consolidateSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
});
testOnlyRouter.post("/consolidate-narrative", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = consolidateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId } = parsed.data;
  const result = await markNarrativeConsolidated(memexId, docId);
  return c.json({ consolidatedAt: result.consolidatedAt });
});

// Resolve the latest active share token for a doc — the schema-current
// equivalent of journey-5's getLatestShareToken raw-SQL read, scoped through the
// real service (which asserts doc ownership).
testOnlyRouter.get("/latest-share-token", async (c) => {
  const docId = c.req.query("docId");
  const memexId = c.req.query("memexId");
  if (!docId || !memexId) {
    return c.json({ error: "docId and memexId query params required" }, 400);
  }
  const tokens = await listShareTokensForDoc(memexId, docId);
  return c.json({ token: tokens[0]?.token ?? null });
});

// Mint a share token for a doc through the real service — used when a journey
// needs an existing token without driving the UI's New-share-link flow.
const seedShareSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  createdByUserId: z.string().uuid().nullable().optional(),
});
testOnlyRouter.post("/seed-share-token", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedShareSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const token = await createShareToken(parsed.data.memexId, parsed.data.docId, parsed.data.createdByUserId ?? null);
  return c.json({ shareId: token.id, token: token.token });
});

// Seed the post-`submit_execution_plan` DB state journey-11 asserts on: a task,
// a linked execution plan, and a READY readiness-check comment — all through the
// real services (submit_execution_plan is MCP-only, so the journey can't drive
// the submit half through the in-app chat agent). Returns the taskId + planDocId
// so the journey can read the plan status back after Approve.
const seedPlanSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  taskTitle: z.string().optional(),
});
testOnlyRouter.post("/seed-execution-plan", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedPlanSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, taskTitle = "Implement auth" } = parsed.data;
  const task = await createTask(memexId, docId, taskTitle, "Seeded task for the plan journey.");
  const plan = await createExecutionPlan(memexId, task.id, {
    sections: {
      files_modified: "src/auth.ts",
      dependency_flow: "auth → session",
      conflicts: "none",
      narrative: "Wire up scrypt-based auth.",
    },
  });
  // A readiness-check comment whose content starts with READY makes
  // derivePlanBadgeState render the trigger as "Plan: READY".
  await addTaskComment(memexId, task.id, "Memex agent", "READY — all green", {
    type: "readiness_check",
    source: "agent",
  });
  return c.json({ taskId: task.id, planDocId: plan.id });
});

// Append a section to a doc through the real addSection service (so it emits on
// the bus [per std-8]). Backs the layout journey's (journey-15) DocOutline check,
// which needs several named sections to assert the outline renders + scroll-to.
const seedSectionSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  title: z.string(),
  content: z.string().optional(),
  sectionType: z.string().optional(),
});
testOnlyRouter.post("/seed-section", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedSectionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, title, content = "", sectionType = "context" } = parsed.data;
  // spec-608: a channel, so a seed onto a started milestone's need is recorded, not refused (std-32).
  const section = await addSection(memexId, docId, sectionType, content, title, undefined, SEED_SECTION_CTX);
  return c.json({ sectionId: section.id, seq: section.seq });
});

// spec-259 t-5: seed an OPEN comment on a section / decision / task through the
// real comment services (so it emits on the bus [per std-8] and the
// SSE-reactive UI under test sees it like a real comment). Backs the
// Specify-phase open-comment parity journey, which asserts the open-comment
// summary + per-comment WHO/WHEN byline render on the Comments surface.
const seedCommentSchema = z.object({
  memexId: z.string().uuid(),
  target: z.enum(["section", "decision", "task"]),
  targetId: z.string().uuid(),
  authorName: z.string().default("Casey Reviewer"),
  content: z.string().default("Please double-check this before we advance."),
  commentType: z.string().optional(),
  // spec-319: seed a RANGE-anchored section comment (so the gutter indicator
  // renders). anchorEndOffset is the END character offset into the section
  // source; anchorStartOffset, when supplied, is the START. Section target only.
  anchorEndOffset: z.number().int().nonnegative().optional(),
  anchorStartOffset: z.number().int().nonnegative().optional(),
  // spec-498 (dec-4): link a seeded drift comment to its source decision via
  // the comments service's existing extras.driftDecisionId (spec-497), so the
  // Brain journey can materialize a drift edge through the real write path.
  driftDecisionId: z.string().uuid().optional(),
});
testOnlyRouter.post("/seed-comment", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedCommentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, target, targetId, authorName, content, commentType, anchorEndOffset, anchorStartOffset, driftDecisionId } = parsed.data;
  const extras =
    commentType || driftDecisionId
      ? ({ type: commentType, driftDecisionId } as Parameters<typeof addComment>[4])
      : undefined;
  const comment =
    target === "section"
      ? anchorEndOffset != null
        ? await addAnchoredComment(memexId, targetId, authorName, content, anchorEndOffset, extras, anchorStartOffset)
        : await addComment(memexId, targetId, authorName, content, extras)
      : target === "decision"
        ? await addDecisionComment(memexId, targetId, authorName, content, extras)
        : await addTaskComment(memexId, targetId, authorName, content, extras);
  return c.json({ commentId: comment.id, seq: comment.seq });
});

// spec-320 t-5 (ac-11): @-mention a user on a comment through the real addMentions
// service (emits on the bus [per std-8], writes the comment_mentions row), so a
// journey can seed "X mentioned me" without raw SQL (std-28). Users are resolved by
// email — the journey has already seeded them via /org-add-member / /ensure-user.
const seedCommentMentionSchema = z.object({
  memexId: z.string().uuid(),
  commentId: z.string().uuid(),
  userEmail: z.string().email(),
  mentionedByEmail: z.string().email().optional(),
});
testOnlyRouter.post("/seed-comment-mention", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedCommentMentionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, commentId, userEmail, mentionedByEmail } = parsed.data;
  const user = await getUserByEmail(userEmail);
  if (!user) return c.json({ error: `User ${userEmail} not found` }, 400);
  const mentioner = mentionedByEmail ? await getUserByEmail(mentionedByEmail) : null;
  const ctx = mentioner ? { actorUserId: mentioner.id, channel: "rest_ui" as const } : {};
  await addMentions(memexId, commentId, [user.id], ctx);
  return c.json({ ok: true, userId: user.id });
});

// spec-320 t-5 (ac-11): set a comment's assignee through the real assignComment
// service (sets the columns, guarantees the mention row, emits). Backs spec-315's
// "assigned to me" home card.
const setCommentAssigneeSchema = z.object({
  memexId: z.string().uuid(),
  commentId: z.string().uuid(),
  assigneeEmail: z.string().email(),
  assignedByEmail: z.string().email().optional(),
});
testOnlyRouter.post("/set-comment-assignee", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = setCommentAssigneeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, commentId, assigneeEmail, assignedByEmail } = parsed.data;
  const assignee = await getUserByEmail(assigneeEmail);
  if (!assignee) return c.json({ error: `User ${assigneeEmail} not found` }, 400);
  const assigner = assignedByEmail ? await getUserByEmail(assignedByEmail) : null;
  const ctx = assigner ? { actorUserId: assigner.id, channel: "rest_ui" as const } : {};
  await assignComment(memexId, commentId, assignee.id, ctx);
  return c.json({ ok: true, assigneeUserId: assignee.id });
});

// spec-590 t-18 — the user a seeded write is attributed to (std-32). Every journey
// drives the browser as the dev user and seeds as it, so that is the default; an
// endpoint that takes `actorEmail` lets a journey attribute a write to someone else.
// An email that names no user is refused (the caller gets a 404), never written
// unattributed.
const SEED_ACTOR_EMAIL = "dev@memex.ai";

type SeedActorCtx = { readonly actorUserId: string; readonly channel: "rest_ui" };

async function seedActorCtx(email: string = SEED_ACTOR_EMAIL): Promise<SeedActorCtx | null> {
  const user = await getUserByEmail(email);
  return user ? { actorUserId: user.id, channel: "rest_ui" } : null;
}

// spec-286: apply `scope::value`/flat tags to a Spec through the real
// applyTagStrings service (create-or-pick + per-scope exclusivity), so the QA
// Reports feed journey can seed the tags its rail filters on without raw SQL.
const seedTagsSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  tags: z.array(z.string()).min(1),
  // spec-590 t-18 (t-5 follow-up): who the tag write is attributed to; defaults to the
  // e2e seeding user. std-32 cl-8: a tag write with a NULL actor is a defect, seeded or not.
  actorEmail: z.string().email().optional(),
});
testOnlyRouter.post("/seed-tags", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedTagsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, tags, actorEmail } = parsed.data;
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return c.json({ error: `Seeding user ${actorEmail ?? SEED_ACTOR_EMAIL} not found` }, 404);
  const applied = await applyTagStrings(ctx, memexId, docId, tags, ctx.actorUserId);
  return c.json({ applied: applied.map((t) => ({ id: t.id, scope: t.scope, value: t.value })) });
});

// Count assignees on a doc through listAssignees — the schema-current equivalent
// of journey-17's dbAssigneeCount raw-SQL read.
testOnlyRouter.get("/assignee-count", async (c) => {
  const docId = c.req.query("docId");
  const memexId = c.req.query("memexId");
  if (!docId || !memexId) {
    return c.json({ error: "docId and memexId query params required" }, 400);
  }
  const assignees = await listAssignees(memexId, docId);
  return c.json({ count: assignees.length });
});

// ── spec-188 t-5: verify-phase journey seeds ────────────────────────────────

// Seed an AC on a Spec through the real service (emits on the bus per std-8).
// Returns the canonical ref alongside the ids so the journey can seed test
// events against it without rebuilding the ref grammar client-side.
const seedAcSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  kind: z.enum(["scope", "implementation"]).default("scope"),
  statement: z.string().min(1),
  // spec-578 t-5: hang the AC off a decision, through the real createAc parent link.
  parentDecisionId: z.string().uuid().optional(),
  // spec-600: seed an agent-proposed criterion, as `ac` create could until spec-606 removed its status argument.
  status: z.enum(["proposed", "active"]).optional(),
});
testOnlyRouter.post("/seed-ac", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedAcSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, kind, statement, parentDecisionId, status } = parsed.data;
  const ac = await createAc({
    memexId,
    briefId: docId,
    kind,
    statement,
    ...(status ? { status } : {}),
    ...(parentDecisionId ? { parent: { kind: "decision" as const, id: parentDecisionId } } : {}),
  });
  const [slugRow] = await db
    .select({
      namespace: namespaces.slug,
      memex: memexes.slug,
      briefHandle: documents.handle,
    })
    .from(documents)
    .innerJoin(memexes, eq(documents.memexId, memexes.id))
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(documents.id, docId))
    .limit(1);
  const subjectRef =
    slugRow?.briefHandle != null ? buildAcRef(slugRow, ac.seq) : null;
  return c.json({ acId: ac.id, seq: ac.seq, subjectRef });
});

// Seed an Issue on a Spec through the real service (emits on the bus).
const seedIssueSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  type: z.enum(["bug", "todo"]).default("bug"),
  title: z.string().min(1),
  body: z.string().default(""),
  status: z.enum(["open", "resolved", "wont_fix"]).default("open"),
});
testOnlyRouter.post("/seed-issue", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedIssueSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, type, title, body: issueBody, status } = parsed.data;
  const issue = await createIssue({
    memexId,
    docId,
    type,
    title,
    body: issueBody,
    source: "human",
  });
  if (status !== "open") {
    const { updateIssueStatus } = await import("../services/issues.js");
    await updateIssueStatus(memexId, issue.id, status);
  }
  return c.json({ issueId: issue.id, seq: issue.seq });
});

// spec-660: seed an asset on a document through the real assets service — a link, a
// diagram, or an image whose bytes are written to the local storage driver exactly where
// the signed upload would have put them (the next read confirms it, as in production).
const seedAssetSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  title: z.string().min(1),
  purpose: z.string().optional(),
  url: z.string().optional(),
  text: z.string().optional(),
  contentType: z.string().optional(),
  imageBase64: z.string().optional(),
});
testOnlyRouter.post("/seed-asset", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedAssetSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, title, purpose, url, text, contentType, imageBase64 } = parsed.data;
  const { attachAsset } = await import("../services/assets.js");
  const { getStorageProvider, LocalStorageProvider } = await import("../services/storage/index.js");
  const bytes = imageBase64 ? Buffer.from(imageBase64, "base64") : null;
  const { asset } = await runWithMemexId(memexId, () =>
    attachAsset(
      memexId,
      docId,
      {
        title,
        purpose: purpose ?? null,
        url,
        text,
        contentType: bytes ? undefined : contentType,
        upload: bytes ? { contentType: contentType ?? "image/png", bytes: bytes.byteLength } : undefined,
      },
      { channel: "mcp", actorName: "Seeded agent" },
    ),
  );
  if (bytes && asset.blobKey) {
    const provider = getStorageProvider();
    if (!(provider instanceof LocalStorageProvider)) {
      return c.json({ error: "seed-asset writes image bytes only to the local storage driver" }, 400);
    }
    await provider.putObject(asset.blobKey, bytes);
  }
  return c.json({ assetId: asset.id, seq: asset.seq });
});

// Seed a test-event emission for an subjectRef — the journey-side equivalent of
// the unit suites' seedTestEvent helper (insert + latest-summary upsert in one
// transaction), bypassing the emission-key gate the real POST /api/test-events
// enforces. Drives the spec-188 acceptance-precedence path (a failing event
// suppresses a manual acceptance).
const seedTestEventSchema = z.object({
  subjectRef: z.string().min(1),
  status: z.enum(["pass", "fail", "error"]),
  testIdentifier: z.string().default("e2e/seeded.spec.ts::seeded emission"),
});
testOnlyRouter.post("/seed-test-event", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedTestEventSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { subjectRef, status, testIdentifier } = parsed.data;
  // spec-398 ac-8: resolve tenancy from the ac_uid prefix (mirrors the real route).
  const [ns, mx] = subjectRef.split("/");
  const memexId = ns && mx ? await resolveMemexId(ns, mx) : null;
  if (!memexId) {
    return c.json({ error: `ac_uid '${subjectRef}' does not resolve to a memex` }, 400);
  }
  await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(testEvents)
      .values({ subjectRef, memexId, status, testIdentifier, hidden: false })
      .returning({ createdAt: testEvents.createdAt });
    await applyEmissionToSummary(tx, {
      subjectRef,
      memexId,
      testIdentifier,
      status,
      latestRunAt: row.createdAt,
      hidden: false,
    });
    // spec-520 t-11: the per-day rollup is the THIRD tier, and it is what both history
    // charts now read. Omitting it here would make this fixture write a shape production
    // never produces — a journey could seed a green emission and still find the alignment
    // sparkline saying "No alignment history yet", with nothing in the diff to explain it.
    // Same defect class as the unit fixtures that were root-fixed in seedTestEvent.
    await applyEmissionToRollup(tx, {
      subjectRef,
      memexId,
      testIdentifier,
      status,
      runAt: row.createdAt,
      hidden: false,
    });
  });
  return c.json({ ok: true });
});

// spec-234 t-3: seed an emission key (permanent or ephemeral) through the real mint
// services, so the Settings → Emission Keys journey can assert the two-key
// differentiation. Ephemeral keys are normally minted over MCP (provision_ac_emission);
// there is no UI path to create one, hence this seed.
const seedEmissionKeySchema = z.object({
  memexId: z.string().uuid(),
  createdByUserId: z.string().uuid(),
  kind: z.enum(["permanent", "ephemeral"]),
  name: z.string().min(1).optional(),
  specHandle: z.string().min(1).optional(),
});
testOnlyRouter.post("/seed-emission-key", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedEmissionKeySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, createdByUserId, kind, name, specHandle } = parsed.data;
  const minted =
    kind === "ephemeral"
      ? await mintEphemeralEmissionKey(memexId, specHandle ?? "spec-1", createdByUserId)
      : await mintEmissionKey(memexId, name ?? "ci", createdByUserId);
  return c.json({ id: minted.row.id, prefix: minted.row.prefix });
});

// Seed a Task on a Spec through the real service (spec-188 t-7: drives the
// Build-tab completion Metric and the Verify-tab task echo in journeys).
const seedTaskSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  title: z.string().min(1),
  description: z.string().default("Seeded task."),
  status: z.enum(["not_started", "in_progress", "complete"]).default("not_started"),
  // spec-579 t-4: link the seeded task to ACs through the real createTask path.
  servesAcIds: z.array(z.string().uuid()).optional(),
});
testOnlyRouter.post("/seed-task", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedTaskSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, title, description, status, servesAcIds } = parsed.data;
  const task = await createTask(memexId, docId, title, description, undefined, undefined, {}, { servesAcIds });
  if (status !== "not_started") {
    const { updateTaskStatus } = await import("../services/tasks.js");
    await updateTaskStatus(memexId, task.id, status);
  }
  return c.json({ taskId: task.id, seq: task.seq });
});

// spec-199 t-9: security journey seeds ──────────────────────────────────────

// Seed an assignee on a Spec through the real assign service (so the bus emits
// and schema drift breaks the server build, per spec-172 dec-2).
const seedAssigneeSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  userId: z.string().uuid(),
});
testOnlyRouter.post("/seed-assignee", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedAssigneeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, userId } = parsed.data;
  const result = await assign(memexId, docId, userId, null);
  return c.json({ assigneeId: result.id });
});

// Flip a Memex's visibility (public | private) through the real service.
// Journeys that test the public-memex non-member path call this to make the
// seeded memex reachable before asserting column redaction.
const setMemexVisibilitySchema = z.object({
  memexId: z.string().uuid(),
  visibility: z.enum(["public", "private"]),
});
testOnlyRouter.post("/set-memex-visibility", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = setMemexVisibilitySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  await updateMemexVisibility(parsed.data.memexId, parsed.data.visibility);
  return c.json({ ok: true });
});

// spec-500: flip a Memex's featured-demo flag through the real service. The
// "Explore" journey calls this (after making the memex public) to surface it
// read-only in every user's switcher.
const setFeaturedDemoSchema = z.object({
  memexId: z.string().uuid(),
  isFeaturedDemo: z.boolean(),
});
testOnlyRouter.post("/set-featured-demo", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = setFeaturedDemoSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  await setFeaturedDemo(parsed.data.memexId, parsed.data.isFeaturedDemo);
  return c.json({ ok: true });
});

// Seed an activity_log row through the real persistEvent service. Used by the
// spec-199 non-member redaction journey to plant a row with actorUserId +
// clientId + payload set before asserting the public endpoint strips those columns.
const seedActivitySchema = z.object({
  memexId: z.string().uuid(),
  actorUserId: z.string().uuid().nullable().optional(),
  clientId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  narrative: z.string().optional(),
});
testOnlyRouter.post("/seed-activity", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedActivitySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, actorUserId, clientId, payload, narrative } = parsed.data;
  const row = await persistEvent({
    memexId,
    userId: actorUserId ?? undefined,
    clientId: clientId ?? undefined,
    channel: "rest_ui",
    entity: "document",
    action: "updated",
    narrative: narrative ?? "seeded",
    payload: payload ?? undefined,
  });
  if (!row) return c.json({ error: "Failed to insert activity row" }, 500);
  return c.json({ activityId: row.id });
});

// Directly disable an org member and bulk-revoke their share tokens through the
// real disableMembership service — bypasses sessionMiddleware/adminGate so the
// test doesn't need to navigate auth. Caller must ensure a second admin exists
// in the org (so the last-admin guard passes); tests that add dev as admin before
// calling this satisfy that requirement automatically.
const disableMemberSchema = z.object({
  orgId: z.string().uuid(),
  targetUserId: z.string().uuid(),
});
testOnlyRouter.post("/disable-member", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = disableMemberSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { orgId, targetUserId } = parsed.data;
  // Find any other active admin to act as requester (satisfies the self-remove
  // guard without needing a real session).
  const admins = await db
    .select({ userId: orgMemberships.userId })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.status, "active"),
        eq(orgMemberships.role, "administrator"),
      ),
    )
    .limit(5);
  const requester = admins.find((r) => r.userId !== targetUserId);
  if (!requester) {
    return c.json({ error: "No other admin found to act as requester" }, 400);
  }
  await disableMembership(targetUserId, orgId, requester.userId);
  return c.json({ ok: true });
});

// spec-509 dec-2/dec-4: the `POST /seed-experiment-arm` hook that seeded the
// "Understanding Memex" starter Spec for a journey is gone, along with the seeder it
// called. Provisioning seeds no Spec, so there is no arm to pin and nothing for a journey
// to navigate to — journey-51 now asserts the EMPTY first board reached through the real
// signup + POST /api/me/provision path instead of asking this surface to seed one.

// ── spec-448 t-12: versioning + catch-up journey seed ───────────────────────

// Cut a version through the real cutVersion service, optionally attributed to
// an actor OTHER than the caller's own browser session (actorUserId). Every
// OTHER versioning action a journey needs (create, view-as-of, compare,
// restore) is driven through the real UI over routes/versions.ts — this seed
// exists ONLY for the one thing the UI can't produce: a cut that does NOT
// belong to (and therefore doesn't advance) the browser session's own
// doc_views marker. cutVersion never touches doc_views (only GET /docs/:id
// does, per t-5 in routes/documents.ts) — so a cut driven through the real UI as the
// dev browser session would immediately have its own reloadDoc() re-advance
// dev's marker back to current, erasing the "someone else moved the spec on
// while I wasn't looking" precondition the catch-up-dialog journey needs.
// Seeding the cut here, out of band, is what makes that precondition
// reproducible. Mirrors seed-activity's actorUserId-attribution pattern.
const seedVersionCutSchema = z.object({
  memexId: z.string().uuid(),
  docId: z.string().uuid(),
  name: z.string().min(1),
  carryForward: z.array(z.enum(["decisions", "acs", "tasks", "issues", "comments"])).optional(),
  actorUserId: z.string().uuid().optional(),
});
testOnlyRouter.post("/seed-version-cut", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedVersionCutSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, docId, name, carryForward, actorUserId } = parsed.data;
  const ctx = actorUserId ? { actorUserId, channel: "rest_ui" as const } : {};
  const result = await cutVersion(
    memexId,
    docId,
    name,
    carryForward ?? CARRY_FORWARD_CLASSES,
    ctx,
  );
  return c.json({ versionId: result.id, versionNumber: result.versionNumber });
});

// spec-496 (t-5): seed clauses onto a standard's section through the REAL
// addClausesToSection service — syncClauseRefsTx materializes any `std-N`
// handle mentions in the clause bodies, giving the standards-map journey its
// mention edges without raw SQL [per std-28]. Env-gated like everything here;
// no product contract is touched (spec-496 ac-8 carve-out).
const seedClausesSchema = z.object({
  memexId: z.string().uuid(),
  sectionId: z.string().uuid(),
  clauses: z.array(z.string().min(1)).min(1),
  // spec-669: the discipline keys every seeded clause is tagged to. Giving any seeds
  // the Memex's default discipline vocabulary first, so the keys resolve.
  facets: z.array(z.string().min(1)).optional(),
});
// spec-530 t-7: seed an OPEN clause-grained proposal (a `plan_revision` comment) so a
// journey can drive the Drift Inbox's before/after without raw SQL [per std-28]. Goes
// through the real `proposeStandardChange`, so the stored body is the genuine operation
// set and the row under test is the row users get — a hand-written comment would test a
// shape the product never produces.
const seedProposalSchema = z.object({
  memexId: z.string().uuid(),
  operations: z
    .array(
      z.object({
        op: z.enum(["edit", "delete", "add"]),
        clauseId: z.string().uuid(),
        body: z.string().optional(),
        placement: z.enum(["before", "after"]).optional(),
      }),
    )
    .min(1),
  rationale: z.string().optional(),
});
testOnlyRouter.post("/seed-proposal", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedProposalSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, operations, rationale } = parsed.data;
  const result = await proposeStandardChange(
    memexId,
    operations.map((op) =>
      op.op === "edit"
        ? { op: "edit" as const, clauseId: op.clauseId, after: op.body ?? "" }
        : op.op === "delete"
          ? { op: "delete" as const, clauseId: op.clauseId }
          : {
              op: "add" as const,
              anchorClauseId: op.clauseId,
              placement: op.placement ?? "after",
              body: op.body ?? "",
            },
    ),
    rationale,
    {},
    // std-32: a seeded write is still an attributed write.
    { channel: "server", actorName: "e2e-seed" },
  );
  return c.json({ commentId: result.comment.id, commentSeq: result.comment.seq });
});

testOnlyRouter.post("/seed-clauses", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedClausesSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, sectionId, clauses, facets: facetKeys } = parsed.data;
  if (facetKeys?.length) {
    const owner = await ownerForMemex(memexId);
    if (!owner) return c.json({ error: "no owner for memex" }, 400);
    await seedDefaultFacetsForOwner(owner);
  }
  // Facets: [] = the explicit governs-nothing verdict (valid where a facet
  // vocabulary exists; ignored where none does).
  const created = await addClausesToSection(
    memexId,
    sectionId,
    clauses.map((clauseBody) => ({ body: clauseBody, facets: facetKeys ?? [] })),
    // std-32: thread a channel — a seeded write is still an attributed write.
    { channel: "server", actorName: "e2e-seed" },
  );
  return c.json({ clauseIds: created.map((r) => r.id) });
});

// spec-566 t-11 — seed an AC supersession proposal through the REAL verb.
//
// The web offers no control to propose one (it is MCP-only by design, dec-1), so
// a journey asserting the /drift row, the done-gate refusal or the override has
// to have the state seeded. Through `proposeAcSupersession` rather than an
// INSERT, so the seeded row carries the same payload shape the accept parses and
// the gate reads — a hand-written comment would let the journey pass against a
// shape production never writes.
const seedAcProposalSchema = z.object({
  memexId: z.string().uuid(),
  acId: z.string().uuid(),
  decisionId: z.string().uuid(),
  proposedStatement: z.string().min(1).optional(),
  rationale: z.string().optional(),
});
testOnlyRouter.post("/seed-ac-proposal", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = seedAcProposalSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, acId, decisionId, proposedStatement, rationale } = parsed.data;
  const result = await proposeAcSupersession(
    { memexId, acId, decisionId, proposedStatement, rationale },
    // std-32: a seeded write is still an attributed write.
    { channel: "server", actorName: "e2e-seed" },
  );
  return c.json({ commentId: result.comment.id, commentSeq: result.comment.seq });
});

// spec-569 t-6 — ACCEPT a seeded supersession, through the real verb.
//
// Needed because the browser cannot do this: supersession is recorded
// exclusively through the MCP tool (`packages/ui/src/api/types.ts`), so a
// journey that wants a criterion in `superseded` has no user flow to drive.
// Seeding the status straight onto the row would skip `supersedeAcTx` — and
// `acs.updatedAt`, stamped there, is the whole input this Spec turns on. So the
// journey goes through the service, exactly as /consolidate-narrative does.
const acceptAcSupersessionSchema = z.object({
  memexId: z.string().uuid(),
  commentId: z.string().uuid(),
  // spec-583 t-10: a journey accepting a proposal may name the user it accepts as,
  // so the accept is attributed to them (std-32).
  actorUserId: z.string().uuid().optional(),
});
testOnlyRouter.post("/accept-ac-supersession", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = acceptAcSupersessionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, commentId, actorUserId } = parsed.data;
  await acceptAcSupersession(memexId, commentId, {
    // std-32: a seeded write is still an attributed write.
    channel: "server",
    actorName: "e2e-seed",
    ...(actorUserId ? { actorUserId } : {}),
  });
  return c.json({ ok: true });
});

// ── spec-590 t-18: milestone seeding (journeys A and B, std-28 cl-5) ─────────
//
// Every write below goes through a service: the Memex settings service for the switch
// (applyMilestoneSettings), the milestone service (createMilestone, updateMilestone,
// addMilestoneAc, startMilestone, rankMilestone, reorderMilestoneSpecs) or the tag
// service (applyTagStrings). So a seeded milestone is checked, attributed (std-32),
// recorded in milestone_events (dec-9) and emitted on the bus (std-8) exactly as a real
// one is, and a journey sees it arrive live. Each write is attributed to the seeding
// user (`actorEmail`, default the dev user).
//
// Responses carry the canonical refs (`<ns>/<mx>/milestones/ms-N`, std-10) and the
// handles a journey navigates and asserts by, so no journey rebuilds the ref grammar.

const MILESTONE_HANDLE = /^ms-[1-9][0-9]*$/;
const SPEC_HANDLE = /^spec-[1-9][0-9]*$/;

/** `<namespace>/<memex>` for a Memex id, the prefix of every canonical ref. */
async function memexRefPrefix(memexId: string): Promise<string | null> {
  const [row] = await db
    .select({ namespace: namespaces.slug, memex: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  return row ? `${row.namespace}/${row.memex}` : null;
}

/** A milestone's document id from its `ms-N` handle in the named Memex (a read). */
async function milestoneIdByHandle(memexId: string, handle: string): Promise<string | null> {
  const row = await db.query.documents.findFirst({
    where: and(eq(documents.memexId, memexId), eq(documents.handle, handle), eq(documents.docType, "milestone")),
    columns: { id: true },
  });
  return row?.id ?? null;
}

/** Resolve users by email, in order; the first email that names no user is returned. */
async function userIdsByEmail(emails: readonly string[]): Promise<{ ids: string[] } | { missing: string }> {
  const ids: string[] = [];
  for (const email of emails) {
    const user = await getUserByEmail(email);
    if (!user) return { missing: email };
    ids.push(user.id);
  }
  return { ids };
}

/**
 * Tag Specs into a milestone through the tag service: the same write the MCP
 * `spec update` tags call, the TagPicker and the milestone page's Add make. The tag
 * service records spec_joined and places each joiner after the milestone's last Spec
 * (afterCommit, std-53); a placement that failed comes back as its warning.
 */
async function tagSpecsInto(
  ctx: SeedActorCtx,
  memexId: string,
  tagLabel: string,
  docIds: readonly string[],
  reason?: string,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const docId of docIds) {
    const [applied] = await applyTagStrings(ctx, memexId, docId, [tagLabel], ctx.actorUserId, { reason });
    if (applied?.placementWarning) warnings.push(applied.placementWarning);
  }
  return warnings;
}

const seedingUserMissing = (email: string | undefined) => ({
  error: `Seeding user ${email ?? SEED_ACTOR_EMAIL} not found`,
});

// Switch Milestones on or off for a seeded Memex, through applyMilestoneSettings: the
// write the Memex settings toggle makes (PATCH /memexes/:id), minus the admin gate this
// surface stands in for. Switching on runs the dec-13 check under the tag-scope lock;
// while a Spec carries two tags from the group it is refused, and this route answers
// 409 with the check, exactly as the settings route does — the flag is never forced.
// Switching off flips the flag only.
const setMilestonesEnabledSchema = z.object({
  memexId: z.string().uuid(),
  enabled: z.boolean(),
  actorEmail: z.string().email().optional(),
});
testOnlyRouter.post("/set-milestones-enabled", async (c) => {
  const parsed = setMilestonesEnabledSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, enabled, actorEmail } = parsed.data;
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return c.json(seedingUserMissing(actorEmail), 404);
  if (!(await memexRefPrefix(memexId))) return c.json({ error: `Memex ${memexId} not found` }, 404);
  try {
    const applied = await applyMilestoneSettings(memexId, { milestonesEnabled: enabled }, ctx);
    return c.json({ memexId: applied.memex.id, milestonesEnabled: applied.memex.milestonesEnabled, check: applied.check });
  } catch (err) {
    if (err instanceof MilestoneSettingsClashError) {
      return c.json({ error: err.message, code: err.code, check: err.check }, 409);
    }
    throw err;
  }
});

// Seed one milestone, as complete as a journey needs, in this order: create (title,
// owner, assignees, target, bound tag), the need section, references, milestone ACs,
// tag Specs into it, then optionally Start. A new milestone ranks last, so seeding
// several in sequence also seeds their rank order.
//
// Each step is its own committed service write, so a refusal in a later step would
// leave a half-seeded ms-N whose bound tag then blocks the retry. Every input a later
// step checks is therefore checked FIRST (std-53: validation hoisted, never wrapped):
// Start's needs in the schema, the fields through the service's own validators, and
// the Specs by a read. Nothing is written until all of it passes.
const seedMilestoneSchema = z
  .object({
    memexId: z.string().uuid(),
    title: z.string().min(1),
    actorEmail: z.string().email().optional(),
    // Defaults to the seeding user. Owner and assignees must be members of the org.
    ownerEmail: z.string().email().optional(),
    assigneeEmails: z.array(z.string().email()).max(20).default([]),
    targetDate: z.string().optional(),
    tag: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("new"), value: z.string().min(1) }),
      z.object({ kind: z.literal("existing"), tagId: z.string().uuid() }),
    ]),
    needSection: z
      .object({
        title: z.string().min(1).default("Problem space"),
        content: z.string().min(1),
        sectionType: z.string().min(1).default("problem"),
      })
      .optional(),
    references: z
      .array(
        z.object({
          kind: z.enum(MILESTONE_REFERENCE_KINDS),
          label: z.string(),
          url: z.string(),
          note: z.string().optional(),
        }),
      )
      .max(REFERENCE_LIMITS.count)
      .optional(),
    acs: z.array(z.string().min(1)).max(20).default([]),
    specDocIds: z.array(z.string().uuid()).max(50).default([]),
    start: z.boolean().default(false),
  })
  .refine((m) => !m.start || (m.targetDate !== undefined && m.specDocIds.length > 0), {
    message: "start needs a targetDate and at least one specDocId",
    path: ["start"],
  });
type SeedMilestoneBody = z.infer<typeof seedMilestoneSchema>;

/**
 * Every refusal a later /seed-milestone step would make, checked before the first
 * write. The field validators throw the service's ValidationError (400). The Specs must
 * be live Specs in this Memex, and a Start needs one that is not Done (a Spec Done
 * before Start is not counted). Returns the refusal message, or null.
 */
async function seedMilestoneRefusal(input: SeedMilestoneBody): Promise<string | null> {
  validateTitle(input.title);
  if (input.targetDate !== undefined) validateTargetDate(input.targetDate);
  if (input.references) validateReferences(input.references);
  input.acs.forEach((statement) => validateStatement(statement));
  if (input.specDocIds.length === 0) return null;
  const specs = await db
    .select({ id: documents.id, docType: documents.docType, archivedAt: documents.archivedAt, status: documents.status })
    .from(documents)
    .where(and(eq(documents.memexId, input.memexId), inArray(documents.id, input.specDocIds)));
  const live = specs.filter((d) => d.docType === "spec" && d.archivedAt === null);
  const notLive = input.specDocIds.find((id) => !live.some((d) => d.id === id));
  if (notLive) return `Document ${notLive} is not a live Spec in this Memex`;
  if (input.start && live.every((d) => d.status === "done")) return "start needs a Spec that is not Done";
  return null;
}

testOnlyRouter.post("/seed-milestone", async (c) => {
  const parsed = seedMilestoneSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const input = parsed.data;
  const ctx = await seedActorCtx(input.actorEmail);
  if (!ctx) return c.json(seedingUserMissing(input.actorEmail), 404);
  const ownerEmail = input.ownerEmail ?? input.actorEmail ?? SEED_ACTOR_EMAIL;
  const people = await userIdsByEmail([ownerEmail, ...input.assigneeEmails]);
  if ("missing" in people) return c.json({ error: `User ${people.missing} not found` }, 404);
  const prefix = await memexRefPrefix(input.memexId);
  if (!prefix) return c.json({ error: `Memex ${input.memexId} not found` }, 404);
  const refusal = await seedMilestoneRefusal(input);
  if (refusal) return c.json({ error: refusal }, 400);

  const [ownerUserId, ...assigneeUserIds] = people.ids;
  const created = await createMilestone(ctx, input.memexId, {
    title: input.title,
    ownerUserId,
    assigneeUserIds,
    targetDate: input.targetDate ?? null,
    tag: input.tag,
  });
  const { handle } = created;
  const section = input.needSection
    ? await addSection(
        input.memexId,
        created.id,
        input.needSection.sectionType,
        input.needSection.content,
        input.needSection.title,
        undefined,
        ctx,
      )
    : null;
  if (input.references) {
    await updateMilestone(ctx, input.memexId, handle, { references: input.references });
  }
  const acs: MilestoneAcWritten[] = [];
  for (const statement of input.acs) {
    acs.push(await addMilestoneAc(ctx, input.memexId, handle, statement));
  }
  const tagLabel = `${created.tag.scope}::${created.tag.value}`;
  const placementWarnings = await tagSpecsInto(ctx, input.memexId, tagLabel, input.specDocIds);
  if (input.start) await startMilestone(ctx, input.memexId, handle);

  const detail = await getMilestone(input.memexId, created.id);
  const ref = `${prefix}/milestones/${handle}`;
  return c.json({
    milestoneId: created.id,
    handle,
    ref,
    tag: { ...created.tag, label: tagLabel },
    sectionId: section?.id ?? null,
    acs: acs.map((ac) => ({ id: ac.id, seq: ac.seq, handle: ac.handle, ref: `${ref}/acs/${ac.handle}` })),
    specHandles: detail?.specs.map((s) => s.handle) ?? [],
    started: detail?.stage === "in_progress",
    placementWarnings,
  });
});

// Tag Specs into an existing milestone with its bound tag (the caller need not know
// the tag). `reason` is stored on the spec_joined / spec_left rows, as "Move here" does.
const tagSpecsIntoMilestoneSchema = z.object({
  memexId: z.string().uuid(),
  handle: z.string().regex(MILESTONE_HANDLE),
  specDocIds: z.array(z.string().uuid()).min(1).max(50),
  reason: z.string().min(1).optional(),
  actorEmail: z.string().email().optional(),
});
testOnlyRouter.post("/tag-specs-into-milestone", async (c) => {
  const parsed = tagSpecsIntoMilestoneSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, handle, specDocIds, reason, actorEmail } = parsed.data;
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return c.json(seedingUserMissing(actorEmail), 404);
  const id = await milestoneIdByHandle(memexId, handle);
  const before = id ? await getMilestone(memexId, id) : null;
  if (!id || !before) return c.json({ error: `Milestone ${handle} not found` }, 404);
  const tagLabel = `${before.tag.scope}::${before.tag.value}`;
  const placementWarnings = await tagSpecsInto(ctx, memexId, tagLabel, specDocIds, reason);
  const after = await getMilestone(memexId, id);
  return c.json({ tag: tagLabel, specHandles: after?.specs.map((s) => s.handle) ?? [], placementWarnings });
});

// spec-592 t-11: take Specs out of a milestone by removing its bound tag, through
// removeTagFromDoc, so each leave writes its spec_left row (with `reason`, when given)
// and emits on the bus exactly as an untag on the board does: a scope drop for the
// burn-up journey. A Spec that does not carry the tag is a no-op, as in the service.
const untagSpecsFromMilestoneSchema = z.object({
  memexId: z.string().uuid(),
  handle: z.string().regex(MILESTONE_HANDLE),
  specDocIds: z.array(z.string().uuid()).min(1).max(50),
  reason: z.string().min(1).optional(),
  actorEmail: z.string().email().optional(),
});
testOnlyRouter.post("/untag-specs-from-milestone", async (c) => {
  const parsed = untagSpecsFromMilestoneSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, handle, specDocIds, reason, actorEmail } = parsed.data;
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return c.json(seedingUserMissing(actorEmail), 404);
  const id = await milestoneIdByHandle(memexId, handle);
  const before = id ? await getMilestone(memexId, id) : null;
  if (!id || !before) return c.json({ error: `Milestone ${handle} not found` }, 404);
  let removed = 0;
  for (const docId of specDocIds) {
    removed += (await removeTagFromDoc(ctx, memexId, docId, before.tag.id, { reason })).removed;
  }
  const after = await getMilestone(memexId, id);
  return c.json({ removed, specHandles: after?.specs.map((s) => s.handle) ?? [] });
});

// spec-592 t-11: read back a started milestone's burn-up through readBurnup, the one
// function the page's route and MCP's view 'burnup' call, so a journey compares the
// chart with the server's own counts. A Plan milestone is the service's 400.
testOnlyRouter.get("/milestone-burnup", async (c) => {
  const parsed = milestoneQuerySchema.safeParse({ memexId: c.req.query("memexId"), handle: c.req.query("handle") });
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, handle } = parsed.data;
  const id = await milestoneIdByHandle(memexId, handle);
  if (!id) return c.json({ error: `Milestone ${handle} not found` }, 404);
  return c.json({ burnup: await readBurnup(memexId, { id }) });
});

// Start a milestone (people-only in the product; seeded here so a journey can open an
// In progress milestone). Refused, naming what is missing, without a Spec or a target.
const startMilestoneSchema = z.object({
  memexId: z.string().uuid(),
  handle: z.string().regex(MILESTONE_HANDLE),
  actorEmail: z.string().email().optional(),
});
testOnlyRouter.post("/start-milestone", async (c) => {
  const parsed = startMilestoneSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, handle, actorEmail } = parsed.data;
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return c.json(seedingUserMissing(actorEmail), 404);
  const started = await startMilestone(ctx, memexId, handle);
  return c.json({ handle: started.handle, startedAt: started.startedAt, originalPlan: started.originalPlan });
});

// Set the rank order: the first handle goes to the top, each next one directly after
// the one before, through rankMilestone (one row and one rank_changed event per move; a
// milestone already in place writes nothing). Milestones not named keep their relative
// order below the named ones.
const rankMilestonesSchema = z.object({
  memexId: z.string().uuid(),
  order: z
    .array(z.string().regex(MILESTONE_HANDLE))
    .min(1)
    .max(50)
    .refine((handles) => new Set(handles).size === handles.length, "order repeats a handle"),
  actorEmail: z.string().email().optional(),
});
testOnlyRouter.post("/rank-milestones", async (c) => {
  const parsed = rankMilestonesSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, order, actorEmail } = parsed.data;
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return c.json(seedingUserMissing(actorEmail), 404);
  // Each rankMilestone commits on its own, so resolve every handle first: an unknown or
  // archived one refuses the whole order before any move is written (std-53).
  const live = await db
    .select({ handle: documents.handle })
    .from(documents)
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, "milestone"),
        isNull(documents.archivedAt),
        inArray(documents.handle, order),
      ),
    );
  const unknown = order.find((handle) => !live.some((d) => d.handle === handle));
  if (unknown) return c.json({ error: `Milestone ${unknown} not found` }, 404);
  for (const [i, handle] of order.entries()) {
    await rankMilestone(ctx, memexId, handle, i === 0 ? { top: true } : { after: order[i - 1] });
  }
  const ranked = await listMilestones(memexId);
  return c.json({ order: ranked.map((m) => ({ handle: m.handle, position: m.position })) });
});

// Re-order a milestone's not-Done Specs (the full list, by handle) within the board
// places they already hold, through reorderMilestoneSpecs: the write the milestone
// page's Order of work drag makes.
const reorderMilestoneSpecsSchema = z.object({
  memexId: z.string().uuid(),
  handle: z.string().regex(MILESTONE_HANDLE),
  specHandles: z.array(z.string().regex(SPEC_HANDLE)).min(1).max(200),
  actorEmail: z.string().email().optional(),
});
testOnlyRouter.post("/reorder-milestone-specs", async (c) => {
  const parsed = reorderMilestoneSpecsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, handle, specHandles, actorEmail } = parsed.data;
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return c.json(seedingUserMissing(actorEmail), 404);
  const ordered = await reorderMilestoneSpecs(ctx, memexId, handle, specHandles);
  return c.json({ order: ordered.order, moved: ordered.moved });
});

// Read back one milestone (the service's full read: need, ACs, Specs in board order,
// original plan, progress facts, latest history) plus its canonical ref. 404 when the
// handle names no milestone in the Memex. Reads whatever the switch says.
// Query params are validated like the POST bodies, so a malformed one is a 400, never
// a Postgres uuid cast error surfacing as a 500.
const milestoneQuerySchema = z.object({
  memexId: z.string().uuid(),
  handle: z.string().regex(MILESTONE_HANDLE),
});
const milestonesQuerySchema = z.object({ memexId: z.string().uuid() });

testOnlyRouter.get("/milestone", async (c) => {
  const parsed = milestoneQuerySchema.safeParse({ memexId: c.req.query("memexId"), handle: c.req.query("handle") });
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { memexId, handle } = parsed.data;
  const id = await milestoneIdByHandle(memexId, handle);
  const milestone = id ? await getMilestone(memexId, id) : null;
  const prefix = await memexRefPrefix(memexId);
  if (!milestone || !prefix) return c.json({ error: `Milestone ${handle} not found` }, 404);
  return c.json({ milestone: { ...milestone, ref: `${prefix}/milestones/${milestone.handle}` } });
});

// Read back a Memex's live milestones in rank order (`position` is 1-based).
testOnlyRouter.get("/milestones", async (c) => {
  const parsed = milestonesQuerySchema.safeParse({ memexId: c.req.query("memexId") });
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  return c.json({ milestones: await listMilestones(parsed.data.memexId) });
});

// ── spec-591 t-9: sign-off and Done seeding (journeys C and D, the Done tab) ─────
//
// Three scenario seeds and one read, for s-4's journeys:
//   POST /seed-milestone-signoff-scenario  journey C: a milestone In progress (or, on
//     request, already in Sign off) with Specs in Done, Verify, Build and Draft plus one
//     paused in Specify; open issues, two on the Done Spec, two on the Verify Spec and one
//     on the Draft Spec; ac-1 covered by the Done Spec and ac-2 with an evidence note; plus
//     a second milestone in Plan to move into. s-4's re-sequenced journey settles every
//     leftover, so it can reach Mark done with one Done-Spec issue still open.
//   POST /seed-milestone-ready-for-done    journey D: a milestone in Sign off (or In
//     progress) whose Specs are all Done, ac-1 covered and ac-2 with a note, neither
//     accepted, so accepting both is all Mark done waits on. Another live milestone is
//     ranked directly above it, so "back at its old rank" after a reopen is observable.
//   POST /seed-done-milestone              the Done tab: a milestone taken through Sign
//     off and Mark done, so its record holds delivered Specs, a won't do, a won't-fix
//     issue, an issue left open and an AC accepted with an exception.
//   GET  /milestone-mark-done-check        the confirm step's read (getMarkDoneCheck).
//
// Every state is reached through a service, never around one (std-28 cl-5): the Specs
// through createDocDraft and the status service (updateDocStatus, one phase at a time so
// the history reads like real work), the pause through pauseSpec, the issues through
// createIssue, the milestones through createMilestone / addMilestoneAc / the tag service
// / startMilestone / rankMilestone, and sign-off through changeMilestoneStage,
// editMilestoneAcEvidence, setMilestoneAcAcceptance, settleLeftoverSpec and settleIssue.
// The seeding ctx is `rest_ui` with a named user, which acceptance needs (it is a
// person's act, dec-7).
//
// Each write commits on its own, so the checks a later step makes are made FIRST
// (std-53: hoisted): the user, the Memex and the switch. Tag values and titles carry a
// per-call suffix, so seeding twice into one Memex never collides and a journey's
// locators stay unambiguous (std-37). All content is made up (std-31). A warning any
// step returns (placement, settle) is passed back, never dropped; a journey asserts
// `warnings` is empty.

const SIGNOFF_SEED_STAGE = z.enum(["in_progress", "sign_off"]);

const signOffSeedSchema = (defaultStage: "in_progress" | "sign_off") =>
  z.object({
    memexId: z.string().uuid(),
    actorEmail: z.string().email().optional(),
    stage: SIGNOFF_SEED_STAGE.default(defaultStage),
  });
const doneSeedSchema = z.object({
  memexId: z.string().uuid(),
  actorEmail: z.string().email().optional(),
});

/** The phases a Spec walks, in order; the seeds move a Spec one step at a time. A new
 *  Spec starts in specify (spec-664: draft is a flag, not a phase). */
const SPEC_PHASE_PATH = ["specify", "build", "verify", "done"] as const;
type SeedPhase = (typeof SPEC_PHASE_PATH)[number];

/** One scenario seed's context: who, where, the ref prefix and the per-call suffix. */
interface ScenarioScope {
  readonly ctx: SeedActorCtx;
  readonly memexId: string;
  readonly prefix: string;
  readonly suffix: string;
}

interface ScenarioSpec {
  readonly docId: string;
  readonly handle: string;
  readonly title: string;
  readonly phase: SeedPhase;
  readonly paused: boolean;
}

interface ScenarioIssue {
  readonly issueId: string;
  /** `issue-N` on its Spec. */
  readonly handle: string;
  readonly title: string;
  readonly specHandle: string;
}

interface ScenarioAc {
  readonly id: string;
  readonly seq: number;
  readonly handle: string;
  readonly ref: string;
  readonly statement: string;
  /** Covering Spec handles. */
  readonly coveredBy: readonly string[];
  readonly evidenceNotes: ReadonlyArray<{ id: string; body: string }>;
}

interface ScenarioMilestone {
  readonly milestoneId: string;
  readonly handle: string;
  readonly ref: string;
  readonly title: string;
  readonly stage: MilestoneStage;
  readonly tag: { id: string; scope: string; value: string; label: string };
  readonly acs: readonly ScenarioAc[];
}

/** A step's result and the warnings it returned (concatenated by the caller, never dropped). */
interface Warned<T> {
  readonly value: T;
  readonly warnings: readonly string[];
}

type ScenarioOpened = { scope: ScenarioScope } | { refusal: Record<string, unknown> };

/**
 * Resolve the seeding user and the Memex, and refuse while Milestones are off, before
 * anything is written. Every refusal here is a 404 (an unknown user or Memex; the switch
 * off reads as "milestones do not exist", as the service's own refusal does).
 */
async function openScenario(memexId: string, actorEmail: string | undefined): Promise<ScenarioOpened> {
  const ctx = await seedActorCtx(actorEmail);
  if (!ctx) return { refusal: seedingUserMissing(actorEmail) };
  const prefix = await memexRefPrefix(memexId);
  if (!prefix) return { refusal: { error: `Memex ${memexId} not found` } };
  if (!(await milestonesEnabled(memexId))) {
    return { refusal: { error: MILESTONES_DISABLED_MESSAGE, code: MILESTONES_DISABLED_CODE } };
  }
  return { scope: { ctx, memexId, prefix, suffix: crypto.randomUUID().slice(0, 8) } };
}

/** `YYYY-MM-DD` (GMT) a number of days from today: a target Start accepts. */
function seedTargetDate(daysAhead: number): string {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
}

/** A seeded title, made unique to this call so two seeds in one Memex never share a locator. */
const scenarioTitle = (scope: ScenarioScope, words: string) => `${words} ${scope.suffix}`;

/** A new Spec (in specify), created by the seeding user. */
async function seedScenarioSpec(scope: ScenarioScope, words: string): Promise<ScenarioSpec> {
  const title = scenarioTitle(scope, words);
  const doc = await createDocDraft(
    scope.memexId,
    title,
    `${words}: a made-up Spec seeded for a sign-off journey.`,
    "spec",
    undefined,
    undefined,
    scope.ctx.actorUserId,
    scope.ctx,
  );
  return { docId: doc.id, handle: doc.handle as string, title, phase: "specify", paused: false };
}

/** Walk a Spec forward through the status service, one phase at a time, to `phase`. */
async function walkSpecTo(scope: ScenarioScope, spec: ScenarioSpec, phase: SeedPhase): Promise<ScenarioSpec> {
  const from = SPEC_PHASE_PATH.indexOf(spec.phase);
  const to = SPEC_PHASE_PATH.indexOf(phase);
  for (let i = from + 1; i <= to; i++) {
    await updateDocStatus(scope.memexId, spec.docId, SPEC_PHASE_PATH[i], {
      ctx: scope.ctx,
      expectedStatus: SPEC_PHASE_PATH[i - 1],
    });
  }
  return { ...spec, phase };
}

async function pauseScenarioSpec(scope: ScenarioScope, spec: ScenarioSpec, reason: string): Promise<ScenarioSpec> {
  await pauseSpec(scope.memexId, spec.docId, reason, scope.ctx);
  return { ...spec, paused: true };
}

async function seedScenarioIssue(scope: ScenarioScope, spec: ScenarioSpec, title: string): Promise<ScenarioIssue> {
  const issue = await createIssue({
    memexId: scope.memexId,
    docId: spec.docId,
    type: "bug",
    title,
    body: `${title}. Seeded for a sign-off journey.`,
    source: "human",
    createdByUserId: scope.ctx.actorUserId,
  });
  return { issueId: issue.id, handle: `issue-${issue.seq}`, title, specHandle: spec.handle };
}

/** Several open issues on one Spec, in order. */
async function seedScenarioIssues(scope: ScenarioScope, spec: ScenarioSpec, titles: readonly string[]): Promise<ScenarioIssue[]> {
  const out: ScenarioIssue[] = [];
  for (const title of titles) out.push(await seedScenarioIssue(scope, spec, title));
  return out;
}

/**
 * Create a milestone (owned by the seeding user, with a target date and a new tag value
 * carrying the call's suffix), add its ACs, tag its Specs in, then Start it when asked.
 * The tag service's placement warnings come back with it.
 */
async function seedScenarioMilestone(
  scope: ScenarioScope,
  opts: { words: string; tagWord: string; acs: readonly string[]; specs: readonly ScenarioSpec[]; start: boolean },
): Promise<Warned<ScenarioMilestone>> {
  const title = scenarioTitle(scope, opts.words);
  const created = await createMilestone(scope.ctx, scope.memexId, {
    title,
    ownerUserId: scope.ctx.actorUserId,
    targetDate: seedTargetDate(60),
    tag: { kind: "new", value: `${opts.tagWord}-${scope.suffix}` },
  });
  const ref = `${scope.prefix}/milestones/${created.handle}`;
  const acs: ScenarioAc[] = [];
  for (const statement of opts.acs) {
    const ac = await addMilestoneAc(scope.ctx, scope.memexId, created.handle, statement);
    acs.push({ id: ac.id, seq: ac.seq, handle: ac.handle, ref: `${ref}/acs/${ac.handle}`, statement, coveredBy: [], evidenceNotes: [] });
  }
  const label = `${created.tag.scope}::${created.tag.value}`;
  const warnings = await tagSpecsInto(scope.ctx, scope.memexId, label, opts.specs.map((s) => s.docId));
  if (opts.start) await startMilestone(scope.ctx, scope.memexId, created.handle);
  const milestone: ScenarioMilestone = {
    milestoneId: created.id,
    handle: created.handle,
    ref,
    title,
    stage: opts.start ? "in_progress" : "plan",
    tag: { ...created.tag, label },
    acs,
  };
  return { value: milestone, warnings };
}

/** The milestone with one AC replaced by `change(ac)`. */
const withAc = (m: ScenarioMilestone, seq: number, change: (ac: ScenarioAc) => ScenarioAc): ScenarioMilestone => ({
  ...m,
  acs: m.acs.map((ac) => (ac.seq === seq ? change(ac) : ac)),
});

/** Link covering Specs (members of the milestone) to one of its ACs. */
async function coverScenarioAc(
  scope: ScenarioScope,
  m: ScenarioMilestone,
  seq: number,
  specs: readonly ScenarioSpec[],
): Promise<ScenarioMilestone> {
  const edited = await editMilestoneAcEvidence(scope.ctx, scope.memexId, m.handle, seq, { covers: specs.map((s) => s.handle) });
  const coveredBy = edited.covers?.specs.map((s) => s.handle) ?? [];
  return withAc(m, seq, (ac) => ({ ...ac, coveredBy }));
}

/** Add one evidence note, by the seeding user, to one of the milestone's ACs. */
async function noteScenarioAc(scope: ScenarioScope, m: ScenarioMilestone, seq: number, body: string): Promise<ScenarioMilestone> {
  const edited = await editMilestoneAcEvidence(scope.ctx, scope.memexId, m.handle, seq, { add: body });
  const added = edited.added ? [{ id: edited.added.id, body: edited.added.body }] : [];
  return withAc(m, seq, (ac) => ({ ...ac, evidenceNotes: [...ac.evidenceNotes, ...added] }));
}

async function moveScenarioStage(scope: ScenarioScope, m: ScenarioMilestone, to: MilestoneStage): Promise<ScenarioMilestone> {
  const moved = await changeMilestoneStage(scope.ctx, scope.memexId, m.handle, to);
  return { ...m, stage: moved.to };
}

/** A milestone without its ACs: the milestones a journey only moves into or ranks against. */
const milestoneHead = (m: ScenarioMilestone) => ({
  milestoneId: m.milestoneId,
  handle: m.handle,
  ref: m.ref,
  title: m.title,
  stage: m.stage,
  tag: m.tag,
});

// Journey C. The Specs are created, tagged in and the milestone started while all are
// in Specify (a Spec Done before Start is not counted); then each walks to its phase.
// `draft` names the Spec left where it started (spec-664: Specify, not a draft phase).
testOnlyRouter.post("/seed-milestone-signoff-scenario", async (c) => {
  const parsed = signOffSeedSchema("in_progress").safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const opened = await openScenario(parsed.data.memexId, parsed.data.actorEmail);
  if ("refusal" in opened) return c.json(opened.refusal, 404);
  const { scope } = opened;

  const drafts = {
    done: await seedScenarioSpec(scope, "Ledger export"),
    verify: await seedScenarioSpec(scope, "Search filters"),
    build: await seedScenarioSpec(scope, "Offline drafts"),
    draft: await seedScenarioSpec(scope, "Bulk import"),
    paused: await seedScenarioSpec(scope, "Reminder digest"),
  };
  const seeded = await seedScenarioMilestone(scope, {
    words: "Beacon beta",
    tagWord: "beacon",
    acs: ["A reader can export their ledger as a spreadsheet", "Search narrows by status and owner"],
    specs: Object.values(drafts),
    start: true,
  });
  const second = await seedScenarioMilestone(scope, {
    words: "Meadow follow-on",
    tagWord: "meadow",
    acs: [],
    specs: [],
    start: false,
  });
  const specs = {
    done: await walkSpecTo(scope, drafts.done, "done"),
    verify: await walkSpecTo(scope, drafts.verify, "verify"),
    build: await walkSpecTo(scope, drafts.build, "build"),
    draft: drafts.draft,
    paused: await pauseScenarioSpec(scope, await walkSpecTo(scope, drafts.paused, "specify"), "Waiting on a design review"),
  };
  const issues = {
    onDone: await seedScenarioIssues(scope, specs.done, ["Export drops the last row", "Export ignores the date filter"]),
    onVerify: await seedScenarioIssues(scope, specs.verify, ["Owner filter ignores archived people", "Status filter forgets its choice"]),
    onDraft: await seedScenarioIssues(scope, specs.draft, ["Import needs a size limit"]),
  };
  const covered = await coverScenarioAc(scope, seeded.value, 1, [specs.done]);
  const noted = await noteScenarioAc(scope, covered, 2, "Checked by hand on the staging board: both filters narrow the list.");
  const milestone = parsed.data.stage === "sign_off" ? await moveScenarioStage(scope, noted, "sign_off") : noted;
  return c.json({
    milestone,
    second: milestoneHead(second.value),
    specs,
    issues,
    warnings: [...seeded.warnings, ...second.warnings],
  });
});

// Journey D. Another live milestone (In progress, one Spec) is ranked directly above
// this one, so a reopen visibly returns it to second place, not trivially the first.
// Both of its own Specs are Done, ac-1 is covered and ac-2 has a note, and nothing is
// accepted: accepting both is all Mark done waits on.
testOnlyRouter.post("/seed-milestone-ready-for-done", async (c) => {
  const parsed = signOffSeedSchema("sign_off").safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const opened = await openScenario(parsed.data.memexId, parsed.data.actorEmail);
  if ("refusal" in opened) return c.json(opened.refusal, 404);
  const { scope } = opened;

  const drafts = [await seedScenarioSpec(scope, "Calendar sync"), await seedScenarioSpec(scope, "Status badges")];
  const seeded = await seedScenarioMilestone(scope, {
    words: "Orchard pilot",
    tagWord: "orchard",
    acs: ["Events appear on the team calendar within a minute", "Every card shows its status at a glance"],
    specs: drafts,
    start: true,
  });
  const above = await seedScenarioMilestone(scope, {
    words: "Juniper rollout",
    tagWord: "juniper",
    acs: [],
    specs: [await seedScenarioSpec(scope, "Usage report")],
    start: true,
  });
  await rankMilestone(scope.ctx, scope.memexId, above.value.handle, { before: seeded.value.handle });
  const specs: ScenarioSpec[] = [];
  for (const spec of drafts) specs.push(await walkSpecTo(scope, spec, "done"));
  const covered = await coverScenarioAc(scope, seeded.value, 1, [specs[0]]);
  const noted = await noteScenarioAc(scope, covered, 2, "Reviewed with the pilot group: badges read clearly on every board.");
  const milestone = parsed.data.stage === "sign_off" ? await moveScenarioStage(scope, noted, "sign_off") : noted;
  return c.json({
    milestone,
    above: milestoneHead(above.value),
    specs,
    warnings: [...seeded.warnings, ...above.warnings],
  });
});

// The Done tab. Two Specs delivered and one left in Draft; one issue on each delivered
// Spec. At Sign off the Draft Spec is marked won't do and one issue won't fix, the other
// left open; ac-1 (covered) is accepted plainly and ac-2 (with a note) with an exception;
// then Mark done freezes the record, which the response returns as written.
testOnlyRouter.post("/seed-done-milestone", async (c) => {
  const parsed = doneSeedSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const opened = await openScenario(parsed.data.memexId, parsed.data.actorEmail);
  if ("refusal" in opened) return c.json(opened.refusal, 404);
  const { scope } = opened;

  const drafts = {
    delivered: await seedScenarioSpec(scope, "Archive viewer"),
    deliveredToo: await seedScenarioSpec(scope, "Share links"),
    wontDo: await seedScenarioSpec(scope, "Theme picker"),
  };
  const seeded = await seedScenarioMilestone(scope, {
    words: "Compass launch",
    tagWord: "compass",
    acs: ["Readers can browse every archived page", "A shared link opens without signing in"],
    specs: Object.values(drafts),
    start: true,
  });
  const specs = {
    delivered: await walkSpecTo(scope, drafts.delivered, "done"),
    deliveredToo: await walkSpecTo(scope, drafts.deliveredToo, "done"),
    wontDo: drafts.wontDo,
  };
  const issues = {
    leftOpen: await seedScenarioIssue(scope, specs.delivered, "Viewer loses the scroll position"),
    wontFix: await seedScenarioIssue(scope, specs.deliveredToo, "Links could carry a custom slug"),
  };
  const covered = await coverScenarioAc(scope, seeded.value, 1, [specs.delivered]);
  const noted = await noteScenarioAc(scope, covered, 2, "Opened in a private window: the page loads for a visitor.");
  const signedOff = await moveScenarioStage(scope, noted, "sign_off");
  const left = await settleLeftoverSpec(scope.ctx, scope.memexId, signedOff.handle, specs.wontDo.handle, {
    wontDo: { reason: "Themes wait for the new design system" },
  });
  const settled = await settleIssue(
    scope.ctx,
    scope.memexId,
    signedOff.handle,
    { spec: issues.wontFix.specHandle, issue: issues.wontFix.handle },
    { wontFix: { reason: "Slugs are out of scope for launch" } },
  );
  await setMilestoneAcAcceptance(scope.ctx, scope.memexId, signedOff.handle, 1, { kind: "accept" });
  await setMilestoneAcAcceptance(scope.ctx, scope.memexId, signedOff.handle, 2, {
    kind: "accept",
    exception: "Links expire after a week, not a month",
    note: "Agreed with the launch group",
  });
  // Mark done always sets done_at and the record together (stage.ts applyMarkDone).
  const done = await changeMilestoneStage(scope.ctx, scope.memexId, signedOff.handle, "done");
  const milestone = { ...signedOff, stage: done.to, doneAt: (done.doneAt as Date).toISOString() };
  return c.json({
    milestone,
    specs,
    issues,
    record: done.doneRecord,
    warnings: [...seeded.warnings, ...(left.warnings ?? []), ...(settled.warnings ?? [])],
  });
});

// Mark done's confirm read (getMarkDoneCheck): what holds it, and the dec-6 warnings.
// 404 when the handle names no live milestone in the Memex, or while Milestones are off.
testOnlyRouter.get("/milestone-mark-done-check", async (c) => {
  const parsed = milestoneQuerySchema.safeParse({ memexId: c.req.query("memexId"), handle: c.req.query("handle") });
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  return c.json({ check: await getMarkDoneCheck(parsed.data.memexId, parsed.data.handle) });
});
