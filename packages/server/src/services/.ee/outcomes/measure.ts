// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (dec-2; ac-1) — setting a behaviour's measure, and changing its target or
// window. The one write behind the `milestone` tool's `measure` verb (agent/handlers/
// milestones.ts calls it and only renders the result). A behaviour is a milestone AC
// (spec-684 dec-1); the measure is its three columns, measure_event_key, measure_target and
// measure_window_days, with who last set or changed it, when and why.
//
// THE RULES, all checked here so every surface gets the same answer:
//   - A first measure names all three: event key, target and window. An incomplete
//     measure is refused before anything is written (the table's CHECK would refuse it
//     too, as an opaque error; this says which part is missing).
//   - The event key never changes once set (spec-684 dec-4): the counts already stored are
//     counts of that event. Sending the same key again is fine; a different one is refused.
//   - A change of target or window needs a reason, kept with who and when [per std-32].
//     A change that changes nothing is refused, so the record never claims a change.
//   - An event key names one active behaviour in a Memex (milestone_acs_measure_event_key_key),
//     so an event has one row to be counted against. A key another behaviour holds is
//     refused naming that behaviour, before the write, not as a unique-index error.
//   - An archived Outcome, a removed criterion and an absent one are refused as every
//     milestone AC write refuses them (lockMilestone, findMilestoneAc). Any live stage may
//     take a measure: events for a Done Outcome are still counted (t-2's accept rule).
//
// Validation is hoisted above the transaction [per std-53]; the write goes through mutate()
// so open milestone pages update live [per std-8]. Nothing runs after the commit.

import { and, eq, ne } from "drizzle-orm";
import {
  OUTCOME_EVENT_KEY_PATTERN,
  OUTCOME_MEASURE_REASON_MAX,
  OUTCOME_MEASURE_TARGET_MAX,
  OUTCOME_MEASURE_TARGET_MIN,
  OUTCOME_MEASURE_WINDOW_DAYS_MAX,
  OUTCOME_MEASURE_WINDOW_DAYS_MIN,
  type BehaviourMeasure,
} from "@memex/shared";
import { db, runWithMemexId } from "../../../db/connection.js";
import { milestoneAcs } from "../../../db/schema.js";
import { mutate, type Mutated, type RequestCtx } from "../../mutate.js";
import { assertMilestonesEnabled } from "../../milestones/switch.js";
import { cleanAcText, findMilestoneAc } from "../../milestones/ac-write-context.js";
import { lockMilestone, resolveWriteActor } from "../../milestones/write-context.js";
import { ValidationError } from "../../../types/errors.js";

/** What a caller sends. Every field is optional here so the refusals can say what is missing. */
export interface BehaviourMeasureInput {
  eventKey?: unknown;
  target?: unknown;
  windowDays?: unknown;
  reason?: unknown;
}

/** The behaviour after the write: which one, whether it was a first measure, and the measure. */
export interface BehaviourMeasureWritten {
  readonly outcomeId: string;
  readonly outcomeHandle: string;
  readonly handle: string;
  readonly statement: string;
  /** "set": the behaviour had no measure before. "changed": its target or window moved. */
  readonly act: "set" | "changed";
  readonly measure: BehaviourMeasure;
  /** For "changed": the target and window before the change. */
  readonly previous: { readonly target: number; readonly windowDays: number } | null;
}

const WHAT_IT_TAKES =
  "A measure is an event key, a target number of people and a window in days: eventKey, target and windowDays.";

function cleanEventKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || !OUTCOME_EVENT_KEY_PATTERN.test(raw)) {
    throw new ValidationError(
      "eventKey must start with a letter or digit, then letters, digits, dot, underscore, colon or hyphen, at most 128 characters (for example account.created).",
    );
  }
  return raw;
}

function cleanWhole(raw: unknown, field: string, min: number, max: number): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new ValidationError(`${field} must be a whole number from ${min.toLocaleString("en-GB")} to ${max.toLocaleString("en-GB")}.`);
  }
  return raw;
}

/** The input checked against the bounds, before any read [per std-53]. */
function cleanInput(input: BehaviourMeasureInput) {
  return {
    eventKey: cleanEventKey(input.eventKey),
    target: cleanWhole(input.target, "target", OUTCOME_MEASURE_TARGET_MIN, OUTCOME_MEASURE_TARGET_MAX),
    windowDays: cleanWhole(input.windowDays, "windowDays", OUTCOME_MEASURE_WINDOW_DAYS_MIN, OUTCOME_MEASURE_WINDOW_DAYS_MAX),
    reason: cleanAcText(input.reason, "reason", OUTCOME_MEASURE_REASON_MAX),
  };
}

