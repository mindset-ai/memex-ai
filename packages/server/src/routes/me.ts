import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { sessionMiddleware, type SessionEnv } from "../middleware/session.js";
import { listAccessibleNamespaces } from "../services/users.js";
import {
  provisionUserMemex,
  getPersonalMemexProvisionState,
} from "../services/user-namespaces.js";
import { bus, type ChangeEvent } from "../services/bus.js";
import { resolveSession } from "../services/auth.js";
import { hasConnectedAgent } from "../services/mcp-connection.js";
import { hasOrgOnlyWorkspace } from "../services/new-experience.js";
import {
  WorkspaceSetupError,
  acceptDomainOrgOffer,
  createWorkspaceForUser,
  getWorkspaceProvisionState,
  previewWorkspaceAddress,
  provisionWorkspaceForUser,
  workspaceSetupOptions,
} from "../services/workspace-setup.js";

// /api/me/* — caller-scoped endpoints that don't require a resolved memex. The
// namespace-picker (per std-5) lives here: when the React UI sees the session
// has no current memex (because the user belongs to multiple), it fetches this
// list and renders a chooser. Browsers then navigate to /<namespace>/<memex>/.

export const meRouter = new Hono<SessionEnv>();

meRouter.use("*", sessionMiddleware);

// GET /api/me/namespaces — every namespace the caller can access. Per doc-19,
// orgs without any memex still appear (empty `memexes` array) so the React UI
// can surface them in the switcher and link to the Org page.
meRouter.get("/namespaces", async (c) => {
  const user = c.get("user");
  const namespaces = await listAccessibleNamespaces(user.id);
  return c.json({
    namespaces: namespaces.map((n) => ({
      namespaceId: n.namespaceId,
      namespaceSlug: n.namespaceSlug,
      kind: n.kind,
      role: n.role,
      // Per-memex role retained for backwards-compat with the React UI
      // consumer. Caller's role is the same for every memex in the namespace
      // (membership is per-org, not per-memex).
      memexes: n.memexes.map((m) => ({
        memexId: m.memexId,
        memexSlug: m.memexSlug,
        name: m.name,
        role: n.role,
      })),
    })),
  });
});

// GET /api/me/events — per-user SSE channel. Mirrors the per-Memex /events
// surface but filters on `userId` so user-scoped resources (mcp_tokens, the
// user-side of org_membership / org_consent) trigger refetches in real time.
// Pages like /settings/tokens subscribe via the useUserChangeStream hook.
meRouter.get("/events", (c) => {
  const user = c.get("user");

  return streamSSE(c, async (stream) => {
    // Resolvable promise: holds the stream open. Resolves when the user's
    // membership is revoked (spec-199 t-4) or the client disconnects.
    let close!: () => void;
    const done = new Promise<void>((resolve) => { close = resolve; });

    const handler = (event: ChangeEvent) => {
      // spec-199 t-4: close stream silently on membership revocation — do not
      // forward the event to the client (clean disconnect, no error sent).
      if (event.entity === "org_membership" && event.action === "deleted") {
        close();
        return;
      }
      stream.writeSSE({
        event: "user_change",
        data: JSON.stringify(event),
      });
    };

    // bus.subscribe filters by userId at dispatch — Memex-scoped events with
    // no userId are correctly filtered out (they have userId === undefined and
    // the filter compares strict equality).
    //
    // b-60 (std-8 SSE contract): default to mutation-only delivery. The bus now
    // also carries read interactions (viewed/searched/assessed/called) that carry
    // a userId, so without this filter they would reach useUserChangeStream and
    // trigger spurious refetches in consumers that predate the widening. Opt into
    // the full stream with ?include=all; absent/any-other value = mutations only.
    const actions =
      c.req.query("include") === "all"
        ? undefined
        : (["created", "updated", "deleted"] as const);
    const unsubscribe = bus.subscribe({ userId: user.id, actions }, handler);

    // Single-shot `ready` handshake — same pattern as the per-doc / per-Memex
    // streams so test clients can wait for it before issuing a mutation.
    await stream.writeSSE({ event: "ready", data: "" });

    const keepalive = setInterval(() => {
      stream.writeSSE({ event: "keepalive", data: "" });
    }, 30_000);

    stream.onAbort(() => {
      clearInterval(keepalive);
      unsubscribe();
      close(); // Resolve done so the callback exits cleanly on client disconnect
    });

    await done;
    clearInterval(keepalive);
    unsubscribe();
  });
});

