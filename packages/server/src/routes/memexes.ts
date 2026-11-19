// /api/:namespace/:memex/memexes/* — per-Memex settings + public read surface.
//
// spec-111 t-5. Two responsibilities on one router, with PER-VERB middleware:
//
//   1. PATCH /:id { visibility } — flip the Memex visibility (public|private).
//      Owner/admin-gated via STRICT sessionMiddleware (401s anonymous) + adminGate
//      (403s non-admins of the resolved memex's org). The write goes through the
//      `updateMemexVisibility` service, which routes through `mutate()` and emits
//      a `memex`/`updated` event on the unified bus per std-8. The change takes
//      effect on the next read immediately (no cache between the write and
//      `canReadMemex`'s load).
//      spec-590 t-10 adds the two Milestones settings to the same PATCH, plus their
//      dry run, POST /:id/milestone-settings/check, behind the same strict stack.
//
//   2. GET /:id — the public-readable Memex view, behind the PERMISSIVE session
//      layer (`publicSessionMiddleware`), so anonymous callers reach the handler
//      with `currentUserId = null`. The handler gates on `canReadMemex`: public
//      memexes are readable by everyone (incl. anonymous); private memexes return
//      404 to non-members/anonymous — identical to a non-existent memex (std-7,
//      no enumeration leak).
//
// Mounted ONCE in app.ts at /api/:namespace/:memex/memexes. We attach the
// session/auth middleware with HONO METHOD ROUTING (`.on('GET', …)` /
// `.on('PATCH', …)` / `.on('POST', …)`) rather than a method-agnostic `.use('*')`, so the strict
// admin stack NEVER runs for a public GET and the permissive layer never runs
// for a write. That separation is the whole point — a single `.use('*')` would
// leak one verb's policy onto the other.

import { Hono, type Context } from "hono";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import {
  type SessionEnv,
  sessionMiddleware,
  publicSessionMiddleware,
} from "../middleware/session.js";
import { adminGate } from "../middleware/permissions.js";
import { canReadMemex, canWriteMemex } from "../mcp/auth.js";
import type { Memex } from "../db/schema.js";
import {
  MilestoneSettingsClashError,
  applyMilestoneSettings,
  checkMilestoneSettings,
  getMemexById,
  isMemexVisibility,
  updateMemexVisibility,
  updateMemexName,
  renameMemexSlug,
  type MilestoneSettingsChange,
} from "../services/memexes.js";
import {
  getFeatureContent,
  isSwitchableFeature,
  scheduleFeatureRepair,
  setFeatureEnabled,
} from "../services/memex-features.js";
import { isNewExperienceEnabled } from "../services/new-experience.js";
import { recordPublicMemexVisit } from "../services/users.js";
import { ConflictError, NotFoundError, ValidationError } from "../types/errors.js";
import { restCtx } from "./_actor-ctx.js";

type Env = MemexResolverEnv & SessionEnv;

export const memexesRouter = new Hono<Env>();

// Path-collision context (read alongside the ctx.memex guards below):
//
// This router mounts at /api/:namespace/:memex/memexes, whose pattern ALSO
// matches sibling routes like /api/namespaces/:namespaceId/memexes/check (the
// namespacesRouter surface). For those, `namespaces` is a reserved API root, so
// memexResolver deliberately does NOT resolve a tenant memex (ctx.memex stays
// unset). Every middleware + handler below therefore guards on ctx.memex: when
// it's unset this request isn't ours, so we fall through with next() and Hono
// propagates the un-answered next() to the next matching app-level router
// (namespacesRouter). Guarding the AUTH middleware too means the strict admin
// stack never fires on a borrowed /api/namespaces/... request.

