import { Hono, type Context } from "hono";
import {
  listDocs,
  getDoc,
  updateDocStatus,
  updateDocTitle,
  archiveDoc,
  restoreDoc,
  setSensitive,
  clearSensitive,
} from "../services/documents.js";
// spec-566 t-7 — the attributed act that clears the done-gate.
import { overrideDoneGate } from "../services/done-gate.js";
// spec-455 t-5 — the one placement write behind a board drag.
import { placeSpecs, type PlacementTarget } from "../services/board-placement.js";
import { canWriteMemex } from "../mcp/auth.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { restCtx } from "./_actor-ctx.js";
import { startListTiming, logDocsListTiming } from "../observability/docs-list-timing.js";
// spec-676 t-3 — identical list reads in flight share one result.
import { shareDocsListRead } from "./docs-list-single-flight.js";
// spec-589 t-7 — the pause acts behind POST /:id/pause and /:id/unpause, and the
// batched who-and-why lookup the board read attaches to paused rows.
import {
  latestPauseByDoc,
  pauseSpec,
  unpauseSpec,
  type PauseCtx,
  type PauseInfo,
} from "../services/spec-pause.js";
import { actorCtx } from "../services/actor.js";
import { markSpecDraft, markSpecReady, type DraftCtx } from "../services/spec-draft.js";
import { isUuid } from "../services/shared/identifiers.js";
import { moveDoc } from "../services/doc-move.js";
import { splitSection, updateSection } from "../services/sections.js";
import { listDecisions } from "../services/decisions.js";
import { listTasks } from "../services/tasks.js";
// spec-423 t-8 (dec-7) — project each task/decision's cast facet keys so the doc view
// renders them as pills.
import { facetKeysByTask, facetKeysByDecision } from "../services/facet-ballot.js";
import {
  listDocTags,
  listMemexTags,
  listMemexTagsWithCounts,
  listDocTagsForDocs,
  applyTagStrings,
  removeTagFromDoc,
  parseTagInput,
  createTag,
  renameTag,
  deleteTag,
  archiveTag,
  restoreTag,
  type ParsedTag,
} from "../services/tags.js";
import { milestonesEnabled } from "../services/milestones/index.js";
import {
  parseJsonBodyOrNull,
  requireString,
  requireStringType,
  requireStringArray,
} from "./validation.js";
import {
  createShareToken,
  listShareTokensForDoc,
  revokeShareToken,
} from "../services/share-tokens.js";
import {
  sessionMiddleware,
  publicSessionMiddleware,
  type SessionEnv,
} from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import type { User } from "../db/schema.js";
import { requireMemexId, resolveReadableMemexId } from "./shared.js";
import { isMemexDefaultStandard } from "../db/default-standards.fixture.js";
import { bus } from "../services/bus.js";
import { sessionIdFromAuthHeader } from "../services/auth-jwt.js";
// spec-448 t-5: per-user "last-seen version" marker + catch-up payload.
import { upsertDocView, computeCatchUp } from "../services/docViews.js";

type Env = MemexResolverEnv & SessionEnv;
const docs = new Hono<Env>();

// ── Pulse (b-60) read-activity emission ───────────────────────────────────────
//
// `viewed` events for human Spec/Standard/free-doc reads are emitted from a
// single site (`emitViewed`) invoked by the GET read handlers below. The emit is
// strictly advisory: it never throws, never blocks the response, and is a no-op
// on any failure. The handler returns its normal payload regardless.

// In-memory throttle: at most one `viewed` event per (user, doc, 60s) window.
// Opening a Spec and flipping between its tabs within a minute is one event, not
// a storm. A bare Map is fine — Pulse activity is best-effort and process-local;
// a restart simply re-arms the window. Entries are pruned lazily on access.
const VIEWED_THROTTLE_MS = 60_000;
const lastViewedAt = new Map<string, number>();

function shouldEmitViewed(userId: string, docId: string, now: number): boolean {
  const key = `${userId}:${docId}`;
  const prev = lastViewedAt.get(key);
  if (prev !== undefined && now - prev < VIEWED_THROTTLE_MS) return false;
  lastViewedAt.set(key, now);
  // Opportunistic prune so the Map can't grow unbounded across long-lived
  // processes — drop windows that have fully elapsed.
  if (lastViewedAt.size > 1024) {
    for (const [k, t] of lastViewedAt) {
      if (now - t >= VIEWED_THROTTLE_MS) lastViewedAt.delete(k);
    }
  }
  return true;
}

// Compose a human-readable one-liner from the doc handle. The handle prefix
// encodes the doc kind (`spec-N` Spec, `std-N` Standard, `doc-N` free-doc) so we
// can read naturally without a second lookup: "viewing spec-31", "reading std-9 §2".
function composeViewedNarrative(handle: string, section: string | undefined): string {
  const isStandard = handle.startsWith("std-");
  const verb = isStandard ? "reading" : "viewing";
  const tail = section ? ` §${section}` : "";
  return `${verb} ${handle}${tail}`;
}

// Single emit site. Synchronous, wrapped in try/catch, swallows everything. The
// bus dispatch is in-process and cheap; even so we keep this off the response's
// critical fields — it runs after the response body is already composed.
function emitViewed(args: {
  userId: string;
  memexId: string;
  docId: string;
  handle: string;
  clientId: string | null;
  section: string | undefined;
  query: string | undefined;
}): void {
  try {
    if (!shouldEmitViewed(args.userId, args.docId, Date.now())) return;
    const payload: Record<string, unknown> = {};
    if (args.section) payload.section = args.section;
    if (args.query) payload.query = args.query;
    bus.emit({
      memexId: args.memexId,
      docId: args.docId,
      userId: args.userId,
      entity: "document",
      action: "viewed",
      channel: "rest_ui",
      clientId: args.clientId ?? undefined,
      narrative: composeViewedNarrative(args.handle, args.section),
      payload: Object.keys(payload).length > 0 ? payload : undefined,
    });
  } catch {
    // Advisory only — a failed Pulse emit must never affect the read response.
  }
}

