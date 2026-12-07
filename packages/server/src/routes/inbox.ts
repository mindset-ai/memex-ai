// GET /api/:namespace/:memex/inbox/count — the Inbox nav badge (spec-648 dec-2).
//
// Answers `{ drift, issues, total }` for the CALLER: open drift assigned to them plus
// open issues on Specs assigned to them. spec-669 dec-8 adds `driftOpen`, every open drift
// item in the Memex: the Everyone view's count, and the quiet badge shown when the
// caller has nothing of their own (nothing assigns drift on filing yet). Each half is one count aggregate over the
// same filter its list uses (countDriftInbox's assignee filter; the issues-list
// scope=mine set), so the badge and the Inbox's "Assigned to me" tabs cannot disagree,
// and a badge refresh never reads rows.
//
// Org-membership gated like the two lists it summarises: STRICT sessionMiddleware, so a
// non-member or anonymous request 404s before the handler runs (std-4, std-7).

import { Hono } from "hono";
import { sessionMiddleware, type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { requireMemexId } from "./shared.js";
import { countDriftInbox } from "../services/drift-inbox.js";
import { countMyOpenIssues } from "../services/issues-list.js";

type Env = MemexResolverEnv & SessionEnv;
const inbox = new Hono<Env>();
inbox.use("/*", sessionMiddleware);

inbox.get("/count", async (c) => {
  const memexId = requireMemexId(c);
  const userId = (c.get("currentUserId") as string | null | undefined) ?? null;
  const [drift, issues, driftOpen] = await Promise.all([
    // No user names nobody: zero, never the whole Memex.
    userId ? countDriftInbox(memexId, { assignees: { userIds: [userId], unassigned: false } }) : Promise.resolve(0),
    countMyOpenIssues(memexId, userId),
    countDriftInbox(memexId),
  ]);
  return c.json({ drift, issues, total: drift + issues, driftOpen });
});

export { inbox };
