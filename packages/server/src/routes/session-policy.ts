// spec-377 (spec-355 dry-10) — the standard per-verb session policy, extracted.
//
// Almost every tenant-scoped resource router wires the SAME two lines: GET reads
// run behind the PERMISSIVE publicSessionMiddleware (public read / private 404 via
// the read gate, e.g. resolveReadableMemexId), and every mutating verb stays STRICT
// behind sessionMiddleware. The strict layer 404s a non-member (std-7) and, since
// spec-596, 403s a read-only caller (a non-member on a public Memex), so neither can
// reach a write. That ordering must be applied identically everywhere.
//
// This helper is the single source of that wiring. It is generic over any Env that
// includes SessionEnv, so each router keeps its own precise Hono<Env> type.
//
// `readOnlyWrites` (spec-596 dec-3) names the few mutating paths that are reads in
// substance and must stay open to read-only callers. Each is opted in here, at the
// mount site, so the exemption is visible where the route is wired.
//
// NOT for every router: routers that genuinely deviate (e.g. a GET-only read router
// with no mutating verbs, like search.ts) keep their own bespoke wiring — never
// flatten a real difference into this helper.

import type { Hono } from "hono";
import {
  sessionMiddleware,
  publicSessionMiddleware,
  allowReadOnlyWrites,
  type SessionEnv,
} from "../middleware/session.js";

const MUTATING = ["POST", "PUT", "PATCH", "DELETE"];

export function mountStandardSessionPolicy<E extends SessionEnv>(
  router: Hono<E>,
  opts: { readOnlyWrites?: string[] } = {},
): Hono<E> {
  router.on("GET", "/*", publicSessionMiddleware);
  // Registered BEFORE the strict layer so the marker is set when the gate runs.
  for (const path of opts.readOnlyWrites ?? []) {
    router.on(MUTATING, path, allowReadOnlyWrites);
  }
  router.on(MUTATING, "/*", sessionMiddleware);
  return router;
}
