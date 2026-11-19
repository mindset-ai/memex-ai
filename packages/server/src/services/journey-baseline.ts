// The new-user baseline report (spec-632 dec-2, dec-6). Official numbers come from this
// database; Mixpanel is for exploration. Output is aggregates only: counts, percentages
// and timings, never a user id, address or path.
//
// Cost [per std-39]: the window is capped, the cohort is capped, and each user/event pair
// reads usage_events through (actor_user_id, occurred_at DESC).

import { REQUIRED_JOURNEY_EVENTS } from "@memex/shared";
import { sql } from "drizzle-orm";
import { db, type Db } from "../db/connection.js";
import { externalUserCondition } from "./external-users.js";

export const MAX_REPORT_DAYS = 180;
export const MAX_REPORT_USERS = 20_000;

export const EXPERIENCE_GROUPS = ["new", "returning", "existing"] as const;
export type ExperienceGroup = (typeof EXPERIENCE_GROUPS)[number];

export interface BaselineWindow {
  readonly from: Date;
  readonly to: Date;
}

export interface BaselineStep {
  readonly event: string;
  readonly users: number;
  readonly percentOfCohort: number;
  readonly medianMinutesFromSignup: number | null;
}

export interface BaselineGroup {
  readonly group: ExperienceGroup;
  readonly accounts: number;
  readonly verifiedAccounts: number;
  readonly medianMinutesToVerify: number | null;
  readonly steps: readonly BaselineStep[];
}

export interface BaselineBreakdownRow {
  readonly group: ExperienceGroup;
  readonly value: string;
  readonly users: number;
}

export interface BaselineReport {
  readonly generatedAt: string;
  readonly window: { readonly from: string; readonly to: string };
  readonly population: string;
  readonly cohortCapped: boolean;
  readonly groups: readonly BaselineGroup[];
  readonly breakdowns: {
    readonly signupSource: readonly BaselineBreakdownRow[];
    readonly connectClient: readonly BaselineBreakdownRow[];
    readonly goalCategory: readonly BaselineBreakdownRow[];
    readonly featureEnabledHow: readonly BaselineBreakdownRow[];
    readonly returningTrigger: readonly BaselineBreakdownRow[];
  };
  readonly knownGaps: readonly string[];
}

type Conn = Pick<Db, "execute">;
type Row = Record<string, unknown>;

function assertWindow(window: BaselineWindow): void {
  const days = (window.to.getTime() - window.from.getTime()) / 86_400_000;
  if (!(days > 0) || days > MAX_REPORT_DAYS) {
    throw new Error(`The report window must be between 0 and ${MAX_REPORT_DAYS} days.`);
  }
}

