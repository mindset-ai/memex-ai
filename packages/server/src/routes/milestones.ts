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
//   GET    /:handle/history         a page of history (?page=&pageSize=&needsReason=, spec-593)
//   GET    /:handle/burnup          the burn-up (spec-592 t-6): a started milestone only
//   POST   /:handle/acs             add a milestone AC
//   PATCH  /:handle/acs/:ac         edit milestone AC ac-N
//   POST   /:handle/start           Start milestone — people only: REST is its only path
//   POST   /:handle/order           the milestone's not-Done Specs in their new order
//   POST   /:handle/rank            top, or before / after another milestone
//   POST   /:handle/archive         archive, with a reason (required, spec-599)
//   POST   /:handle/restore         restore an archived milestone, with a reason (spec-599 t-3)
//   GET    /archived                the Archived tab: archived milestones, newest first (spec-599 t-3)
//   GET    /:handle/specs/search    the page's Spec search (?q=&limit=), this Memex only
//   POST   /:handle/specs           add a Spec; "Move here" when it is in another milestone (reason required)
//   POST   /:handle/history/:eventId/reason   give a reason-less scope change its reason (t-25)
//   POST   /:handle/sections        a need section from the page's chips (t-16, ac-15)
//   POST   /:handle/acs/:ac/removal {reason?}: remove milestone AC ac-N (spec-608 t-5, below)
//
// spec-591 t-8 — sign-off and Done. People only: no MCP verb takes these acts (s-3 § MCP
// surface), so REST is their one path. Any member with write access takes every one of
// them; the server never checks the owner (dec-5). Each body is shape-checked with zod
// (types, known keys, the shared caps, std-50) before the service runs; blank or missing
// values are left to the service, whose refusals carry the codes the page maps.
//   GET    /?stage=                 one stage only, with the Done count (dec-10, ac-25)
//   POST   /:handle/stage           {to, reason?}: Sign off, Back to In progress, Mark done, Reopen
//   GET    /:handle/mark-done-check what holds Mark done, and dec-6's warnings (read access)
//   POST   /:handle/acs/:ac/acceptance        {exception?, note?}: accept
//   DELETE /:handle/acs/:ac/acceptance        withdraw
//   PUT    /:handle/acs/:ac/covers            {specs}: replace the covering Specs
//   POST   /:handle/acs/:ac/evidence          {body}: add an evidence note (201)
//   DELETE /:handle/acs/:ac/evidence/:id      remove a note (its author only)
//   POST   /:handle/leftovers/:spec           {wontDo:{reason}} | {moveTo:{milestone, reason}}
//   POST   /:handle/issues/:spec/:issue       {wontFix:{reason}} | {task:{title?, reopen?}} | {spec:{title, milestone}}
//     An issue's handle is numbered per Spec (issue-N on spec-N), so the path names both.
//   Replies are the services' as sent, `warnings` (std-53: the act stands, a later step
//   did not) and `notes` included.
//
// spec-592 t-3 — pausing a milestone (dec-3, dec-5). People on the page; agents reach the
// same service through the `milestone` tool's pause / unpause verbs (spec-592 t-5). Any
// member with write access may pause or unpause (std-4; a pause is not a lock).
//   POST   /:handle/pause               {reason, specs?}: pause it, and the member Specs named
//   POST   /:handle/unpause             {reason, specs?}: end it, and unpause the Specs named
//   Both answer 200 with the service's MilestonePauseAct; an unpause of a milestone not paused
//   is its no-op (200, `event: null`). Refusals: 400 MILESTONE_PAUSE_REASON_CODE (reason),
//   400 MILESTONE_PAUSE_SPECS_CODE (specs), 400 MILESTONE_ARCHIVED_CODE, 409
//   MILESTONE_DONE_CODE, 404 for anything outside the Memex (std-7) or the switch off.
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
import { actorCtx } from "../services/actor.js";
import type { PauseCtx } from "../services/spec-pause.js";
import { requireMemexId, resolveReadableMemexId } from "./shared.js";
import { parseJsonBodyOrNull, requireString } from "./validation.js";
import { z } from "zod";
import {
  ARCHIVE_REASON_MAX_LENGTH,
  ISSUE_RESOLUTION_REASON_MAX,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  MILESTONE_ASSIGNEES_MAX,
  MILESTONE_MOVE_REASON_MAX,
  MILESTONE_ORDER_MAX,
  MILESTONE_STAGES,
  type MilestoneStage,
} from "@memex/shared";
import {
  addMilestoneAc,
  addMilestoneSection,
  addScopeChangeReason,
  addSpecToMilestone,
  archiveMilestone,
  assertMilestonesEnabled,
  changeMilestoneStage,
  createMilestone,
  editMilestoneAc,
  editMilestoneAcEvidence,
  findMilestone,
  getMarkDoneCheck,
  getMilestone,
  getMilestoneList,
  listArchivedMilestones,
  listMilestoneHistory,
  pauseMilestone,
  rankMilestone,
  readBurnup,
  removeMilestoneAc,
  reorderMilestoneSpecs,
  restoreMilestone,
  searchSpecsForMilestone,
  setMilestoneAcAcceptance,
  settleIssue,
  settleLeftoverSpec,
  startMilestone,
  unpauseMilestone,
  updateMilestone,
  type CreateMilestoneInput,
  type IssueAct,
  type LeftoverSpecAct,
  type MilestoneUpdate,
  type RankTarget,
} from "../services/milestones/index.js";

