// POST /api/test-events — receives test pass/fail emissions from tests in the
// codebase tagged with an AC reference (canonical ref).
//
// ── Identity gate: per-memex emission key only (spec-90 dec-7, A1) ─────────
// There is NO server-owned-namespace guard. The b-90 Fix-4 design compared the
// ref's namespace to a MEMEX_OWN_NAMESPACE scalar — but memex.ai is multi-tenant
// (it serves every customer namespace, not just mindset-prod), so that scalar is
// the wrong identity key and rejected legitimately-keyed customer tenants
// (e.g. agent-craft) outright. The genuine safety check is spec-129's per-memex
// emission-key match: the bearer key must authorise the exact memex named in the
// ref (resolveMemexId(namespace, slug) == emissionKey.memexId). That proves the
// caller owns the target workspace regardless of namespace, so it is sufficient
// on its own. MEMEX_OWN_NAMESPACE and the wrong-namespace / fail-closed branches
// are removed.
//
// Payload (JSON body):
//   subject_ref      the verifiable-subject canonical ref — an AC ref OR a
//                    standard-clause ref (spec-151 dec-3). The neutral name.
//   ac_uid           LEGACY alias for subject_ref, still accepted (deprecated over
//                    a @memex-ai-ac/vitest version window). Exactly one of
//                    subject_ref / ac_uid is required; subject_ref wins if both sent.
//   status           required, one of 'pass' | 'fail' | 'error'
//   test_identifier  optional, text (typically file path + function name)
//   duration_ms      optional, integer
//   commit_sha       optional, text (the git SHA the test ran against). When
//                    absent, filled from metadata.commit (spec-528 dec-1 —
//                    note the name difference: `commit`, not `commit_sha`).
//   run_id           optional, text (groups events from one CI run). When
//                    absent, filled from metadata.run_id (spec-528 dec-1).
//                    Unlike actor below, these two ARE promoted from metadata:
//                    they have no competing top-level value, so the fallback
//                    overrides nothing and fills a column that would otherwise
//                    stay NULL for every client that has not upgraded.
//   actor            optional, text (spec-115 dec-6, spec-122) — WHO ran
//                    the test. Top-level sibling of hidden/metadata. The
//                    helper auto-populates from env vars; consumers can
//                    post explicitly. A metadata.actor key (legacy
//                    hand-rolled wire format) is stored opaquely as
//                    metadata but is NOT promoted into this column.
//   hidden           DEPRECATED (spec-358) — accepted for backward
//                    compatibility but NO LONGER HONOURED. An old / hand-rolled
//                    emitter may still send it (any value); it is silently
//                    ignored and the event is always stored as a counting
//                    result. No inbound value can keep a new result off the
//                    badge. (Historical hidden=true rows are frozen, untouched.)
//   metadata         optional, object<string,string> (spec-115 v0.1.0) —
//                    extensible context bag, surfaced in the UI tooltip.
//                    Server-side caps: 4KB total, 32 keys, 256 chars per
//                    value. Oversized keys are dropped, listed in the
//                    X-Memex-Warning response header; pass/fail still lands.
//
// spec-665 (dec-3): ACCEPT-AND-QUEUE. The request validates, writes, and returns; the row
// is stored `summary_pending` and the drain worker (services/test-event-drain.ts) applies
// its AC summary, roll-up, first-verified, auto-resolve and milestone side effects shortly
// after. The contract is unchanged apart from an added `queued: true`.
//
// Response: 201 with the inserted row id and timestamp (and queued: true) on success;
//           201 with X-Memex-Warning header when metadata keys were dropped;
//           400 with reason on bad payload;
//           401 when the emission key is missing/invalid or does not authorise
//               the memex named in ac_uid (spec-129).
//
// Also logs every received event to stdout so observers can watch the
// stream during deploys and incident triage.
//
// ── Batch ingest: POST /api/test-events/batch (spec-489 G1) ────────────────
// Ingests MANY emissions in ONE authenticated request so a CI suite that tags N
// tests no longer fires N per-test POSTs (each taking a DB-pool slot) — it sends
// ~one request per test FILE instead. Body: { events: [ <same shape as above>,
// … ] } (1..MAX_BATCH_EVENTS). Auth is once per batch (the same Bearer key);
// each event is still independently memex-matched + spec-scope-gated, so a batch
// cannot write across a Memex boundary. Partial failure is non-fatal: bad events
// are reported per-index and the good ones still land. Response: 200 with
// { accepted, rejected, results: [{ index, ok, id?, status?, error? }] }. The
// single-event route above is unchanged and remains the documented protocol for
// hand-rolled emitters.

