// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — POST /api/outcome-events and POST /api/outcome-events/batch (dec-6): a
// server sends one event, or up to OUTCOME_EVENTS_MAX_BATCH, with one call and a secret
// sending key. The contract (shapes, limits, refusal reasons and their statuses) is
// @memex/shared's .ee/outcomes module; this file applies it in this order:
//
//   1. THE KEY, BEFORE THE BODY IS READ (ac-15). `Authorization: Bearer <key>`; a missing,
//      unknown, revoked or expired key is `unknown_key` and a test-result key is
//      `wrong_key_kind` (ac-4), both 401 and neither recorded (no Memex has been proved).
//      Keys that failed in the last minute are refused without a lookup.
//   2. The body's size (`body_too_large`, 413), then JSON and shape (`invalid_body`, 400),
//      then a batch's length (`batch_too_large`, 413).
//   3. The backlog (`backlog_full`, 429): this route's own gate (services/.ee/outcomes/
//      admission.ts), separate from the test-result gate.
//   4. The rate (`rate_limited`, 429) when this Memex's quota for the minute cannot take the
//      whole call: refused whole, so a sender's retry of the 429 loses no event.
//   5. Each event (services/.ee/outcomes/accept.ts).
// Every refusal from step 2 on is recorded against the key's Memex, as an hourly count.
//
// Answers: one event accepted or already counted → 202; one event refused → 422 with its
// reason; a batch that was read → 200 with a result per event; a refused call → the status
// above with { error, reason, detail? }.

import { Hono, type Context } from "hono";
import {
  OUTCOME_EVENTS_BATCH_MAX_BODY_BYTES,
  OUTCOME_EVENTS_MAX_BATCH,
  OUTCOME_EVENT_CALL_REFUSAL_STATUS,
  OUTCOME_EVENT_ITEM_REFUSAL_STATUS,
  OUTCOME_EVENT_MAX_BODY_BYTES,
  type OutcomeEventAcceptedResponse,
  type OutcomeEventBatchResponse,
  type OutcomeEventCallRefusalReason,
  type OutcomeEventRefusedResponse,
} from "@memex/shared";
import { bumpLastUsed } from "../../../services/emission-keys.js";
import { RejectedKeyCache } from "../../../services/admission/rejected-key-cache.js";
import { checkOutcomeSendingKey, type OutcomeSendingKey } from "../../../services/.ee/outcomes/sending-keys.js";
import { outcomeEventsGate } from "../../../services/.ee/outcomes/admission.js";
import { outcomeRateLimiter } from "../../../services/.ee/outcomes/rate-limit.js";
import { acceptOutcomeEvents } from "../../../services/.ee/outcomes/accept.js";
import { recordRefusals } from "../../../services/.ee/outcomes/refusals.js";
import { nudgeOutcomeDrain } from "../../../services/.ee/outcomes/drain.js";

const outcomeEventsRouter = new Hono();

/** Keys refused in the last minute (60 s TTL, bounded), so a bad-key flood costs no reads. */
const rejectedKeys = new RejectedKeyCache();

const CALL_MESSAGES: Record<OutcomeEventCallRefusalReason, string> = {
  unknown_key:
    "A valid sending key is required: send `Authorization: Bearer <key>`. The key may be missing, unknown, revoked or expired; a member of the Memex creates one.",
  wrong_key_kind:
    "This key reports test results and cannot send Outcome events. Use a sending key made for Outcome events.",
  invalid_body: "The body must be JSON of the documented shape.",
  body_too_large: "The body is over the size limit. Send fewer or smaller events per call.",
  batch_too_large: `A batch must carry between 1 and ${OUTCOME_EVENTS_MAX_BATCH} events.`,
  backlog_full:
    "Too many of this Memex's events are waiting to be counted. Send again in a few minutes; nothing you sent in this call was stored.",
  rate_limited:
    "This Memex is over its limit of accepted events per minute. Send again in a minute; nothing you sent in this call was stored.",
};

function refuseCall(c: Context, reason: OutcomeEventCallRefusalReason, detail?: string): Response {
  const body: OutcomeEventRefusedResponse = { error: CALL_MESSAGES[reason], reason, ...(detail ? { detail } : {}) };
  return c.json(body, OUTCOME_EVENT_CALL_REFUSAL_STATUS[reason]);
}

/** Step 1. The key, or the 401 to send. */
async function authenticate(c: Context): Promise<{ ok: true; key: OutcomeSendingKey } | { ok: false; res: Response }> {
  const header = c.req.header("Authorization") ?? "";
  const raw = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!raw || rejectedKeys.isRejected(raw)) return { ok: false, res: refuseCall(c, "unknown_key") };
  const check = await checkOutcomeSendingKey(raw);
  if (!check.ok) {
    rejectedKeys.reject(raw);
    return { ok: false, res: refuseCall(c, check.reason) };
  }
  return { ok: true, key: check.key };
}

