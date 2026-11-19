// Usage-events store (spec-244 t-1).
//
// The durable sink for product-engagement telemetry. Two writers land rows here:
// the POST /telemetry route (front-end track() events, source='frontend', t-2)
// and the back-end whitelist bus subscriber (source='backend', t-3). The
// forwarder (t-5) tails the table via the `forwarded_at` outbox cursor.
//
// Like the activity-log sink, every write here is ADVISORY: a failed insert is
// logged and swallowed, never thrown back into the originating request or bus
// dispatch. Telemetry must never break or block a user action (spec-244 ac-8).

import { sql } from "drizzle-orm";
import { applyEventPropRules, getUsageEventDef } from "@memex/shared";
import { db, type Db } from "../db/connection.js";
import { usageEvents, users } from "../db/schema.js";
import type { UsageEvent } from "../db/schema.js";

function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.error("[usage-events]", ...args);
}

// ── Environment stamp (spec-244 dec-9) ──────────────────────────────────────
// Server-derived, never client-trusted. Drives the per-env separation at the
// Mixpanel boundary (a different project token per env) AND stamps the event so
// int data is filterable even inside a project. Derived from APP_BASE_URL — the
// same per-env signal Cloud Run already gets (int.memex.ai / memex.ai) — with a
// VITEST/test short-circuit so test rows are unmistakable.
export type UsageEnv = "int" | "prod" | "local" | "test";

export function resolveEnv(env: NodeJS.ProcessEnv = process.env): UsageEnv {
  if (env.VITEST !== undefined || env.NODE_ENV === "test") return "test";
  const explicit = (env.MEMEX_ENV ?? "").trim().toLowerCase();
  if (explicit === "int" || explicit === "prod" || explicit === "local") return explicit;
  const host = (env.APP_BASE_URL ?? "").toLowerCase();
  if (host.includes("int.memex.ai")) return "int";
  if (host.includes("memex.ai")) return "prod";
  return "local";
}

// ── Record a usage event (advisory) ─────────────────────────────────────────

export type UsageEventSource = "frontend" | "backend";

export interface RecordUsageEventInput {
  /**
   * Tenancy scope. Usually the real Memex id; NULL for user-scoped funnel events
   * that have no Memex by nature (account.created, mcp.connected, and
   * mcp.tool_called for list_memexes / get_information) — spec-297 dec-1.
   */
  memexId: string | null;
  /** WHO acted (resolved Memex user id). Null for system-originated backend events. */
  actorUserId?: string | null;
  /** The anonymous-first identity join key (spec-254). Null when absent. */
  visitorId?: string | null;
  /** The registered event name, e.g. 'spec.create_clicked' or 'document.created'. */
  name: string;
  /** Where the event was born. */
  source: UsageEventSource;
  /** Sanitised structured props — IDs / enums / counts only, never content. */
  props?: Record<string, unknown> | null;
  /** Override the environment stamp (defaults to resolveEnv()). */
  env?: UsageEnv;
  /** When the event occurred (defaults to insert time). */
  occurredAt?: Date;
  /** spec-458 dec-9 — city-rounded coords from the LB geo header; null off-LB. */
  geoLat?: number | null;
  geoLng?: number | null;
}

// spec-632: the group this user is in when the event happens. A subquery in the insert,
// so stamping costs no extra round trip. `invited` and NULL both read as existing.
function experienceGroupOf(userId: string) {
  return sql<string>`(
    SELECT CASE ${users.experience}
      WHEN 'new' THEN 'new'
      WHEN 'returning' THEN 'returning'
      ELSE 'existing'
    END
    FROM ${users}
    WHERE ${users.id} = ${userId}
  )`;
}

/**
 * Persist one usage event. Every writer lands here, so this is where the registry's
 * rules hold (spec-632): an unregistered name or a source that does not match is
 * refused, and only declared, valid properties are stored.
 *
 * Advisory: any failure is logged and swallowed so the
 * originating request / bus dispatch is never affected. Returns the inserted row
 * (or null when skipped / failed) — handy for tests; production callers ignore it.
 *
 * memex_id is nullable (spec-297 dec-1): a user-scoped event passes memexId=null
 * explicitly and is RECORDED, not dropped. The skip-guard only rejects the
 * accidental empty-string case (a missing-but-required id), never an intentional
 * null — so the small, principled set of genuinely Memex-less funnel events lands.
 */
export async function recordUsageEvent(
  input: RecordUsageEventInput,
  conn: Db = db,
): Promise<UsageEvent | null> {
  // Reject only the accidental empty string (a required id that came through
  // blank). A deliberate null is a user-scoped event and is recorded.
  if (input.memexId === "") return null;
  const def = getUsageEventDef(input.name);
  if (!def || def.source !== input.source) {
    log("refused event not registered for this source:", input.name, input.source);
    return null;
  }
  try {
    const [row] = await conn
      .insert(usageEvents)
      .values({
        memexId: input.memexId ?? null,
        actorUserId: input.actorUserId ?? null,
        visitorId: input.visitorId ?? null,
        name: input.name,
        source: input.source,
        props: applyEventPropRules(input.name, input.props) ?? null,
        experienceGroup: input.actorUserId ? experienceGroupOf(input.actorUserId) : null,
        env: input.env ?? resolveEnv(),
        geoLat: input.geoLat ?? null,
        geoLng: input.geoLng ?? null,
        ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
      })
      .returning();
    return row ?? null;
  } catch (err) {
    log("insert failed (advisory — swallowed):", err instanceof Error ? err.message : err);
    return null;
  }
}
