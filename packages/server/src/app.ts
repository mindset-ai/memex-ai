import { getHeapStatistics } from "node:v8";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { robotsNoindex } from "./middleware/robots-noindex.js";
import { errorHandler } from "./middleware/error-handler.js";
import { sessionMiddleware, publicSessionMiddleware, allowReadOnlyWrites } from "./middleware/session.js";
import { memexesRouter } from "./routes/memexes.js";
import { docs } from "./routes/documents.js";
import { comments } from "./routes/comments.js";
import { decisionsRouter } from "./routes/decisions.js";
import { tasksRouter } from "./routes/tasks.js";
import { issuesRouter } from "./routes/issues.js";
import { issuesList } from "./routes/issues-list.js";
import { inbox } from "./routes/inbox.js";
import { acsRouter } from "./routes/acs.js";
import { standardsRouter } from "./routes/standards.js";
import { skillsRouter } from "./routes/skills.js";
import { emissionKeysRouter } from "./routes/emission-keys.js";
import { discordWebhookRouter } from "./routes/.ee/discord-webhook.js";
import { stripeWebhookRouter } from "./routes/stripe-webhook.js";
import { postmarkWebhookRouter } from "./routes/postmark-webhook.js";
import { docAssigneesRouter } from "./routes/doc-assignees.js";
import { versionsRouter } from "./routes/versions.js";
import { executionPlans } from "./routes/execution-plans.js";
import { llmRouter } from "./routes/llm.js";
import { mindsetRouter } from "./routes/mindset.js";
import { agentToolsRouter } from "./routes/agent-tools.js";
import { docEventsRouter } from "./routes/doc-events.js";
import { presenceRouter } from "./routes/presence.js";
import { analytics } from "./routes/analytics.js";
import { telemetryRouter } from "./routes/telemetry.js";
import { firstRunHomeRouter } from "./routes/first-run-home.js";
import { anonTelemetryRouter } from "./routes/anon-telemetry.js";
import { waitlist } from "./routes/waitlist.js";
import { live } from "./routes/live.js";
import { redirectsRouter } from "./routes/redirects.js";
import { auth } from "./routes/auth.js";
import { invitesAcceptRouter, invitesAdminRouter } from "./routes/invites.js";
import { teamRouter } from "./routes/team.js";
import { shareRouter } from "./routes/share.js";
import { unsubscribeRouter } from "./routes/unsubscribe.js";
import { backstageRouter } from "./routes/backstage.js";
import { cliAuth, mcpTokensRouter } from "./routes/cli-auth.js";
import { gettingStartedRouter } from "./routes/getting-started.js";
import { oauth, isOAuthEnabled } from "./routes/oauth/index.js";
import { wellKnown, publicBaseUrl } from "./routes/well-known.js";
import driftRouter from "./routes/drift.js";
import { search } from "./routes/search.js";
// spec-590 t-13 — milestone routes (tenant-mounted only).
import { milestonesRouter } from "./routes/milestones.js";
import { internalLifecycleRouter } from "./routes/internal-lifecycle.js";
import { opsRouter } from "./routes/ops.js";
import { testEventsRouter } from "./routes/test-events.js";
// spec-692 t-2 (Enterprise Edition): the Outcome events endpoint and its sending keys.
import { outcomeEventsRouter } from "./routes/.ee/outcomes/events.js";
import { outcomeSendingKeysRouter } from "./routes/.ee/outcomes/sending-keys.js";
import { outcomePageReadRouter } from "./routes/.ee/outcomes/page-read.js";
import { mountFlatApi } from "./routes/flat-api-mounts.js";
import { specCheckoutRouter } from "./routes/spec-checkout.js";
import { hookKeysRouter } from "./routes/hook-keys.js";
import { testOnlyRouter } from "./routes/__test__.js";
import { assetsRouter } from "./routes/assets.js";
import { storageLocalRouter } from "./routes/storage-local.js";
import { devToolsRouter, shouldMountDevTools } from "./routes/__dev__.js";
import { resolveEnv } from "./services/usage-events.js";
import { hostGuard, memexResolver } from "./middleware/memex-resolver.js";
import { visitorMiddleware } from "./middleware/visitor.js";
import { emissionAdmission } from "./middleware/emission-admission.js";
import { rewriteBriefPathToSpec } from "./services/redirects.js";
import { isAllowedOrigin } from "./middleware/cors-policy.js";
import { meRouter } from "./routes/me.js";
import { journeyRouter } from "./routes/journey.js";
import { whatsNewRouter } from "./routes/whats-new.js";
import { orgsRouter, orgsCurrentRouter } from "./routes/orgs.js";
import { scaffoldRouter } from "./routes/scaffold.js";
import { personalScaffoldRouter } from "./routes/personal-scaffold.js";
import { namespacesRouter } from "./routes/namespaces.js";
import { consentRouter } from "./routes/consent.js";
import { getBusRelay } from "./services/bus-relay.js";
import { createMcpServer } from "./mcp/tools.js";
import { readMcpPostBody } from "./mcp/bounded-body.js";
import { resolveOperation, resolveRetiredCall } from "@memex/shared";
import {
  aliasArgumentError,
  argMigrationErrorMessage,
  phaseValueMigrationErrorMessage,
} from "./mcp/migration-map.js";
import { verifyMcpToken, bumpLastUsed } from "./services/mcp-tokens.js";
import { verifyAccessToken } from "./services/oauth/access-tokens.js";
import { isDevMode, ensureDevMemberships } from "./middleware/session.js";
import { upsertUserByEmail } from "./services/users.js";
import { logToolCall, upsertSession, parseClientIp } from "./services/mcp-telemetry.js";
import { recordGuidanceServed, resolveMcpGuidance } from "./services/mcp-onboarding.js";
import { parseGeoHeader, GEO_LATLONG_HEADER } from "./services/geo.js";
import { recordMcpConnected } from "./services/funnel-events.js";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { resolveMcpSessionIdentity } from "./mcp/session-identity.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = new Hono();

// CORS policy lives in middleware/cors-policy.ts so it can be unit-tested without
// pulling in the DB connection. See that file for the rationale on each entry.