type Env = MemexResolverEnv & SessionEnv;
const milestonesRouter = new Hono<Env>();

/** The most assignees one create / update may name (shared with the UI, std-50). */
const ASSIGNEES_MAX = MILESTONE_ASSIGNEES_MAX;
// Bounded to nine digits, as positiveIntQuery is: seq is an integer column, so a longer
// number is not an AC (a plain 404), never a database range error.
const MILESTONE_AC_HANDLE = /^ac-[1-9][0-9]{0,8}$/;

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

/** `true` / `false`, or absent (false). Anything else is refused, never read as false. */
function booleanQuery(raw: string | undefined, field: string): boolean {
  if (raw === undefined || raw.length === 0 || raw === "false") return false;
  if (raw === "true") return true;
  throw new ValidationError(`'${field}' must be true or false`);
}

// ── reads ───────────────────────────────────────────────────────────────────

// spec-591 (dec-10, ac-25): no stage is Priorities (every milestone not Done, ranked);
// `?stage=` is that stage only, Done newest first. The Done count comes with every
// listing, for the Done tab's count. `milestones` keeps spec-590's key.
milestonesRouter.get("/", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  const stage = listStageQuery(c.req.query("stage"));
  const list = await getMilestoneList(memexId, stage ? { stage } : {});
  return c.json({
    milestones: list.items,
    stage: list.stage,
    doneCount: list.doneCount,
    archivedCount: list.archivedCount,
  });
});

// spec-599 t-3 (dec-4): the Archived tab. Registered before `/:handle` so the literal
// segment is never read as a handle. Read access, like the list; archived milestones of this
// Memex only, each with its stage, Spec count and archive line (who, when, why).
milestonesRouter.get("/archived", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  // Unbounded for now (std-39): one statement over this Memex's archived milestones, which
  // only grow; page it when the Archived tab needs to.
  return c.json({ milestones: await listArchivedMilestones(memexId) });
});

// spec-599 t-3 (dec-4): the page's milestone reads (the detail, the history and the burn-up)
// resolve an ARCHIVED milestone too, so its read-only page opens; the detail carries the
// `archived` block (who, when, why). Another Memex's milestone, an unknown handle and a Memex
// the caller cannot see stay the same 404 (std-7): the lookup is scoped by the Memex.
// (spec-593 t-3 read live milestones only, before there was an archived page.) The detail ships without the service's
// `pendingReasons` entries: the page needs only `pendingReasonCount` and each history event's
// `pending`, and MCP (spec-593 t-4) reads the service, not this route, so the entries' event
// ids and actor snapshots would be a second, unused representation of the same set.
milestonesRouter.get("/:handle", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  const head = await findMilestone(memexId, c.req.param("handle"), { includeArchived: true });
  const detail = await getMilestone(memexId, head.id);
  if (!detail) throw new NotFoundError(`Milestone ${head.handle} not found`);
  const { pendingReasons: _entries, ...wire } = detail;
  return c.json(wire);
});

