// spec-590 t-13 — the browser's path to the milestone service: thin REST routes over
// services/milestones (writes, reads, and the page's membership: Add / Move here and the
// Spec search). The routes parse and gate; every rule lives in the milestone module (ac-44).
// Tenant-mounted only, at /api/:namespace/:memex/milestones (never a flat /api root:
// that would reserve the slug, Architecture § "Where a doc type is registered").
//
//   GET    /                        the ranked list (S13)
//   POST   /                        create (bind a new or an existing tag)
//   GET    /:handle                 one milestone: need, references, ACs, Specs, facts, latest history
//   PATCH  /:handle                 update title / owner / assignees / target / references
//   GET    /:handle/history         a page of history (?page=&pageSize=)
//   POST   /:handle/acs             add a milestone AC
//   PATCH  /:handle/acs/:ac         edit milestone AC ac-N
//   POST   /:handle/start           Start milestone — people only: REST is its only path
//   POST   /:handle/order           the milestone's not-Done Specs in their new order
//   POST   /:handle/rank            top, or before / after another milestone
//   POST   /:handle/archive         archive (with an optional reason)
//   GET    /:handle/specs/search    the page's Spec search (?q=&limit=), this Memex only
//   POST   /:handle/specs           add a Spec; "Move here" when it is in another milestone (reason required)
//   POST   /:handle/history/:eventId/reason   give a reason-less scope change its reason (t-25)
//   POST   /:handle/sections        a need section from the page's chips (t-16, ac-15)
//
// GATES, in this order on every route. memexResolver 404s an unknown namespace/Memex
// before the router runs (std-7). Reads take the PERMISSIVE session and
// resolveReadableMemexId (public Memex → anyone reads; private → member or 404), like
// routes/documents.ts's GETs. Writes take the STRICT session, whose write gate (spec-596
// dec-1/dec-2) refuses a caller with read-only access — a signed-in visitor of a public
// Memex, who can already read it — with 403 and the read-only sentence before this router
// runs; a caller who cannot read the Memex gets the session's 404 (std-7). canWriteMemex
// (std-4 org membership) then runs again here as belt-and-braces: today the session's
// `write` level and std-4 agree, so it refuses nobody the gate admitted, but if they ever
// diverge the write is still refused, as the plain 404. Then the Milestones
// switch: off → 404 with MILESTONES_DISABLED_MESSAGE as the body's `error` (ac-38),
// before any body is read, so a switched-off Memex reveals no milestone data and no
// validation detail. Then the body's shape; then the service, whose ValidationError
// (→ 400) and NotFoundError (→ 404) messages are already actionable and pass through the
// shared error handler unchanged.
//
// ATTRIBUTION. Every write passes restCtx(c): the session user and channel rest_ui
// (std-32), stamped by the service on the milestone_events rows it writes.
//
// REFERENCES come back as the plain {kind, label, url, note} fields the service stores —
// never rendered here as markdown links (c-30); the client renders them as text + href.

