// spec-427 t-7 — the daily activation drip evaluator (Slice B, the core orchestration).
//
// For each candidate user it evaluates the CURRENT cohort state (t-5) at send time and
// sends AT MOST ONE email per run via a priority ladder — Email 1 (connected-inactive,
// hard MCP-connected gate) → else Email 2 (signed-in-dormant) → else nothing. The
// ladder is structural: evaluateActivationState returns at most one mutually-exclusive
// cohort, so "never both in a run" (ac-3) falls out of the state model, not a flag.
//
// Every send goes through the SOLE lifecycle chokepoint sendLifecycleEmail (t-4), which
// owns the ACTIVATION_EMAILS_ENABLED gate (ac-16), suppression (ac-12), the broadcast
// stream + List-Unsubscribe (ac-11), and the team From/Reply-To (dec-1/ac-7). The
// chokepoint records each send in comms_log under the message's stable `commsType`
// (dec-7); this drip only READS that log for dedup — it never writes it. Dedup and the
// two-per-cohort ceiling are therefore keyed on the stable template key, never the
// mutable subject line (ac-14).
//
// spec-480 amendment (dec-8 / s-4): the signed_in_dormant cohort sends the video-centric
// buildWinbackEmail, keyed on the EXISTING signed_in_dormant comms key (dec-8 re-resolved
// — reused, not a new key, to keep the cross-repo comms-conversion contract intact) at its
// 3-day dwell anchored to email_verified_at (dec-7).
//
// spec-487 amendment (t-2 / dec-1): connected_inactive is REVIVED — it sends its own Day-2
// "create a spec" email (buildConnectedInactiveEmail) again, at its 2-day dwell anchored to
// first mcp.connected. This reverses spec-480 dec-9 (CTA-mismatch deferral) and dec-10 (the
// launch blast now includes connected_inactive, since the backlog shares this send path).

import { and, eq, isNotNull, sql } from "drizzle-orm";
import { type Db, db } from "../../db/connection.js";
import { users } from "../../db/schema.js";
import { evaluateActivationState, type ActivationCohort } from "../activation-cohort.js";
import { sendWithinRun, type LifecycleRun } from "./lifecycle-sends.js";
import { activationEmailsEnabled } from "./activation-flag.js";
import { gettingStartedUrl, sendLifecycleEmail } from "./lifecycle-send.js";
import { buildConnectedInactiveEmail, buildSignedInDormantEmail } from "./templates.js";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Dwell timers (overview / t-7): Email 1 fires after ~2 days in connected-inactive,
// Email 2 after ~3 days in signed-in-dormant. Erring short is cheap at this volume.
export const ACTIVATION_DWELL_DAYS: Record<ActivationCohort, number> = {
  connected_inactive: 2,
  signed_in_dormant: 3,
};

// spec-635 dec-2: the early nudge has an end. From day 30 after verification the person
// belongs to the reactivation family (reactivation.ts, spec-633's dormant rule), so the
// early nudge is sent on days 3 to 29 only. Someone first eligible after day 29 never
// gets it.
// spec-635 dec-8: the connected-inactive Day-2 email has the same 30-day useful window.
// Someone who connected weeks ago and was missed during the pause is past it.
export const ACTIVATION_WINDOW_END_DAYS: Partial<Record<ActivationCohort, number>> = {
  connected_inactive: 30,
  signed_in_dormant: 30,
};

// Stable comms_log keys (dec-7 / ac-14). Dedup + sequencing key on THESE, never the
// mutable subject line. Kept in sync with the `commsType` the Slice A builders stamp
// onto the returned message.
// spec-480 dec-8 (re-resolved): the win-back REUSES the existing signed_in_dormant key
// rather than minting `activation.winback` — a new key would have split the cross-repo
// comms-conversion contract (the metric is mirrored in memex-backstage; the pinned
// comms-conversion.fixture.ts). buildWinbackEmail stamps this same key, so dedup below +
// the activation-metrics join stay correct and the pinned fixture is untouched.
// connected_inactive uses its own stable key for the Day-2 "create a spec" email (spec-487).
export const ACTIVATION_COMMS_KEY: Record<ActivationCohort, string> = {
  connected_inactive: "activation.connected_inactive",
  signed_in_dormant: "activation.signed_in_dormant",
};

// The hard ceiling per cohort key (overview: "hard-cap two emails per cohort"),
// reserved for a future ~5-day fast-follow reminder. v1 sends EXACTLY ONE email per
// cohort — enforced by the hasComm dedup below — so this ceiling is not a live branch
// today; when the fast-follow lands, the dedup becomes a dwell-gated count against this
// cap (still counting the stable key, never the subject).
export const ACTIVATION_PER_COHORT_CAP = 2;