async function hasColumn(conn: Conn, table: string, column: string): Promise<boolean> {
  const rows = (await conn.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}
  `)) as unknown as Row[];
  return rows.length > 0;
}

function toNumber(value: unknown): number {
  return Number(value ?? 0);
}

function toNullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Math.round(Number(value) * 10) / 10;
}

function percent(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10;
}

function isExperienceGroup(value: unknown): value is ExperienceGroup {
  return EXPERIENCE_GROUPS.includes(value as ExperienceGroup);
}

/**
 * Builds the report. Works on a database that predates the new-experience columns, so
 * the "before" baseline can be captured first; such users all read as existing.
 */
export async function buildBaselineReport(
  window: BaselineWindow,
  conn: Conn = db,
): Promise<BaselineReport> {
  assertWindow(window);
  const from = window.from.toISOString();
  const to = window.to.toISOString();
  const hasExperience = await hasColumn(conn, "users", "experience");
  const hasCapturedVia = await hasColumn(conn, "user_attributions", "captured_via");
  const groupExpr = hasExperience
    ? sql`CASE u.experience WHEN 'new' THEN 'new' WHEN 'returning' THEN 'returning' ELSE 'existing' END`
    : sql`'existing'`;

  const cohort = sql`
    SELECT u.id, u.created_at, u.email_verified_at, ${groupExpr} AS experience_group
    FROM users u
    WHERE u.created_at >= ${from}::timestamptz
      AND u.created_at < ${to}::timestamptz
      AND ${externalUserCondition("u")}
    ORDER BY u.created_at
    LIMIT ${MAX_REPORT_USERS + 1}
  `;

  const groupRows = (await conn.execute(sql`
    WITH cohort AS (${cohort})
    SELECT experience_group,
      count(*)::int AS accounts,
      count(email_verified_at)::int AS verified,
      percentile_cont(0.5) WITHIN GROUP (
        ORDER BY extract(epoch FROM email_verified_at - created_at) / 60
      ) FILTER (WHERE email_verified_at IS NOT NULL) AS median_verify
    FROM cohort GROUP BY experience_group
  `)) as unknown as Row[];

  const eventNames = REQUIRED_JOURNEY_EVENTS.filter((e) => e.source === "backend" || !isAnonymous(e.name)).map(
    (e) => e.name,
  );
  const stepRows = (await conn.execute(sql`
    WITH cohort AS (${cohort}),
    names AS (SELECT unnest(ARRAY[${sql.join(eventNames.map((n) => sql`${n}`), sql`, `)}]::text[]) AS name),
    firsts AS (
      SELECT c.experience_group, n.name,
        extract(epoch FROM e.occurred_at - c.created_at) / 60 AS minutes
      FROM cohort c
      CROSS JOIN names n
      CROSS JOIN LATERAL (
        SELECT ue.occurred_at FROM usage_events ue
        WHERE ue.actor_user_id = c.id AND ue.name = n.name AND ue.occurred_at >= c.created_at
        ORDER BY ue.occurred_at ASC LIMIT 1
      ) e
    )
    SELECT experience_group, name, count(*)::int AS users,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) AS median_minutes
    FROM firsts GROUP BY experience_group, name
  `)) as unknown as Row[];

  const breakdown = async (
    name: string,
    prop: string,
  ): Promise<BaselineBreakdownRow[]> => {
    const rows = (await conn.execute(sql`
      WITH cohort AS (${cohort})
      SELECT c.experience_group, ue.props ->> ${prop} AS value, count(DISTINCT c.id)::int AS users
      FROM cohort c
      JOIN usage_events ue ON ue.actor_user_id = c.id AND ue.occurred_at >= c.created_at
      WHERE ue.name = ${name} AND ue.props ->> ${prop} IS NOT NULL
      GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 100
    `)) as unknown as Row[];
    return rows.filter((r) => isExperienceGroup(r.experience_group)).map((r) => ({
      group: r.experience_group as ExperienceGroup,
      value: String(r.value),
      users: toNumber(r.users),
    }));
  };

  const sourceFilter = hasCapturedVia ? sql`a.captured_via = 'signup_link'` : sql`false`;
  const sourceRows = (await conn.execute(sql`
    WITH cohort AS (${cohort})
    SELECT c.experience_group, coalesce(a.utm_source, 'none') AS value, count(DISTINCT c.id)::int AS users
    FROM cohort c
    LEFT JOIN user_attributions a ON a.user_id = c.id AND ${sourceFilter}
    GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 100
  `)) as unknown as Row[];

  const accountsTotal = groupRows.reduce((sum, r) => sum + toNumber(r.accounts), 0);
  const groups = EXPERIENCE_GROUPS.map((group): BaselineGroup => {
    const row = groupRows.find((r) => r.experience_group === group);
    const accounts = toNumber(row?.accounts);
    return {
      group,
      accounts,
      verifiedAccounts: toNumber(row?.verified),
      medianMinutesToVerify: toNullableNumber(row?.median_verify),
      steps: eventNames.map((event) => {
        const step = stepRows.find((r) => r.experience_group === group && r.name === event);
        const users = toNumber(step?.users);
        return {
          event,
          users,
          percentOfCohort: percent(users, accounts),
          medianMinutesFromSignup: toNullableNumber(step?.median_minutes),
        };
      }),
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    window: { from, to },
    population: "External users: active accounts outside internal and reserved email domains.",
    cohortCapped: accountsTotal > MAX_REPORT_USERS,
    groups,
    breakdowns: {
      signupSource: sourceRows.filter((r) => isExperienceGroup(r.experience_group)).map((r) => ({
        group: r.experience_group as ExperienceGroup,
        value: String(r.value),
        users: toNumber(r.users),
      })),
      connectClient: await breakdown("connect.client_selected", "client"),
      goalCategory: await breakdown("home.goal_selected", "goal_category"),
      featureEnabledHow: await breakdown("feature.enabled", "how"),
      returningTrigger: await breakdown("experience.returning_started", "trigger"),
    },
    knownGaps: BASELINE_KNOWN_GAPS,
  };
}

// Pre-signup events carry no user, so they cannot appear in a per-user funnel.
function isAnonymous(name: string): boolean {
  return name === "signup.form_viewed" || name === "signup.cta_clicked" || name === "auth.login_started";
}

/** What a "before" reader must keep in mind. Account and verification totals are exact. */
export const BASELINE_KNOWN_GAPS: readonly string[] = [
  "Account and verification totals come from the users table and are complete.",
  "Before this instrumentation, account.created covered password signups only.",
  "Pre-signup events carry no user, so they are not part of the per-user funnel.",
  "Signup source has no history before link-carried capture ships.",
  "Events added by spec-632 and later Specs read zero for periods before they shipped.",
];