app.use("*", secureHeaders());

// spec-644 dec-1 — non-prod deploys (MEMEX_DEPLOY_ENV set and != prod) stamp
// `X-Robots-Tag: noindex, nofollow` on every response, including errors and 404s,
// so int stays out of search indexes. Registered first so it wraps everything.
app.use("*", robotsNoindex);

app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return null;
      return isAllowedOrigin(origin) ? origin : null;
    },
  })
);

app.onError(errorHandler);

// Per std-2: hosts other than the apex / dev hosts return 404. There is no
// subdomain-based tenant routing.
app.use("*", hostGuard);

// b-105 dec-6 — permanent 301 from legacy /briefs/b-N paths (and child paths)
// to /specs/spec-N. Runs BEFORE memexResolver because we want the redirect
// to fire regardless of whether the underlying tenant resolves locally —
// the URL shape is the only signal we need, and resolving the destination
// is the subsequent request's concern. Pure regex match against the path
// (no DB lookup); see services/redirects.ts rewriteBriefPathToSpec for the
// five patterns covered.
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  // Strip leading slash — rewriteBriefPathToSpec patterns expect the path
  // without it.
  const path = url.pathname.replace(/^\//, "");
  const rewrite = rewriteBriefPathToSpec(path);
  if (rewrite) {
    const destination = `/${rewrite.destination}${url.search}`;
    return c.redirect(destination, rewrite.status);
  }
  return next();
});

// spec-525 t-4 / spec-665 t-3 — the emission gate's mode marker (x-memex-emission-gate)
// on every /api/test-events response, so the post-deploy smoke can prove the gate is
// mounted and in the intended mode. Placed ahead of memexResolver because it needs no
// tenant context and does no database work. The admission RULE itself — the per-Memex
// backlog mark (spec-665 dec-4) — runs inside the routes, after the emission key is
// verified, because it needs the key's Memex. Default mode is SHADOW (log, don't refuse).
//
// spec-665 t-4 (ac-10) — `x-memex-service` says which Cloud Run service answered. The load
// balancer sends /api/test-events[/*] to `memex-ingest` and everything else to `memex-api`,
// both running this same image, so the response is otherwise identical either way. The
// post-deploy smoke (ingest-route.smoke.test.ts) reads it to prove the route end to end.
// Registered BEFORE the gate so a 429 carries it too. K_SERVICE is set by Cloud Run itself;
// unset (local dev, tests) means no header. Scoped to the paths the smoke probes — a service
// name is not a secret, but nothing else needs it.
//
// spec-676 t-1 (ac-9) — `x-memex-heap-limit-mb` rides the same paths, for the same reader: the
// V8 heap limit THIS instance is actually running with, in whole MB. The post-deploy smoke
// (heap-limit.smoke.test.ts) compares it with the ceiling scripts/deploy-config.sh declares,
// which is the only check that would have caught "the repo says one thing, the live service
// another" on 2026-12-10. Read once: the limit is fixed at process start. One number and
// nothing else — no usage, no host memory.
const SERVING_SERVICE = process.env.K_SERVICE;
if (SERVING_SERVICE) {
  const HEAP_LIMIT_MB = String(Math.round(getHeapStatistics().heap_size_limit / (1024 * 1024)));
  for (const path of ["/api/test-events/*", "/api/test-events", "/api/health"]) {
    app.use(path, async (c, next) => {
      await next();
      c.res.headers.set("x-memex-service", SERVING_SERVICE);
      c.res.headers.set("x-memex-heap-limit-mb", HEAP_LIMIT_MB);
    });
  }
}
app.use("/api/test-events/*", emissionAdmission);
app.use("/api/test-events", emissionAdmission);

// Per dec-3: tenants live in the path. memexResolver parses /<namespace>/<memex>/
// (or /api/<namespace>/<memex>/...) and attaches the resolved namespace + memex
// to the request context. Authorization happens per-route. Routes that don't
// carry the prefix (entity-keyed lookups, /api/health, etc.) are skipped.
app.use("*", memexResolver);

// spec-254 t-2 — expose the consented visitor_id (from the .memex.ai cookie, or an
// inbound ?aid=) on the request context for the identify merge (auth routes) and
// the /telemetry stamp. Pure reader: never mints, never Set-Cookie (the consented
// client owns that, dec-4=B). Runs ahead of the per-route session middlewares so
// authenticated AND anonymous /api requests carrying a cookie expose the id.
app.use("/api/*", visitorMiddleware);

app.get("/api/health", (c) => {
  // Cross-instance bus relay status (spec-156 ac-12). The std-17 post-deploy
  // smoke asserts `relay.listening` is true on int and prod. When no relay is
  // attached (single-process / local dev / tests) the field is null — distinct
  // from "attached but not yet listening", so smoke can tell the two apart.
  const relay = getBusRelay();

  // spec-512 dec-3 — workspace identity, LOCAL ONLY.
  //
  // Parallel worktrees share one loopback. Playwright runs with
  // `reuseExistingServer`, so without a way to ask "whose server is this?" a
  // second worktree silently reuses the first one's server and runs its
  // journeys against another branch's code, reporting a pass. This field is
  // how scripts/ci/e2e-preflight.mjs tells its own server from a foreign one.
  //
  // Emitted ONLY when MEMEX_WORKSPACE_ID is set. The local tooling sets it; no
  // deploy path does, so the deployed payload stays byte-identical to what it
  // has always been (pinned by a regression test). The value is the 8-char
  // sha1 digest of the workspace path, never the path itself — /api/health is
  // unauthenticated and internet-reachable, so even a gate that failed open
  // must leak nothing about the host filesystem.
  //
  // NOT an authentication mechanism: it answers "is this the server I
  // started?", not "is this server trustworthy". It defends against two of
  // your own worktrees colliding, and nothing else.
  // ENFORCED, not merely intended: only an 8-char hex digest is ever published.
  // Adversarial review booted this server with
  // MEMEX_WORKSPACE_ID=/Users/me/secret-project/acme-merger and the unauthenticated
  // endpoint echoed the path verbatim. The sibling variable MEMEX_WORKSPACE_ROOT
  // *is* a path, so one _ID/_ROOT slip would leak host layout to the internet.
  // Anything not matching the digest shape is dropped rather than published.
  const raw = process.env.MEMEX_WORKSPACE_ID?.trim();
  const workspace = raw && /^[0-9a-f]{8}$/.test(raw) ? raw : undefined;

  return c.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    relay: relay ? relay.health() : null,
    ...(workspace ? { workspace } : {}),
  });
});