// spec-111 t-10 — PER-VERB session policy. Reads (GET) go behind the PERMISSIVE
// publicSessionMiddleware so anonymous/non-member callers reach the handler with
// currentUserId possibly null; each GET handler then gates the path memex via
// resolveReadableMemexId (public → read, private → 404 per std-7). Every
// mutating verb stays on the STRICT sessionMiddleware (401 anonymous, 404
// non-member) so a write can never be reached without membership.
//
// NOTE: the share-token management writes (POST /:docId/share, DELETE
// /shares/:shareId) and the GET /:docId/shares listing all fall under these
// verb buckets — share writes via the strict POST/DELETE stack, the shares GET
// via the permissive read stack but still requiring a readable memex.
docs.on("GET", "/*", publicSessionMiddleware);
docs.on(["POST", "PUT", "PATCH", "DELETE"], "/*", sessionMiddleware);

// spec-136 t-4: collect tag filter strings from the `?tags=` query param. Accepts
// either repeated params (?tags=a&tags=b) or CSV (?tags=a,b) — both flatten to one
// list. Each string is parsed into a {scope, value} ParsedTag via the shared
// parseTagInput (validates + splits on the first `::`); an empty/whitespace entry
// throws ValidationError → 400 at the boundary rather than silently filtering wrong.
function parseTagFilter(raw: string[] | undefined): ParsedTag[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  const strings = raw
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (strings.length === 0) return undefined;
  return strings.map(parseTagInput);
}

// spec-529 (ac-10): `?handles=spec-1,spec-2` — repeated params or CSV, flattened to
// one list, mirroring parseTagFilter. Every entry is checked against the handle
// grammar [per std-10 cl-4..cl-12]: type prefix mandatory, case-strict, positive
// integer with no leading zeros. A malformed entry is DROPPED rather than 400-ing —
// the caller here is a rendered document body, not a hand-written API call, and one
// odd string in prose must not fail the whole page's resolution. Dropping it also
// keeps a non-existent handle and an unreadable one indistinguishable [per std-7].
// spec-590: `ms-N` (milestone handles, std-10 as amended) is a handle like the others.
const HANDLE_FILTER_GRAMMAR = /^(?:spec|doc|std|ms)-[1-9][0-9]*$/;

function parseHandleFilter(raw: string[] | undefined): string[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  const handles = raw
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter((s) => HANDLE_FILTER_GRAMMAR.test(s));
  // An explicit `?handles=` that survives to nothing still means "these Specs" —
  // listDocs filters to the empty set rather than falling back to the whole Memex.
  return [...new Set(handles)];
}

// spec-418 t-3: the curation write routes (create / rename) accept EITHER a
// `scope::value`/flat tag STRING (the `tag` field, parsed with the shared
// parseTagInput so the boundary matches the picker's conventions) OR an already
// structured { scope, value } body — whichever the admin surface finds convenient.
// Returns the {scope, value} pair; the tags service (createTag / renameTag) runs
// validateTagInput on it, so trimming / empty-value / control-char rejection and
// the ValidationError→400 mapping stay in ONE place, not duplicated here.
function parseCurationTagBody(
  body: { tag?: unknown; scope?: unknown; value?: unknown } | null,
): { scope: string | null; value: string } {
  // Structured form wins when a `value` is present (a bare `scope` with no value
  // is meaningless — a tag must name something).
  if (typeof body?.value === "string") {
    const scope = typeof body.scope === "string" ? body.scope : null;
    return { scope, value: body.value };
  }
  const tag = requireString(body?.tag, "tag", {
    message: "Body must include a 'tag' string or a { scope, value } pair",
  });
  return parseTagInput(tag);
}

// spec-610 t-1 review L1: the include tokens the timing line may carry — the known ones
// only, so a client string never reaches the log verbatim.
const LOGGED_INCLUDE_TOKENS = new Set([
  "driftCount",
  "acHealth",
  "assignees",
  "tags",
  "taskProgress",
  "lastActivity",
  "openDecisions",
  "qaReport",
  "disciplines",
]);

// `x-cloud-trace-context: TRACE_ID/SPAN_ID;o=1` → TRACE_ID (hex), else null.
function cloudTraceId(header: string | undefined): string | null {
  const id = header?.split("/")[0];
  return id && /^[0-9a-f]{1,32}$/i.test(id) ? id : null;
}

