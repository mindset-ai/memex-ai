// spec-665 t-3 (dec-4) — the admission gate, on the request path.
//
// TWO PIECES, AT TWO PLACES, because the rule now needs to know WHICH Memex:
//
//   `emissionAdmission` — middleware, registered in `app.ts` ahead of `memexResolver` on
//     `/api/test-events/*`. It only stamps the mode marker (spec-525 dec-5 / ac-20) on
//     every response, so the post-deploy smoke can prove the gate is mounted and running
//     in the intended mode with an unauthenticated probe. It does no database work.
//
//   `refuseOverBacklog` — called by the ingest routes AFTER the emission key is verified,
//     with the key's memex id. The backlog mark is per Memex (spec-665 ac-15), and the
//     verified key is the only trustworthy source of that id; deciding before
//     authentication would mean trusting a caller-supplied ac_uid prefix. Under
//     accept-and-queue a request is cheap, so the spec-525 constraint that the gate must
//     decide with zero SQL no longer holds — and the negative key cache (routes/
//     test-events.ts) keeps bad-key floods off the database instead.

import type { Context, MiddlewareHandler, Next } from "hono";
import {
  EmissionGate,
  resolveBacklogMark,
  resolveGateMode,
  EMISSION_GATE_HEADER,
} from "../services/admission/emission-gate.js";
import { boundedPendingDepth } from "../services/admission/pending-depth.js";

// Re-exported for callers already importing it from here. It LIVES in the gate module
// because the post-deploy smoke must not import this file (it reaches db/connection).
export { EMISSION_GATE_HEADER };
import { recordEmissionShed } from "../observability/otel/index.js";
import { logEmissionShed } from "../observability/emission-shed-log.js";

/**
 * The process-wide gate, built on first use so the mode and mark are read from the
 * environment in force at first request rather than at module load.
 */
let gate: EmissionGate | null = null;

/** The gate this process is using, building it on first use. */
export function emissionGate(): EmissionGate {
  if (!gate) {
    const mark = resolveBacklogMark();
    gate = new EmissionGate({
      mark,
      mode: resolveGateMode(),
      // THE SEAM. The default counts `summary_pending` rows directly; when spec-665's
      // queue work exports its own per-Memex pending-depth function, pass it here.
      depthOf: boundedPendingDepth(mark),
      // Two instruments, as spec-525 t-11 established: the OTEL counter is the alertable
      // one (a no-op until an OTLP endpoint exists), the JSON log line is the readable
      // one Cloud Logging aggregates across instances — what the mark is set from.
      onShed: (report) => {
        recordEmissionShed(report.events, { cause: report.cause });
        logEmissionShed(report);
      },
      onLookupError: (err, memexId) => {
        // Fail open, never silently (std-50 / std-53): the original error object.
        console.error("[emission-gate] pending-depth lookup failed; admitting", {
          memexId,
          err,
        });
      },
    });
  }
  return gate;
}

/** Swap the gate, or reset it to the environment-derived default with `null`. Test seam. */
export function __setEmissionGateForTest(next: EmissionGate | null): void {
  gate = next;
}

/** Stamp the effective mode on every `/api/test-events` response (spec-525 ac-20). */
export const emissionAdmission: MiddlewareHandler = async (
  c: Context,
  next: Next,
) => {
  c.header(EMISSION_GATE_HEADER, emissionGate().mode);
  await next();
};

/**
 * Apply the backlog mark for an authenticated request. Returns the 429 response to send,
 * or null to proceed. `events` is the number of emissions the request carries.
 */
export async function refuseOverBacklog(
  c: Context,
  memexId: string,
  events: number,
): Promise<Response | null> {
  const admission = await emissionGate().admit(memexId, events);
  if (admission.ok) return null;
  return c.json(
    {
      error: "too_many_requests",
      message:
        "This Memex has a large backlog of test events still being applied, so new " +
        "emissions are being refused until it drains. This is not a failure of your test " +
        "run — the emitter drops a 429 by contract and never retries. The acceptance " +
        "criteria keep their previous status until the next run.",
    },
    429,
  );
}