/** The measure columns of a row, as the contract's shape; null when the row has none. */
export function measureOf(row: {
  measureEventKey: string | null;
  measureTarget: number | null;
  measureWindowDays: number | null;
  measureChangedByName: string | null;
  measureChangedAt: Date | null;
  measureChangeReason: string | null;
}): BehaviourMeasure | null {
  if (row.measureEventKey === null || row.measureTarget === null || row.measureWindowDays === null) return null;
  return {
    eventKey: row.measureEventKey,
    target: row.measureTarget,
    windowDays: row.measureWindowDays,
    changedByName: row.measureChangedByName,
    changedAt: row.measureChangedAt ? new Date(row.measureChangedAt).toISOString() : null,
    changeReason: row.measureChangeReason,
  };
}

/**
 * Give milestone `outcomeHandle`'s criterion ac-`seq` a measure, or change its target or
 * window. See the header for every rule.
 */
export async function setBehaviourMeasure(
  ctx: RequestCtx,
  memexId: string,
  outcomeHandle: string,
  seq: number,
  input: BehaviourMeasureInput,
): Promise<Mutated<BehaviourMeasureWritten>> {
  const asked = cleanInput(input);
  if (asked.eventKey === null && asked.target === null && asked.windowDays === null) {
    throw new ValidationError(`Nothing to set. ${WHAT_IT_TAKES}`);
  }
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      (w: BehaviourMeasureWritten) => ({
        memexId,
        docId: w.outcomeId,
        entity: "milestone_ac",
        action: "updated",
        payload: { milestone: w.outcomeHandle, ac: w.handle, measure: w.act },
      }),
      () =>
        db.transaction(async (tx): Promise<BehaviourMeasureWritten> => {
          const m = await lockMilestone(tx, memexId, outcomeHandle);
          const current = await findMilestoneAc(tx, memexId, m, seq);
          const had = measureOf(current);
          const handle = `ac-${current.seq}`;

          let next: { eventKey: string; target: number; windowDays: number };
          if (had === null) {
            const missing = [
              asked.eventKey === null ? "eventKey" : null,
              asked.target === null ? "target" : null,
              asked.windowDays === null ? "windowDays" : null,
            ].filter((f): f is string => f !== null);
            if (missing.length > 0) {
              throw new ValidationError(
                `${handle} on ${m.handle} has no measure yet, so all three parts are needed; missing: ${missing.join(", ")}. ${WHAT_IT_TAKES}`,
              );
            }
            next = { eventKey: asked.eventKey!, target: asked.target!, windowDays: asked.windowDays! };
            const [holder] = await tx
              .select({ seq: milestoneAcs.seq, milestoneId: milestoneAcs.milestoneId })
              .from(milestoneAcs)
              .where(
                and(
                  eq(milestoneAcs.memexId, memexId),
                  eq(milestoneAcs.measureEventKey, next.eventKey),
                  eq(milestoneAcs.status, "active"),
                  ne(milestoneAcs.id, current.id),
                ),
              )
              .limit(1);
            if (holder) {
              const where = holder.milestoneId === m.id ? `ac-${holder.seq} on ${m.handle}` : `another behaviour in this Memex (ac-${holder.seq} of another Outcome)`;
              throw new ValidationError(
                `The event key ${next.eventKey} is already measured by ${where}. One event key counts for one behaviour in a Memex: choose another key.`,
              );
            }
          } else {
            if (asked.eventKey !== null && asked.eventKey !== had.eventKey) {
              throw new ValidationError(
                `${handle} on ${m.handle} already counts ${had.eventKey}, and an event key cannot change once set: the counts stored so far are counts of that event. Change only target or windowDays.`,
              );
            }
            next = {
              eventKey: had.eventKey,
              target: asked.target ?? had.target,
              windowDays: asked.windowDays ?? had.windowDays,
            };
            if (next.target === had.target && next.windowDays === had.windowDays) {
              throw new ValidationError(
                `${handle} on ${m.handle} already has target ${had.target} in ${had.windowDays} days, so there is nothing to change.`,
              );
            }
            if (asked.reason === null) {
              throw new ValidationError(
                `Changing the target or window of ${handle} on ${m.handle} needs a reason, kept on its record with your name.`,
              );
            }
          }

          const now = new Date();
          const [row] = await tx
            .update(milestoneAcs)
            .set({
              measureEventKey: next.eventKey,
              measureTarget: next.target,
              measureWindowDays: next.windowDays,
              measureChangedAt: now,
              measureChangedByUserId: actor.actorUserId,
              measureChangedByName: actor.actorName,
              measureChangeReason: asked.reason,
              updatedAt: now,
              ...actor,
            })
            .where(and(eq(milestoneAcs.id, current.id), eq(milestoneAcs.memexId, memexId)))
            .returning();
          return {
            outcomeId: m.id,
            outcomeHandle: m.handle,
            handle,
            statement: row.statement,
            act: had === null ? "set" : "changed",
            measure: measureOf(row)!,
            previous: had === null ? null : { target: had.target, windowDays: had.windowDays },
          };
        }),
    );
  });
}