import { Hono } from "hono";
import { db } from "../db/connection.js";
import { testEvents } from "../db/schema.js";
import { runWithMemexId } from "../db/connection.js";
import {
  verifyEmissionKey,
  bumpLastUsed,
  resolveMemexId,
} from "../services/emission-keys.js";
import { mutate } from "../services/mutate.js";
// spec-665: everything after the insert — summary, roll-up, first-verified, auto-resolve,
// the verified-milestone email, the first-AC-verified ladder — lives in the drain worker.
import { nudgeIngestWorker } from "../services/test-event-drain.js";
// spec-533 t-2 (ac-19): the batching ratio is counted here, at ingest, because
// `test_events` cannot answer it — retention is by COUNT per (subject_ref,
// test_identifier) and no column records the route (dec-3 / dec-4).
import { recordEmissionAccepted } from "../observability/otel/index.js";
// spec-533 t-3 (dec-2/dec-3): the staleness advisory. It rides THIS route only —
// the batch route below sets no header at all, which is what makes "clients that
// already batch hear nothing" structural rather than a check anyone maintains.
import {
  STALENESS_ADVISORY,
  shouldAdvise,
  composeWarning,
} from "../services/emission-advisory.js";
import type { ChangeEntity } from "../services/bus.js";
// spec-665 t-3 (dec-4): the per-Memex backlog mark, applied after the key is verified.
import { refuseOverBacklog } from "../middleware/emission-admission.js";
import { RejectedKeyCache } from "../services/admission/rejected-key-cache.js";

const testEventsRouter = new Hono();

// spec-156 ac-16: the bus entity for an accepted CI test-event ingestion. The
// canonical ChangeEntity union lives in services/bus.ts (owned elsewhere this
// wave); rather than edit that file, we define the literal here and narrow it to
// ChangeEntity at the single emit site. When bus.ts gains a first-class
// "test_event" member this cast can be dropped. The SSE consumers that drive the
// AC-health surfaces (SpecList chips, Spec page counts) filter the per-Memex
// /events stream by memexId only, so emitting on the resolved memex is enough to
// trigger their refetch — no docId is required.
const TEST_EVENT_ENTITY = "test_event" as ChangeEntity;

interface TestEventBody {
  ac_uid?: unknown;
  // spec-151 dec-3: the neutral name for the verifiable-subject ref (AC ref OR
  // standard-clause ref). Dual-accepted alongside the legacy `ac_uid` field.
  subject_ref?: unknown;
  status?: unknown;
  test_identifier?: unknown;
  duration_ms?: unknown;
  commit_sha?: unknown;
  run_id?: unknown;
  actor?: unknown;
  hidden?: unknown;
  metadata?: unknown;
}

const VALID_STATUSES = new Set(["pass", "fail", "error"]);

// spec-115 dec-2: wire-format size caps for the metadata bag. Generous-by-
// default because tightening post-publish is breaking; loosening is not.
// Match the values documented in the package README and the ac-emission
// guidance topic.
export const META_MAX_TOTAL_BYTES = 4096;
export const META_MAX_KEYS = 32;
export const META_MAX_VALUE_CHARS = 256;

interface MetaValidationResult {
  metadata: Record<string, string>;
  dropped: string[];
}

// spec-115 dec-3: oversized metadata is dropped key-by-key, not truncated
// mid-string and not rejected wholesale. The verification signal (pass/fail
// status) is too important to lose to a metadata problem. Drops are named
// in the X-Memex-Warning response header so callers can fix their emitter
// without their dashboard going dark in the meantime.
//
// Drop policy: per-value cap is hard (>256 chars → drop key). For the
// key-count and total-bytes caps, drop the largest-value entries first.
// That preserves small contextual keys (actor, branch, commit) and sheds
// the bulky ones, which is usually what the user wants.
export function validateMetadata(
  input: Record<string, unknown>,
): MetaValidationResult {
  const dropped: string[] = [];

  let entries: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== "string" || value.length > META_MAX_VALUE_CHARS) {
      dropped.push(key);
      continue;
    }
    entries.push([key, value]);
  }

  const isOverCap = (e: Array<[string, string]>): boolean => {
    if (e.length > META_MAX_KEYS) return true;
    if (e.length === 0) return false;
    return (
      JSON.stringify(Object.fromEntries(e)).length > META_MAX_TOTAL_BYTES
    );
  };

  while (isOverCap(entries)) {
    entries.sort(([, a], [, b]) => b.length - a.length);
    const removed = entries.shift();
    if (!removed) break;
    dropped.push(removed[0]);
  }

  return { metadata: Object.fromEntries(entries), dropped };
}

