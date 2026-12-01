// E2E seed helpers — thin HTTP clients of the server's test-only router
// (packages/server/src/routes/__test__.ts, mounted at /api/__test__ only when
// MEMEX_ANTHROPIC_FAKE=1). Per spec-172 dec-2 the e2e package no longer touches
// Postgres directly: every seed / read / cleanup goes through the server's real
// services, so seeded mutations emit on the unified bus [per std-8] and schema
// drift breaks the SERVER build loudly instead of rotting silently here.
//
// Base URL: the server origin. We hit the API directly (default 8090, matching
// the anthropic-fake helper) rather than via the Vite proxy, so seeding is
// independent of the browser page and any /api proxy rewrites.

// Default tracks E2E_SERVER_PORT so a port override moves the helpers with the
// server (overriding one without the other sent every request to a dead port).
const API_URL =
  process.env.E2E_API_URL ??
  `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;

async function call<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`${API_URL}/api/__test__${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`__test__ ${method} ${path} failed (${res.status}): ${text}`);
  }
  return (await res.json()) as T;
}

export interface PersonalMemex {
  memexId: string;
  namespaceSlug: string;
  memexSlug: string;
}

/**
 * Resolve a user's personal memex by email → the slugs the path-based URL
 * helpers build `/<ns>/<mx>/...` from, plus the memex id for seeding. Returns
 * null when the user (or its namespace/memex) doesn't exist yet — callers that
 * race the dev-user bootstrap poll until it appears.
 */
export async function getPersonalMemexByEmail(
  email: string
): Promise<PersonalMemex | null> {
  const { memex } = await call<{ memex: PersonalMemex | null }>(
    "GET",
    `/personal-memex?email=${encodeURIComponent(email)}`
  );
  return memex;
}

/** Upsert a user and lazily provision its personal namespace + memex. */
export async function ensureUser(email: string): Promise<string> {
  const { userId } = await call<{ userId: string }>("POST", "/ensure-user", {
    email,
  });
  return userId;
}

/**
 * Set a user's display name so the app skips the onboarding profile screen and
 * routes straight to the tenant. The server's dev-user bypass creates
 * dev@memex.ai WITHOUT a name (→ Onboarding), so journeys (and globalSetup) call
 * this to land on the Specs board.
 */
export async function setUserName(email: string, name: string): Promise<void> {
  await call("POST", "/user-name", { email, name });
}

/**
 * spec-574: set a user's avatar letters and colour; nulls return them to the automatic
 * look. The per-test fixture resets the dev user this way so a chosen avatar can't leak.
 */
export async function setUserAvatar(
  email: string,
  avatar: { avatarLabel: string | null; avatarColor: string | null },
): Promise<void> {
  await call("POST", "/user-avatar", { email, ...avatar });
}

/**
 * Clear a user's display name — the onboarding journey's precondition (it then
 * walks the profile-setup screen). The per-test fixture re-sets the name
 * afterwards so a cleared name can't leak into later journeys.
 */
export async function clearUserName(email: string): Promise<void> {
  await call("POST", "/user-name", { email, name: null });
}


/**
 * Set/clear a user's identity_confirmed_at (spec-305). `confirmed: false` un-confirms
 * so the user lands on the Home Canvas welcome step (needsOnboarding now keys off this);
 * the per-test fixture re-confirms afterwards so a cleared flag can't leak into other
 * journeys.
 */
export async function setIdentityConfirmed(email: string, confirmed: boolean): Promise<void> {
  await call("POST", "/identity-confirmed", { email, confirmed });
}

/**
 * Seed a Spec into a memex through the server's createDocDraft service — so the
 * bus emits `document created` and the SSE-reactive UI sees it like a real Spec.
 * The service mints the handle; we return both the docId (cleanup) and the
 * handle (the canonical `/<ns>/<mx>/specs/<handle>` path the journey navigates).
 */
export async function seedSpecInMemex(opts: {
  memexId: string;
  title: string;
  purpose?: string;
  createdByUserId?: string;
}): Promise<{ docId: string; handle: string; sectionId: string | null }> {
  return call<{ docId: string; handle: string; sectionId: string | null }>(
    "POST",
    "/seed-spec",
    opts,
  );
}

/**
 * Seed a published What's New entry into the GLOBAL feed (spec-200) — the
 * env-gated equivalent of the deploy-time generation step. Idempotent on
 * sourceSpecRef; returns the row id (or null if one already existed).
 */