// Per-verb middleware. `.on(method, path, …handlers)` scopes the stack to that
// verb only — GET gets the permissive (anonymous-friendly) session, PATCH gets
// the strict session + admin gate. No `.use('*')`, so neither stack bleeds onto
// the other verb. Each guards on ctx.memex so a borrowed /api/namespaces/...
// request passes through without triggering auth.
memexesRouter.on("GET", "/*", async (c, next) => {
  if (!c.get("memex")) return next();
  return publicSessionMiddleware(c, next);
});
memexesRouter.on("PATCH", "/*", async (c, next) => {
  if (!c.get("memex")) return next();
  return sessionMiddleware(c, next);
});
memexesRouter.on("PATCH", "/*", async (c, next) => {
  if (!c.get("memex")) return next();
  return adminGate(c, next);
});
// spec-590 t-10: POST carries the Milestones settings dry run, which is as admin-only
// as the PATCH it previews — the same strict session + admin gate, per verb.
memexesRouter.on("POST", "/*", async (c, next) => {
  if (!c.get("memex")) return next();
  return sessionMiddleware(c, next);
});
memexesRouter.on("POST", "/*", async (c, next) => {
  if (!c.get("memex")) return next();
  return adminGate(c, next);
});

/** The Memex as every route here returns it. The two Milestones settings (spec-590
 *  t-10) ride along so the settings page and the sidebar read them from the same GET. */
function memexBody(memex: Memex) {
  return {
    id: memex.id,
    namespaceId: memex.namespaceId,
    slug: memex.slug,
    name: memex.name,
    visibility: memex.visibility,
    milestonesEnabled: memex.milestonesEnabled,
    milestoneTagGroup: memex.milestoneTagGroup,
    // spec-630: read by the sidebar and the Features section. With the release switch off
    // every Memex reads as fully on, so turning the switch off restores today's product.
    featureState: isNewExperienceEnabled() ? memex.featureState : null,
    featuresManageable: isNewExperienceEnabled(),
  };
}

// The wire names of the two Milestones settings, mapped onto the service's change.
const MILESTONE_FIELDS = ["milestones_enabled", "milestone_tag_group"] as const;
type MilestoneField = (typeof MILESTONE_FIELDS)[number];

function milestoneChange(field: MilestoneField, body: Record<string, unknown>): MilestoneSettingsChange {
  return field === "milestones_enabled"
    ? { milestonesEnabled: body.milestones_enabled as boolean }
    : { milestoneTagGroup: body.milestone_tag_group as string };
}

/** The clash refusal: 409 with the check, so the dialog lists "Update these first". */
function clashBody(err: MilestoneSettingsClashError) {
  return { error: err.message, code: err.code, check: err.check };
}

// GET / — slug-based readability probe for the path-resolved Memex. Unlike
// GET /:id (which needs the UUID), this resolves the Memex from the URL tenant
// (memexResolver, anonymous-friendly), so an anonymous React client that only
// knows /<namespace>/<memex> can ask "may I read this?". The UI uses it to
// decide, for a visitor with no session, whether to render the read-only public
// shell (public → 200) or bounce to the login screen (private/unknown → 404).
// Same std-7 posture as GET /:id: private is indistinguishable from missing.
memexesRouter.get("/", async (c, next) => {
  const memex = c.get("memex");
  if (!memex) return next();

  const userId = c.get("currentUserId");

  const allowed = await canReadMemex(userId, memex.id).catch(() => false);
  if (!allowed) return c.json({ error: "Not found" }, 404);

  // spec-630: opening a cut-down Memex is when a missed switch-on would be noticed, so
  // this read schedules the bounded repair. It runs detached and never touches the reply.
  if (isNewExperienceEnabled() && memex.featureState) scheduleFeatureRepair(memex.id);

  return c.json({ memex: memexBody(memex) });
});

// GET /:id/feature-content — which features already have content, for the page shown on
// a direct visit to a switched-off feature. Readable by anyone who can read the Memex.
memexesRouter.get("/:id/feature-content", async (c, next) => {
  const memex = c.get("memex");
  if (!memex) return next();
  const id = c.req.param("id");
  const allowed = id === memex.id && (await canReadMemex(c.get("currentUserId"), id).catch(() => false));
  if (!allowed) return c.json({ error: "Not found" }, 404);
  return c.json({ content: await getFeatureContent(id) });
});

