// spec-427 t-7 — the daily activation drip evaluator (Slice B, the core orchestration).
//
// For each candidate user it evaluates the CURRENT cohort state at send time and sends
// AT MOST ONE email per run. The ladder is structural: evaluateActivationState returns
// at most one mutually-exclusive cohort, so "never two in a run" (ac-3) falls out of the
// state model, not a flag.
//
// Every send goes through the SOLE lifecycle chokepoint sendLifecycleEmail (t-4), which
// owns the ACTIVATION_EMAILS_ENABLED gate (ac-16), suppression (ac-12), the broadcast
// stream + List-Unsubscribe (ac-11), and the team From/Reply-To (dec-1/ac-7). Once-only
// delivery is lifecycle_sends (spec-635 dec-1), keyed on the stable template key, never
// the mutable subject line (ac-14).
//
// The cohorts today:
//   connected_inactive    spec-693 dec-7: "Your agent is connected. Here is what to say."
//                         An hour after first connecting, while no Memex of theirs has
//                         a first agent result.
//   copied_not_connected  spec-693 dec-7: "You copied the Memex command. Here is how to
//                         finish." An hour after copying the command, never connected.
//   signed_in_dormant     spec-635 dec-2: the "two steps" early nudge, days 3 to 29.

import { and, eq, isNotNull, sql } from "drizzle-orm";
import { type Db, db } from "../../db/connection.js";
import { users } from "../../db/schema.js";
import { evaluateActivationState, type ActivationCohort } from "../activation-cohort.js";
import { specOfferOn } from "../new-experience.js";
import { sendWithinRun, type LifecycleRun } from "./lifecycle-sends.js";
import { activationEmailsEnabled } from "./activation-flag.js";
import { gettingStartedUrl, sendLifecycleEmail } from "./lifecycle-send.js";
import {
  buildConnectedInactiveEmail,
  buildCopiedNotConnectedEmail,
  buildSignedInDormantEmail,
} from "./templates.js";

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;

// Dwell timers: how long a person sits in a cohort before its email goes.
// spec-693 dec-7: the connected email and the copied variant go at the first daily tick at
// least an hour after the person connected / copied the command. 37 of 47 people who ever
// connected did so on the day they verified, so sooner is better than the old two days.
// The early nudge still waits three days after verification.
export const ACTIVATION_DWELL_HOURS: Record<ActivationCohort, number> = {
  connected_inactive: 1,
  copied_not_connected: 1,
  signed_in_dormant: 72,
};

// spec-635 dec-2: the early nudge has an end. From day 30 after verification the person
// belongs to the reactivation family (reactivation.ts, spec-633's dormant rule), so the
// early nudge is sent on days 3 to 29 only. Someone first eligible after day 29 never
// gets it.
// spec-635 dec-8: the connected-inactive email has the same 30-day useful window, and
// spec-693 gives the copied variant the same, from when they copied the command.
export const ACTIVATION_WINDOW_END_DAYS: Partial<Record<ActivationCohort, number>> = {
  connected_inactive: 30,
  copied_not_connected: 30,
  signed_in_dormant: 30,
};

// Stable comms keys (dec-7 / ac-14). Dedup + sequencing key on THESE, never the
// mutable subject line. Kept in sync with the `commsType` the builders stamp onto the
// returned message.
// spec-480 dec-8 (re-resolved): the win-back REUSES the existing signed_in_dormant key
// rather than minting `activation.winback` — a new key would have split the cross-repo
// comms-conversion contract (the metric is mirrored in memex-backstage; the pinned
// comms-conversion.fixture.ts).
// spec-693 dec-7: connected_inactive keeps its key through the new "here is what to say"
// copy, so its dedup, unsubscribe and history carry on; the copied variant has its own.
export const ACTIVATION_COMMS_KEY: Record<ActivationCohort, string> = {
  connected_inactive: "activation.connected_inactive",
  copied_not_connected: "activation.copied_not_connected",
  signed_in_dormant: "activation.signed_in_dormant",
};

// The hard ceiling per cohort key (overview: "hard-cap two emails per cohort"),
// reserved for a future ~5-day fast-follow reminder. v1 sends EXACTLY ONE email per
// cohort — enforced by the once-only record below — so this ceiling is not a live branch
// today.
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
  return now.getTime() - enteredAt.getTime() >= ACTIVATION_DWELL_HOURS[cohort] * ONE_HOUR_MS;
}

export interface CandidateUser {
  id: string;
  email: string | null;
  name: string | null;
  // spec-453 t-5: signup time, needed by the "Connect with people" Day-12 pass
  // (connect-people.ts). Optional so the drip/backlog and their tests, which don't
  // read it, are unaffected — selectActivationCandidates always populates it.
  createdAt?: Date;
  // spec-695: what the connected email says depends on the person's Spec offer. Optional for
  // the same reason as createdAt; the drip's own selects always populate them.
  experience?: string | null;
  specOffer?: boolean | null;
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

function buildActivationMessage(
  cohort: ActivationCohort,
  user: CandidateUser & { email: string },
  memexRef: string | null,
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
  // spec-693 dec-7: both open Getting Started, which carries a fresh command.
  if (cohort === "copied_not_connected") {
    return buildCopiedNotConnectedEmail({ to: user.email, gettingStartedUrl: home });
  }
  // Unread fields mean a caller outside the drip's selects; this email only goes to people on
  // the new experience, whose default is on.
  const specOffer = user.experience === undefined && user.specOffer === undefined ? true : specOfferOn(user);
  return buildConnectedInactiveEmail({ to: user.email, gettingStartedUrl: home, memexRef, specOffer });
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

  const { cohort, enteredAt, memexRef = null } = await evaluateActivationState(user.id, conn);
  if (!cohort || !enteredAt) return { ...base, cohort: null, sent: false, reason: "no_cohort" };

  // Every cohort routes through dwell → window → once-only → send below.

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
      const message = buildActivationMessage(cohort, { ...user, email }, memexRef);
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
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      createdAt: users.createdAt,
      experience: users.experience,
      specOffer: users.specOffer,
    })
    .from(users)
    .where(and(eq(users.status, "active"), isNotNull(users.email), isNotNull(users.emailVerifiedAt)));
}

// spec-635 issue-1: the drip's own candidate set. Only people who could be sent a drip
// email today: verified, connected an agent, or (spec-693) copied the install command,
// within the longest drip window
// (ACTIVATION_WINDOW_END_DAYS). Everyone older is past every drip email's window, so
// evaluating them one by one (about ten queries each) only made the daily tick slow
// enough to hit the load balancer's 30s timeout (386 people evaluated, 62 in window,
// prod 2026-11-23). Who gets emailed is unchanged: sendActivationEmailForUser still
// applies the exact dwell and window per cohort. The stale pass and Connect pass keep
// the full set from selectActivationCandidates.
export async function selectDripCandidates(conn: Db = db): Promise<CandidateUser[]> {
  const days = Math.max(...Object.values(ACTIVATION_WINDOW_END_DAYS));
  return conn
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      createdAt: users.createdAt,
      experience: users.experience,
      specOffer: users.specOffer,
    })
    .from(users)
    .where(
      and(
        eq(users.status, "active"),
        isNotNull(users.email),
        isNotNull(users.emailVerifiedAt),
        sql`(${users.emailVerifiedAt} > now() - make_interval(days => ${days})
          OR EXISTS (SELECT 1 FROM usage_events e
                      WHERE e.actor_user_id = ${users.id}
                        AND e.name IN ('mcp.connected', 'connect.install_action')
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
    byCohort: { connected_inactive: 0, copied_not_connected: 0, signed_in_dormant: 0 },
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