docs.get("/", async (c) => {
  // spec-610 t-1 (ac-8): one timing record per read, written in `finally` so a read that
  // throws is still recorded (error:true). totalMs covers the handler including JSON
  // serialisation — not middleware or queueing before it; join `traceId` to the request
  // log's httpRequest.latency for that remainder.
  const timing = startListTiming();
  let loggedMemexId: string | null = null;
  let loggedDocType: string | null = null;
  let loggedInclude: string[] = [];
  let docCount: number | null = null;
  let failed = true;
  // spec-676 t-3: true when this request ran no read of its own (see below).
  let waitedOnAnotherRead = false;
  try {
    // Authorisation is per REQUEST and comes first: a request is allowed to read this
    // Memex before it can run a read or wait on someone else's.
    const memexId = await resolveReadableMemexId(c);
    loggedMemexId = memexId;
    const docType = c.req.query("type");
    loggedDocType = docType || null;
    // ?include=<token>[,<token>...] — comma-separated set. Known tokens are
    // `driftCount` (t-19 W2), `acHealth` (b-66 t-2), `assignees` (spec-118 ac-18),
    // and `tags` (spec-136 t-4). Unknown tokens are ignored so callers can pass
    // extras forward-compatibly without 400s.
    const includeRaw = c.req.query("include");
    const includes = (includeRaw ?? "")
      .split(",")
      .map((s) => s.trim());
    loggedInclude = [...new Set(includes.filter((t) => LOGGED_INCLUDE_TOKENS.has(t)))];
    const includeDriftCount = includes.includes("driftCount");
    const includeAcHealth = includes.includes("acHealth");
    const includeAssignees = includes.includes("assignees");
    const includeTags = includes.includes("tags");
    // spec-529 (ac-10): `taskProgress` feeds the reference card's task split. It rides the same
    // opt-in `?include=` convention as acHealth so a caller that doesn't ask doesn't
    // pay for the aggregation.
    const includeTaskProgress = includes.includes("taskProgress");
    // spec-529 (ac-2): the card's "last activity" line.
    const includeLastActivity = includes.includes("lastActivity");
    // spec-647 (ac-7, ac-11): the Specs list's single status and its "Has QA report" filter.
    const includeOpenDecisions = includes.includes("openDecisions");
    const includeQaReport = includes.includes("qaReport");
    // spec-669 (dec-5): each Standard's disciplines, for the Standards page's tiles.
    const includeDisciplines = includes.includes("disciplines");
    // spec-529 (ac-10, ac-11): `?handles=spec-1,spec-2` — resolve exactly the Specs a
    // document body mentions, in ONE request. Deliberately a filter on the EXISTING
    // list route rather than a new endpoint (dec-2): the board card, the reference pill
    // and any future consumer then read one server-side description of a Spec's status
    // and cannot drift into reporting different numbers for the same Spec. The cap
    // lives in listDocs, where the query is built.
    const handleFilter = parseHandleFilter(c.req.queries("handles"));
    // spec-136 t-4: optional tag facet filter (repeated or CSV `?tags=`). Additive to
    // docType — the Specs view keeps passing its own docType, so it stays the source of
    // truth for what counts as a Spec. listDocs runs the indexed (scope,value) join.
    const tagFilter = parseTagFilter(c.req.queries("tags"));
    // spec-521 (ac-5): `?includeArchived=true` powers the archive view — the one place
    // in the app that deliberately wants archived Specs. The board never passes it, so
    // it keeps hiding them unconditionally. This is a WEB read path and does NOT go
    // through the canonical resolver, so the dec-1 agent guard does not apply to it —
    // that separation is exactly why the guard needed no opt-in parameter (ac-11).
    const includeArchived = c.req.query("includeArchived") === "true";

    // The read itself. It runs in the request that started it: under that request's
    // row-level-security context, reporting into that request's timing line.
    const readList = async () => {
      const result = await listDocs(memexId, {
        docType: docType || undefined,
        includeDriftCount,
        includeAcHealth,
        includeAssignees,
        includeArchived,
        includeTaskProgress,
        includeLastActivity,
        includeOpenDecisions,
        includeQaReport,
        includeDisciplines,
        ...(tagFilter ? { tags: tagFilter } : {}),
        ...(handleFilter ? { handles: handleFilter } : {}),
        timing,
      });

      // spec-589 t-7 (dec-2, dec-4): the pill's tooltip needs who paused a Spec, when and
      // why. `pausedAt` rides every row from listDocs; the latest pause is looked up in ONE
      // batched query for the PAUSED rows only, and not at all when none is paused, so an
      // unpaused board pays nothing [std-39]. Every row carries the fields — null when not
      // paused — so the client never reads `undefined` as "not paused" by accident.
      const pauses = await timing.step("pauses", () =>
        latestPauseByDoc(
          memexId,
          result.filter((d) => d.pausedAt).map((d) => d.id),
        ),
      );
      // spec-634 ac-14: a Standard Memex seeded reads as "Memex default", not "unattributed".
      const withPause = result.map((d) => ({
        ...d,
        ...pauseFieldsOf(d.pausedAt ? pauses.get(d.id) : undefined),
        memexDefault: isMemexDefaultStandard({ docType: d.docType, title: d.title, hasCreator: d.creator !== null }),
      }));

      // spec-136 t-4: when ?include=tags is requested, attach each doc's tags in ONE
      // batch round-trip (mirrors includeAssignees) so the React cards render tags
      // without an N+1 fan-out. Omitted otherwise so callers that don't ask aren't
      // paying for the join.
      let body: typeof withPause = withPause;
      if (includeTags && withPause.length > 0) {
        const tagsByDoc = await timing.step("tags", () =>
          listDocTagsForDocs(
            memexId,
            withPause.map((d) => d.id),
          ),
        );
        body = withPause.map((d) => ({ ...d, tags: tagsByDoc.get(d.id) ?? [] }));
      }
      return { json: JSON.stringify(body), docCount: body.length };
    };

    // spec-676 t-3 (dec-4): a request that arrives while an IDENTICAL read is running
    // awaits that read. Wrapped here, not around `listDocs`, so the pause and tag
    // lookups and the serialisation are shared too, and what the requests share is
    // finished text that none of them can alter. Everything that decides the response is
    // in the identity; `excludeDemo` and `statusIn` are not, because this route never
    // sets them.
    const flight = shareDocsListRead(
      {
        memexId,
        // A member's context carries the Memex and an access level; a public reader's
        // (anonymous, or signed in without membership) carries neither.
        access: c.get("currentMemexId") ? `member:${c.get("currentAccessLevel") ?? "write"}` : "public",
        docType: docType || null,
        includes: Object.entries({
          driftCount: includeDriftCount,
          acHealth: includeAcHealth,
          assignees: includeAssignees,
          tags: includeTags,
          taskProgress: includeTaskProgress,
          lastActivity: includeLastActivity,
          openDecisions: includeOpenDecisions,
          qaReport: includeQaReport,
          disciplines: includeDisciplines,
        })
          .filter(([, on]) => on)
          .map(([token]) => token),
        includeArchived,
        tags: tagFilter ?? null,
        handles: handleFilter ?? null,
      },
      readList,
    );
    waitedOnAnotherRead = flight.shared;
    // A request that waited did none of the read's steps and fetched none of its rows:
    // its line carries the wait alone, so summing lines never counts a read twice.
    const shared = flight.shared ? await timing.step("sharedWait", () => flight.body) : await flight.body;
    if (flight.waiters() > 0) timing.add("sharedWaiters", flight.waiters());
    docCount = shared.docCount;
    // What `c.json(body)` would send, from text serialised once for every request that
    // shared the read.
    const response = c.body(shared.json, 200, { "Content-Type": "application/json" });
    failed = false;
    return response;
  } finally {
    logDocsListTiming({
      memexId: loggedMemexId,
      docType: loggedDocType,
      include: loggedInclude,
      docCount,
      error: failed,
      shared: waitedOnAnotherRead,
      traceId: cloudTraceId(c.req.header("x-cloud-trace-context")),
      ...timing.finish(),
    });
  }
});