// Bootstrap installer scripts. Served at /install.{sh,ps1} (no /api prefix) so the
// curl/iwr commands fit on one terminal line. Cached per-process — the contents are
// part of the deployed image and don't change at runtime.
//
// In dev `__dirname` is `src/`; in prod it's `dist/`. The build step copies the
// bootstrap directory next to the compiled output so a single relative path works in
// both modes.
const bootstrapDir = join(__dirname, "..", "bootstrap");
let cachedSh: string | null = null;
let cachedPs1: string | null = null;
// Dev-only static bearer for local MCP work. Gated by isDevMode() — in any
// non-dev environment this falls through to verifyMcpToken which rejects it
// as a normal unknown token. The value is intentionally loud + obvious so a
// reader of leaked logs can't mistake it for a real PAT.
const DEV_LOCAL_BEARER = "mxt_DEV_LOCAL_ONLY_NEVER_PRODUCTION";

// install.sh / install.ps1 contain a `{{API_BASE_URL}}` placeholder so the
// "Source: …" comment header matches the host they're served from. Substitute
// at first-read time using APP_BASE_URL (the same env var Cloud Run gets per
// deploy-config.sh). Dev fallback matches int's current host so local server
// behaves unchanged.
function renderInstallTemplate(raw: string): string {
  const base = process.env.APP_BASE_URL ?? "https://int.memex.ai";
  return raw.replace(/\{\{API_BASE_URL\}\}/g, base);
}

app.get("/install.sh", async (c) => {
  if (!cachedSh) {
    const raw = await readFile(join(bootstrapDir, "install.sh"), "utf8");
    cachedSh = renderInstallTemplate(raw);
  }
  c.header("Cache-Control", "public, max-age=300");
  return c.body(cachedSh, 200, { "Content-Type": "text/x-shellscript; charset=utf-8" });
});
app.get("/install.ps1", async (c) => {
  if (!cachedPs1) {
    const raw = await readFile(join(bootstrapDir, "install.ps1"), "utf8");
    cachedPs1 = renderInstallTemplate(raw);
  }
  c.header("Cache-Control", "public, max-age=300");
  return c.body(cachedPs1, 200, { "Content-Type": "text/x-powershell; charset=utf-8" });
});

// The /install/ac-emit-vitest.ts route was removed in spec-89 v0.1.0.
// External consumers now install via npm: `npm install --save-dev
// @memex-ai-ac/vitest`. The ac-emission guidance topic documents the new
// install path. There are no known external consumers of the previous
// curl-based template; the cut was deliberate while breaking changes are
// still cheap.

// ── t-18 of doc-15: path-based tenant routing (std-2) ──────────────────────
//
// F.3 of the doc-15 narrative section locks in two mount shapes:
//
//   1. Tenancy-scoped surfaces live under /api/<namespace>/<memex>/<resource>.
//      The memexResolver middleware (applied globally above) parses the
//      `/<ns>/<mx>/` prefix from the path and sets ctx.namespace + ctx.memex;
//      the per-route sessionMiddleware reads ctx.memex to populate
//      currentMemexId. Cross-namespace requests return 404 (std-7).
//
//   2. Entity-keyed UUID lookups stay flat (/api/docs/:uuid, /api/comments/:id/resolve,
//      etc.) per the std-5 exemption: "the namespace is determined by the entity,
//      not by the caller's membership set." The same routers are mounted at the
//      flat path so single-membership callers (and dev mode) continue to work
//      without re-typing the prefix.
//
//   3. Caller-scoped surfaces (/api/auth, /api/me, /api/orgs, /api/consent,
//      /api/cli/auth, /api/share/:token) stay flat — they have no per-memex
//      semantics and don't benefit from a path prefix.
//
// Why mount tenancy routers twice rather than alias-redirect:
//   - The flat mount is the actual entrypoint for entity-keyed UUID lookups,
//     not an alias. Both shapes execute the same handler with the same
//     `requireMemexId(c)` flow; the difference is purely where ctx.memex
//     comes from (path resolution vs single-membership inference).
//   - Keeping both mounts in lockstep means there's exactly one router per
//     resource, so future handler changes don't risk drift.