// `?needsReason=true`: only the changes still needing a reason, paged like the full history
// (the banner's "Show them" turns it on). Every event carries `pending` and `specLinkable`.
milestonesRouter.get("/:handle/history", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  const head = await findMilestone(memexId, c.req.param("handle"), { includeArchived: true });
  const page = positiveIntQuery(c.req.query("page"), "page");
  const pageSize = positiveIntQuery(c.req.query("pageSize"), "pageSize");
  const needsReason = booleanQuery(c.req.query("needsReason"), "needsReason");
  return c.json(await listMilestoneHistory(memexId, head.id, { page, pageSize, needsReason }));
});

// spec-592 t-6 (dec-4): the burn-up, derived on read by the one function MCP's
// view 'burnup' also calls (readBurnup). Read access, the same gates as the history; the page
// fetches it only from the In progress view. A milestone in Plan is the service's 400. An
// archived milestone reads too (spec-599 t-3): its burn-up stops at the Archived line.
milestonesRouter.get("/:handle/burnup", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  const head = await findMilestone(memexId, c.req.param("handle"), { includeArchived: true });
  return c.json(await readBurnup(memexId, head));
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

// spec-603 dec-1: expectedRevision — the service refuses a stale one with 409
// (MILESTONE_STALE_REVISION_CODE) and validates its shape.
const UPDATE_KEYS = ["title", "ownerUserId", "assigneeUserIds", "targetDate", "references", "expectedRevision"] as const;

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
  const seq = acSeqParam(c);
  const body = await objectBody(c, ["statement"], "A milestone AC");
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

// spec-599 (dec-4, ac-10): archive and restore each take a REQUIRED reason, kept on the
// record. A missing or blank one is refused by the service (400), whose words the page
// shows; the body is checked for shape only, and who and how come from the session (restCtx),
// never from the body, which takes `reason` and nothing else (std-32). ARCHIVE_BODY is
// declared with the other strict bodies below.
milestonesRouter.post("/:handle/archive", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = parsed(ARCHIVE_BODY, await rawBody(c), "Archiving a milestone");
  const archived = await archiveMilestone(restCtx(c), memexId, c.req.param("handle"), body.reason);
  return c.json(archived);
});