// spec-136 t-4: the Memex's whole tag catalogue, for the picker type-ahead.
// Registered BEFORE `/:id` so the literal `/tags` segment isn't swallowed by the
// param route. Returns every `{scope, value}` coined in this Memex so the UI can
// offer existing tags before the user mints a near-duplicate.
// spec-599 (dec-1, dec-6): archived tags are left out (listMemexTags reads live rows only),
// unless `?archived=true` asks for them: then ONLY the archived ones, each as Manage Tags
// sees it (archivedAt, archivedByName, its count and milestone; never archivedByUserId).
// Anything else for `archived` is a 400, never read as false.
docs.get("/tags", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const archived = c.req.query("archived");
  if (archived !== undefined && archived !== "true" && archived !== "false") {
    throw new ValidationError("'archived' must be true or false");
  }
  if (archived === "true") {
    // Unbounded like the Manage Tags read beside it (std-39): the archived set only grows,
    // and nothing pages it yet; filtered in the query, never in memory.
    return c.json(
      await listMemexTagsWithCounts(memexId, { milestonesVisible: await milestonesEnabled(memexId), archivedOnly: true }),
    );
  }
  const all = await listMemexTags(memexId);
  return c.json(all);
});

// spec-418 t-5: the tag catalogue WITH each tag's assigned-Spec count, for the
// Manage-tags admin surface. Registered as a LITERAL before `/:id` (like GET /tags)
// so the segment isn't swallowed by the param matcher. Returns Array<Tag &
// {assignedCount}> from ONE aggregate query [per std-39 / ac-18] — never N per-tag
// counts. Reads use the permissive path (resolveReadableMemexId); org membership
// alone grants access [per std-4], with no administrator gate on the surface.
// spec-590 t-37: each tag also carries `milestone` — the milestone bound to it, so the
// page can refuse Delete (and Rename out of the tag group) before it is pressed. The
// switch decides how much it says: on, { handle, title, archived }; off, only
// { bound: true }, naming nothing (ac-38). The switch is read here because tags.ts
// reaches the milestone module through its three tag calls only (ac-44).
docs.get("/tags/with-counts", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const all = await listMemexTagsWithCounts(memexId, { milestonesVisible: await milestonesEnabled(memexId) });
  return c.json(all);
});

// ── Tag catalogue curation (spec-418 t-3): create / rename / delete a tag ──────
// These three WRITES manage the Memex's tag CATALOGUE itself (the `tags` rows),
// distinct from POST /:id/tags below which attaches an existing/new tag to one
// Spec. Each calls the tags-service curation function (createTag / renameTag /
// deleteTag) — NEVER a raw insert/update/delete — so the duplicate + per-scope
// exclusivity guards, the fan-out of one `document` updated event per carrying
// Spec, and the change-bus emission (std-8) all live in one place.
//
// Registered BEFORE the `/:id` param routes so the literal `/tags` segment is not
// swallowed by the param matcher (the same reason GET /tags sits above GET /:id).
//
// AUTH — there is intentionally NO per-route auth check here. Every mutating verb
// on this router already runs behind the STRICT sessionMiddleware via the
// verb-bucket registration above (docs.on(["POST","PUT","PATCH","DELETE"], "/*",
// sessionMiddleware)); a non-member is rejected inside establishUserSession before
// the handler is reached. [per std-4] org membership alone grants access to every
// Memex in the org — the curation surface has NO administrator-role gate.
// [per std-7] an unauthorized caller receives 404 (indistinguishable from
// not-found), never 403. Service-raised errors map through the global handler:
// ValidationError→400 (a blocked create/rename surfaces the plain reason),
// NotFoundError→404 (a tag not in this Memex).
//
// Attribution: restCtx(c) carries the authenticated user + `rest_ui` channel onto
// every emitted event (std-32), so the tag/document activity is attributed to WHO
// curated it — not left unattributed.

// POST /api/docs/tags — mint a NEW catalogue tag. Body: { tag: "scope::value" }
// (or flat) OR { scope, value }. 201 with the created tag; 400 (plain reason) when
// a tag with that (scope, value) already exists — createTag blocks duplicates.
docs.post("/tags", async (c) => {
  const memexId = requireMemexId(c);
  const body = await parseJsonBodyOrNull<{ tag?: unknown; scope?: unknown; value?: unknown }>(c);
  const { scope, value } = parseCurationTagBody(body);
  const created = await createTag(restCtx(c), memexId, scope, value);
  return c.json(created, 201);
});

// PATCH /api/docs/tags/:tagId — rename a catalogue tag's (scope, value). Body: the
// new tag string / { scope, value }. The new name is reflected on EVERY Spec that
// carried the tag (a single set-based UPDATE). 400 (plain reason, NO change) when
// the rename would duplicate an existing tag OR leave a Spec holding two values in
// one scope; 404 when the tag isn't in this Memex.
docs.patch("/tags/:tagId", async (c) => {
  const memexId = requireMemexId(c);
  const tagId = c.req.param("tagId");
  const body = await parseJsonBodyOrNull<{ tag?: unknown; scope?: unknown; value?: unknown }>(c);
  const { scope, value } = parseCurationTagBody(body);
  const updated = await renameTag(restCtx(c), memexId, tagId, scope, value);
  return c.json(updated);
});

// DELETE /api/docs/tags/:tagId — delete a catalogue tag no Spec carries and no milestone
// holds, such as a typo (spec-599 dec-3). 400, NO change, when a Spec carries it
// (TAG_CARRIED_BY_SPECS_CODE: archive it instead) or a milestone is bound to it, archived
// ones included (TAG_MILESTONE_BOUND_CODE, spec-590 dec-12); 404 when the tag isn't in this
// Memex. Returns { removed, affectedDocIds }, spec-418's shape; affectedDocIds is always []
// now, since a tag any Spec carries is refused rather than stripped.
docs.delete("/tags/:tagId", async (c) => {
  const memexId = requireMemexId(c);
  const tagId = c.req.param("tagId");
  const result = await deleteTag(restCtx(c), memexId, tagId);
  return c.json(result);
});