function namespaceFromAcUid(subjectRef: string): string {
  const slashIdx = subjectRef.indexOf("/");
  return slashIdx > 0 ? subjectRef.slice(0, slashIdx) : "";
}

// Second path segment of an ac_uid (`<namespace>/<memex>/specs/...`). Used to confirm
// the authenticated key authorises the Memex named in the ref (spec-129 ac-10).
function memexSlugFromAcUid(subjectRef: string): string {
  const parts = subjectRef.split("/");
  return parts.length >= 2 ? parts[1]! : "";
}

// spec-234: the Spec handle from an ac_uid (`<namespace>/<memex>/specs/<spec-N>/acs/<ac-M>`).
// Used to enforce a spec-scoped (ephemeral / agent) key's scope. Returns "" when the ref
// isn't a `/specs/…` AC ref — a scoped key then matches nothing and is rejected, which is
// the safe default.
function specHandleFromAcUid(subjectRef: string): string {
  const parts = subjectRef.split("/");
  return parts.length >= 4 && parts[2] === "specs" ? parts[3]! : "";
}

// spec-590 dec-10 (ac-26): `<namespace>/<memex>/milestones/…` — a milestone or one of its
// ACs. The third segment is the doc type in the ref grammar [per std-10]. Compared
// case-insensitively: ingestion does not enforce the grammar's case, so `Milestones/…`
// would otherwise slip past as a ref the canonical form names (t-21 review).
function isMilestoneSubjectRef(subjectRef: string): boolean {
  return subjectRef.split("/")[2]?.toLowerCase() === "milestones";
}

const MILESTONE_REF_REFUSAL =
  "Milestone ACs are signed off by people on the milestone page and take no test events. " +
  "Tag the test to an AC on one of the milestone's Specs instead " +
  "(<namespace>/<memex>/specs/spec-N/acs/ac-M).";

// spec-489 G1: the maximum number of events one POST /batch may carry. Bounds
// the memory + DB work a single request can trigger so a batch cannot be used
// to exhaust an instance (std-39 — reason about cost/growth, not just
// correctness). A green CI file rarely tags more than a few dozen tests; 500 is
// generous headroom. An oversized batch is a hard 400, never a silent truncation.
export const MAX_BATCH_EVENTS = 500;

// spec-665 t-1: one accepted event, validated and shaped into the row the request's single
// multi-row INSERT writes.
type AcceptedRow = typeof testEvents.$inferInsert & { memexId: string; subjectRef: string };

// spec-489 G1: the outcome of validating ONE event. Returned as data (not an HTTP
// response) so the single-event route and the batch route can each shape their
// own response from the same processing. On success `droppedKeys` names any
// metadata keys shed by the size caps (surfaced as a header on POST /, and
// inline per-event on POST /batch). spec-665: success now carries the row to insert
// rather than an inserted id — the insert is one statement for the whole request.
type ValidateResult =
  | { ok: true; row: AcceptedRow; status: string; droppedKeys: string[] }
  | { ok: false; code: 400 | 401; body: { error: string; message?: string } };

type VerifiedEmissionKey = NonNullable<Awaited<ReturnType<typeof verifyEmissionKey>>>;

/** spec-665 t-3: recently-rejected emission keys (60 s TTL, bounded). Process-wide. */
const rejectedKeys = new RejectedKeyCache();

// spec-489 G1: authenticate the emission key from the Authorization: Bearer
// header ONLY (spec-129 ac-8), BEFORE any payload work (ac-9). Shared by the
// single-event and batch routes so both gate identically. Returns the verified
// key, or the exact 401 body callers should return.
async function authenticateEmission(
  authHeader: string,
): Promise<
  | { ok: true; key: VerifiedEmissionKey }
  | { ok: false; body: { error: string; message: string } }