// Tenancy-scoped surfaces — path-prefixed (preferred per dec-3 / F.3 of doc-15).
app.route("/api/:namespace/:memex/docs", docEventsRouter);
app.route("/api/:namespace/:memex/docs", docs);
app.route("/api/:namespace/:memex/comments", comments);
app.route("/api/:namespace/:memex/decisions", decisionsRouter);
app.route("/api/:namespace/:memex/tasks", tasksRouter);
app.route("/api/:namespace/:memex/issues", issuesRouter);
// spec-660: a document's assets, read by the Spec page.
app.route("/api/:namespace/:memex/assets", assetsRouter);
app.route("/api/:namespace/:memex/acs", acsRouter);
app.route("/api/:namespace/:memex/standards", standardsRouter);
app.route("/api/:namespace/:memex/skills", skillsRouter);
app.route("/api/:namespace/:memex/emission-keys", emissionKeysRouter);
// spec-692 t-2 — sending keys for /api/outcome-events (kind 'outcome_events'); members only.
app.route("/api/:namespace/:memex/outcome-sending-keys", outcomeSendingKeysRouter);
app.route("/api/:namespace/:memex/discord-webhook", discordWebhookRouter);
// spec-118 — ticket-style assignment (spec-651 removed per-Spec roles and /doc-members).
app.route("/api/:namespace/:memex/doc-assignees", docAssigneesRouter);
// spec-448 t-6 — version history / view-as-of / rollback / diff-data.
app.route("/api/:namespace/:memex/versions", versionsRouter);
app.route("/api/:namespace/:memex/execution-plans", executionPlans);
app.route("/api/:namespace/:memex/drift", driftRouter);
// spec-64 t-1 — REST search over searchMemex. Path-prefixed only: a search is
// inherently scoped to one Memex, so (like activity) there's no flat
// entity-keyed mount. The route reads the path-resolved memex from context.
app.route("/api/:namespace/:memex/search", search);
// spec-590 t-13 — milestones (S5-S14). Path-prefixed only: a milestone belongs to one
// Memex, and a flat /api/milestones root would reserve the slug. Gates live inside the
// router (read: permissive session + read gate; write: strict session + std-4 write).
app.route("/api/:namespace/:memex/milestones", milestonesRouter);
// spec-692 t-4 — the hidden Outcome page's read: members only, Memexes on
// OUTCOME_PAGE_MEMEXES only, one 404 for every refusal (std-7). Path-prefixed only, like
// milestones; the segment is OUTCOME_PAGE_SEGMENT in @memex/shared.
app.route("/api/:namespace/:memex/measured-outcomes", outcomePageReadRouter);
// spec-158 t-3 — Memex-level Issues page feed (cross-Spec roll-up of open
// issues). Path-prefixed only, like search: it's inherently scoped to
// one Memex and is org-membership gated (std-4), so there's no flat entity-keyed
// mount. STRICT sessionMiddleware lives inside the router (non-member → 404).
app.route("/api/:namespace/:memex/issues-list", issuesList);
// spec-648 dec-2 — the Inbox nav badge: the caller's open drift + open issues on their
// Specs, as two count aggregates. Path-prefixed only, member-gated inside the router.
app.route("/api/:namespace/:memex/inbox", inbox);
// spec-122 t-7 (dec-4) — the ephemeral PRESENCE plane ("who's here now"). The
// browser heartbeat POSTs here; the UI reads who's present per spec. Inherently
// per-Memex (every presence row is tenancy-scoped), so path-prefixed only.
app.route("/api/:namespace/:memex/presence", presenceRouter);
// Spec analytics for the Insights page (spec-179). Path-prefixed only — the
// aggregates are inherently per-Memex, same reasoning as /issues-list above.
app.route("/api/:namespace/:memex/analytics", analytics);
// spec-244 t-2 — front-end engagement capture. PERMISSIVE publicSessionMiddleware
// so anonymous callers reach the handler and no-op (ac-7); an authenticated user
// inside a resolved memex records a usage_events row. Path-prefixed only — every
// event is inherently per-Memex.
app.use("/api/:namespace/:memex/telemetry/*", publicSessionMiddleware);
app.route("/api/:namespace/:memex/telemetry", telemetryRouter);
// spec-631 — Home in the new experience. Path-prefixed only: it acts for one Memex.
app.route("/api/:namespace/:memex/home", firstRunHomeRouter);
// spec-360 follow-up — scaffold guidance has TWO owner surfaces that share the
// trailing `/scaffold` segment, so registration ORDER matters: the org route
// (/api/orgs/:orgId/scaffold) is a literal-`orgs` path that the personal route's
// `:namespace` param would otherwise shadow (Hono's param route swallows
// /api/orgs/<uuid>/scaffold). Mounting the org router FIRST, before the
// param-prefixed personal router, lets each claim its own paths. `orgs` is a
// reserved namespace slug (std-3), so no real tenant URL collides the other way.
//
//   ORG:      /api/orgs/:orgId/scaffold/*           — org-admin gated (b-68 t-10)
//   PERSONAL: /api/:namespace/:memex/scaffold/*     — namespace-owner gated
mountFlatApi(app, "orgs", scaffoldRouter);
app.route("/api/:namespace/:memex/scaffold", personalScaffoldRouter);
// spec-596 dec-3: the in-app agent runs its own read-only mode (canWriteMemex),
// so its POSTs are opted out of the session write gate.
app.use("/api/:namespace/:memex/llm/*", allowReadOnlyWrites, sessionMiddleware);
app.route("/api/:namespace/:memex/llm", llmRouter);
// spec-585 (std-11): the in-app agent session route — the only holder of the
// Mindset org API key. Path-prefixed only (std-5): the session's attribution names
// the Memex it serves, so there is deliberately no flat /api/mindset mount.
// spec-596 dec-3: a read-only viewer may chat with the agent, so the conversation
// pointer (PUT/DELETE /conversation — the caller's own resume pointer, never Memex
// content) is opted out of the session write gate.
app.use("/api/:namespace/:memex/mindset/*", allowReadOnlyWrites, sessionMiddleware);
app.route("/api/:namespace/:memex/mindset", mindsetRouter);
// spec-585 t-3 (dec-3): the in-app agent tool surface the Mindset agents' page tools
// call with the user's own session — every gate re-derived server-side per request.
// spec-596 dec-3: like /llm before it, the tool surface runs its own read-only mode —
// /execute's canWriteMemex gate refuses every non-read tool to a non-writer — so a
// read-only viewer's agent can still search and read. Opted out of the session gate.
app.use("/api/:namespace/:memex/agent-tools/*", allowReadOnlyWrites, sessionMiddleware);
app.route("/api/:namespace/:memex/agent-tools", agentToolsRouter);
// Tenancy-scoped membership / admin surfaces — drift fix to t-12. These were
// previously mounted flat at /api/team, /api/invites, and /api/orgs/current/*
// but their handlers all read `ctx.currentMemexId`, which memexResolver only
// populates for `/api/<ns>/<mx>/...` URLs. Mounting them under the tenant
// prefix is the only shape that actually works (prefix-only per dec-9 — no
// alias layers; the flat mounts have been removed).
app.route("/api/:namespace/:memex/team", teamRouter);
app.route("/api/:namespace/:memex/invites", invitesAdminRouter);
app.route("/api/:namespace/:memex/orgs", orgsCurrentRouter);

// spec-111 t-5 — per-Memex settings + public read surface.
//
//   GET   /api/:namespace/:memex/memexes/:id   — public read (canReadMemex)
//   PATCH /api/:namespace/:memex/memexes/:id    — owner/admin visibility flip
//
// One router; per-verb middleware lives INSIDE it (see routes/memexes.ts):
//   - PATCH sits behind STRICT sessionMiddleware + adminGate (administrators
//     only; anonymous → 401 before reaching it).
//   - GET sits behind PERMISSIVE publicSessionMiddleware so anonymous callers
//     reach the handler with currentUserId=null and let canReadMemex decide
//     (public → read; private → 404 per std-7).
app.route("/api/:namespace/:memex/memexes", memexesRouter);