// spec-599 t-3 (dec-5): restore an archived milestone of this Memex. It comes back in the
// stage it was archived in, at the bottom of the ranking, with its tag. A live, unknown or
// other-Memex handle is the plain 404 (std-7).
milestonesRouter.post("/:handle/restore", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = parsed(ARCHIVE_BODY, await rawBody(c), "Restoring a milestone");
  const restored = await restoreMilestone(restCtx(c), memexId, c.req.param("handle"), body.reason);
  return c.json(restored);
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

// t-25 / dec-15 / dec-16: a spec_joined, spec_left or spec_archived recorded without a
// reason (a plain tag write, an archive) is given one later from the page's Scope changes
// list (spec-593 dec-5 admits the archive). The event is named by the id the history read
// returns; the service refuses another milestone's or Memex's event as not found (std-7),
// another kind (400) and a reason already there (409), and stamps who added it, when, and
// from where (restCtx: rest_ui). The leaving row of a move writes its paired spec_joined
// row too, so both milestones read the reason. Agents give the same reason through the
// `milestone` tool's `reason` verb (spec-593 t-4), which calls the same service.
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

// ── sign-off and Done (spec-591 t-8) ───────────────────────────────────────
//
// The gates run first, as on every write above: the Memex (404, std-7), then the switch
// (404 with its sentence), then the body. So a switched-off Memex reveals no validation
// detail, and an outsider learns nothing. dec-5: write access is the whole authorisation.
//
// BODIES. Each is a strict zod object: known keys only, each of its type, text trimmed
// and held to the shared cap (std-50). A blank or missing reason, exception or note is
// NOT refused here: the service refuses it, with the code the page maps (e.g.
// REOPEN_NEEDS_REASON_CODE), so the route never words a refusal differently.

const STAGE_KEYS = MILESTONE_STAGES.map((s) => s.key) as [MilestoneStage, ...MilestoneStage[]];
const capped = (max: number) => z.string().trim().max(max, `must be ${max} characters or fewer`);
const optionalText = (max: number) => capped(max).nullish();

const STAGE_BODY = z.strictObject({ to: z.enum(STAGE_KEYS), reason: optionalText(MILESTONE_MOVE_REASON_MAX) });
const ACCEPTANCE_BODY = z.strictObject({
  exception: optionalText(MILESTONE_AC_EXCEPTION_MAX),
  note: optionalText(MILESTONE_AC_EXCEPTION_MAX),
});
const COVERS_BODY = z.strictObject({
  specs: z.array(z.string()).max(MILESTONE_AC_COVERS_MAX, `names at most ${MILESTONE_AC_COVERS_MAX} Specs`),
});
const EVIDENCE_BODY = z.strictObject({ body: capped(MILESTONE_AC_EVIDENCE_MAX) });
// spec-599: archive and restore take `reason` only; a missing one is the service's refusal.
const ARCHIVE_BODY = z.strictObject({ reason: optionalText(ARCHIVE_REASON_MAX_LENGTH) });
const REMOVAL_BODY = z.strictObject({ reason: optionalText(MILESTONE_AC_REMOVAL_REASON_MAX) });

/** One act per request: each key's own strict object. */
// Absent and null alike reach the service, whose refusal carries the code (e.g. a
// reopen without a reason is SPEC_REOPEN_NEEDS_REASON_CODE).
const LEFTOVER_ACTS = {
  wontDo: z.strictObject({ reason: optionalText(ARCHIVE_REASON_MAX_LENGTH) }),
  moveTo: z.strictObject({ milestone: z.string().nullish(), reason: optionalText(MILESTONE_MOVE_REASON_MAX) }),
} as const;
const ISSUE_ACTS = {
  wontFix: z.strictObject({ reason: optionalText(ISSUE_RESOLUTION_REASON_MAX) }),
  // The reopen reason and the titles have no cap of their own (the Spec's Reopen and the
  // task / Spec services set none), so none is invented here.
  task: z.strictObject({
    title: z.string().nullish(),
    reopen: z.strictObject({ reason: z.string().nullish() }).nullish(),
  }),
  spec: z.strictObject({ title: z.string().nullish(), milestone: z.string().nullish() }),
} as const;

/** `body` parsed by `schema`, or a ValidationError naming each field that is wrong. */
function parsed<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const field = issue.path.length > 0 ? `'${issue.path.join(".")}' ` : "";
    return `${field}${issue.message}`;
  });
  throw new ValidationError(`${what}: ${problems.join("; ")}`);
}

/** Exactly one of the acts, keyed by its name: `{wontDo: {...}}` or `{moveTo: {...}}`. */
type OneOf<A extends Record<string, z.ZodType>> = { [K in keyof A]: { [P in K]: z.output<A[K]> } }[keyof A];

/**
 * A parser for a body that names exactly one of `acts`, each by its own strict schema.
 * The per-act wrapper schemas are built once, here, not per request.
 */
function oneActParser<A extends Record<string, z.ZodType>>(acts: A, what: string): (body: unknown) => OneOf<A> {
  const names = Object.keys(acts);
  const wrappers = new Map(names.map((name) => [name, z.strictObject({ [name]: acts[name] })] as const));
  return (body) => {
    const keys = body !== null && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
    const wrapper = keys.length === 1 ? wrappers.get(keys[0]) : undefined;
    if (!wrapper) throw new ValidationError(`${what} takes exactly one of ${names.map((n) => `'${n}'`).join(", ")}`);
    return parsed(wrapper, body, what) as OneOf<A>;
  };
}

const leftoverAct = oneActParser(LEFTOVER_ACTS, "Settling a leftover Spec");
const issueAct = oneActParser(ISSUE_ACTS, "Settling an issue");

/** `?stage=`: one of the four stages, or absent (Priorities). */
function listStageQuery(raw: string | undefined): MilestoneStage | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  return parsed(z.enum(STAGE_KEYS), raw, "'stage'");
}