export async function seedWhatsNewEntry(opts: {
  sourceSpecRef: string;
  sourceSpecHandle: string;
  title: string;
  whatText: string;
  whyText: string;
  /** spec-439 t-3: optional ISO timestamp to backdate the entry's publishedAt. */
  publishedAt?: string;
}): Promise<{ id: string | null }> {
  return call<{ id: string | null }>("POST", "/seed-whats-new", opts);
}

/** Clear the global What's New feed so a seeded entry can't leak into other journeys. */
export async function clearWhatsNewEntries(): Promise<void> {
  await call("DELETE", "/whats-new");
}

/** Hard-delete a seeded doc by id (cascades to its sections). */
export async function deleteDoc(docId: string): Promise<void> {
  await call("DELETE", `/doc/${docId}`);
}

/** Drop every org membership for a user — resets team state between journeys. */
export async function clearOrgMemberships(email: string): Promise<void> {
  await call("POST", "/clear-org-memberships", { email });
}

/**
 * Delete every NON-DEMO spec a user authored (demo specs are left intact). Keeps the
 * per-test dev baseline clean and predictable — a real spec leaked by an earlier journey
 * would otherwise surface on the board / graph. (spec-498: the landing is now uniformly
 * Trails and no longer varies by `journeyMilestones.hasSpec`.)
 */
export async function clearUserSpecs(email: string): Promise<void> {
  await call("POST", "/clear-user-specs", { email });
}

/**
 * Tear down test-created namespaces (and everything under them) and/or loose
 * docs. Best-effort cleanup driven by the per-test resource tracker.
 */
export async function cleanup(opts: {
  namespaceSlugs?: string[];
  docIds?: string[];
}): Promise<void> {
  await call("POST", "/cleanup", opts);
}

// ── tenancy seed clients (spec-172 t-6 / ac-5) ───────────────────────────────
// Thin HTTP wrappers over the test-only tenancy endpoints. Used by the tenancy
// journeys to provision orgs, memberships, invite/verification tokens and
// verified domains without raw SQL or Postmark.

/**
 * Mark a user's email verified — the precondition the real CreateOrgForm gates
 * on (session.user.emailVerified) and createOrgForUser enforces. The org-creation
 * journey calls this on the dev user before driving the form.
 */
export async function markEmailVerified(email: string): Promise<void> {
  await call("POST", "/mark-email-verified", { email });
}

export interface SeededOrg {
  orgId: string;
  namespaceSlug: string;
  memexSlug: string;
  memexId: string;
}

/**
 * Seed an Org + default Memex with `ownerEmail` as administrator. The journey
 * navigates the returned `/<namespaceSlug>/<memexSlug>/...` paths. Track
 * `namespaceSlug` with `resources.slug(...)` so afterEach tears it down.
 */
export async function seedOrg(opts: {
  ownerEmail: string;
  slug: string;
  name?: string;
  memexSlug?: string;
  memexName?: string;
}): Promise<SeededOrg> {
  return call<SeededOrg>("POST", "/seed-org", opts);
}

/**
 * spec-171 (ac-2): put a seeded org on a PAID Stripe tier so the
 * Settings > Org > Billing seat-change UI renders. BillingTab gates the
 * seat-change section on tier ∈ {premium, enterprise}, and orgs.ts resolves the
 * tier to "free" unless BOTH stripeCustomerId AND planTier are set — so both are
 * required. Mint a UNIQUE stripeCustomerId per seed (orgs_stripe_customer_id_unique).
 * stripeSubscriptionId is optional (the seat-change journey intercepts the preview
 * GET + update PATCH at the browser, so no real Stripe call is made).
 */
export async function setOrgBilling(opts: {
  orgId: string;
  stripeCustomerId: string;
  planTier: "premium" | "enterprise" | "self-hosted-enterprise";
  seatsPurchased?: number;
  stripeSubscriptionId?: string;
}): Promise<void> {
  await call("POST", "/set-org-billing", opts);
}

/** Add a member (default active member) to a seeded org. */
export async function addOrgMember(opts: {
  orgId: string;
  email: string;
  role?: "member" | "administrator";
  status?: "active" | "disabled";
}): Promise<{ userId: string }> {
  return call<{ ok: boolean; userId: string }>("POST", "/org-add-member", opts);
}