// Tenancy-scoped surfaces — flat mounts for entity-keyed UUID lookups (std-5 exemption).
// The handlers themselves don't change shape; they continue to call requireMemexId(c)
// which reads currentMemexId set by sessionMiddleware from either the path-resolved
// memex (above) or the caller's single membership (below). For multi-membership
// callers, only the path-prefixed mount works — that's the std-5 ambiguity contract.
mountFlatApi(app, "docs", docEventsRouter);
mountFlatApi(app, "docs", docs);
mountFlatApi(app, "comments", comments);
mountFlatApi(app, "decisions", decisionsRouter);
mountFlatApi(app, "tasks", tasksRouter);
mountFlatApi(app, "issues", issuesRouter);
mountFlatApi(app, "acs", acsRouter);
mountFlatApi(app, "execution-plans", executionPlans);
mountFlatApi(app, "drift", driftRouter);
// feat-ac-spike V0.0.1 — test-event receiver for AC pass/fail emissions from the codebase.
mountFlatApi(app, "test-events", testEventsRouter);
// spec-692 t-2 (dec-6) — Outcome events: a sending key is the only identity, bound to its
// Memex. Admission (its own backlog gate, separate from test results) runs inside the
// router after the key is checked, because it needs the key's Memex.
mountFlatApi(app, "outcome-events", outcomeEventsRouter);
// spec-371 — record-only checkout phone-home (Bearer hook-key auth, body-resolved tenant).
mountFlatApi(app, "spec-checkout", specCheckoutRouter);
// /api/llm/* migrated to sessionMiddleware (t-13). Legacy middleware/auth.ts (deleted) is gone.
app.use("/api/llm/*", allowReadOnlyWrites, sessionMiddleware);
mountFlatApi(app, "llm", llmRouter);

// Caller-scoped + public surfaces — stay flat (no path prefix). These have no
// per-memex semantics, so prefixing them would be noise.
// spec-479 dec-5 — public page-path redirect resolution for the CDN-served SPA.
mountFlatApi(app, "redirects", redirectsRouter);

mountFlatApi(app, "waitlist", waitlist);
// spec-458 (PROTOTYPE) — PUBLIC global live-stats aggregate behind memex.ai/live.
// Flat + tenant-less + NO session middleware (the /api/health pattern): the
// payload is aggregates + a templated ticker only. Kill switch inside the router.
mountFlatApi(app, "live", live);
// spec-324 — the ANONYMOUS-capable engagement ingress (the spec-244 retrofit).
// Flat + tenant-less + PERMISSIVE publicSessionMiddleware so a PRE-AUTH visitor
// (no user, no memex) is captured keyed on the consent-gated visitor_id — the
// funnel head the tenant /telemetry can't see. Mounted ahead of the tenant
// surfaces; `/api/telemetry` (2 segments) never collides with the 4-segment
// `/api/:ns/:mx/telemetry`.
app.use("/api/telemetry/*", publicSessionMiddleware);
mountFlatApi(app, "telemetry", anonTelemetryRouter);
mountFlatApi(app, "auth", auth);
// /api/internal — spec-453 t-6 (dec-11): machine-only lifecycle scheduler tick. Flat,
// non-tenant (global drip + Day-12 pass); self-authenticates a shared bearer secret
// (LIFECYCLE_TICK_SECRET), NOT the user session. The sole trigger is Cloud Scheduler.
mountFlatApi(app, "internal", internalLifecycleRouter);
// /api/ops — spec-622 t-3: global ops metadata for the platform's own monitors (today the
// memex-canary `partitions` probe). Flat, non-tenant, no tenant data. Auth lives inside the
// router: a session JWT or an mxt_ PAT, and 404 — never 401 — without one [per std-7].
mountFlatApi(app, "ops", opsRouter);
// spec-507 + spec-508: /api/welcome-video (spec-444's video dismiss) and /api/onboarding
// (spec-206's voice greeting gate) are both retired with their first-run gates. The
// users.video_welcomed_at column survives as history (spec-507 dec-2); onboarding_greeted_at
// was dropped with the voice guide (spec-508, migration 0130).
// /api/orgs — t-14 + t-16 of doc-15. Single org-creation + admin surface.
// Replaces the retired /api/accounts and /api/account mounts.
mountFlatApi(app, "orgs", orgsRouter);
// /api/orgs/:orgId/scaffold — read the merged base+org scaffold and administer
// per-Org GuidanceBlock additions (b-68 t-10). Mounted EARLIER (above, before
// the param-prefixed personal scaffold router) so the literal `orgs` path isn't
// shadowed by `/api/:namespace/:memex/scaffold` — see the ordering note there.
// /api/namespaces — doc-19 t-3: namespace-keyed endpoints (slug check, rename,
// home payload, sibling-memex creation).
mountFlatApi(app, "namespaces", namespacesRouter);
// /api/consent — t-13 of doc-15. The domain-match consent prompt the React UI
// surfaces on session start. SSO no longer auto-inserts memberships; this is
// the only path that does.
mountFlatApi(app, "consent", consentRouter);
// `/api/invites/accept` stays flat — the invite token IS the authorization;
// caller doesn't have a tenant context yet (joining the invite is what grants
// them one). The mint/list/revoke trio moved under the tenant prefix above.
mountFlatApi(app, "invites", invitesAcceptRouter);
// Caller-scoped endpoints — namespace picker (std-5) and minimal session shape.
mountFlatApi(app, "me", meRouter);
// spec-303 — Home Canvas onboarding journey-state (user-level, no memex). Derived
// position + measurement + operator preview.
mountFlatApi(app, "me", journeyRouter);
// spec-200: global What's New feed (not tenant-scoped).
mountFlatApi(app, "whats-new", whatsNewRouter);
// PUBLIC: share routes skip session middleware — guests access shared docs by token alone (t-10).
mountFlatApi(app, "share", shareRouter);