/**
 * The JSON body as sent, or {} when there is none (a DELETE, a bare POST). A body that is
 * not JSON is refused, never read as {}: an Accept whose garbled body dropped its
 * exception must not record a clean acceptance.
 */
async function rawBody(c: Context<Env>): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim().length === 0) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ValidationError("The request body must be JSON");
  }
}

/** `ac-N` from the path as its seq, or the plain not-found a missing AC gets. */
function acSeqParam(c: Context<Env>): number {
  const acHandle = c.req.param("ac") ?? "";
  if (!MILESTONE_AC_HANDLE.test(acHandle)) throw new NotFoundError("Milestone AC not found");
  return Number(acHandle.slice("ac-".length));
}

const ISSUE_HANDLE = /^issue-[1-9][0-9]{0,8}$/;
const EVIDENCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// dec-9: Sign off, Back to In progress (reason), Mark done (dec-6: every live Spec Done
// and every AC accepted), Reopen (reason). People only: there is no MCP verb.
milestonesRouter.post("/:handle/stage", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = parsed(STAGE_BODY, await rawBody(c), "A stage move");
  const moved = await changeMilestoneStage(restCtx(c), memexId, c.req.param("handle"), body.to, body.reason ?? undefined);
  return c.json(moved);
});

// dec-6: the confirm dialog's read. Open issues and no ACs never block; they are returned
// so the dialog warns before anything is written. A read: read access is enough.
milestonesRouter.get("/:handle/mark-done-check", async (c) => {
  const memexId = await readableMilestonesMemex(c);
  return c.json(await getMarkDoneCheck(memexId, c.req.param("handle")));
});

// dec-7: accept (with an optional exception and note) and withdraw. The service refuses
// any channel but rest_ui, so these routes are the acts' only path.
milestonesRouter.post("/:handle/acs/:ac/acceptance", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const seq = acSeqParam(c);
  const body = parsed(ACCEPTANCE_BODY, await rawBody(c), "Accepting a milestone AC");
  const accepted = await setMilestoneAcAcceptance(restCtx(c), memexId, c.req.param("handle"), seq, {
    kind: "accept",
    exception: body.exception,
    note: body.note,
  });
  return c.json(accepted);
});

milestonesRouter.delete("/:handle/acs/:ac/acceptance", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const seq = acSeqParam(c);
  const withdrawn = await setMilestoneAcAcceptance(restCtx(c), memexId, c.req.param("handle"), seq, { kind: "withdraw" });
  return c.json(withdrawn);
});

// spec-608 t-5 (dec-1): remove milestone AC ac-N. Nothing is deleted: the row keeps its
// words and gains who / when / why (remove-ac.ts). Any member with write access (std-4).
// The reason is optional in Plan; after Start it is required, refused by the service with
// 400 AC_REMOVAL_NEEDS_REASON_CODE, which is also what keeps the act a person's (the
// service refuses every channel but rest_ui once started). An AC already removed is 409
// AC_ALREADY_REMOVED_CODE and a Done milestone 409 MILESTONE_DONE_CODE, passed through as
// the sibling AC routes pass theirs. An archived milestone is 400 MILESTONE_ARCHIVED_CODE
// ("ms-N is archived. Restore it to change it.", spec-599 ac-17); an unknown milestone or AC
// is the plain 404.
milestonesRouter.post("/:handle/acs/:ac/removal", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const seq = acSeqParam(c);
  const body = parsed(REMOVAL_BODY, await rawBody(c), "Removing a milestone AC");
  const removed = await removeMilestoneAc(restCtx(c), memexId, c.req.param("handle"), seq, { reason: body.reason });
  return c.json(removed);
});

// dec-7: `specs` replaces the AC's covering set; each must carry the milestone's tag.
milestonesRouter.put("/:handle/acs/:ac/covers", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const seq = acSeqParam(c);
  const body = parsed(COVERS_BODY, await rawBody(c), "Covering Specs");
  const edited = await editMilestoneAcEvidence(restCtx(c), memexId, c.req.param("handle"), seq, { covers: body.specs });
  return c.json(edited);
});