> {
  const rawKey = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : "";
  // spec-665 t-3: a key that failed verification in the last minute is refused without a
  // second lookup. Only failures are remembered, so revocation is exactly as fast as before.
  let key: VerifiedEmissionKey | null = null;
  if (rawKey && !rejectedKeys.isRejected(rawKey)) {
    key = await verifyEmissionKey(rawKey);
    if (!key) rejectedKeys.reject(rawKey);
  }
  // spec-692 ac-4: a key for sending Outcome events cannot report test results. Refused
  // like any other key this route does not accept, and remembered the same way.
  if (key && key.kind === "outcome_events") {
    rejectedKeys.reject(rawKey);
    return {
      ok: false,
      body: {
        error: "unauthorized",
        message:
          "This key is for sending Outcome events (/api/outcome-events), not test results. " +
          "Use an emission key from Memex settings (Emission Keys), or call the " +
          "`provision_ac_emission` MCP tool if you are a coding agent.",
      },
    };
  }
  if (!key) {
    // spec-333 ac-6: verifyEmissionKey returns null for a missing, invalid, OR expired key
    // alike. Give ONE remedy that fits all three (no expiry oracle, per spec-333's Architecture
    // & Security section): a coding agent re-provisions over MCP; CI uses a human-minted key.
    return {
      ok: false,
      body: {
        error: "unauthorized",
        message:
          "A valid emission key is required (it may be missing, invalid, or expired). " +
          "If you are a coding agent, call the `provision_ac_emission` MCP tool with the " +
          "Spec you're working on to mint a fresh key, set it as MEMEX_EMIT_KEY in your " +
          "test environment, and re-run. For CI, a human mints a long-lived key in Memex " +
          "settings (Emission Keys) and stores it as the MEMEX_EMIT_KEY secret; the helper " +
          "attaches it as `Authorization: Bearer <key>`.",
      },
    };
  }
  return { ok: true, key };
}

// spec-489 G1: the per-event validation, shared by POST / and POST /batch so the
// single-event and the batched routes share ONE code path. A batched event
// therefore produces a byte-identical stored row to a one-per-POST event (ac-5:
// batching changes only how events travel, never what they mean).
//
// spec-665 t-1 (dec-3): this is now ALL the per-event work the request does — shape,
// subject_ref, status, metadata caps, the key→Memex match (memoised per batch) and the
// ephemeral-key Spec scope. None of it issues a per-event statement. The write is one
// INSERT for the whole request (insertAcceptedEvents), and everything after it is the
// drain worker's.
//
// Authentication is NOT performed here — the caller verifies the emission key
// ONCE (authenticateEmission) and passes the resolved key in. Every event is
// still independently memex-matched (spec-129 ac-10) and spec-scope-gated
// (spec-234 ac-11) against that one key, so batching adds NO new way to write
// across a Memex boundary (ac-5). A per-event failure is returned as data; the
// batch caller keeps the good events (partial-failure) rather than discarding
// the whole batch.
/**
 * spec-520 t-5 (ac-29): per-BATCH scratch space, threaded in by the /batch route.
 *
 * ⚠ `resolveMemo` is keyed on each event's OWN parsed `<namespace>/<memex>` pair, and that
 * is the whole safety property — NOT a single resolved id reused for the batch. See the
 * note at the resolve site below before changing anything here.
 */
interface BatchScope {
  /** `${namespace}/${memexSlug}` -> resolved memex id (or null when it does not resolve). */
  resolveMemo: Map<string, string | null>;
}

