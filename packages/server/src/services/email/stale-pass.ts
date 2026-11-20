// spec-635 dec-8 (t-10): the one-off stale pass, run once before onboarding emails resume.
//
// While emails were paused, people kept becoming eligible. Some are now past the point
// where the email makes sense: a "you're two steps away" nudge to someone who signed up
// two months ago is noise. For each such person and email, this writes a lifecycle_sends
// row with status 'skipped_stale'. sendOnce treats any row as "had it", so they never get
// that email, and the record says why.
//
// "Past the useful window" uses the same constants as the send paths, so the two agree:
//   activation.connected_inactive, activation.signed_in_dormant
//                              ACTIVATION_WINDOW_END_DAYS after entering the cohort
//   activation.connect_people  CONNECT_PEOPLE_WINDOW_END_DAYS after signup, for people
//                              who crossed Day 12 after the Connect go-live
// reactivation.dormant has no window: a dormant person is still dormant. verified_milestone
// and welcome are event-driven and are not caught up by a tick.
//
// Idempotent: an existing row (sent, assumed or skipped_stale) is never overwritten.

import { type Db, db } from "../../db/connection.js";
import { evaluateActivationState } from "../activation-cohort.js";
import { ACTIVATION_COMMS_KEY, selectActivationCandidates, windowClosed } from "./activation-drip.js";
import { CONNECT_PEOPLE_COMMS_KEY, CONNECT_PEOPLE_DWELL_DAYS, connectPeopleWindowClosed } from "./connect-people.js";
import { markSkippedStale } from "./lifecycle-sends.js";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export interface StalePassSummary {
  evaluated: number;
  /** New skipped_stale rows written, by comms key. */
  marked: Record<string, number>;
}

export async function runStalePass(
  now: Date = new Date(),
  connectGoLiveAt: Date | null,
  conn: Db = db,
): Promise<StalePassSummary> {
  const summary: StalePassSummary = { evaluated: 0, marked: {} };
  const mark = async (userId: string, key: string) => {
    if (await markSkippedStale(userId, key, conn)) summary.marked[key] = (summary.marked[key] ?? 0) + 1;
  };

  for (const user of await selectActivationCandidates(conn)) {
    summary.evaluated++;
    const { cohort, enteredAt } = await evaluateActivationState(user.id, conn);
    if (cohort && enteredAt && windowClosed(cohort, enteredAt, now)) {
      await mark(user.id, ACTIVATION_COMMS_KEY[cohort]);
    }
    if (connectGoLiveAt && user.createdAt) {
      const crossedAfterGoLive =
        user.createdAt.getTime() >= connectGoLiveAt.getTime() - CONNECT_PEOPLE_DWELL_DAYS * ONE_DAY_MS;
      if (crossedAfterGoLive && connectPeopleWindowClosed(user.createdAt, now)) {
        await mark(user.id, CONNECT_PEOPLE_COMMS_KEY);
      }
    }
  }
  return summary;
}