milestonesRouter.post("/:handle/acs/:ac/evidence", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const seq = acSeqParam(c);
  const body = parsed(EVIDENCE_BODY, await rawBody(c), "An evidence note");
  const edited = await editMilestoneAcEvidence(restCtx(c), memexId, c.req.param("handle"), seq, { add: body.body });
  return c.json(edited, 201);
});

// Only the note's author removes it (the service checks, 403 EVIDENCE_NOT_AUTHOR_CODE);
// an id that is not a note's is the plain not-found.
milestonesRouter.delete("/:handle/acs/:ac/evidence/:id", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const seq = acSeqParam(c);
  const id = c.req.param("id");
  if (!EVIDENCE_ID.test(id)) throw new NotFoundError("Evidence note not found");
  const edited = await editMilestoneAcEvidence(restCtx(c), memexId, c.req.param("handle"), seq, { remove: id });
  return c.json(edited);
});

// dec-12: won't do (archived, with its reason) or a move to a milestone not Done or archived.
milestonesRouter.post("/:handle/leftovers/:spec", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  // The shape is checked; the service refuses a missing reason or destination with its words.
  const act = leftoverAct(await rawBody(c)) as LeftoverSpecAct;
  const settled = await settleLeftoverSpec(restCtx(c), memexId, c.req.param("handle"), c.req.param("spec"), act);
  return c.json(settled);
});

// dec-12 / dec-1: won't fix (reason), a task on its Spec (a Done Spec only with
// `reopen: {reason}`), or a new Draft Spec in a milestone. The issue is named by its Spec
// and its per-Spec handle, as the service's IssueRef is.
milestonesRouter.post("/:handle/issues/:spec/:issue", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  // The shape is checked; the service refuses a missing reason or title with its words.
  const issue = c.req.param("issue");
  // Bounded as acSeqParam is: issues.seq is an integer column, so a longer number is no
  // issue (the plain 404), never a database range error.
  if (!ISSUE_HANDLE.test(issue)) throw new NotFoundError("Issue not found");
  const act = issueAct(await rawBody(c)) as IssueAct;
  const ref = { spec: c.req.param("spec"), issue };
  const settled = await settleIssue(restCtx(c), memexId, c.req.param("handle"), ref, act);
  return c.json(settled);
});

// ── pausing a milestone (spec-592 t-3) ─────────────────────────────────────
//
// The gates run first, as on every write: the Memex (404, std-7), then the switch (404 with
// its sentence), then the body. The body is shape-checked only: the reason's blank / length
// rules and the `specs` cap are the service's, so the page shows the same words an agent
// gets (and the codes it maps), never a route's own wording.

// Known keys only; the values go to the service as sent, so a bad `specs` gets the
// service's MILESTONE_PAUSE_SPECS_CODE and words, the same as over MCP.
const PAUSE_BODY = z.strictObject({
  reason: z.unknown().optional(),
  specs: z.unknown().optional(),
});

/**
 * The pause services REQUIRE a channel [std-32], and restCtx's unauthenticated branch
 * returns `{}`; behind the strict session a user is always resolved, and were one ever
 * missing the act is refused (std-7's 404) rather than recorded unattributed — as
 * routes/documents.ts's Spec pause does.
 */
function pauseCtx(c: Context<Env>): PauseCtx {
  const user = c.get("user") as User | undefined;
  if (!user) throw new NotFoundError("Not found");
  return actorCtx(user, "rest_ui");
}

milestonesRouter.post("/:handle/pause", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = parsed(PAUSE_BODY, await rawBody(c), "A milestone pause");
  const paused = await pauseMilestone(memexId, c.req.param("handle"), body, pauseCtx(c));
  return c.json(paused);
});

milestonesRouter.post("/:handle/unpause", async (c) => {
  const memexId = await writableMilestonesMemex(c);
  const body = parsed(PAUSE_BODY, await rawBody(c), "Unpausing a milestone");
  const unpaused = await unpauseMilestone(memexId, c.req.param("handle"), body, pauseCtx(c));
  return c.json(unpaused);
});

export { milestonesRouter };
