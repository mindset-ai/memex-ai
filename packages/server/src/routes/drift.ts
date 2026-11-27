// GET /api/drift — the Drift Inbox, a page at a time. Optional `?doc=<handle>` narrows
// to one Standard or Spec, `?kind=` to one kind of item, `?cursor=` continues a page.
// GET /api/drift/count answers `{ count }` for the same filter without reading rows.
// `?assignee=me` narrows both to the items assigned to the caller — the Inbox's
// "Assigned to me" default (spec-648 dec-1).
//
// The inbox holds every open `drift` and `plan_revision` comment: drift and proposed
// rule changes on a Standard, and proposed criterion rewrites on a Spec's acceptance
// criteria, each with its document and target attached so the React UI renders a row
// without a second read. It is READ-ONLY: the Inbox carries no
// action controls (spec-143 dec-3 removed them deliberately — accepting a
// proposal is a judgement, not a one-click yes/no).
//
// There is NO accept endpoint here. `POST /proposals/:commentId/accept` existed
// from spec-63 t-12 until spec-530 dec-6 deleted it: it applied a proposal with
// `updateSection`, which has thrown on every Standard since spec-161 made them
// clause-backed, so it could not succeed on any real proposal — and no client
// ever called it. Accepting goes through `standard(verb: "accept-change")`
// (services/standard-accept.ts), which the drift agent calls behind its
// confirmation gate. If a future Spec revisits spec-143 dec-3 and adds a UI
// control, it adds an HTTP route THEN, against that verb.
//
// Memex scoping is handled by sessionMiddleware (resolves the user's
// current memex from the session JWT + path-resolved memex);
// service-layer guards re-assert the memex_id filter in SQL.

import { Hono } from "hono";
import { sessionMiddleware, type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { requireMemexId } from "./shared.js";
import {
  countDriftInbox,
  DRIFT_INBOX_KINDS,
  listDriftInbox,
  type DriftAssigneeFilter,
  type DriftInboxKind,
} from "../services/drift-inbox.js";
import { ValidationError } from "../types/errors.js";

type Env = MemexResolverEnv & SessionEnv;
const drift = new Hono<Env>();
drift.use("/*", sessionMiddleware);

/**
 * `?kind=` narrows to one kind of item. An unknown value is refused here, at the
 * boundary, naming the accepted ones, rather than surfacing from the query builder.
 */
function parseKind(raw: string | undefined): DriftInboxKind | null {
  if (raw === undefined || raw === "") return null;
  if ((DRIFT_INBOX_KINDS as readonly string[]).includes(raw)) return raw as DriftInboxKind;
  throw new ValidationError(
    `Unknown drift kind '${raw}'. Pass one of: ${DRIFT_INBOX_KINDS.join(", ")}.`,
    "invalid_drift_kind",
  );
}

/**
 * `?assignee=me` narrows to the caller's own items. Any other value is refused at the
 * boundary rather than silently ignored (an ignored filter would widen to everyone).
 * A caller with no user id names nobody, which matches nothing.
 */
function parseAssignee(raw: string | undefined, userId: string | null): DriftAssigneeFilter | null {
  if (raw === undefined || raw === "") return null;
  if (raw !== "me") {
    throw new ValidationError(`Unknown assignee '${raw}'. Pass assignee=me, or omit it.`, "invalid_drift_assignee");
  }
  return { userIds: userId ? [userId] : [], unassigned: false };
}

function callerId(c: { get: (key: "currentUserId") => unknown }): string | null {
  return (c.get("currentUserId") as string | null | undefined) ?? null;
}

// The nav badge's read (spec-605 dec-2): one aggregate over the same filter the list
// uses, with no row fetch, clause lookup or tagged-test read. It refreshes on every
// relevant SSE event in every open tab, so it must never run the page query.
// Registered before any parameterised route so a future `/:id` cannot swallow it.
drift.get("/count", async (c) => {
  const memexId = requireMemexId(c);
  const docHandle = c.req.query("doc") ?? null;
  const kind = parseKind(c.req.query("kind"));
  const assignees = parseAssignee(c.req.query("assignee"), callerId(c));
  const count = await countDriftInbox(memexId, { docHandle, kind, ...(assignees ? { assignees } : {}) });
  return c.json({ count });
});

drift.get("/", async (c) => {
  const memexId = requireMemexId(c);
  const limitParam = c.req.query("limit");
  const cursor = c.req.query("cursor") ?? null;
  // `?doc=std-N` narrows the inbox to a single standard (the drift-badge
  // deep-link). Unknown handles match nothing — empty page, no leak (std-7).
  const docHandle = c.req.query("doc") ?? null;
  const kind = parseKind(c.req.query("kind"));
  const limit = limitParam ? Number.parseInt(limitParam, 10) : undefined;
  if (limitParam !== undefined && (limit === undefined || Number.isNaN(limit))) {
    throw new ValidationError(`Invalid limit '${limitParam}' — must be a positive integer.`);
  }
  const assignees = parseAssignee(c.req.query("assignee"), callerId(c));
  const page = await listDriftInbox(memexId, { limit, cursor, docHandle, kind, ...(assignees ? { assignees } : {}) });
  // Who an item is assigned to is a member's identity: a caller who cannot write the
  // Memex (a signed-in reader of a public one) gets the row without it, as the activity
  // and QA-report reads do. Absent, not null: null would say "unassigned".
  const items =
    c.get("currentAccessLevel") === "write"
      ? page.items
      : page.items.map(({ assignee: _withheld, ...row }) => row);
  // `total` is set on the first page only (null on later pages): every open item
  // matching the filter, independent of `limit`.
  return c.json({ items, nextCursor: page.nextCursor, total: page.total });
});

export default drift;