/** spec-320 (ac-11): @-mention a user on a comment through the real addMentions
 *  service (no raw SQL, std-28). Backs spec-315's "mentions-me" home card. */
export async function seedCommentMention(opts: {
  memexId: string;
  commentId: string;
  userEmail: string;
  mentionedByEmail?: string;
}): Promise<{ ok: boolean; userId: string }> {
  return call("POST", "/seed-comment-mention", opts);
}

/** spec-320 (ac-11): set a comment's assignee through the real assignComment
 *  service (sets the columns + guarantees the mention row). Backs spec-315's
 *  "assigned-to-me" home card. */
export async function setCommentAssignee(opts: {
  memexId: string;
  commentId: string;
  assigneeEmail: string;
  assignedByEmail?: string;
}): Promise<{ ok: boolean; assigneeUserId: string }> {
  return call("POST", "/set-comment-assignee", opts);
}

/** Add a claimed (unverified) email domain to a seeded org. */
export async function addOrgDomain(opts: {
  orgId: string;
  domain: string;
}): Promise<void> {
  await call("POST", "/org-add-domain", opts);
}

/** Mint an invite token for an org — the stand-in for the copied invite URL. */
export async function createInvite(orgId: string): Promise<{ token: string; inviteId: string }> {
  return call<{ token: string; inviteId: string }>("POST", "/create-invite", {
    orgId,
  });
}

/**
 * Mint a domain-verification token for an org's claimed domain — the stand-in
 * for the postmaster@ email (Postmark is never hit). The journey navigates
 * `/verify-domain/:token`.
 */
export async function createDomainVerification(opts: {
  orgId: string;
  domain: string;
}): Promise<{ token: string }> {
  return call<{ token: string }>("POST", "/create-domain-verification", opts);
}

/** Directly verify a domain for an org (no email round-trip) — the winning side of a conflict. */
export async function verifyDomain(opts: {
  orgId: string;
  domain: string;
}): Promise<void> {
  await call("POST", "/verify-domain", opts);
}

// ── lifecycle-spine seed clients (spec-172 t-7 / ac-13) ──────────────────────

/**
 * Resolve a memex id from its (namespaceSlug, memexSlug) pair. The lifecycle-
 * spine journey creates its org + memex through the real UI (which hands back
 * only slugs), but seedSpecInMemex / seedOpenDecision are keyed by memexId —
 * this bridges the two. Returns null until the memex exists (poll if racing the
 * UI create's bus round-trip).
 */
export async function resolveMemexId(
  namespaceSlug: string,
  memexSlug: string
): Promise<string | null> {
  const { memexId } = await call<{ memexId: string | null }>(
    "GET",
    `/resolve-memex?namespaceSlug=${encodeURIComponent(
      namespaceSlug
    )}&memexSlug=${encodeURIComponent(memexSlug)}`
  );
  return memexId;
}

/**
 * Seed an OPEN decision (with structured options) onto a doc through the real
 * createDecision service — so the bus emits `decision created` and the
 * SSE-reactive DecisionPanel renders it like any open decision. The lifecycle-
 * spine journey drives the *resolve* half through the real UI; the
 * *candidate→approve* half is already covered by retained journey-14, so we seed
 * an already-open decision rather than re-walking candidate approval.
 */
export async function seedOpenDecision(opts: {
  memexId: string;
  docId: string;
  title: string;
  context?: string;
  options: { label: string; trade_offs?: string }[];
}): Promise<{ decisionId: string; seq: number }> {
  return call<{ decisionId: string; seq: number }>(
    "POST",
    "/seed-open-decision",
    opts
  );
}

/**
 * Real native-auth signup [per std-13] that returns the raw email-verification
 * token. The production signup handler emails the raw token and auth_tokens
 * persists only its sha256 hash, so the raw value can only be recovered through
 * this seam — Postmark is never contacted.
 *
 * The browser CAN then authenticate as the signed-up user: since the spec-172
 * issue-1 fix, session.ts#resolveBearerUser honours a presented valid session
 * JWT even in dev mode (the dev@memex.ai bypass applies only to token-less
 * requests). See the lifecycle-spine journey's signup leg.
 */
/** spec-633: makes an account look last seen `days` ago, with its Personal Memex seeded. */
export async function makeDormant(opts: {
  email: string;
  days: number;
}): Promise<{ userId: string; memexId: string }> {
  return call<{ userId: string; memexId: string }>("POST", "/make-dormant", opts);
}