// spec-599 t-3 (dec-1, dec-4, dec-6): archive / restore a catalogue tag. No reason (dec-4:
// a reason only means something for a milestone's tag, recorded on the milestone). The same
// auth as the curation routes above (strict session, std-4; std-7 404s). The tag stays on
// every Spec that carries it and leaves the pickers and filters; restore offers it again.
// A milestone's tag is refused (400 TAG_MILESTONE_BOUND_CODE, naming the milestone): it is
// archived with its milestone. Who and how come from the session (restCtx), never from the
// body, which must be empty; a tag of another Memex, or an id that is not one, is a 404.
// Returns { tag, changed }: changed false when it was already in that state.
async function tagArchiveAct(c: Context<Env>, memexId: string, act: typeof archiveTag): Promise<Response> {
  const tagId = c.req.param("tagId") ?? "";
  if (!isUuid(tagId)) throw new NotFoundError("Tag not found in this Memex");
  const body = await parseJsonBodyOrNull<unknown>(c);
  if (body !== null && body !== undefined && (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 0)) {
    throw new ValidationError("Archiving or restoring a tag takes no body: who and when are recorded from your session.");
  }
  return c.json(await act(restCtx(c), memexId, tagId));
}

// Each handler resolves the Memex itself (requireMemexId), as every flat-mounted write must
// (spec-596's read-only write gate scans for it in the handler body).
docs.post("/tags/:tagId/archive", async (c) => {
  const memexId = requireMemexId(c);
  return tagArchiveAct(c, memexId, archiveTag);
});
docs.post("/tags/:tagId/restore", async (c) => {
  const memexId = requireMemexId(c);
  return tagArchiveAct(c, memexId, restoreTag);
});

// std-5 exemption: when this route is hit at the flat `/api/docs/:id` (UUID),
// the memex is determined by the entity FK, not the caller's membership set.
// `requireMemexId` returns the currentMemexId resolved by sessionMiddleware —
// either from the path prefix (/api/<ns>/<mx>/docs/:id) or from a single
// membership; multi-membership callers must use the path-prefixed form.
docs.get("/:id", async (c) => {
  const memexId = await resolveReadableMemexId(c);
  const id = c.req.param("id");
  const result = await getDoc(memexId, id);

  // Pulse (b-60). Emit a `viewed` activity event for this human read. Advisory,
  // throttled per (user, doc, 60s), and a no-op on failure — emitViewed swallows
  // everything so the read response below is unaffected.
  //
  // spec-111 t-10: on the permissive read path an anonymous reader has NO `user`
  // (publicSessionMiddleware leaves it unset). Skip the Pulse emit entirely for
  // anonymous reads — there's no actor to attribute the `viewed` event to, and
  // the throttle map is keyed by userId.
  const user = c.get("user") as User | undefined;

  // The reads below depend only on the doc, so they go out together rather than one
  // after another — this route is on the Spec page's critical path and on prod each
  // query is a round trip (waves pinned by spec-page-load.perf.test.ts).
  const [decs, tasks, catchUp, docTags] = await Promise.all([
    listDecisions(memexId, result.id),
    listTasks(memexId, result.id),
    // spec-448 t-5 (ac-39): compute the viewer's catch-up state BEFORE stamping
    // below advances their marker — stamping sets last_viewed_version to the
    // doc's CURRENT version, which would erase the very "you're behind" signal
    // this response needs to carry. Anonymous readers (no `user`) always resolve
    // to no-catch-up without touching doc_views (ac-36). Advisory, like
    // emitViewed below: a lookup failure must never break the read response.
    computeCatchUp({ id: result.id, version: result.version }, user?.id).catch(
      (): Awaited<ReturnType<typeof computeCatchUp>> => ({ hasCatchUp: false, fromVersion: null, lastViewedVersion: null }),
    ),
    // spec-136 t-4: include the doc's tags so the React doc view renders them inline.
    listDocTags(memexId, result.id),
  ]);

  // spec-423 t-8 (dec-7) — attach each task/decision's cast facet keys for the pills.
  // Tasks/decisions with no ballot get [] (the empty-vocab + not-yet-balloted case).
  // The marker write goes out alongside them: it must follow computeCatchUp, not these.
  const [taskFacets, decisionFacets] = await Promise.all([
    facetKeysByTask(memexId, tasks.map((t) => t.id)),
    facetKeysByDecision(memexId, decs.map((d) => d.id)),
    user ? stampDocView(c, user, memexId, result) : Promise.resolve(),
  ]);
  const tasksWithFacets = tasks.map((t) => ({ ...t, facetKeys: taskFacets.get(t.id) ?? [] }));
  const decsWithFacets = decs.map((d) => ({ ...d, facetKeys: decisionFacets.get(d.id) ?? [] }));

  return c.json({
    ...result,
    decisions: decsWithFacets,
    tasks: tasksWithFacets,
    tags: docTags,
    catchUp,
    // spec-634 ac-14: see the list route.
    memexDefault: isMemexDefaultStandard({
      docType: result.docType,
      title: result.title,
      hasCreator: result.createdByUserId !== null,
    }),
  });
});

/** An authenticated read's side effects: the Pulse `viewed` event and the per-user
 *  last-seen marker. Both advisory — neither can fail the read. */
async function stampDocView(
  c: Context<Env>,
  user: User,
  memexId: string,
  doc: { id: string; handle: string; version: number },
): Promise<void> {
  emitViewed({
    userId: user.id,
    memexId,
    docId: doc.id,
    handle: doc.handle,
    clientId: sessionIdFromAuthHeader(c.req.header("Authorization")),
    section: c.req.query("section"),
    query: c.req.query("query"),
  });
  // spec-448 t-5 (ac-8, ac-36): piggyback the per-user last-seen marker onto
  // this same authenticated-read call site — advances doc_views to the doc's
  // current version. Anonymous reads write nothing (no `user`, ac-36).
  // Advisory: swallow failures so a marker write can never break the read
  // response, mirroring emitViewed's posture above.
  try {
    await upsertDocView(
      { userId: user.id, docId: doc.id, memexId, version: doc.version, channel: "rest_ui" },
      restCtx(c),
    );
  } catch {
    // best-effort only.
  }
}

docs.post("/:id/status", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const body = await parseJsonBodyOrNull<{ status?: unknown; reason?: unknown }>(c);
  const status = requireStringType(body?.status, "status", {
    message: "Body must include a 'status' string",
  });
  // spec-566 t-8 (dec-9): optional on the wire so no existing client 400s, and
  // REQUIRED by the service for the one move that needs it — leaving `done`.
  // The refusal is typed (`REOPEN_NEEDS_REASON`), so the Done screen and the
  // board can ask for a reason instead of reporting a fault.
  const reason = typeof body?.reason === "string" ? body.reason : undefined;
  // spec-122 dec-3 — carry the actor/channel onto the status_changed journal row.
  const updated = await updateDocStatus(memexId, id, status, {
    source: "rest",
    ctx: restCtx(c),
    reason,
  });
  return c.json(updated);
});