function firstName(name: string | null): string | undefined {
  return name?.trim().split(/\s+/)[0] || undefined;
}

/** Is `now` past the last day this cohort's email is useful? Pure. */
export function windowClosed(cohort: ActivationCohort, enteredAt: Date, now: Date): boolean {
  const end = ACTIVATION_WINDOW_END_DAYS[cohort];
  return end !== undefined && now.getTime() - enteredAt.getTime() >= end * ONE_DAY_MS;
}

/** Has the dwell timer elapsed for this cohort as of `now`? Pure. */
export function dwellElapsed(cohort: ActivationCohort, enteredAt: Date, now: Date): boolean {
  return now.getTime() - enteredAt.getTime() >= ACTIVATION_DWELL_DAYS[cohort] * ONE_DAY_MS;
}

export interface CandidateUser {
  id: string;
  email: string | null;
  name: string | null;
  // spec-453 t-5: signup time, needed by the "Connect with people" Day-12 pass
  // (connect-people.ts). Optional so the drip/backlog and their tests, which don't
  // read it, are unaffected — selectActivationCandidates always populates it.
  createdAt?: Date;
}

export type DripReason =
  | "sent"
  | "no_cohort"
  | "dwell_pending"
  | "window_closed"
  | "would_send"
  | "deferred"
  | "already_sent"
  | "no_email"
  | "suppressed_or_off"
  | "error";

export interface DripOutcome {
  userId: string;
  cohort: ActivationCohort | null;
  sent: boolean;
  reason: DripReason;
}

export interface DripSummary {
  evaluated: number;
  sent: number;
  byCohort: Record<ActivationCohort, number>;
  errors: number;
}

async function buildActivationMessage(
  cohort: ActivationCohort,
  user: CandidateUser & { email: string },
) {
  const home = gettingStartedUrl();
  const name = firstName(user.name);
  if (cohort === "signed_in_dormant") {
    // spec-635 dec-2: the early nudge (days 3 to 29) sends the "two steps" email. The
    // Win-back moved to its own family, reactivation.dormant (reactivation.ts), so a
    // person who gets the early nudge and later goes dormant does not get the same
    // email twice.
    return buildSignedInDormantEmail({ to: user.email, firstName: name, appUrl: home });
  }
  // spec-635 dec-7: "Create a spec" opens Getting Started, whose prompt step is where a
  // connected person creates their first Spec. It used to deep-link to
  // /<ns>/personal/specs?new=1, which new-experience people cannot reach.
  return buildConnectedInactiveEmail({ to: user.email, firstName: name, createSpecUrl: home, memexUrl: home });
}

// Evaluate + send at most one activation email for one user. Pure orchestration on top
// of the t-5 cohort primitive, the dwell timers, the comms_log dedup, and the t-4
// chokepoint. Never throws for a routine skip; a transport failure propagates to the
// batch loop, which isolates it per-user.
export async function sendActivationEmailForUser(
  user: CandidateUser,
  now: Date = new Date(),
  conn: Db = db,
  run?: LifecycleRun,
): Promise<DripOutcome> {
  const base = { userId: user.id };
  if (!user.email) return { ...base, cohort: null, sent: false, reason: "no_email" };

  const { cohort, enteredAt } = await evaluateActivationState(user.id, conn);
  if (!cohort || !enteredAt) return { ...base, cohort: null, sent: false, reason: "no_cohort" };

  // spec-487 (t-2, dec-1) — connected_inactive is REVIVED: it now sends its own Day-2
  // "create a spec" email (buildConnectedInactiveEmail), reversing spec-480 dec-9 (the
  // CTA-mismatch deferral, moot now the email has its own "Create a spec" CTA) AND
  // dec-10 (Fred 2026-07-17: the launch blast now includes connected_inactive — the
  // backlog delegates to this same path, so the ~4 connected-inactive stalled users get
  // the Day-2 in the first wave alongside the ~133 win-back). Both cohorts now route
  // through dwell → dedup → send below.

  if (!dwellElapsed(cohort, enteredAt, now)) {
    return { ...base, cohort, sent: false, reason: "dwell_pending" };
  }
  if (windowClosed(cohort, enteredAt, now)) {
    return { ...base, cohort, sent: false, reason: "window_closed" };
  }

  // Dedup (ac-1/ac-3/ac-14): v1 sends exactly one email per cohort, keyed on the stable
  // comms_log template key — never the subject. State is re-evaluated live, so a user
  // who already carries the OTHER cohort's key rolls into this cohort and still sends
  // (ac-4): we only check the key for the cohort we're about to send.
  // spec-635 dec-1: the once-only record is lifecycle_sends, which survives comms_log's
  // 90-day prune (the cause of the spec-597 repeat wave). The claim is taken before the
  // send, so concurrent ticks can't double-send.
  const email = user.email;
  const result = await sendWithinRun(
    run,
    user.id,
    ACTIVATION_COMMS_KEY[cohort],
    async () => {
      const message = await buildActivationMessage(cohort, { ...user, email });
      return sendLifecycleEmail({ id: user.id, email }, message);
    },
    conn,
  );
  if (result === "already_sent") return { ...base, cohort, sent: false, reason: "already_sent" };
  if (result === "would_send" || result === "deferred") return { ...base, cohort, sent: false, reason: result };
  const ok = result === "sent";
  return { ...base, cohort, sent: ok, reason: ok ? "sent" : "suppressed_or_off" };
}