async function validateEvent(
  emissionKey: VerifiedEmissionKey,
  rawBody: unknown,
  scope?: BatchScope,
): Promise<ValidateResult> {
  if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
    return { ok: false, code: 400, body: { error: "event must be a JSON object" } };
  }
  const body = rawBody as TestEventBody;

  // spec-151 dec-3: dual-accept the neutral `subject_ref` field and the legacy
  // `ac_uid` wire field, mapping BOTH to the subject_ref column. `subject_ref`
  // wins when both are present; an old emitter sending only `ac_uid` still lands
  // (ac-10), and the same ref sent under either field produces an identical row
  // (ac-11). Deprecation of `ac_uid` rides a @memex-ai-ac/vitest version window.
  const subjectRefValue =
    typeof body.subject_ref === "string" && body.subject_ref.length > 0
      ? body.subject_ref
      : body.ac_uid;
  if (typeof subjectRefValue !== "string" || subjectRefValue.length === 0) {
    return {
      ok: false,
      code: 400,
      body: { error: "subject_ref (or legacy ac_uid) is required (string)" },
    };
  }
  if (typeof body.status !== "string" || !VALID_STATUSES.has(body.status)) {
    return {
      ok: false,
      code: 400,
      body: { error: "status is required and must be one of pass|fail|error" },
    };
  }
  if (body.test_identifier !== undefined && typeof body.test_identifier !== "string") {
    return { ok: false, code: 400, body: { error: "test_identifier must be a string when provided" } };
  }
  if (body.duration_ms !== undefined && typeof body.duration_ms !== "number") {
    return { ok: false, code: 400, body: { error: "duration_ms must be a number when provided" } };
  }
  if (body.commit_sha !== undefined && typeof body.commit_sha !== "string") {
    return { ok: false, code: 400, body: { error: "commit_sha must be a string when provided" } };
  }
  if (body.run_id !== undefined && typeof body.run_id !== "string") {
    return { ok: false, code: 400, body: { error: "run_id must be a string when provided" } };
  }
  if (body.actor !== undefined && typeof body.actor !== "string") {
    return { ok: false, code: 400, body: { error: "actor must be a string when provided" } };
  }
  // spec-358 (dec-3, ac-1/ac-11): the inbound `hidden` field is no longer
  // honoured. We still accept it for backward compatibility — an old /
  // hand-rolled emitter that sends it (any value, boolean or not) gets a
  // normal 201, never a 400 — but it is silently ignored. The stored row is
  // always a counting result (hidden=false below), so no emitter can keep a
  // NEW result off the badge (ac-2). Historical hidden=true rows are frozen
  // and untouched (dec-2/dec-5); the readers that exclude them are kept.
  if (
    body.metadata !== undefined &&
    (typeof body.metadata !== "object" ||
      body.metadata === null ||
      Array.isArray(body.metadata))
  ) {
    return { ok: false, code: 400, body: { error: "metadata must be an object when provided" } };
  }

  // spec-590 dec-10 (ac-26): a milestone ref (the milestone, or one of its ACs) takes no
  // test events. Milestone ACs are business acceptance that people sign off; stored, an
  // event would surface on the Insights AC charts (acVerification rolls up by the
  // `<ns>/<mx>/` prefix, acsOverTime reads ac_first_verified), which ac-26 forbids. Read
  // from the ref's shape alone, before the Memex is resolved, so the refusal says nothing
  // about any Memex; and before the Spec-scope gate, so an agent's scoped key hears this
  // remedy rather than a scope mismatch naming no Spec.
  if (isMilestoneSubjectRef(subjectRefValue)) {
    return { ok: false, code: 400, body: { error: "milestone_ref", message: MILESTONE_REF_REFUSAL } };
  }

  // spec-90 dec-7 (A1): no server-owned-namespace guard. The ref's namespace is
  // parsed only to resolve the target memex for the emission-key match below —
  // it is NOT compared against any server identity. memex.ai is multi-tenant, so
  // a cross-namespace ref from a legitimately-keyed tenant is expected and valid.
  const refNamespace = namespaceFromAcUid(subjectRefValue);

  // Authorization (spec-129 ac-10): a key only authorises emissions for its OWN Memex.
  // Resolve the memex named by the ref (<namespace>/<memex>/…) and confirm it matches the
  // authenticated key's memexId. This blocks cross-tenant tampering even with a valid key
  // for a different Memex.
  //
  // spec-520 t-5 (ac-29): MEMOISED PER EVENT, NEVER HOISTED. This is s-2 Trap 1, the
  // sharpest hazard in the Spec, and the natural optimisation is the dangerous one.
  //
  // The memo key is THIS EVENT'S OWN parsed (namespace, memex) pair, so a batch naming two
  // Memexes gets two entries and the comparison below still does real work. Hoisting the
  // resolve out of the loop — resolving once and reusing it — silently turns the check into
  // `emissionKey.memexId === emissionKey.memexId`, which is trivially true, and lets a valid
  // key for Memex A write events into Memex B. The /batch endpoint accepts arbitrary
  // per-event subject_refs and the CALLER controls every one of them.
  //
  // There is no database backstop behind this: test_events, test_event_latest and
  // ac_first_verified carry no RLS on this path (spec-398 ac-10 asserted their absence;
  // spec-399 is unbuilt). An application-layer mistake here IS the tenant-isolation failure.
  //
  // batch-tenant-boundary.integration.test.ts posts one batch naming two Memexes and was
  // confirmed to FAIL against the hoisted form — 2 of its 3 cases. The third, a
  // single-tenant batch, passes either way, which is exactly why the mixed case is the one
  // that has to exist.
  const memexSlug = memexSlugFromAcUid(subjectRefValue);
  const memoKey = `${refNamespace}/${memexSlug}`;
  let targetMemexId: string | null;
  if (scope?.resolveMemo.has(memoKey)) {
    targetMemexId = scope.resolveMemo.get(memoKey) ?? null;
  } else {
    targetMemexId = await resolveMemexId(refNamespace, memexSlug);
    scope?.resolveMemo.set(memoKey, targetMemexId);
  }
  if (!targetMemexId || targetMemexId !== emissionKey.memexId) {
    return {
      ok: false,
      code: 401,
      body: {
        error: "unauthorized",
        message:
          "This emission key does not authorise the Memex named in the subject ref. A key only " +
          "works for the Memex it was generated in.",
      },
    };
  }

  // Spec-scope gate (spec-234 ac-11): an ephemeral / agent key carries a
  // scoped_spec_handle and may emit ONLY for ACs of that one Spec — so an in-progress
  // agent test run can't flip the verification bar of any other Spec on the shared
  // board. A permanent (CI) key has a NULL handle and keeps whole-memex authorisation,
  // so spec-129 keys are unaffected.
  if (
    emissionKey.scopedSpecHandle &&
    emissionKey.scopedSpecHandle !== specHandleFromAcUid(subjectRefValue)
  ) {
    // spec-333 ac-7: name BOTH the key's scoped Spec and the target Spec, and hand a coding
    // agent the exact provision_ac_emission call to get a key for the Spec it's actually
    // emitting for. The route already holds both handles, so the breadcrumb is precise.
    const targetSpecHandle = specHandleFromAcUid(subjectRefValue);
    const targetSpecRef = `${refNamespace}/${memexSlugFromAcUid(subjectRefValue)}/specs/${targetSpecHandle}`;
    return {
      ok: false,
      code: 401,
      body: {
        error: "unauthorized",
        message:
          `This emission key is scoped to Spec ${emissionKey.scopedSpecHandle} and cannot ` +
          `emit for Spec ${targetSpecHandle}. If you are a coding agent, call the ` +
          `\`provision_ac_emission\` MCP tool with ref ${targetSpecRef} to mint a key for ` +
          `that Spec, set it as MEMEX_EMIT_KEY, and re-run.`,
      },
    };
  }

  // spec-115 dec-2 / dec-3: validate metadata size caps and drop offending
  // keys server-side. The helper itself transmits caller-provided metadata
  // unmodified (ac-12); validation lives here so the protocol shape is
  // consistent regardless of which framework adapter (vitest/jest/pytest)
  // produced the emission.
  //
  // spec-528 t-3 (ac-3): `run_id`, `commit`, `branch` and `run_url` are stored
  // here AND — for the first two — promoted into columns below. That duplication
  // is load-bearing, not tidy-up debt: external readers learned to query
  // `metadata->>'run_id'` during the months the columns were empty, and `branch`
  // / `run_url` have no column at all. Do not prune these keys.
  let metadataForStorage: Record<string, string> | null = null;
  let droppedKeys: string[] = [];
  if (body.metadata !== undefined) {
    const result = validateMetadata(body.metadata as Record<string, unknown>);
    droppedKeys = result.dropped;
    metadataForStorage =
      Object.keys(result.metadata).length > 0 ? result.metadata : null;
  }

  // Capture the validated/narrowed fields into one row, ready for the batch's single
  // multi-row INSERT (spec-665 t-1).
  const row: AcceptedRow = {
    subjectRef: subjectRefValue,
    // spec-398 dec-4 (ac-8): stamp tenancy at write from the Memex the emission
    // key already resolved + authorised above — no read-time ac_uid parsing.
    memexId: targetMemexId,
    status: body.status,
    testIdentifier: (body.test_identifier as string | undefined) ?? null,
    durationMs: (body.duration_ms as number | undefined) ?? null,
    // spec-528 dec-1: fill from `metadata` as a FALLBACK, never an override —
    // top-level wins whenever present; the metadata copy fills in only when the
    // top-level field is absent. Do NOT "simplify" the two sources into one: the
    // duplication is deliberate. The emitter has always collected these values
    // (packages/ac-emit-vitest/src/metadata.ts) and filed them under `metadata`,
    // so every client that has not upgraded — and every hand-rolled emitter —
    // becomes attributable on this deploy alone, with nothing to install (ac-2).
    //
    // Note the name difference across the boundary: the wire field is
    // `commit_sha`, the metadata key the emitter writes is `commit`.
    //
    // The precedence direction is dec-1's adopted READING of [per std-32] cl-20
    // — that cl-20 states a precedence rule (a top-level value must win over a
    // metadata copy) rather than a blanket ban on promotion. cl-20 is written
    // about `actor`, which unlike `run_id` does have a competing top-level value
    // and feeds a server-side identity resolver (spec-122 dec-8). If the owner of
    // std-32 reads cl-20 as a general prohibition, dec-1 needs revisiting.
    //
    // Read from the validated/narrowed metadata, not the raw body: the size and
    // shape caps (spec-115 dec-2/dec-3) have already been applied there, and
    // re-reading the raw bag would bypass them.
    commitSha:
      (body.commit_sha as string | undefined) ?? metadataForStorage?.commit ?? null,
    runId: (body.run_id as string | undefined) ?? metadataForStorage?.run_id ?? null,
    // spec-115 dec-6: actor is the top-level field. A metadata.actor key (if
    // present in a hand-rolled payload) is stored opaquely as metadata but
    // is NOT promoted into this column. The canonical actor is the top-level.
    actor: (body.actor as string | undefined) ?? null,
    // spec-358: every ingested result counts. The inbound `hidden` field is
    // ignored — the row is always stored as a counting result. The column is
    // retained (dec-2) and write-frozen at false on this path.
    hidden: false,
    metadata: metadataForStorage,
    // spec-665 dec-1: the row IS the queue entry. The drain worker
    // (services/test-event-drain.ts) applies its summary, roll-up and first-verified and
    // clears this flag in one transaction.
    summaryPending: true,
    // spec-665: the key's owner, stamped at write [per std-32]. The worker attributes the
    // verified-milestone email and the first-AC-verified ladder to them, as this route
    // did when it held the key itself (spec-453 dec-4, spec-632 dec-4).
    emissionKeyUserId: emissionKey.createdByUserId ?? null,
  };

  return { ok: true, row, status: body.status, droppedKeys };
}

