// Journey reconciliation (spec-632): do required events agree with product records?
//
// For new external users in a closed window, each required event with a checkable record
// is compared with that record. Coverage is the share of users with the record who also
// have the event. A step below the threshold alerts the team. The first run where every
// built step has data and passes records the date the clean baseline is valid from.
//
// Cost [per std-39]: bounded window and cohort, per-user reads through existing user
// indexes, and a capped history table.

import { REQUIRED_JOURNEY_EVENTS, type JourneyEventDef, type ReconcileSource } from "@memex/shared";
import { and, desc, eq, notInArray, sql, type SQL } from "drizzle-orm";
import { db, type Db } from "../db/connection.js";
import { journeyBaselineMarks, journeyReconciliationRuns } from "../db/schema.js";
import { externalUserCondition } from "./external-users.js";
import { resolveEnv, type UsageEnv } from "./usage-events.js";

export const DEFAULT_COVERAGE_THRESHOLD = 0.95;
export const DEFAULT_WINDOW_DAYS = 7;
/** New signups need time to finish a step's write before they are judged. */
export const SETTLE_MS = 60 * 60 * 1000;
const MAX_COHORT = 5000;
const KEPT_RUNS = 400;

export type StepStatus = "ok" | "gap" | "no_data" | "not_built";

export interface StepResult {
  readonly event: string;
  readonly source: ReconcileSource;
  readonly status: StepStatus;
  readonly withRecord: number;
  readonly withEvent: number;
  readonly coverage: number | null;
}

export interface ReconciliationResult {
  readonly env: UsageEnv;
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly cohortSize: number;
  readonly passing: boolean;
  readonly results: readonly StepResult[];
  readonly baselineValidFrom: Date | null;
}

export type Notifier = (message: string) => Promise<void>;

export interface ReconciliationOptions {
  readonly now?: Date;
  readonly windowDays?: number;
  readonly threshold?: number;
  readonly notify?: Notifier;
  readonly env?: UsageEnv;
  readonly conn?: Db;
}

// Whether cohort user `c` has the product record. Null: no record exists yet to compare.
function recordCondition(source: ReconcileSource, from: string): SQL | null {
  switch (source) {
    case "users":
      return sql`true`;
    case "users_verified":
      return sql`c.email_verified_at IS NOT NULL`;
    case "verification_tokens":
      return sql`c.id IN (SELECT t.user_id FROM auth_tokens t
        WHERE t.purpose = 'email_verification' AND t.created_at >= ${from}::timestamptz)`;
    case "user_attributions":
      return sql`EXISTS (SELECT 1 FROM user_attributions a
        WHERE a.user_id = c.id AND a.captured_via = 'signup_link')`;
    case "oauth_codes":
      return sql`EXISTS (SELECT 1 FROM oauth_authorization_codes o
        WHERE o.user_id = c.id AND o.consumed_at IS NOT NULL AND o.consumed_at >= ${from}::timestamptz)`;
    case "mcp_sessions":
      return sql`EXISTS (SELECT 1 FROM mcp_sessions s
        WHERE s.user_id = c.id AND s.started_at >= ${from}::timestamptz)`;
    case "mcp_tool_calls":
      return sql`EXISTS (SELECT 1 FROM mcp_tool_calls t
        WHERE t.user_id = c.id AND t.created_at >= ${from}::timestamptz)`;
    case "documents":
      return sql`EXISTS (SELECT 1 FROM activity_log l
        WHERE l.actor_user_id = c.id AND l.entity = 'document' AND l.action = 'created'
          AND l.created_at >= ${from}::timestamptz)`;
    case "documents_mcp":
      return sql`EXISTS (SELECT 1 FROM activity_log l
        WHERE l.actor_user_id = c.id AND l.entity = 'document' AND l.action = 'created'
          AND l.channel = 'mcp' AND l.created_at >= ${from}::timestamptz)`;
    case "documents_manual":
      return sql`EXISTS (SELECT 1 FROM activity_log l
        WHERE l.actor_user_id = c.id AND l.entity = 'document' AND l.action = 'created'
          AND l.channel IN ('rest_ui', 'in_app_agent') AND l.created_at >= ${from}::timestamptz)`;
    case "ac_verified":
      return sql`EXISTS (SELECT 1 FROM memex_emission_keys k
        JOIN ac_first_verified f ON f.memex_id = k.memex_id
        WHERE k.created_by_user_id = c.id AND f.first_verified_at >= c.created_at)`;
    default:
      return null;
  }
}

function checkableEvents(): readonly (JourneyEventDef & { journey: { reconcile: ReconcileSource } })[] {
  return REQUIRED_JOURNEY_EVENTS.filter(
    (e): e is JourneyEventDef & { journey: { reconcile: ReconcileSource } } => e.journey.reconcile !== null,
  );
}