// GET /:id — read a single Memex's public-facing shape. Anonymous-friendly:
// public memexes are visible to everyone; private memexes 404 for non-members
// and anonymous callers (std-7 — indistinguishable from "doesn't exist").
memexesRouter.get("/:id", async (c, next) => {
  // Collision guard (see the /* middleware above): only own this request when
  // memexResolver actually resolved a /<namespace>/<memex>/ prefix. Otherwise
  // fall through to the next matching app-level router (e.g. namespacesRouter's
  // /api/namespaces/:id/memexes/check).
  if (!c.get("memex")) return next();

  const id = c.req.param("id");
  const userId = c.get("currentUserId");

  // canReadMemex loads the memex itself; if it's missing OR the caller can't
  // read it, we return the SAME 404. We never branch on "exists but private"
  // vs "doesn't exist" — that distinction is exactly what std-7 forbids leaking.
  const allowed = await canReadMemex(userId, id).catch(() => false);
  if (!allowed) return c.json({ error: "Not found" }, 404);

  const memex = await getMemexById(id);
  if (!memex) return c.json({ error: "Not found" }, 404);

  // spec-111 t-6 (ac-9): pin the public Memex on the visitor's account so it
  // surfaces in the read-only "Visited" group. Gated to the exact case the
  // helper expects (it does NOT re-check authz): the Memex is PUBLIC and the
  // caller is a signed-in NON-member. Anonymous callers (userId === null) and
  // members (canWriteMemex) are excluded. Fire-and-forget — a pin failure must
  // never fail the read. The helper is idempotent (ON CONFLICT DO NOTHING) and
  // emits silently on re-visit per std-8.
  if (userId && memex.visibility === "public") {
    const isMember = await canWriteMemex(userId, id).catch(() => false);
    if (!isMember) {
      await recordPublicMemexVisit(userId, id).catch(() => {
        /* pin is best-effort; never fail the read */
      });
    }
  }

  return c.json({ memex: memexBody(memex) });
});

/**
 * The shared front half of the two admin writes: the collision guard's caller has
 * already checked ctx.memex. The `:id` MUST be the memex resolved from the URL path
 * (the one adminGate authorized via currentMemexId); a DIFFERENT memex is a 404 — the
 * admin gate only proves admin rights on the path-resolved memex, never on an arbitrary
 * id in the body/param (std-7: 404, not 403). Returns the JSON body, or the response.
 */
async function adminBody(c: Context<Env>): Promise<Record<string, unknown> | Response> {
  const currentMemexId = c.get("currentMemexId");
  if (!currentMemexId || currentMemexId !== c.req.param("id")) {
    return c.json({ error: "Not found" }, 404);
  }
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ error: "invalid body", code: "validation_error" }, 400);
  }
  return body as Record<string, unknown>;
}

/** Exactly one of `allowed` present in the body, or null. */
function onlyField<F extends string>(body: Record<string, unknown>, allowed: readonly F[]): F | null {
  const present = allowed.filter((k) => body[k] !== undefined);
  return present.length === 1 ? present[0] : null;
}

const PATCH_FIELDS = ["visibility", "name", "slug", ...MILESTONE_FIELDS] as const;