/**
 * spec-665 t-1 (ac-7): write every accepted event of one request with ONE multi-row INSERT,
 * each row marked pending. This is the whole of the request's per-event database work now:
 * the AC summary, the roll-up, first-verified, issue auto-resolve, the verified-milestone
 * email and the first-AC-verified ladder all run in the drain worker (dec-3).
 *
 * Every row here belongs to ONE Memex: validateEvent accepts an event only when the Memex its
 * ref names IS the key's Memex, and one request carries one key.
 *
 * std-8: the insert goes through mutate(), which emits ONE `test_event.created` frame for the
 * request (it emitted one per event before). The worker emits another when the results are
 * applied, which is the frame that moves an AC's verdict on an open board.
 *
 * The write runs inside the Memex's tenant context [per std-36] (spec-520 issue-8): nothing
 * written here carries RLS today, and the wrap means a write added later inherits the context
 * instead of having to remember it.
 */
async function insertAcceptedEvents(
  memexId: string,
  rows: AcceptedRow[],
): Promise<Array<{ id: string; createdAt: Date }>> {
  return runWithMemexId(memexId, () =>
    mutate(
      { channel: "server" },
      {
        memexId,
        entity: TEST_EVENT_ENTITY,
        action: "created",
        payload: { queued: true, count: rows.length },
      },
      () =>
        db
          .insert(testEvents)
          .values(rows)
          .returning({ id: testEvents.id, createdAt: testEvents.createdAt }),
    ),
  );
}