/** Steps 2 to 4, for a known key. The parsed body, or the refusal to send (recorded). */
async function readBody(
  c: Context,
  key: OutcomeSendingKey,
  maxBytes: number,
): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const refuse = async (reason: OutcomeEventCallRefusalReason, detail?: string) => {
    await recordRefusals(key.memexId, key.prefix, [{ reason, eventKey: null, detail }]);
    return { ok: false as const, res: refuseCall(c, reason, detail) };
  };
  const declared = Number(c.req.header("Content-Length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return refuse("body_too_large", `The body is ${declared} bytes; the limit is ${maxBytes}.`);
  }
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > maxBytes) {
    return refuse("body_too_large", `The body is ${bytes.byteLength} bytes; the limit is ${maxBytes}.`);
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
  } catch {
    return refuse("invalid_body", "The body is not valid JSON.");
  }
}

/** Steps 3 and 4. null to proceed, or the refusal to send (recorded). */
async function admit(c: Context, key: OutcomeSendingKey, events: number): Promise<Response | null> {
  const admission = await outcomeEventsGate().admit(key.memexId, events);
  if (!admission.ok) {
    await recordRefusals(key.memexId, key.prefix, [{ reason: "backlog_full", eventKey: null, count: events }]);
    return refuseCall(c, "backlog_full");
  }
  // The whole call, not the events past the quota: a sender retries a 429 and passes a
  // per-event refusal, so a batch that cannot fit this minute is refused whole and sent again
  // (its ids make the retry safe). A batch is at most OUTCOME_EVENTS_MAX_BATCH (500), under
  // the per-minute limit (600), so every batch fits in some minute.
  if (outcomeRateLimiter().remaining(key.memexId) < events) {
    await recordRefusals(key.memexId, key.prefix, [{ reason: "rate_limited", eventKey: null, count: events }]);
    return refuseCall(c, "rate_limited");
  }
  return null;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// POST /api/outcome-events — one event.
outcomeEventsRouter.post("/", async (c) => {
  const auth = await authenticate(c);
  if (!auth.ok) return auth.res;
  const key = auth.key;

  const read = await readBody(c, key, OUTCOME_EVENT_MAX_BODY_BYTES);
  if (!read.ok) return read.res;
  if (!isObject(read.body)) {
    await recordRefusals(key.memexId, key.prefix, [{ reason: "invalid_body", eventKey: null }]);
    return refuseCall(c, "invalid_body", "The body must be one event object; send several to /batch.");
  }

  const refused = await admit(c, key, 1);
  if (refused) return refused;

  const result = await acceptOutcomeEvents(key, [read.body]);
  bumpLastUsed(key.id);
  const item = result.results[0]!;
  if (item.status === "refused") {
    if (item.reason === "rate_limited") return refuseCall(c, "rate_limited");
    const body: OutcomeEventRefusedResponse = { error: item.detail ?? item.reason, reason: item.reason, detail: item.detail };
    return c.json(body, OUTCOME_EVENT_ITEM_REFUSAL_STATUS);
  }
  if (item.status === "accepted") nudgeOutcomeDrain();
  const body: OutcomeEventAcceptedResponse = { accepted: true, duplicate: item.status === "duplicate" };
  return c.json(body, 202);
});

// POST /api/outcome-events/batch — 1 to OUTCOME_EVENTS_MAX_BATCH events.
outcomeEventsRouter.post("/batch", async (c) => {
  const auth = await authenticate(c);
  if (!auth.ok) return auth.res;
  const key = auth.key;

  const read = await readBody(c, key, OUTCOME_EVENTS_BATCH_MAX_BODY_BYTES);
  if (!read.ok) return read.res;
  const events = isObject(read.body) ? read.body.events : undefined;
  if (!Array.isArray(events)) {
    await recordRefusals(key.memexId, key.prefix, [{ reason: "invalid_body", eventKey: null }]);
    return refuseCall(c, "invalid_body", "The body must be { \"events\": [ … ] }.");
  }
  if (events.length === 0 || events.length > OUTCOME_EVENTS_MAX_BATCH) {
    const detail = `The batch carries ${events.length} events; send between 1 and ${OUTCOME_EVENTS_MAX_BATCH}.`;
    await recordRefusals(key.memexId, key.prefix, [
      { reason: "batch_too_large", eventKey: null, detail, count: Math.max(events.length, 1) },
    ]);
    return refuseCall(c, "batch_too_large", detail);
  }

  const refused = await admit(c, key, events.length);
  if (refused) return refused;

  const result = await acceptOutcomeEvents(key, events);
  bumpLastUsed(key.id);
  if (result.accepted > 0) nudgeOutcomeDrain();
  const body: OutcomeEventBatchResponse = {
    accepted: result.accepted,
    duplicates: result.duplicates,
    refused: result.refused,
    results: result.results,
  };
  return c.json(body, 200);
});

export { outcomeEventsRouter };