// GET /api/me — minimal session shape. Useful for the SPA to hydrate its auth
// state without pulling the full membership list.
//
// spec-474 dec-6: also carries `personalMemexProvisioned` — false when the caller's
// personal Memex has not yet had its onboarding content seeded (the seed moved off
// signup onto POST /api/me/provision). The SPA reads this on first load to decide
// whether to show the "Getting your Memex ready…" blocker.
meRouter.get("/", async (c) => {
  const user = c.get("user");
  const currentMemexId = c.get("currentMemexId");
  const currentRole = c.get("currentRole");
  // spec-629: a user with no personal namespace waits on their workspace's content instead.
  const provision = hasOrgOnlyWorkspace(user)
    ? await getWorkspaceProvisionState(user.id)
    : await getPersonalMemexProvisionState(user.id);
  return c.json({
    user: { id: user.id, email: user.email, name: user.name, namespaceId: user.namespaceId },
    currentMemexId,
    currentRole,
    personalMemexProvisioned: provision.provisioned,
  });
});

// POST /api/me/provision — spec-474 dec-6: the first-load readiness step. Idempotently
// content-seeds the CALLER's own personal Memex (default facets + Standards; the starter
// Spec seed was removed by spec-509 dec-2) and stamps provisioned_at. Owner-scoped by
// construction (uses the session user's id — a caller can only provision their own
// Memex), and safe to call repeatedly (a second call seeds nothing). The SPA calls
// this once on first load, behind the "Getting your Memex ready…" blocker; running it
// on THIS request (not signup) keeps the seed off the signup response and gives it its
// own Cloud Run CPU allocation so it completes reliably.
meRouter.post("/provision", async (c) => {
  const user = c.get("user");
  if (hasOrgOnlyWorkspace(user)) return c.json(await provisionWorkspaceForUser(user.id));
  const result = await provisionUserMemex(user.id);
  return c.json({ provisioned: true, memexId: result.memexId, seeded: result.seeded });
});

// GET /api/me/agent-connection — spec-631: whether the caller's coding agent has connected.
// Home's light alternative to /api/me/journey-state.
meRouter.get("/agent-connection", async (c) =>
  c.json({ connected: await hasConnectedAgent(c.get("user").id) }),
);

// spec-629: the Set up your workspace screen. Every route works from the session user.
function setupErrorResponse(c: Context<SessionEnv>, err: unknown) {
  if (!(err instanceof WorkspaceSetupError)) throw err;
  return c.json(
    { error: err.message, code: err.code, field: err.field, suggestion: err.suggestion },
    err.status,
  );
}

// GET /api/me/workspace-setup — suggested values and any organization the caller may join.
meRouter.get("/workspace-setup", async (c) => c.json(await workspaceSetupOptions(c.get("user"))));

// GET /api/me/workspace-setup/preview — the address these names produce.
meRouter.get("/workspace-setup/preview", async (c) =>
  c.json(
    await previewWorkspaceAddress({
      orgName: c.req.query("orgName") ?? "",
      memexName: c.req.query("memexName") ?? "",
      orgSlug: c.req.query("orgSlug"),
      memexSlug: c.req.query("memexSlug"),
    }),
  ),
);

// POST /api/me/workspace — create the caller's name, org and Memex together.
meRouter.post("/workspace", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
  try {
    const result = await createWorkspaceForUser(user.id, {
      name: body?.name,
      orgName: body?.orgName,
      memexName: body?.memexName,
      orgSlug: body?.orgSlug,
      memexSlug: body?.memexSlug,
    });
    return c.json(
      {
        org: result.org,
        namespace: result.namespace,
        memex: result.memex,
        provisioned: result.provisioned,
        landing: `/${result.namespace.slug}/${result.memex.slug}/home`,
        session: await resolveSession(user.id, result.memex.id),
      },
      result.created ? 201 : 200,
    );
  } catch (err) {
    return setupErrorResponse(c, err);
  }
});

// POST /api/me/workspace/join — accept a domain organization offer instead of creating one.
meRouter.post("/workspace/join", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
  try {
    await acceptDomainOrgOffer(user.id, { orgId: body?.orgId, name: body?.name });
    return c.json({ session: await resolveSession(user.id) });
  } catch (err) {
    return setupErrorResponse(c, err);
  }
});