// POST /api/test-events — ingest ONE test-event emission (spec-90 dec-7: the
// per-Memex emission key is the SOLE identity gate). Unchanged contract (spec-665 dec-3):
// 201 { id, created_at }, now with `queued: true` — the event is durably stored and its AC
// summary is applied by the drain worker shortly after.
testEventsRouter.post("/", async (c) => {
  const auth = await authenticateEmission(c.req.header("Authorization") ?? "");
  if (!auth.ok) return c.json(auth.body, 401);
  const refused = await refuseOverBacklog(c, auth.key.memexId, 1);
  if (refused) return refused;

  let body: TestEventBody;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Body must be valid JSON" }, 400);
  }

  const result = await validateEvent(auth.key, body);
  if (!result.ok) return c.json(result.body, result.code);

  const [inserted] = await insertAcceptedEvents(result.row.memexId, [result.row]);
  // spec-129 ac-17: record that this key is live. Fire-and-forget (silent) so a missed
  // bump never blocks or fails the emission — it only leaves a slightly stale timestamp.
  bumpLastUsed(auth.key.id);
  nudgeIngestWorker();
  console.log(
    `[test-events] queued ${result.row.subjectRef} ${result.status}` +
      (result.row.testIdentifier ? ` (${result.row.testIdentifier})` : "") +
      (result.row.runId ? ` run=${result.row.runId}` : ""),
  );

  // ONE header, never two: repeated response headers are read inconsistently by
  // the clients we know of (fetch comma-joins; Dart's HttpHeaders.value() raises
  // on multiple values, and the Dart emitter is a real reader). The specific fact
  // about THIS emission goes before the general advisory about the client's
  // configuration, and the dropped-keys warning is unchanged when the advisory
  // does not fire — spec-358 dec-3 expressly preserved it.
  const droppedWarning =
    result.droppedKeys.length > 0
      ? `metadata keys dropped (size limits exceeded): ${result.droppedKeys.join(", ")}`
      : null;
  const advisory = shouldAdvise() ? STALENESS_ADVISORY : null;
  const warning = composeWarning([droppedWarning, advisory]);
  if (warning !== null) c.header("X-Memex-Warning", warning);
  // One emission, one request: this is the ratio ≈ 1 end of the signal, and the
  // route arriving here IS the un-batched path (ac-19).
  recordEmissionAccepted(1, { route: "single" });
  return c.json({ id: inserted!.id, created_at: inserted!.createdAt, queued: true }, 201);
});