// spec-455 t-5 — the board's placement write: put Specs directly after / before one
// Spec, or at the top, of the Memex's one board order. Memex-scoped (the body names
// Specs by handle; the path names no doc), so it hangs off /docs like /tags rather
// than under /:id. All placement logic lives in placeSpecs; this route checks the
// body's SHAPE, gates and attributes, nothing more.
//
// GATE (std-4): the org-membership write check a phase drag relies on, made explicit
// with canWriteMemex — and no per-Spec role check. requireMemexId alone is not
// enough: the strict session middleware also resolves a signed-in VISITOR of a
// public Memex (read access, via user_memex_access), and a placement is a write.
// The refusal is the std-7 404, byte-identical to the middleware's non-member one.
//
// ERRORS: placeSpecs' ValidationError → 400 and NotFoundError → 404 (one message
// whatever the reason, std-7) map through the shared error handler.
docs.post("/placement", async (c) => {
  const memexId = requireMemexId(c);
  const user = c.get("user") as User | undefined;
  if (!user || !(await canWriteMemex(user.id, memexId).catch(() => false))) {
    throw new NotFoundError("Not found");
  }
  const body = await parseJsonBodyOrNull<Record<string, unknown>>(c);
  const handles = requireStringArray(body?.handles, "handles", {
    message: "Body must include 'handles', an array of Spec handles",
  });
  const result = await placeSpecs(restCtx(c), memexId, handles, placementTargetOf(body ?? {}));
  return c.json({ placed: result.placed });
});

const PLACEMENT_BODY_KEYS = new Set(["handles", "after", "before", "top"]);

/**
 * The drop point of a placement body: exactly one of `after` / `before` (a Spec
 * handle) or `top: true`. Any other key — a position, an index, a key — is refused
 * rather than ignored: a placement is only ever relative to another Spec.
 */
function placementTargetOf(body: Record<string, unknown>): PlacementTarget {
  const stray = Object.keys(body).filter((k) => !PLACEMENT_BODY_KEYS.has(k));
  if (stray.length > 0) {
    throw new ValidationError(
      `A placement does not take ${stray.map((k) => `'${k}'`).join(", ")} — name the drop point with exactly one of 'after', 'before' or 'top: true'`,
    );
  }
  const given = (["after", "before", "top"] as const).filter((k) => body[k] !== undefined);
  if (given.length !== 1) {
    throw new ValidationError("A placement takes exactly one of 'after', 'before' or 'top: true'");
  }
  if (given[0] === "top") {
    if (body.top !== true) throw new ValidationError("'top' must be true");
    return { top: true };
  }
  const anchor = requireString(body[given[0]], given[0], {
    message: `'${given[0]}' must be a Spec handle`,
  });
  return given[0] === "after" ? { after: anchor } : { before: anchor };
}

// spec-566 t-7 (dec-7 / dec-10) — close a Spec over an unaccepted supersession
// proposal, on the record. The board calls this after `POST /:id/status` comes
// back with `code: "DONE_GATE_BLOCKED"`.
//
// AUTHORISATION, as it actually works here rather than as dec-10 imagined it.
// dec-10 reasoned from spec-182 dec-4 that an override is a DISPOSITION and so
// belongs on `canEdit`. Read against the code, no doc route enforces a posture
// server-side: `requireMemexId` plus the memex resolver enforce org membership
// [std-4], and a Spec outside the caller's reach 404s there [std-7], while the
// canWrite/canEdit split gates the AFFORDANCE in the React UI. `/:id/archive` —
// the nearest disposition — works exactly this way. Adding a posture check on
// this one route would invent a mechanism no sibling has, so the override
// follows the existing shape and the UI gates the control on `canEdit`.
docs.post("/:id/done-gate-override", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const body = await parseJsonBodyOrNull<{ reason?: unknown }>(c);
  const reason = requireStringType(body?.reason, "reason", {
    message: "Body must include a 'reason' string — an override with no stated reason is refused",
  });
  const result = await overrideDoneGate(memexId, id, reason, restCtx(c));
  return c.json(result);
});

// spec-521 (ac-4) — archiving now records WHY, and threads the actor/channel so the
// std-32 attribution lands on the row (the previous call passed no ctx at all, so
// archive writes were unattributed). `reason` is optional on the wire so an older
// client cannot 400, but the UI always sends one: the confirm asks for it.
docs.post("/:id/archive", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const body = await parseJsonBodyOrNull<{ reason?: unknown }>(c);
  const reason = typeof body?.reason === "string" ? body.reason : undefined;
  const updated = await archiveDoc(memexId, id, restCtx(c), reason);
  return c.json(updated);
});

// spec-521 (ac-4, ac-5) — the way back. Archiving was one-way before this, which is
// why it went unused: nobody archives on suspicion if they cannot undo it. Restore
// returns the doc to exactly the phase it had (archivedAt is orthogonal to status,
// so there is no phase to reinstate).
//
// ac-16: this route is the ONLY way to clear archivedAt, and it is web-only. No MCP
// tool and no in-app-agent tool reaches restoreDoc — archiving withholds content
// from agents, so both directions of that switch stay with a human (dec-6).
docs.post("/:id/restore", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const updated = await restoreDoc(memexId, id, restCtx(c));
  return c.json(updated);
});