import { Hono, type Context } from "hono";
import { publicSessionMiddleware, sessionMiddleware, type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { canWriteMemex } from "../mcp/auth.js";
import type { User } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { restCtx } from "./_actor-ctx.js";
import { requireMemexId, resolveReadableMemexId } from "./shared.js";
import { parseJsonBodyOrNull, requireString } from "./validation.js";
import { MILESTONE_ASSIGNEES_MAX, MILESTONE_ORDER_MAX } from "@memex/shared";
import {
  addMilestoneAc,
  addMilestoneSection,
  addScopeChangeReason,
  addSpecToMilestone,
  archiveMilestone,
  assertMilestonesEnabled,
  createMilestone,
  editMilestoneAc,
  findMilestone,
  getMilestone,
  listMilestoneHistory,
  listMilestones,
  rankMilestone,
  reorderMilestoneSpecs,
  searchSpecsForMilestone,
  startMilestone,
  updateMilestone,
  type CreateMilestoneInput,
  type MilestoneUpdate,
  type RankTarget,
} from "../services/milestones/index.js";

type Env = MemexResolverEnv & SessionEnv;
const milestonesRouter = new Hono<Env>();

/** The most assignees one create / update may name (shared with the UI, std-50). */
const ASSIGNEES_MAX = MILESTONE_ASSIGNEES_MAX;
const MILESTONE_AC_HANDLE = /^ac-[1-9][0-9]*$/;

milestonesRouter.on("GET", "/*", publicSessionMiddleware);
milestonesRouter.on(["POST", "PUT", "PATCH", "DELETE"], "/*", sessionMiddleware);

/** A readable Memex with Milestones switched on, or the 404 that says why not. */
async function readableMilestonesMemex(c: Context<Env>): Promise<string> {
  const memexId = await resolveReadableMemexId(c);
  await assertMilestonesEnabled(memexId);
  return memexId;
}

/**
 * A Memex the caller may write (std-4), with Milestones switched on. The session's write
 * gate (spec-596) has already refused read-only callers with 403; canWriteMemex is the
 * belt-and-braces second check described in the header.
 */
async function writableMilestonesMemex(c: Context<Env>): Promise<string> {
  const memexId = requireMemexId(c);
  const user = c.get("user") as User | undefined;
  if (!user || !(await canWriteMemex(user.id, memexId).catch(() => false))) {
    throw new NotFoundError("Not found");
  }
  await assertMilestonesEnabled(memexId);
  return memexId;
}

/** The JSON object body, refusing any key not in `allowed` rather than ignoring it. */
async function objectBody(c: Context<Env>, allowed: readonly string[], what: string): Promise<Record<string, unknown>> {
  const body = await parseJsonBodyOrNull<unknown>(c);
  if (body === null || body === undefined) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(`${what} takes a JSON object`);
  }
  const record = body as Record<string, unknown>;
  const stray = Object.keys(record).filter((k) => !allowed.includes(k));
  if (stray.length > 0) {
    throw new ValidationError(
      `${what} does not take ${stray.map((k) => `'${k}'`).join(", ")}; it takes ${allowed.map((k) => `'${k}'`).join(", ")}`,
    );
  }
  return record;
}

function assertListCap(raw: unknown, field: string, max: number): void {
  if (Array.isArray(raw) && raw.length > max) {
    throw new ValidationError(`'${field}' names at most ${max} entries (got ${raw.length})`);
  }
}

function positiveIntQuery(raw: string | undefined, field: string): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) throw new ValidationError(`'${field}' must be a positive whole number`);
  return Number(raw);
}

// ── reads ───────────────────────────────────────────────────────────────────

milestonesRouter.get("/", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  return c.json({ milestones: await listMilestones(memexId) });
});

milestonesRouter.get("/:handle", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  const head = await findMilestone(memexId, c.req.param("handle"), { includeArchived: true });
  const detail = await getMilestone(memexId, head.id);
  if (!detail) throw new NotFoundError(`Milestone ${head.handle} not found`);
  return c.json(detail);
});

milestonesRouter.get("/:handle/history", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  const head = await findMilestone(memexId, c.req.param("handle"), { includeArchived: true });
  const page = positiveIntQuery(c.req.query("page"), "page");
  const pageSize = positiveIntQuery(c.req.query("pageSize"), "pageSize");
  return c.json(await listMilestoneHistory(memexId, head.id, { page, pageSize }));
});

// ac-16: the page's search. Scoped to the path's Memex only (dec-4); reading it needs
// only read access, like every other search, but it answers only about this Memex.
milestonesRouter.get("/:handle/specs/search", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  const head = await findMilestone(memexId, c.req.param("handle"));
  const limit = positiveIntQuery(c.req.query("limit"), "limit");
  const results = await searchSpecsForMilestone(memexId, head, c.req.query("q") ?? "", limit);
  return c.json({ results });
});

// ── writes ──────────────────────────────────────────────────────────────────

const CREATE_KEYS = ["title", "ownerUserId", "assigneeUserIds", "targetDate", "tag"] as const;

milestonesRouter.post("/", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, CREATE_KEYS, "Creating a milestone");
  assertListCap(body.assigneeUserIds, "assigneeUserIds", ASSIGNEES_MAX);
  // The service validates every field (title, owner, assignees, target, tag choice).
  const created = await createMilestone(restCtx(c), memexId, body as unknown as CreateMilestoneInput);
  return c.json(created, 201);
});

const UPDATE_KEYS = ["title", "ownerUserId", "assigneeUserIds", "targetDate", "references"] as const;