export async function signupWithToken(opts: {
  email: string;
  password: string;
  destination?: string;
}): Promise<{ userId: string; verificationToken: string }> {
  return call<{ userId: string; verificationToken: string }>(
    "POST",
    "/signup-with-token",
    opts
  );
}

/** spec-632: a raw verification token for a user who signed up through the form. */
export async function issueVerificationToken(email: string): Promise<string> {
  const { verificationToken } = await call<{ verificationToken: string }>(
    "POST",
    "/issue-verification-token",
    { email },
  );
  return verificationToken;
}

export interface JourneyUsageEvents {
  userId: string | null;
  events: Array<{
    name: string;
    props: Record<string, unknown> | null;
    experienceGroup: string | null;
    actorUserId: string | null;
    occurredAt: string;
  }>;
  source: { utmSource: string | null; utmCampaign: string | null; capturedVia: string | null } | null;
}

/** spec-632: the evidence chain's first link for one user, through the test router. */
export async function readUsageEvents(email: string, since: Date): Promise<JourneyUsageEvents> {
  const query = new URLSearchParams({ email, since: since.toISOString() });
  return call<JourneyUsageEvents>("GET", `/usage-events?${query.toString()}`);
}

// ── spec-188: verify-phase journey seeds ────────────────────────────────────

/** Seed an AC on a Spec; returns the canonical subjectRef for test-event seeding. */
export async function seedAc(opts: {
  memexId: string;
  docId: string;
  kind?: "scope" | "implementation";
  statement: string;
  /** spec-578 t-5: parent the AC on a decision (real createAc parent link). */
  parentDecisionId?: string;
  /** spec-600: seed an agent-proposed criterion (default: active). */
  status?: "proposed" | "active";
}): Promise<{ acId: string; seq: number; subjectRef: string | null }> {
  return call("POST", "/seed-ac", opts);
}

/** Seed an Issue (bug/todo) on a Spec, optionally already resolved/won't-fix. */
export async function seedIssue(opts: {
  memexId: string;
  docId: string;
  type?: "bug" | "todo";
  title: string;
  body?: string;
  status?: "open" | "resolved" | "wont_fix";
}): Promise<{ issueId: string; seq: number }> {
  return call("POST", "/seed-issue", opts);
}

/** spec-660: seed an asset on a document through the real assets service: a link
 *  (`url`), a diagram (`text` + `contentType`) or an image (`imageBase64`). */
export async function seedAsset(opts: {
  memexId: string;
  docId: string;
  title: string;
  purpose?: string;
  url?: string;
  text?: string;
  contentType?: string;
  imageBase64?: string;
}): Promise<{ assetId: string; seq: number }> {
  return call("POST", "/seed-asset", opts);
}

/** Seed a test-event emission for an subjectRef (insert + latest-summary upsert),
 *  bypassing the emission-key gate — drives the spec-188 acceptance-precedence
 *  path (a failing event suppresses a manual acceptance). */
export async function seedTestEvent(opts: {
  subjectRef: string;
  status: "pass" | "fail" | "error";
  testIdentifier?: string;
}): Promise<void> {
  await call("POST", "/seed-test-event", opts);
}

/**
 * spec-234: seed an emission key (permanent CI or ephemeral agent) for a Memex,
 * attributed to a user so it shows in that member's key list. Ephemeral keys are
 * normally minted over MCP (provision_ac_emission) — there's no UI to create one — so
 * the differentiation journey seeds both kinds here.
 */
export async function seedEmissionKey(opts: {
  memexId: string;
  createdByUserId: string;
  kind: "permanent" | "ephemeral";
  name?: string;
  specHandle?: string;
}): Promise<{ id: string; prefix: string }> {
  return call("POST", "/seed-emission-key", opts);
}

// ── spec-199 t-9: security journey seeds ────────────────────────────────────

/** Seed an assignee on a Spec through the real assign service. */
export async function seedAssignee(opts: {
  memexId: string;
  docId: string;
  userId: string;
}): Promise<{ assigneeId: string }> {
  return call("POST", "/seed-assignee", opts);
}

/** Flip a Memex's visibility to public or private. */
export async function setMemexVisibility(opts: {
  memexId: string;
  visibility: "public" | "private";
}): Promise<void> {
  await call("POST", "/set-memex-visibility", opts);
}