// spec-589 t-7 (dec-2, ac-22) — pause and unpause from the web: the card menu and the
// Spec page's Pause… / Unpause… both land here. Mounted on the doc router beside
// /sensitive (below) for the same reason (RESERVED_API_ROOTS), and gated the same way:
//   • requireMemexId — the confirmed-member write gate [std-4]; a non-member never
//     reaches the handler (the strict session's 404, std-7);
//   • a signed-in visitor of a PUBLIC Memex is refused by spec-596's REST write gate
//     with 403 before this runs. Deliberately NOT opted out with allowReadOnlyWrites:
//     a pause is a write, and the caller can already read the Memex, so 403 hides
//     nothing (spec-596 dec-1/dec-2);
//   • the service looks the Spec up inside this Memex, so another Memex's document, or
//     a missing one, is a NotFoundError → 404 [std-7]. A non-id is screened to the same
//     404 here, before it can reach a uuid column as a 500.
// Body: { reason } (1–280 characters, validated by the service → 400). The reason is
// user text and public in this Memex; the dialog's placeholder carries std-31's warning.
// Never stopped: the workable gate (dec-1) sits on the agent seam, not on REST.
docs.post("/:id/pause", async (c) => {
  const memexId = requireMemexId(c);
  const { id, reason, ctx } = await pauseRequestOf(c);
  const { doc } = await pauseSpec(memexId, id, reason, ctx);
  return c.json(doc);
});

docs.post("/:id/unpause", async (c) => {
  const memexId = requireMemexId(c);
  const { id, reason, ctx } = await pauseRequestOf(c);
  // Unpausing a Spec that is not paused is the service's documented no-op: 200, the
  // unchanged row, nothing written.
  const { doc } = await unpauseSpec(memexId, id, reason, ctx);
  return c.json(doc);
});

// spec-664 t-3 (dec-1, dec-3; ac-2, ac-9) — mark a Spec as draft, and ready again, from
// the web: the Spec page's ⋯ menu ("Mark as draft") and its Draft pill ("Mark as
// ready"). Gated exactly as pause is above — requireMemexId (the confirmed-member
// write gate [std-4]), spec-596's read-only refusal for a public visitor, and the
// service's Memex-scoped lookup (another Memex's document → 404 [std-7]). No body:
// the act needs only who and where, and both come from the session. The service
// writes through mutate() [std-8] and stamps who / when / channel rest_ui [std-32].
// Marking a Spec what it already is answers 200 with the unchanged row.
async function draftRequestOf(c: Context<Env>): Promise<{ id: string; ctx: DraftCtx }> {
  const user = c.get("user") as User | undefined;
  if (!user) throw new NotFoundError("Not found");
  const id = c.req.param("id") ?? "";
  if (!isUuid(id)) throw new NotFoundError(DOCUMENT_NOT_FOUND);
  return { id, ctx: actorCtx(user, "rest_ui") };
}

docs.post("/:id/draft", async (c) => {
  const memexId = requireMemexId(c);
  const { id, ctx } = await draftRequestOf(c);
  const { doc } = await markSpecDraft(memexId, id, ctx);
  return c.json(doc);
});

docs.post("/:id/ready", async (c) => {
  const memexId = requireMemexId(c);
  const { id, ctx } = await draftRequestOf(c);
  const { doc } = await markSpecReady(memexId, id, ctx);
  return c.json(doc);
});

const DOCUMENT_NOT_FOUND = "Document not found";

/**
 * The board row's pause fields from its latest `paused` journal row, or all null when
 * the Spec is not paused. `pausedLatestAt` is that row's time: the date the agent
 * header line shows (dec-5), so the pill and the agent tell the same story after a
 * re-pause, while `pausedAt` (on the row) stays the start of the open pause.
 */
function pauseFieldsOf(pause: PauseInfo | undefined): {
  pausedByName: string | null;
  pauseReason: string | null;
  pausedLatestAt: Date | null;
} {
  return {
    pausedByName: pause?.byName ?? null,
    pauseReason: pause?.reason ?? null,
    pausedLatestAt: pause?.at ?? null,
  };
}

/**
 * The parts of a pause / unpause request, shaped. The member write gate
 * (`requireMemexId`) is called inline in each handler, where spec-596's
 * read-only-write-gate source scan looks for it. The ctx is built with
 * `actorCtx`, not `restCtx`: the pause services REQUIRE a channel [std-32], and
 * restCtx's unauthenticated branch returns `{}`. Behind the strict session a user is
 * always resolved; were one ever missing, the act is refused (std-7's 404) rather
 * than journaled unattributed.
 */
async function pauseRequestOf(c: Context<Env>): Promise<{
  id: string;
  reason: string;
  ctx: PauseCtx;
}> {
  const user = c.get("user") as User | undefined;
  if (!user) throw new NotFoundError("Not found");
  const id = c.req.param("id") ?? "";
  // A constant message: the caller's input is not echoed back.
  if (!isUuid(id)) throw new NotFoundError(DOCUMENT_NOT_FOUND);
  const body = await parseJsonBodyOrNull<{ reason?: unknown }>(c);
  const reason = requireStringType(body?.reason, "reason", {
    message: "Body must include a 'reason' string",
  });
  return { id, reason, ctx: actorCtx(user, "rest_ui") };
}

// spec-535 (dec-4) — the byline control's two verbs. Mounted on the existing doc
// router rather than a new flat `/api/<root>` so RESERVED_API_ROOTS cannot bite:
// a root missing from that list 404s in production while mocked-DB route tests
// stay green, which is how spec-489's batching endpoint and the unsubscribe route
// both shipped broken.
//
// Gated with requireMemexId (a confirmed org member), the same write gate archive
// and restore use above — NOT the permissive resolveReadableMemexId the GETs use.
// Reading the flag stays open to anyone who can read the Spec: a reader with no
// write access is exactly who most needs to know to ask first, so only the
// CONTROL is gated, never the warning.
//
// No body. Flagging is a self-action — the caller becomes the contact (dec-2), so
// there is nobody to pick — and there is no reason field (ac-7, dec-1): this Memex
// is published publicly read-only, so a free-text "why is this dangerous" box is a
// leak surface (std-31). Note the contrast with `/:id/archive` above, which DOES
// take a reason; that shape was considered and deliberately not copied.
docs.post("/:id/sensitive", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const updated = await setSensitive(memexId, id, restCtx(c));
  return c.json(updated);
});

docs.post("/:id/sensitive/clear", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const updated = await clearSensitive(memexId, id, restCtx(c));
  return c.json(updated);
});