// The candidate set: verified signups with an email. Both cohorts require a verified
// user (Email 1 → MCP connected implies signed-in; Email 2 → email_verified_at), so
// this pre-filter is safe and keeps the per-user work bounded. At current volume
// (~100 users, ~6 sends/day) a full scan is fine — see the scaling follow-up issue.
export async function selectActivationCandidates(conn: Db = db): Promise<CandidateUser[]> {
  return conn
    .select({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt })
    .from(users)
    .where(and(eq(users.status, "active"), isNotNull(users.email), isNotNull(users.emailVerifiedAt)));
}

// spec-635 issue-1: the drip's own candidate set. Only people who could be sent a drip
// email today: verified, or first connected an agent, within the longest drip window
// (ACTIVATION_WINDOW_END_DAYS). Everyone older is past every drip email's window, so
// evaluating them one by one (about ten queries each) only made the daily tick slow
// enough to hit the load balancer's 30s timeout (386 people evaluated, 62 in window,
// prod 2026-11-23). Who gets emailed is unchanged: sendActivationEmailForUser still
// applies the exact dwell and window per cohort. The stale pass and Connect pass keep
// the full set from selectActivationCandidates.
export async function selectDripCandidates(conn: Db = db): Promise<CandidateUser[]> {
  const days = Math.max(...Object.values(ACTIVATION_WINDOW_END_DAYS));
  return conn
    .select({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt })
    .from(users)
    .where(
      and(
        eq(users.status, "active"),
        isNotNull(users.email),
        isNotNull(users.emailVerifiedAt),
        sql`(${users.emailVerifiedAt} > now() - make_interval(days => ${days})
          OR EXISTS (SELECT 1 FROM usage_events e
                      WHERE e.actor_user_id = ${users.id} AND e.name = 'mcp.connected'
                        AND e.occurred_at > now() - make_interval(days => ${days})))`,
      ),
    );
}

// One daily pass. Flag-gated up front (ac-16) so an OFF drip does no scan and no work;
// the chokepoint also guards, belt-and-suspenders. Each user is isolated in its own
// try/catch: a single failed send (e.g. a Postmark non-2xx that sendLifecycleEmail
// re-throws) must never abort the day's run for everyone downstream. `candidates` can
// be injected (tests, and t-8's backlog batch, which reuses this per-user send + ladder
// so the same exclusivity / dedup / keying applies).
export async function runActivationDrip(
  now: Date = new Date(),
  conn: Db = db,
  candidates?: CandidateUser[],
  run?: LifecycleRun,
): Promise<DripSummary> {
  const summary: DripSummary = {
    evaluated: 0,
    sent: 0,
    byCohort: { connected_inactive: 0, signed_in_dormant: 0 },
    errors: 0,
  };
  // A dry run (spec-635 dec-8) evaluates even while the flag is off; it never sends.
  if (!activationEmailsEnabled() && !run?.dryRun) return summary;

  const set = candidates ?? (await selectDripCandidates(conn));
  for (const user of set) {
    summary.evaluated++;
    try {
      const outcome = await sendActivationEmailForUser(user, now, conn, run);
      if (outcome.sent && outcome.cohort) {
        summary.sent++;
        summary.byCohort[outcome.cohort]++;
      }
    } catch (err) {
      summary.errors++;
      // eslint-disable-next-line no-console
      console.error(
        `[activation-drip] send failed for user ${user.id} (skipped, run continues):`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return summary;
}

// spec-453 t-6 (dec-11): the in-process `startActivationDrip` setInterval was REMOVED —
// it was unreliable on scale-to-zero Cloud Run (counter reset on cold start/deploy,
// multi-instance duplicate race; spec-427 issue-4). runActivationDrip is now invoked once
// per day by the deterministic Cloud Scheduler → POST /api/internal/lifecycle-tick
// endpoint (routes/internal-lifecycle.ts), alongside spec-453's "Connect with people" pass.