/** spec-500: flip a Memex's featured-demo flag. A public + featured Memex is
 *  surfaced read-only in every authenticated user's switcher ("Explore" group). */
export async function setFeaturedDemo(opts: {
  memexId: string;
  isFeaturedDemo: boolean;
}): Promise<void> {
  await call("POST", "/set-featured-demo", opts);
}

/** Disable an org member and bulk-revoke their share tokens via the real
 *  disableMembership service. Caller must ensure a second admin exists in the
 *  org first (so the last-admin guard passes). */
export async function disableMember(opts: {
  orgId: string;
  targetUserId: string;
}): Promise<void> {
  await call("POST", "/disable-member", opts);
}

/** Seed a raw activity_log row with optional sensitive fields. */
export async function seedActivityRow(opts: {
  memexId: string;
  actorUserId?: string | null;
  clientId?: string;
  payload?: unknown;
  narrative?: string;
}): Promise<{ activityId: string }> {
  return call("POST", "/seed-activity", opts);
}

/** Seed a Task on a Spec (spec-188: drives the Build-tab completion Metric
 *  and the Verify-tab task echo). */
export async function seedTask(opts: {
  memexId: string;
  docId: string;
  title: string;
  description?: string;
  status?: "not_started" | "in_progress" | "complete";
  /** spec-579: AC ids the task serves, written through the real createTask path. */
  servesAcIds?: string[];
}): Promise<{ taskId: string; seq: number }> {
  return call("POST", "/seed-task", opts);
}

/**
 * spec-448 t-12: cut a version through the real cutVersion service, optionally
 * attributed to an actor OTHER than the browser's dev session (`actorUserId`).
 * Every other versioning action is driven through the real UI — this seed
 * exists only for the "someone else moved the spec on while I wasn't looking"
 * precondition the catch-up-dialog journey needs: cutVersion never touches
 * doc_views (only the authenticated GET /docs/:id does, t-5), so a cut made
 * out of band here can advance the doc's current version WITHOUT advancing
 * the browser session's own last-seen marker the way driving the cut through
 * the UI (and its post-cut reloadDoc()) would.
 */
export async function seedVersionCut(opts: {
  memexId: string;
  docId: string;
  name: string;
  carryForward?: Array<"decisions" | "acs" | "tasks" | "issues" | "comments">;
  actorUserId?: string;
}): Promise<{ versionId: string; versionNumber: number }> {
  return call("POST", "/seed-version-cut", opts);
}

/**
 * spec-259 t-5: seed an OPEN comment on a section / decision / task through the
 * real comment services (so it emits on the bus [per std-8]). Backs the
 * Specify-phase open-comment parity journey — the open-comment summary and the
 * per-comment WHO/WHEN byline render off comments seeded this way.
 */
export async function seedComment(opts: {
  memexId: string;
  target: "section" | "decision" | "task";
  targetId: string;
  authorName?: string;
  content?: string;
  commentType?: string;
}): Promise<{ commentId: string; seq: number }> {
  return call("POST", "/seed-comment", opts);
}

/**
 * spec-515 t-10 / ac-2 — the REAL one-click unsubscribe URL for a seeded user.
 *
 * Minted server-side because the token is an HMAC over the userId signed with a
 * secret the browser never sees (services/email/unsubscribe-token.ts). Asking the
 * server for the same URL `unsubscribeUrl()` puts in every lifecycle email is what
 * makes the journey exercise the actual link a mail client follows — a hand-built
 * approximation could pass while the shipped link stays broken, which is precisely
 * the defect spec-515 exists to fix.
 */
export async function getUnsubscribeUrl(email: string): Promise<string> {
  const { url } = await call<{ url: string }>("POST", "/unsubscribe-url", { email });
  return url;
}

/**
 * Whether the lifecycle-email PRE-SEND GATE would suppress this user.
 *
 * Read through `isLifecycleEmailUnsubscribed` — the same function
 * `sendLifecycleEmail` consults before any activation/win-back send
 * (services/email/lifecycle-send.ts) — so the journey asserts what the send path
 * will actually see, not a schema column.
 */
export async function isLifecycleUnsubscribed(email: string): Promise<boolean> {
  const { unsubscribed } = await call<{ unsubscribed: boolean }>(
    "POST",
    "/lifecycle-unsubscribed",
    { email },
  );
  return unsubscribed;
}