// PATCH /:id — mutate exactly one Memex setting per request: { visibility } |
// { name } | { slug } (spec-479 D-2) | { milestones_enabled } | { milestone_tag_group }
// (spec-590 t-10). visibility flips public/private, name is a cosmetic display rename,
// slug is the URL rename (writes a memex_rename redirect so old links forward, std-10
// §7). milestones_enabled switches Milestones on or off; milestone_tag_group moves
// every bound tag into the new group — both run the same check as POST
// /:id/milestone-settings/check first and answer 409 with that check while a clash
// remains (dec-12, dec-13). Every write is attributed to the admin (restCtx, std-32).
memexesRouter.patch("/:id", async (c, next) => {
  // Collision guard — see the GET handler. No tenant memex resolved ⇒ not ours.
  if (!c.get("memex")) return next();

  const id = c.req.param("id");
  const body = await adminBody(c);
  if (body instanceof Response) return body;

  // Exactly one field per request. The settings UI (spec-479 D-2) saves each setting
  // as an independent action, so the route does one thing per call — none or several
  // is a 400.
  const field = onlyField(body, PATCH_FIELDS);
  if (!field) {
    return c.json({ error: `provide exactly one of ${PATCH_FIELDS.join(", ")}`, code: "validation_error" }, 400);
  }

  try {
    const ctx = restCtx(c);
    if (field === "milestones_enabled" || field === "milestone_tag_group") {
      const applied = await applyMilestoneSettings(id, milestoneChange(field, body), ctx);
      return c.json({ memex: memexBody(applied.memex), check: applied.check });
    }
    let updated: Memex;
    if (field === "visibility") {
      if (!isMemexVisibility(body.visibility)) {
        return c.json(
          { error: "visibility must be 'public' or 'private'", code: "validation_error" },
          400,
        );
      }
      updated = await updateMemexVisibility(id, body.visibility, ctx);
    } else if (field === "name") {
      if (typeof body.name !== "string") {
        return c.json({ error: "name must be a string", code: "validation_error" }, 400);
      }
      updated = await updateMemexName(id, body.name, ctx);
    } else {
      if (typeof body.slug !== "string") {
        return c.json({ error: "slug must be a string", code: "validation_error" }, 400);
      }
      updated = await renameMemexSlug(id, body.slug, ctx);
    }
    return c.json({ memex: memexBody(updated) });
  } catch (err) {
    // A Milestones change refused while a clash remains: the check rides along.
    if (err instanceof MilestoneSettingsClashError) return c.json(clashBody(err), 409);
    // Slug already taken, or reserved by a prior rename's redirect (D-4).
    if (err instanceof ConflictError) {
      return c.json({ error: err.message, code: "conflict" }, 409);
    }
    // Memex/namespace vanished between the admin gate and the write (std-7).
    if (err instanceof NotFoundError) {
      return c.json({ error: "Not found" }, 404);
    }
    if (err instanceof ValidationError) {
      // Bad input reaching the service (empty name, invalid slug format, same
      // slug, a blank or malformed tag group). updateMemexVisibility only ever
      // throws ValidationError for a vanished memex, so keep that branch's prior
      // 404 behaviour.
      if (field === "visibility") return c.json({ error: "Not found" }, 404);
      return c.json({ error: err.message, code: "validation_error" }, 400);
    }
    throw err;
  }
});

// PATCH /:id/features/:slug { enabled } — an admin switches one optional feature (spec-630).
// Display only: it changes what the sidebar shows, never what a page or MCP tool allows.
// Milestones is refused here because it keeps milestones_enabled above.
memexesRouter.patch("/:id/features/:slug", async (c, next) => {
  if (!c.get("memex")) return next();
  if (!isNewExperienceEnabled()) return c.json({ error: "Not found" }, 404);

  const body = await adminBody(c);
  if (body instanceof Response) return body;
  const slug = c.req.param("slug");
  if (!isSwitchableFeature(slug)) {
    return c.json({ error: "unknown or unswitchable feature", code: "validation_error" }, 400);
  }
  if (typeof body.enabled !== "boolean") {
    return c.json({ error: "enabled must be a boolean", code: "validation_error" }, 400);
  }

  try {
    const id = c.req.param("id");
    await setFeatureEnabled(id, slug, body.enabled, restCtx(c));
    const memex = await getMemexById(id);
    if (!memex) return c.json({ error: "Not found" }, 404);
    return c.json({ memex: memexBody(memex) });
  } catch (err) {
    if (err instanceof NotFoundError) return c.json({ error: "Not found" }, 404);
    throw err;
  }
});

// POST /:id/milestone-settings/check — the dry run behind "Change…" and the Milestones
// switch (spec-590 t-10; Design & UX § Memex settings). Body: exactly one of
// { milestones_enabled } | { milestone_tag_group }, as PATCH takes it. Answers 200
// { check } whether or not it is clear — `check.ok` says which, `check.summary` reads
// "Renames N tags (used on M Specs)", "Ready", or "Update these first" over
// `check.clashes`. Writes nothing. Org admin only, like the PATCH it previews.
memexesRouter.post("/:id/milestone-settings/check", async (c, next) => {
  if (!c.get("memex")) return next();

  const body = await adminBody(c);
  if (body instanceof Response) return body;
  const field = onlyField(body, MILESTONE_FIELDS);
  if (!field) {
    return c.json({ error: `provide exactly one of ${MILESTONE_FIELDS.join(", ")}`, code: "validation_error" }, 400);
  }

  try {
    const check = await checkMilestoneSettings(c.req.param("id"), milestoneChange(field, body));
    return c.json({ check });
  } catch (err) {
    if (err instanceof NotFoundError) return c.json({ error: "Not found" }, 404);
    if (err instanceof ValidationError) return c.json({ error: err.message, code: "validation_error" }, 400);
    throw err;
  }
});
