// spec-635 dec-2 (t-3): the reactivation email, the second of the two lifecycle families.
//
//   activation.*    the early nudge, days 3 to 29 after verification (activation-drip.ts)
//   reactivation.*  people who have gone dormant, by spec-633's rule (this file)
//
// The audience is exactly spec-633's dormant rule (dormantAndUnconnectedSql: last seen 30+
// days ago, never connected an agent, in no org), so the email reaches the same people
// the product would treat as returning when they next sign in. On top of that rule the
// pass sends only to active, verified accounts, as every lifecycle email does.
//
// It sends the Win-back template under its own key, reactivation.dormant, at most once per
// person (lifecycle_sends, dec-1). Unsubscribe suppression, the broadcast stream and the
// kill switch all live in sendLifecycleEmail, the one lifecycle send path.

import { and, eq, isNotNull, sql } from "drizzle-orm";
import { type Db, db } from "../../db/connection.js";
import { users } from "../../db/schema.js";
import { dormantAndUnconnectedSql } from "../returning-users.js";
import { activationEmailsEnabled } from "./activation-flag.js";
import type { CandidateUser } from "./activation-drip.js";
import { gettingStartedUrl, sendLifecycleEmail } from "./lifecycle-send.js";
import { sendWithinRun, type LifecycleRun } from "./lifecycle-sends.js";
import { buildWinbackEmail } from "./templates.js";

export const REACTIVATION_COMMS_KEY = "reactivation.dormant";

export interface ReactivationSummary {
  evaluated: number;
  sent: number;
  errors: number;
}

/**
 * Active, verified users that spec-633's rule treats as dormant and that have not
 * already had (or been assumed to have had) the reactivation email. spec-635 issue-1:
 * the lifecycle_sends exclusion runs here, in one query, instead of one check per person
 * in the loop. sendOnce still applies it at send time.
 */
export async function selectReactivationCandidates(conn: Db = db): Promise<CandidateUser[]> {
  return conn
    .select({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt })
    .from(users)
    .where(
      and(
        eq(users.status, "active"),
        isNotNull(users.email),
        isNotNull(users.emailVerifiedAt),
        dormantAndUnconnectedSql(),
        sql`NOT EXISTS (SELECT 1 FROM lifecycle_sends s
                         WHERE s.user_id = ${users.id} AND s.key = ${REACTIVATION_COMMS_KEY})`,
      ),
    );
}

function firstName(name: string | null): string | undefined {
  return name?.trim().split(/\s+/)[0] || undefined;
}

/**
 * One daily pass. Flag-gated up front, so an OFF sequence does no scan. Each user is
 * isolated: one failed send never stops the rest of the run.
 */
export async function runReactivationPass(
  conn: Db = db,
  candidates?: CandidateUser[],
  run?: LifecycleRun,
): Promise<ReactivationSummary> {
  const summary: ReactivationSummary = { evaluated: 0, sent: 0, errors: 0 };
  // A dry run (spec-635 dec-8) evaluates even while the flag is off; it never sends.
  if (!activationEmailsEnabled() && !run?.dryRun) return summary;

  const set = candidates ?? (await selectReactivationCandidates(conn));
  for (const user of set) {
    summary.evaluated++;
    const email = user.email;
    if (!email) continue;
    try {
      const result = await sendWithinRun(
        run,
        user.id,
        REACTIVATION_COMMS_KEY,
        () =>
          sendLifecycleEmail(
            { id: user.id, email },
            // spec-635 dec-7: "Connect your agent" opens Getting Started at its connect step.
            buildWinbackEmail({ to: email, firstName: firstName(user.name), connectUrl: gettingStartedUrl() }),
          ),
        conn,
      );
      if (result === "sent") summary.sent++;
    } catch (err) {
      summary.errors++;
      // eslint-disable-next-line no-console
      console.error(
        `[reactivation] send failed for user ${user.id} (skipped, run continues):`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return summary;
}