// spec-489 G1 — POST /api/test-events/batch — ingest MANY emissions in ONE
// authenticated request: a suite that tags N tests sends ~one request per test FILE
// instead of N per-test POSTs.
//
//   Request : { "events": [ <same body as POST />, ... ] }   (1..MAX_BATCH_EVENTS)
//   Response: 200 { accepted, rejected, queued: true,
//                   results: [{ index, ok, id?, status?, error?, warning? }] }
//
// Authentication is at the BATCH level (one Bearer key for the whole request);
// a missing/invalid/expired key 401s the whole batch before any DB work. Each
// event is still independently memex-matched + spec-scope-gated against that
// key, so a batch cannot write across a Memex boundary (ac-5). Partial failure
// is expected and non-fatal: a malformed or unauthorized event is reported in
// results[] with ok:false, and the good events in the same batch still land —
// a bad event never discards its neighbours (ac-5).
//
// spec-665 t-1 (dec-3): every validation that needs no per-event database work stays here,
// synchronous, so results[] reports exactly the rejects it always did. The accepted events
// are then written with ONE multi-row INSERT, marked pending, and the response returns. The
// AC summary and everything after it happen in the drain worker. A 500-event batch used to
// hold a pool connection for seconds; it now costs one statement (spec-665 s-1, ac-14).
testEventsRouter.post("/batch", async (c) => {
  const auth = await authenticateEmission(c.req.header("Authorization") ?? "");
  if (!auth.ok) return c.json(auth.body, 401);

  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    return c.json({ error: "Body must be valid JSON" }, 400);
  }

  const events =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { events?: unknown }).events
      : undefined;
  if (!Array.isArray(events)) {
    return c.json({ error: "events is required and must be an array" }, 400);
  }
  if (events.length === 0) {
    return c.json({ error: "events must contain at least one event" }, 400);
  }
  if (events.length > MAX_BATCH_EVENTS) {
    return c.json(
      { error: `events exceeds the maximum batch size of ${MAX_BATCH_EVENTS}` },
      400,
    );
  }
  // spec-665 ac-15: refused for THIS key's Memex only, weighed in emissions.
  const refused = await refuseOverBacklog(c, auth.key.memexId, events.length);
  if (refused) return refused;

  const results: Array<{
    index: number;
    ok: boolean;
    id?: string;
    status?: string;
    error?: string;
    warning?: string;
  }> = [];
  let rejected = 0;
  // ONE memo for the whole request, keyed per event's own (namespace, memex) — see the note
  // at the resolve site. A normal single-suite batch collapses ~500 identical lookups to 1;
  // a batch naming two Memexes still resolves both and still rejects the foreign one.
  const scope: BatchScope = { resolveMemo: new Map() };
  const accepted: Array<{ index: number; result: Extract<ValidateResult, { ok: true }> }> = [];
  for (let index = 0; index < events.length; index++) {
    const result = await validateEvent(auth.key, events[index], scope);
    if (result.ok) {
      accepted.push({ index, result });
      results.push({ index, ok: true });
    } else {
      rejected++;
      results.push({
        index,
        ok: false,
        error: result.body.message ?? result.body.error,
      });
    }
  }

  if (accepted.length > 0) {
    const inserted = await insertAcceptedEvents(
      auth.key.memexId,
      accepted.map((a) => a.result.row),
    );
    accepted.forEach(({ index, result }, i) => {
      results[index] = {
        index,
        ok: true,
        id: inserted[i]!.id,
        status: result.status,
        ...(result.droppedKeys.length > 0
          ? {
              warning: `metadata keys dropped (size limits exceeded): ${result.droppedKeys.join(", ")}`,
            }
          : {}),
      };
    });
    nudgeIngestWorker();
    console.log(
      `[test-events] queued ${accepted.length} event(s) for memex ${auth.key.memexId}` +
        (rejected > 0 ? ` (${rejected} rejected)` : ""),
    );
  }

  // N emissions, ONE request. `accepted` rather than events.length: a partially
  // rejected batch counts what landed, which understates batching slightly and
  // never overstates adoption (ac-19).
  recordEmissionAccepted(accepted.length, { route: "batch" });
  // spec-520 t-5: ONE key bump for the whole batch. Fire-and-forget — a missed bump only
  // leaves a slightly stale "last used" and must never delay or fail an emission. Bumped
  // even when every event was rejected: the KEY was still presented and verified, which is
  // what last_used_at records.
  bumpLastUsed(auth.key.id);

  return c.json({ accepted: accepted.length, rejected, queued: true, results }, 200);
});

export { testEventsRouter };