// spec-427 t-4 — PUBLIC lifecycle-email unsubscribe (GET one-click + POST RFC 8058).
// No session/tenant middleware: the HMAC token in the URL is the capability.
mountFlatApi(app, "email", unsubscribeRouter);

// spec-171 t-3: Stripe webhook receiver. No session middleware — the
// Stripe-Signature HMAC header IS the auth (verified inside the router).
app.route("/api/stripe/webhook", stripeWebhookRouter);

// spec-341 t-2: Postmark delivery webhook. No session middleware — the Basic-auth
// credential on the webhook URL IS the auth (verified inside the router).
app.route("/api/postmark/webhook", postmarkWebhookRouter);

// Platform backstage — dev-mode only today. Gated inside the router itself. Registered on
// the bare domain so operators can hit it without a tenant subdomain.
mountFlatApi(app, "backstage", backstageRouter);

// Device-flow installer + token settings (t-14).
app.route("/api/cli/auth", cliAuth);
app.route("/api/mcp/tokens", mcpTokensRouter);
// spec-693 dec-1: the Getting Started setup token, minted when the person clicks Copy.
mountFlatApi(app, "getting-started", gettingStartedRouter);
// spec-430 dec-3: hook keys are per USER, never per memex — user-level mint, no
// :namespace/:memex in the path (modelled on /api/mcp/tokens above).
mountFlatApi(app, "hook-keys", hookKeysRouter);

// OAuth 2.1 + DCR + PKCE (b-31 W1). Gated by OAUTH_ENABLED=1 so the entire
// surface (routes + well-known discovery) is dead until explicitly turned on.
// Existing `mxt_` users are unaffected when this flag is off.
if (isOAuthEnabled()) {
  mountFlatApi(app, "oauth", oauth);
  app.route("/.well-known", wellKnown);
}

// spec-660: the local StorageProvider's signed upload / read endpoints, so an image asset's
// `curl` PUT works in local dev and e2e. The router answers 404 unless the local provider is
// the one in use, which is never production.
if (resolveEnv() !== "prod") {
  app.route("/api/storage/local", storageLocalRouter);
}

// Test-only endpoints for driving the Anthropic fake queue from Playwright. Mounted ONLY
// when MEMEX_ANTHROPIC_FAKE=1 is set. See routes/__test__.ts and agent/anthropic-fake.ts.
if (process.env.MEMEX_ANTHROPIC_FAKE === "1") {
  app.route("/api/__test__", testOnlyRouter);
}

// Email preview surface (spec-226 t-5 + t-6/dec-3). Renders any transactional
// email's HTML for visual iteration. Reachable on local/e2e AND int, always gated
// OFF prod (resolveEnv() !== "prod"), and behind sessionMiddleware (any authenticated
// user — sample data only, no PII/secrets, so NOT org-admin). Auth is Bearer/localStorage
// (not cookie), so a bare browser hit on int 401s; the SPA gallery (packages/ui) fetches
// it via the token-carrying http client. Local dev (isDevMode, GOOGLE_CLIENT_ID unset)
// keeps the token-less dev-user auto-login so direct browser preview still works.
if (shouldMountDevTools(resolveEnv())) {
  app.use("/api/__dev__/*", sessionMiddleware);
  app.route("/api/__dev__", devToolsRouter);
}