async function compareStep(
  conn: Db,
  def: JourneyEventDef & { journey: { reconcile: ReconcileSource } },
  from: string,
  to: string,
  threshold: number,
): Promise<StepResult> {
  const source = def.journey.reconcile;
  const condition = def.journey.deliveredBy ? null : recordCondition(source, from);
  if (!condition) {
    return { event: def.name, source, status: "not_built", withRecord: 0, withEvent: 0, coverage: null };
  }
  const rows = (await conn.execute(sql`
    WITH cohort AS (
      SELECT u.id, u.created_at, u.email_verified_at
      FROM users u
      WHERE u.created_at >= ${from}::timestamptz AND u.created_at < ${to}::timestamptz
        AND ${externalUserCondition("u")}
      ORDER BY u.created_at LIMIT ${MAX_COHORT}
    ),
    with_record AS (SELECT c.id, c.created_at FROM cohort c WHERE ${condition})
    SELECT count(*)::int AS with_record,
      count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM usage_events e
        WHERE e.actor_user_id = r.id AND e.name = ${def.name} AND e.occurred_at >= r.created_at
      ))::int AS with_event
    FROM with_record r
  `)) as unknown as { with_record: number; with_event: number }[];
  const withRecord = Number(rows[0]?.with_record ?? 0);
  const withEvent = Number(rows[0]?.with_event ?? 0);
  if (withRecord === 0) {
    return { event: def.name, source, status: "no_data", withRecord, withEvent, coverage: null };
  }
  const coverage = withEvent / withRecord;
  return {
    event: def.name,
    source,
    status: coverage >= threshold ? "ok" : "gap",
    withRecord,
    withEvent,
    coverage: Math.round(coverage * 1000) / 1000,
  };
}

function alertMessage(result: ReconciliationResult, threshold: number): string {
  const gaps = result.results
    .filter((r) => r.status === "gap")
    .map((r) => `${r.event}: ${r.withEvent}/${r.withRecord} (${Math.round((r.coverage ?? 0) * 100)}%)`);
  return [
    `Journey event coverage is below ${Math.round(threshold * 100)}% in ${result.env}.`,
    `New external users checked: ${result.cohortSize}.`,
    ...gaps,
  ].join("\n");
}

/** Posts to a Slack incoming webhook. Throws on failure so the job reports it. */
export function slackNotifier(webhookUrl: string, fetchImpl: typeof fetch = fetch): Notifier {
  return async (message) => {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: message }),
    });
    if (!res.ok) throw new Error(`Slack webhook returned ${res.status}`);
  };
}

/** Records an onboarding release on the baseline timeline. */
export async function markJourneyRelease(label: string, at: Date, conn: Db = db): Promise<void> {
  await conn.insert(journeyBaselineMarks).values({ env: resolveEnv(), kind: "release", label, at });
}

export async function runJourneyReconciliation(
  options: ReconciliationOptions = {},
): Promise<ReconciliationResult> {
  const conn = options.conn ?? db;
  const env = options.env ?? resolveEnv();
  const threshold = options.threshold ?? DEFAULT_COVERAGE_THRESHOLD;
  const now = options.now ?? new Date();
  const windowEnd = new Date(now.getTime() - SETTLE_MS);
  const windowStart = new Date(
    windowEnd.getTime() - (options.windowDays ?? DEFAULT_WINDOW_DAYS) * 86_400_000,
  );
  const from = windowStart.toISOString();
  const to = windowEnd.toISOString();

  const cohortRows = (await conn.execute(sql`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM users u
      WHERE u.created_at >= ${from}::timestamptz AND u.created_at < ${to}::timestamptz
        AND ${externalUserCondition("u")}
      LIMIT ${MAX_COHORT}
    ) cohort
  `)) as unknown as { n: number }[];
  const cohortSize = Number(cohortRows[0]?.n ?? 0);

  const results: StepResult[] = [];
  for (const def of checkableEvents()) {
    results.push(await compareStep(conn, def, from, to, threshold));
  }
  const passing = results.every((r) => r.status !== "gap");

  const [run] = await conn
    .insert(journeyReconciliationRuns)
    .values({ env, windowStart, windowEnd, cohortSize, passing, results })
    .returning({ id: journeyReconciliationRuns.id });
  const kept = conn
    .select({ id: journeyReconciliationRuns.id })
    .from(journeyReconciliationRuns)
    .where(eq(journeyReconciliationRuns.env, env))
    .orderBy(desc(journeyReconciliationRuns.createdAt))
    .limit(KEPT_RUNS);
  await conn
    .delete(journeyReconciliationRuns)
    .where(and(eq(journeyReconciliationRuns.env, env), notInArray(journeyReconciliationRuns.id, kept)));

  // Conditional steps depend on someone using that path, so they cannot hold the start
  // back when the window simply had none. Every unconditional built step needs data.
  const conditional = new Set(
    REQUIRED_JOURNEY_EVENTS.filter((e) => e.journey.condition).map((e) => e.name),
  );
  const baselineReady =
    passing &&
    cohortSize > 0 &&
    results.every((r) => r.status === "ok" || r.status === "not_built" || conditional.has(r.event));
  if (baselineReady) {
    await conn
      .insert(journeyBaselineMarks)
      .values({ env, kind: "baseline_start", label: `reconciliation ${run?.id ?? ""}`.trim(), at: now })
      .onConflictDoNothing();
  }
  const [start] = await conn
    .select({ at: journeyBaselineMarks.at })
    .from(journeyBaselineMarks)
    .where(and(eq(journeyBaselineMarks.env, env), eq(journeyBaselineMarks.kind, "baseline_start")))
    .limit(1);

  const result: ReconciliationResult = {
    env,
    windowStart,
    windowEnd,
    cohortSize,
    passing,
    results,
    baselineValidFrom: start?.at ?? null,
  };
  if (!passing && options.notify) await options.notify(alertMessage(result, threshold));
  return result;
}