docs.post("/:id/move", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const body = await parseJsonBodyOrNull<{ targetMemexId?: unknown }>(c);
  const targetMemexId = requireString(body?.targetMemexId, "targetMemexId", {
    message: "Body must include a 'targetMemexId' string",
  });

  // spec-293 dec-2/dec-3: a move is always whole — no per-artifact opt-out. The
  // RequestCtx carries the actor + rest_ui channel onto both emitted events
  // (dec-5). Authorization/not-found are raised inside move_doc and surfaced as
  // 404 (std-7) by moveDoc's translation — no special-casing here.
  const result = await moveDoc(memexId, id, targetMemexId, restCtx(c));
  return c.json(result);
});

docs.post("/:id/title", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const body = await parseJsonBodyOrNull<{ title?: unknown }>(c);
  const title = requireStringType(body?.title, "title", {
    message: "Body must include a 'title' string",
  });
  const updated = await updateDocTitle(memexId, id, title);
  return c.json(updated);
});

// ── Tags (spec-136 t-4) ──────────────────────────────────────
// The React tag picker calls these to add/remove tags on a Spec. Writes route
// through the tags service (applyTagStrings / removeTagFromDoc) — never raw inserts —
// so create-or-pick, per-scope mutual exclusivity, and the change-bus emission all
// happen in one place. Attribution: the link's `added_by` is the session user
// (c.get('currentUserId'), mirroring routes/doc-assignees.ts); restCtx(c) carries the
// actor (actorUserId, actorName) and the rest_ui channel onto the bus event →
// activity_log (std-32 cl-8; spec-590 t-5 — these passed the channel alone, leaving
// the activity row's actor NULL).

// POST /api/docs/:id/tags — apply one or more tags to the Spec. Body: { tags: string[] }
// where each entry is a `scope::value` or flat string. Returns the Spec's full tag set
// after the writes so the picker can re-render without a follow-up GET.
docs.post("/:id/tags", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const body = await parseJsonBodyOrNull<{ tags?: unknown }>(c);
  const rawTags = requireStringArray(body?.tags, "tags", {
    message: "Body must include a 'tags' array of strings",
  });
  const addedBy = (c.get("currentUserId") as string | null) ?? null;
  const applied = await applyTagStrings(
    restCtx(c),
    memexId,
    id,
    rawTags,
    addedBy,
  );
  const docTags = await listDocTags(memexId, id);
  // spec-590 t-8 (ac-35, std-53): the tags stand; a milestone join whose placement
  // failed adds `warnings` (absent when there is nothing to say).
  const warnings = applied.flatMap((a) => (a.placementWarning ? [a.placementWarning] : []));
  return c.json({
    applied: applied.map(({ placementWarning: _warning, ...tag }) => tag),
    tags: docTags,
    ...(warnings.length > 0 ? { warnings } : {}),
  });
});

// POST /api/docs/:id/tags/remove — drop a single tag link from the Spec. Body: { tagId }.
// Returns the Spec's remaining tag set. Removing a tag the Spec doesn't carry is a no-op.
docs.post("/:id/tags/remove", async (c) => {
  const memexId = requireMemexId(c);
  const id = c.req.param("id");
  const body = await parseJsonBodyOrNull<{ tagId?: unknown }>(c);
  const tagId = requireString(body?.tagId, "tagId", {
    message: "Body must include a 'tagId' string",
  });
  await removeTagFromDoc(restCtx(c), memexId, id, tagId);
  const docTags = await listDocTags(memexId, id);
  return c.json({ tags: docTags });
});

// std-5 exemption: section-UUID lookup. The memex is derived from the section's
// parent doc FK, not the caller's membership set. Flat path stays functional
// for entity-keyed access.
docs.post("/sections/:sectionId/split", async (c) => {
  const memexId = requireMemexId(c);
  const sectionId = c.req.param("sectionId");
  // spec-608: WHO + HOW, so a split of a started milestone's need is recorded (need-edits.ts).
  const sections = await splitSection(memexId, sectionId, restCtx(c));
  return c.json(sections);
});

// POST /docs/sections/:sectionId — update a section's content. The MCP
// `section(verb: "update")` tool exposes the same surface; this REST mirror gives SPA
// clients (and the doc-16 reactivity e2e journeys) a uniform write path.
docs.post("/sections/:sectionId", async (c) => {
  const memexId = requireMemexId(c);
  const sectionId = c.req.param("sectionId");
  const body = await parseJsonBodyOrNull<{ content?: unknown }>(c);
  const content = requireStringType(body?.content, "content", {
    message: "Body must include a 'content' string",
  });
  const updated = await updateSection(memexId, sectionId, content, {}, restCtx(c));
  return c.json(updated);
});

// ── Share link management (t-10) ─────────────────────────────
// Authenticated endpoints — any member can create/list/revoke share tokens for their doc.

// POST /api/docs/:docId/share — generate a new share token
docs.post("/:docId/share", async (c) => {
  const memexId = requireMemexId(c);
  const docId = c.req.param("docId");
  const createdByUserId = (c.get("currentUserId") as string | null) ?? null;
  const share = await createShareToken(memexId, docId, createdByUserId);
  return c.json(share, 201);
});

// GET /api/docs/:docId/shares — list active share tokens for the doc.
//
// spec-111 t-10: this GET sits in the permissive read bucket, but its payload is
// SECRET (the share-token strings themselves). It must stay MEMBER-ONLY — a
// public-memex visitor must NOT be able to enumerate share links. We gate on
// membership (`currentMemexId` set by the session middleware only when the
// caller is a member) rather than the looser canReadMemex. A non-member/anonymous
// caller has no currentMemexId → std-7 404 (indistinguishable from non-existent).
docs.get("/:docId/shares", async (c) => {
  const memexId = c.get("currentMemexId");
  if (!memexId) {
    // Not a member of the resolved memex (or no memex context) — 404, not a leak.
    return c.json({ error: "Not found" }, 404);
  }
  const docId = c.req.param("docId");
  const list = await listShareTokensForDoc(memexId, docId);
  return c.json(list);
});

// DELETE /api/docs/shares/:shareId — revoke a share token (soft-delete via revoked=true)
// std-5 exemption: share-token UUID lookup. Memex is determined by the share-
// token entity's FK to the parent document.
docs.delete("/shares/:shareId", async (c) => {
  const memexId = requireMemexId(c);
  const shareId = c.req.param("shareId");
  const revoked = await revokeShareToken(memexId, shareId);
  return c.json(revoked);
});

export { docs };
