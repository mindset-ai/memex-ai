// /api/ops — global operational metadata for the platform's own monitors. Flat and
// tenant-less: nothing here is scoped to a Memex, and nothing here returns tenant data.
//
// GET /test-events-partitions — spec-622 t-3 (dec-2 option c). The state source for the
// memex-canary `partitions` probe: the oldest and newest test_events partitions by
// catalogue bounds, the retention window, the horizon and the days covered ahead, plus the
// review fixes' integrity check, orphan count and the job's last run record. Read from the
// catalogue and the database clock by the request-path role; no rows.
//
// AUTH. The canary's existing credential, so no new secret: its user `mxt_` token
// (CANARY_MCP_TOKEN_*). `sessionWithMcpTokenMiddleware` is the existing /api session path
// that accepts an mxt_ PAT as well as a web-session JWT (spec-371, /api/hook-keys). Any
// signed-in user can therefore read this — accepted because the payload is partition
// names, dates and two configuration numbers, the same for everyone.
//
// 404, NOT 401/403 [per std-7]. The session middleware answers a missing or bad
// credential with 401 (and a disabled user with 403). Here both become 404, so an
// unauthenticated caller cannot tell the endpoint exists.

import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { sessionWithMcpTokenMiddleware, type SessionEnv } from "../middleware/session.js";
import { readTestEventsPartitionState } from "../services/test-events-partition-state.js";

const hideUnauthenticated = createMiddleware<SessionEnv>(async (c, next) => {
  const refused = await sessionWithMcpTokenMiddleware(c, next);
  if (refused instanceof Response && (refused.status === 401 || refused.status === 403)) {
    return c.json({ error: "Not found" }, 404);
  }
  return refused;
});

/**
 * `partitionParent` and `ownerRole` exist for the route tests, which point the endpoint at
 * a private partitioned table and a per-run stand-in for the maintenance role rather than
 * race other workers on the shared test_events. Production mounts {@link opsRouter}, which
 * always reads public.test_events and inspects test_events_owner.
 */
export function createOpsRouter(opts: { partitionParent?: string; ownerRole?: string } = {}) {
  const router = new Hono<SessionEnv>();
  router.use("/*", hideUnauthenticated);
  router.get("/test-events-partitions", async (c) => {
    const state = await readTestEventsPartitionState({ parent: opts.partitionParent, ownerRole: opts.ownerRole });
    c.header("Cache-Control", "no-store");
    return c.json(state);
  });
  return router;
}

export const opsRouter = createOpsRouter();