milestonesRouter.patch("/:handle", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, UPDATE_KEYS, "A milestone update");
  assertListCap(body.assigneeUserIds, "assigneeUserIds", ASSIGNEES_MAX);
  const updated = await updateMilestone(restCtx(c), memexId, c.req.param("handle"), body as MilestoneUpdate);
  return c.json(updated);
});

milestonesRouter.post("/:handle/acs", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, ["statement"], "A milestone AC");
  const ac = await addMilestoneAc(restCtx(c), memexId, c.req.param("handle"), body.statement as string);
  return c.json(ac, 201);
});

// t-16 (ac-15): the need's chips and "+ Your own section". An ordinary doc section,
// written by the same section service the MCP `section add` verb uses; the milestone
// module checks the type key against the suggested keys plus `custom`.
milestonesRouter.post("/:handle/sections", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, ["sectionType", "title", "content"], "A need section");
  const section = await addMilestoneSection(restCtx(c), memexId, c.req.param("handle"), {
    sectionType: body.sectionType,
    title: body.title,
    content: body.content,
  });
  return c.json(section, 201);
});

milestonesRouter.patch("/:handle/acs/:ac", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const acHandle = c.req.param("ac");
  if (!MILESTONE_AC_HANDLE.test(acHandle)) throw new NotFoundError("Milestone AC not found");
  const body = await objectBody(c, ["statement"], "A milestone AC");
  const seq = Number(acHandle.slice("ac-".length));
  const ac = await editMilestoneAc(restCtx(c), memexId, c.req.param("handle"), seq, body.statement as string);
  return c.json(ac);
});

// People only (S11, S14): there is no MCP verb, so this route is the only way to Start.
milestonesRouter.post("/:handle/start", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  await objectBody(c, [], "Starting a milestone");
  const started = await startMilestone(restCtx(c), memexId, c.req.param("handle"));
  return c.json(started);
});

milestonesRouter.post("/:handle/order", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, ["specs"], "A milestone order");
  if (!Array.isArray(body.specs) || body.specs.some((s) => typeof s !== "string")) {
    throw new ValidationError("'specs' must be the milestone's Specs not yet Done, by handle, in their new order");
  }
  assertListCap(body.specs, "specs", MILESTONE_ORDER_MAX);
  const ordered = await reorderMilestoneSpecs(restCtx(c), memexId, c.req.param("handle"), body.specs as string[]);
  return c.json(ordered);
});

milestonesRouter.post("/:handle/rank", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  // rankMilestone checks for exactly one of top / before / after; no key or position.
  const body = await objectBody(c, ["top", "before", "after"], "A milestone rank");
  const ranked = await rankMilestone(restCtx(c), memexId, c.req.param("handle"), body as RankTarget);
  return c.json(ranked);
});

milestonesRouter.post("/:handle/archive", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, ["reason"], "Archiving a milestone");
  if (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string") {
    throw new ValidationError("'reason' must be text");
  }
  const archived = await archiveMilestone(restCtx(c), memexId, c.req.param("handle"), (body.reason as string) ?? undefined);
  return c.json(archived);
});

// ac-3 / dec-15: Add, or "Move here" for a Spec already in another milestone — which is
// refused (400, code move_needs_reason) unless a non-blank reason comes with it.
milestonesRouter.post("/:handle/specs", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, ["spec", "reason"], "Adding a Spec to a milestone");
  const spec = requireString(body.spec, "spec", { message: "Body must include 'spec', the Spec's handle (spec-N)" });
  const milestone = await findMilestone(memexId, c.req.param("handle"));
  const addedBy = (c.get("currentUserId") as string | null) ?? null;
  const result = await addSpecToMilestone(restCtx(c), memexId, milestone, spec, body.reason, addedBy);
  return c.json(result);
});

// t-25 / dec-15 / dec-16: a spec_joined or spec_left recorded without a reason (a plain
// tag write) is given one later from the page's Scope changes list. The event is named by
// the id the history read returns; the service refuses another milestone's or Memex's
// event as not found (std-7), another kind (400) and a reason already there (409), and
// stamps who added it and when from restCtx. No MCP verb: reasons are added on the page.
milestonesRouter.post("/:handle/history/:eventId/reason", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = await objectBody(c, ["reason"], "Adding a reason to a scope change");
  const added = await addScopeChangeReason(
    restCtx(c),
    memexId,
    c.req.param("handle"),
    c.req.param("eventId"),
    body.reason,
  );
  return c.json(added);
});

export { milestonesRouter };