// MCP endpoint — fresh server instance per request (stateless, no concurrency issues).
//
// Two auth paths coexist per b-31 dec-1:
//   - `Bearer mxt_…` long-lived MCP token (services/mcp-tokens.ts) — existing
//     path, byte-identical to before the OAuth work landed.
//   - `Bearer <JWT>` OAuth 2.1 access token (services/oauth/access-tokens.ts) —
//     only active when OAUTH_ENABLED=1. Gated by the same flag as the
//     /api/oauth/* routes + /.well-known docs.
//
// The token resolves to a userId either way; tools then resolve workspace
// per-call (either from a `workspace` argument or by inferring from a
// UUID-bearing argument). Membership is checked on every account-scoped tool call.
app.all("/mcp", async (c) => {
  const authHeader = c.req.header("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    // Per RFC 6750 §3 — challenge clients with WWW-Authenticate so they know
    // where to find OAuth metadata. The `resource_metadata` parameter is the
    // MCP spec extension that points at /.well-known/oauth-protected-resource.
    if (isOAuthEnabled()) {
      c.header(
        "WWW-Authenticate",
        `Bearer resource_metadata="${publicBaseUrl(c)}/.well-known/oauth-protected-resource/mcp"`,
      );
    }
    return c.json(
      {
        error: "Missing Authorization header",
        message:
          "MCP requires a Bearer token. Use the Anthropic Connectors picker (Claude.ai) or run `claude mcp add memex --transport http https://memex.ai/mcp`.",
      },
      401
    );
  }
  const raw = authHeader.slice(7);

  // Token-prefix fork — `mxt_` → existing path; anything else → OAuth path
  // (when enabled). The mxt_ branch is byte-identical to the pre-OAuth flow.
  //
  // Per b-31 dec-8, OAuth callers carry an `org` claim that scopes the token
  // to the user's personal Memex + one chosen Org. `orgFilter === undefined`
  // is the PAT shape and explicitly preserved here so the existing surface is
  // unchanged.
  let userId: string;
  let orgFilter: string | null | undefined;
  if (raw.startsWith("mxt_")) {
    // Hardcoded dev-only bearer. Bypasses the `mcp_tokens` table entirely so
    // that local dev survives any test or admin action that cycles the dev
    // user (which would otherwise cascade-delete the stored token row).
    // Strict isDevMode() gate — in production this branch is dead code and
    // the bearer falls through to verifyMcpToken which will reject it as a
    // normal unknown token. isDevMode() itself throws if NODE_ENV=production
    // lacks GOOGLE_CLIENT_ID, so it cannot silently enable here.
    if (raw === DEV_LOCAL_BEARER && isDevMode()) {
      const devUser = await upsertUserByEmail("dev@memex.ai");
      await ensureDevMemberships(devUser.id);
      userId = devUser.id;
      orgFilter = undefined;
    } else {
      const token = await verifyMcpToken(raw);
      if (!token) {
        return c.json(
          {
            error: "Invalid or revoked MCP token",
            code: "token_invalid",
            message: "Re-run the Memex installer to re-authorize.",
          },
          401
        );
      }
      bumpLastUsed(token.id);
      userId = token.userId;
      orgFilter = undefined; // PAT — user-wide, no org filter
    }
  } else if (isOAuthEnabled()) {
    try {
      const claims = verifyAccessToken(raw);
      userId = claims.sub;
      // spec-307 dec-1/dec-2: MCP access follows the user's LIVE membership, not the
      // Org scope frozen into the token at consent (spec-31 dec-8, now superseded).
      // Treat OAuth callers exactly like PATs — `orgFilter === undefined` resolves
      // against every CURRENT active membership in mcp/auth.ts. The token's `org`
      // claim is no longer enforced, so existing tokens widen to the user's own live
      // memberships with no re-auth (connect once, survive Org graduation). No token
      // is migrated or invalidated; the stored claim simply goes inert.
      orgFilter = undefined;
      // Rollout observability: a previously Org-scoped grant now resolving under live
      // membership is the widening this Spec introduces — record it so it's auditable.
      console.log(
        `[mcp:live-membership] oauth token resolved under live membership user=${claims.sub} legacy_scope=${claims.org ?? "personal-only"}`,
      );
    } catch {
      c.header(
        "WWW-Authenticate",
        `Bearer error="invalid_token", resource_metadata="${publicBaseUrl(c)}/.well-known/oauth-protected-resource/mcp"`,
      );
      return c.json(
        {
          error: "Invalid OAuth access token",
          code: "token_invalid",
          message: "Reconnect via the Anthropic Connectors picker or re-run `claude mcp add memex`.",
        },
        401
      );
    }
  } else {
    // OAuth disabled + non-mxt_ token → reject identically to mxt_-invalid so
    // we don't leak that an OAuth surface exists in a different deployment.
    return c.json(
      {
        error: "Invalid or revoked MCP token",
        code: "token_invalid",
        message: "Re-run the Memex installer to re-authorize.",
      },
      401
    );
  }

  // Telemetry capture (mcp_sessions). Identity columns:
  //   - User-Agent: always present; parsed name+version live on the row.
  //   - X-Forwarded-For: set by Cloud Run in prod; null locally (no proxy).
  //   - clientInfo: MCP-spec canonical identity, only sent on the
  //     `initialize` POST. The session-upsert COALESCEs it into the row
  //     once the initialize request lands (the first request for a session
  //     is often the SSE GET, which has no body).
  const userAgent = c.req.header("User-Agent") ?? null;
  const ipAddress = parseClientIp(c.req.header("X-Forwarded-For"));

  // spec-618 dec-1: the body is read ONCE, here, after auth — bounded at 1 MiB
  // on the stream and at 10 batch messages — and parsed ONCE. Everything below
  // (the initialize sniff, the alias rewrite, the transport via `parsedBody`)
  // works from `message`; nothing re-reads or clones the request.
  let message: unknown;
  if (c.req.method === "POST") {
    const body = await readMcpPostBody(c.req.raw);
    if (!body.ok) return body.response;
    message = body.message;
  }
  type RpcCall = {
    method?: string;
    params?: { name?: string; arguments?: unknown; clientInfo?: unknown };
    id?: unknown;
  };
  // A batch (array) is neither an initialize call nor an alias candidate.
  const single: RpcCall | null =
    message && typeof message === "object" && !Array.isArray(message) ? (message as RpcCall) : null;

  // MCP session-id correlation (spec-663 dec-4, mcp/session-identity.ts).
  // Legacy (2025-era): the client's Mcp-Session-Id, or a server-minted UUID the
  // Hono layer echoes back below; clientInfo arrives on `initialize`. Modern
  // (2026-07-28): no session header and no initialize, so the session is a
  // deterministic per-user × client-build × UTC-day key, and clientInfo rides
  // every request's `_meta`. The handshake is `initialize` or `server/discover`.
  const identity = await resolveMcpSessionIdentity({ request: c.req.raw, message, userId });
  const { sessionId, clientInfo } = identity;

  // Session upsert MUST land before tool calls fire — mcp_tool_calls has a
  // FK to mcp_sessions(session_id). The cost is one Postgres round-trip
  // (~1ms local, ~10ms cross-region) which is noise compared to the tool
  // work itself. upsertSession swallows errors internally so a DB hiccup
  // can't break the MCP request path even though we await it here.
  // spec-458 dec-9: the LB stamps X-Client-Geo-Latlong on requests through
  // memex-app-lb; parseGeoHeader rounds to 1 decimal degree before anything
  // is persisted. Null when the header is absent (local dev, direct Cloud Run).
  const geo = parseGeoHeader(c.req.header(GEO_LATLONG_HEADER));
  // spec-693 ac-13: the caller's onboarding facts ride on this same statement.
  const caller = await upsertSession({
    sessionId,
    userId,
    userAgent,
    clientInfo,
    ipAddress,
    geoLat: geo?.lat ?? null,
    geoLng: geo?.lng ?? null,
  });

  // spec-511 dec-4 (t-9): retired tool names are intercepted BEFORE the MCP
  // transport. An alias is rewritten to its replacement (tool, verb) with its
  // arguments translated, then DISPATCHED through the normal path below — tenant
  // resolution, RLS, mutate(), the phase and checkout gates — and its response
  // leads with a one-line deprecation notice. Retired names are never registered,
  // so they stay out of tools/list. A tombstone (a capability doc-24 removed
  // outright) answers with an honest error. Declarations: `retiredToolNames` in
  // @memex/shared.
  let parsed = single;
  let aliasNotice: { tool: string; notice: string; retiredName: string } | undefined;
  if (parsed && parsed.method === "tools/call" && typeof parsed.params?.name === "string") {
    const callArgs = parsed.params.arguments;
    const retired = resolveRetiredCall(
      parsed.params.name,
      callArgs && typeof callArgs === "object" && !Array.isArray(callArgs)
        ? (callArgs as Record<string, unknown>)
        : {},
    );
    // Every refusal of an aliased call leads with the notice too: the caller
    // learns the new name from a failure as well as from a success.
    //
    // spec-511 t-17 (issue-4): a refused call never reaches the telemetry wrap in
    // mcp/tools.ts, so it is logged here, and the session row it references is
    // upserted above for that reason. These refusals are the likeliest stale-client
    // traffic the alias hit rate must count (t-16). The error reads
    // `ValidationError (intercept: <kind>): …` so the gate counts it as a refusal
    // and a query can split it by kind.
    const calledName = parsed.params.name;
    const refuse = async (
      kind: "removed" | "argument-name" | "phase-value" | "alias-arguments",
      text: string,
    ) => {
      const target = retired?.kind === "dispatch" ? retired : undefined;
      const toolName = target?.tool ?? calledName;
      const toolArgs =
        target?.arguments ??
        (callArgs && typeof callArgs === "object" && !Array.isArray(callArgs)
          ? (callArgs as Record<string, unknown>)
          : {});
      const operation = resolveOperation(toolName, toolArgs);
      await logToolCall({
        sessionId,
        userId,
        memexId: null,
        toolName,
        // The arguments every refusing check read, translated for an alias, so an
        // aliased call and its direct twin log one identity (#839 review L1).
        args: toolArgs,
        durationMs: 0,
        error: `ValidationError (intercept: ${kind}): ${text}`,
        resultText: null,
        resource: operation?.resource ?? null,
        verb: operation?.verb ?? null,
        retiredName: retired ? calledName : null,
      });
      return c.json({
        jsonrpc: "2.0",
        id: parsed?.id ?? null,
        result: {
          isError: true,
          content: [
            { type: "text" as const, text: aliasNotice ? `${aliasNotice.notice}\n\n${text}` : text },
          ],
        },
      });
    };
    if (retired?.kind === "removed") return refuse("removed", retired.message);
    if (retired?.kind === "dispatch") {
      const retiredName = parsed.params.name;
      parsed = {
        ...parsed,
        params: { ...parsed.params, name: retired.tool, arguments: retired.arguments },
      };
      aliasNotice = { tool: retired.tool, notice: retired.notice, retiredName };
      // The transport receives `message` as its parsed body, so the rewrite
      // must BE that message.
      message = parsed;
    }

    // b-42 t-4 — argument-name migration (b-36 canonical-ref refactor):
    // stale clients sending the old identity arg names (docId, taskId, etc.)
    // get a structured hint pointing at the new `ref` field. Fires before the
    // MCP server validates so the message names the actual problem instead of
    // letting a raw Zod "expected string, received undefined" bubble up.
    const args = parsed.params?.arguments;
    if (args && typeof args === "object" && !Array.isArray(args)) {
      const argMsg = argMigrationErrorMessage(args as Record<string, unknown>);
      if (argMsg) return refuse("argument-name", argMsg);

      // spec-181 / dec-1 — phase-VALUE migration (`plan` → `specify`): an
      // inbound phase-sense status/target of "plan" gets a structured error
      // naming the rename + the corrective action (re-read tools/list), rather
      // than the generic Zod enum error the renamed enums now produce. No
      // alias/coercion. The `plan` comment-type vocabulary is untouched (it
      // arrives on `type`/`types`, not the phase-sense fields checked here).
      const phaseMsg = phaseValueMigrationErrorMessage(
        args as Record<string, unknown>,
      );
      if (phaseMsg) return refuse("phase-value", phaseMsg);
    }

    // spec-511 t-9: the transport's own schema check would answer an invalid
    // aliased call without the notice, so the translated arguments are checked
    // here first, against the same schema.
    if (retired?.kind === "dispatch") {
      const invalid = aliasArgumentError(retired.tool, retired.arguments);
      if (invalid) return refuse("alias-arguments", invalid);
    }
  }

  // spec-693 / spec-695: the Spec offer, and for a new or invited person the setup script in
  // the instructions and a block in every tool response's footer. Decided once per request,
  // from what the session upsert returned; never throws (services/mcp-onboarding.ts).
  const guidance = await resolveMcpGuidance(caller);

  // spec-663 dec-1: SDK v2 serves BOTH protocol eras from this one factory.
  // 2026-07-28 ("modern") requests get a per-request instance on the new wire;
  // 2025-era ("legacy") requests get a fresh instance over the stateless
  // streamable-HTTP idiom (`sessionIdGenerator: undefined`), which is exactly how
  // every request was served on v1. The factory is told the era so modern-only
  // surface (the Skills extension, dec-2) never reaches a legacy client.
  const mcpHandler = createMcpHandler(
    ({ era }) => createMcpServer(userId, orgFilter, sessionId, aliasNotice, era, guidance),
    { legacy: "stateless" },
  );

  // The body stream is already consumed: a POST hands the handler its one
  // parsed message; GET/DELETE carry no body and pass straight through.
  const response = await mcpHandler.fetch(
    c.req.raw,
    c.req.method === "POST" ? { parsedBody: message } : undefined,
  );

  // spec-297 (funnel stage 3, agent connected), moved by spec-632: recorded once the
  // server has answered the handshake, so a refused handshake does not count. Direct,
  // advisory emission with a NULL memex_id; only on the handshake, not every request.
  // spec-663 dec-4: the handshake is `initialize` (legacy) or `server/discover` (modern).
  if (identity.isHandshake && response.ok) {
    void recordMcpConnected(userId, clientInfo);
  }
  // spec-693: the guidance reached the agent — on the handshake (instructions) or a tool
  // call (footer). Recorded once per person; advisory, never fails the request (std-53).
  if (guidance?.onboarding && response.ok && (identity.isHandshake || parsed?.method === "tools/call")) {
    recordGuidanceServed(userId, guidance.onboarding);
  }

  // A modern response carries no session header: 2026-07-28 removed it (SEP-2567).
  if (identity.era === "modern") return response;

  // Web Response objects are immutable after construction; we have to
  // rebuild with the additional header. Body is a ReadableStream which
  // passes through fine.
  const newHeaders = new Headers(response.headers);
  newHeaders.set("Mcp-Session-Id", sessionId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
});

export { app };
