// MCP tool-call telemetry — per-session client identity + per-call audit trail.
//
// Two responsibilities:
//   1. `upsertSession` — called from /mcp on every request. ON CONFLICT DO
//      UPDATE refreshes last_seen_at and COALESCEs new non-null identity
//      fields into existing nulls. The first call for a session_id (often the
//      `initialize` POST) populates client_info; subsequent calls don't carry
//      it. We never overwrite a known value with a later null.
//   2. `logToolCall` — called from the tool-handler wrap in mcp/tools.ts on
//      every invocation. Error-swallowing — a logging failure must NEVER
//      bubble back into the tool path.
//
// Capture policy (mirrored from drizzle/0062_add_mcp_tool_calls.sql):
//   * args_json: always captured.
//   * result_text: dev-mode only. isDevMode() gate enforced here so callers
//     don't have to remember.
//   * error: always captured.

import { eq, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  mcpSessions,
  mcpToolCalls,
  memexes,
  namespaces,
  orgs,
  users,
} from "../db/schema.js";
import type { JourneyMilestone } from "./funnel-events.js";
import { isDevMode } from "../middleware/session.js";
import { splitToolResult } from "../mcp/footer-delimiter.js";

function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.error("[mcp-telemetry]", ...args);
}

// User-Agent parser — best-effort split into name + version.
// MCP clients seen in the wild (spike data):
//   "claude-code/2.1.145 (claude-vscode, agent-sdk/0.3.145)"  → name=claude-code, version=2.1.145
//   "curl-probe/0.0.1"                                        → name=curl-probe, version=0.0.1
//   "cursor/0.42.3"                                           → name=cursor, version=0.42.3
//   "Mozilla/5.0 ..."                                         → name=Mozilla, version=5.0 (fine — UA is preserved raw too)
//
// Exported for unit testing — the parsing is small enough that a regression
// here would silently degrade analytics without any other signal.
export function parseUserAgent(ua: string | null | undefined): {
  name: string | null;
  version: string | null;
} {
  if (!ua) return { name: null, version: null };
  // First token of the form "name/version" — everything after the first space
  // is parens / extras we don't care about for the rollup columns.
  const firstToken = ua.split(/\s+/, 1)[0] ?? "";
  const slash = firstToken.indexOf("/");
  if (slash <= 0) return { name: firstToken || null, version: null };
  const name = firstToken.slice(0, slash);
  const version = firstToken.slice(slash + 1);
  return {
    name: name || null,
    version: version || null,
  };
}

// X-Forwarded-For can be a comma-separated chain when there are multiple
// proxies — the original client is the first entry. Cloud Run sets a single
// entry but we normalise for safety.
export function parseClientIp(xff: string | null | undefined): string | null {
  if (!xff) return null;
  const first = xff.split(",")[0]?.trim();
  return first || null;
}

/** What this person's guidance is decided from (spec-693, spec-695): their own row and rungs. */
export interface SessionCaller {
  id: string;
  experience: string | null;
  gettingStartedHiddenAt: Date | null;
  /** Their saved choice for the Spec offer; null when they have not chosen. */
  specOffer: boolean | null;
  /** Their own agent has made a tool call (the `first_tool_call` rung). */
  agentHasActed: boolean;
  /** Their own agent has made a document (the `first_agent_result` rung). */
  agentHasMadeDocument: boolean;
  createdAt: Date;
}

export interface UpsertSessionInput {
  sessionId: string;
  userId: string;
  userAgent: string | null;
  clientInfo: unknown | null;
  ipAddress: string | null;
  /** spec-458 dec-9 — city-rounded coords from the LB geo header; null off-LB. */
  geoLat?: number | null;
  geoLng?: number | null;
}

const hasRung = (userId: string, milestone: JourneyMilestone) =>
  sql<boolean>`EXISTS (SELECT 1 FROM user_journey_milestones j WHERE j.user_id = ${userId} AND j.milestone = ${milestone})`;

/**
 * Idempotent session row. Called from /mcp on every request. Safe to call
 * many times per session — ON CONFLICT refreshes last_seen_at and only
 * back-fills identity columns that are still null (initialize-only fields
 * like client_info arrive later than the first SSE GET).
 *
 * Error-swallowing: a telemetry failure must never break the MCP request.
 *
 * spec-693 ac-13: it also hands back the caller's onboarding classification, read by
 * scalar subqueries on the users primary key in this SAME statement. spec-695 ac-14: so are
 * their Spec-offer choice and their two onboarding rungs, the latter on the primary key of
 * user_journey_milestones. Every MCP request already pays for this one round trip, so
 * deciding a person's stage costs no query of its own.
 * Null when the statement failed; the caller then serves only the base instructions.
 */
export async function upsertSession(input: UpsertSessionInput): Promise<SessionCaller | null> {
  try {
    const { name, version } = parseUserAgent(input.userAgent);
    const [row] = await db
      .insert(mcpSessions)
      .values({
        sessionId: input.sessionId,
        userId: input.userId,
        clientName: name,
        clientVersion: version,
        userAgent: input.userAgent,
        // jsonb column accepts the structured object directly.
        clientInfo: input.clientInfo ?? null,
        ipAddress: input.ipAddress,
        geoLat: input.geoLat ?? null,
        geoLng: input.geoLng ?? null,
      })
      .onConflictDoUpdate({
        target: mcpSessions.sessionId,
        set: {
          lastSeenAt: sql`now()`,
          // COALESCE so a later request never overwrites a known value with
          // null. Particularly important for client_info (only the
          // initialize POST carries it).
          clientName: sql`COALESCE(${mcpSessions.clientName}, EXCLUDED.client_name)`,
          clientVersion: sql`COALESCE(${mcpSessions.clientVersion}, EXCLUDED.client_version)`,
          userAgent: sql`COALESCE(${mcpSessions.userAgent}, EXCLUDED.user_agent)`,
          clientInfo: sql`COALESCE(${mcpSessions.clientInfo}, EXCLUDED.client_info)`,
          ipAddress: sql`COALESCE(${mcpSessions.ipAddress}, EXCLUDED.ip_address)`,
          // Geo: NEWEST wins (a session can move), but a null never erases a
          // known location — EXCLUDED first, then the stored value.
          geoLat: sql`COALESCE(EXCLUDED.geo_lat, ${mcpSessions.geoLat})`,
          geoLng: sql`COALESCE(EXCLUDED.geo_lng, ${mcpSessions.geoLng})`,
        },
      })
      .returning({
        experience: sql<string | null>`(SELECT u.experience FROM users u WHERE u.id = ${input.userId})`,
        gettingStartedHiddenAt: sql<Date | null>`(SELECT u.getting_started_hidden_at FROM users u WHERE u.id = ${input.userId})`.mapWith(
          users.gettingStartedHiddenAt,
        ),
        specOffer: sql<boolean | null>`(SELECT u.spec_offer FROM users u WHERE u.id = ${input.userId})`,
        agentHasActed: hasRung(input.userId, "first_tool_call"),
        agentHasMadeDocument: hasRung(input.userId, "first_agent_result"),
        createdAt: sql<Date>`(SELECT u.created_at FROM users u WHERE u.id = ${input.userId})`.mapWith(
          users.createdAt,
        ),
      });
    if (!row?.createdAt) return null;
    return { id: input.userId, ...row };
  } catch (err) {
    log("upsertSession failed", err);
    return null;
  }
}

export interface LogToolCallInput {
  sessionId: string;
  userId: string;
  // The memex this call acted on. Undefined / null for tools that don't
  // touch a specific memex (list_memexes, get_information) or calls that
  // errored before any resolver ran. Captured server-side by the
  // mcp/tools.ts telemetry wrap from the ctx.resolveMemex / resolveRef /
  // resolveMemexFromEntity calls — never trusted from the client.
  memexId?: string | null;
  toolName: string;
  args: unknown;
  durationMs: number;
  error?: string | null;
  resultText?: string | null;
  // spec-552 t-1 (dec-6): the operation, DECLARED by the tool layer — since
  // spec-511 t-10 the manifest's verb for the tool the call ran as — and
  // deliberately declared rather than defaulted in silence [per std-50]. It is never recovered by parsing
  // `args`: that would make the stored identity depend on a caller-supplied
  // shape we do not own [per std-32].
  verb?: string | null;
  // spec-511 t-10 (ac-13): the manifest resource of the tool the call ran as.
  // Declared by the tool layer like `verb`, never parsed from `args`.
  resource?: string | null;
  // spec-511 t-10: the retired name an aliased call arrived through; null or
  // absent for a call made by its live name. Only DISPATCHED aliases reach this
  // path — a retired name the app.ts intercept refuses writes no row.
  retiredName?: string | null;
}

// Resolve the owning org for a memex. Returns NULL for personal-kind
// namespaces (no owning org). Exported for direct testing.
//
// Implementation: memex → namespace → (LEFT JOIN) orgs. The LEFT JOIN
// is the load-bearing part — personal namespaces have no row in orgs,
// and we want NULL not "no rows" in that case.
export async function lookupOrgForMemex(memexId: string): Promise<string | null> {
  try {
    const [row] = await db
      .select({ orgId: orgs.id })
      .from(memexes)
      .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
      .leftJoin(orgs, eq(orgs.namespaceId, namespaces.id))
      .where(eq(memexes.id, memexId))
      .limit(1);
    return row?.orgId ?? null;
  } catch (err) {
    log("lookupOrgForMemex failed", { memexId, err });
    return null;
  }
}

// Cap on stored error text. The wrap in mcp/tools.ts now sends full
// `${err.name}: ${err.message}\n${err.stack}`, which is what we want — the
// telemetry row should be debuggable without hunting Cloud Run logs by
// request id. 8 KB is comfortably more than any sane V8 stack and well
// under PostgreSQL TEXT's practical row size.
const MAX_ERROR_LENGTH = 8_000;
// Cap on stored result text (dev-only). Big enough for a verbose tool
// response but bounded so a pathological return doesn't wedge the row.
const MAX_RESULT_TEXT_LENGTH = 16_000;
// spec-538 t-1 (ac-22, issue-1): the footer audit column gets its OWN cap.
//
// It used to borrow MAX_RESULT_TEXT_LENGTH — a constant named and documented for
// result_text, a dev-only debugging capture where clipping is obviously right.
// footer_text is something else: spec-203 dec-3 calls it "the audit trail of
// exactly what guidance we inject", captured unconditionally in prod. The two
// shared a number by accident, not by decision, and the accident made the audit
// trail wrong for the largest injections — measured in prod as two populations
// averaging 1,827 and 15,468 chars both topping out at exactly 16,018.
//
// 64k is chosen against what the server actually emits: the largest guidance
// payload measured in the wild is 23,244 chars (phase guidance 11,228 + the full
// STEP 1-6 handoff prompt 11,950 + activity). That is ~2.7x headroom, and it stays
// far under PostgreSQL TEXT's practical row size. The cap remains because an audit
// column must not be a way to wedge a row on a pathological payload — but it is no
// longer allowed to cut silently: see footerTextLength below.
const MAX_FOOTER_TEXT_LENGTH = 64_000;

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…[truncated ${s.length - max}]`;
}

/**
 * Persist one tool-call row. Called from the tool-handler wrap in
 * mcp/tools.ts AFTER the tool returns (or throws). Error-swallowing — a
 * logging failure must NEVER bubble back into the tool path.
 *
 * `resultText` is captured ONLY in dev mode. In production the column stays
 * NULL until per-customer opt-in lands (spec-205 dec-1).
 *
 * Its LENGTH, however, is captured unconditionally — `result_text_length`,
 * spec-552 t-1 dec-1. An integer carries no content, so it needs none of the
 * gating the text does, and it is what makes the answer half of a payload
 * measurable in production at all.
 */
export async function logToolCall(input: LogToolCallInput): Promise<string | null> {
  try {
    const error = input.error ? clip(input.error, MAX_ERROR_LENGTH) : null;
    const resultText =
      isDevMode() && input.resultText
        ? clip(input.resultText, MAX_RESULT_TEXT_LENGTH)
        : null;
    // spec-203 dec-3: capture ONLY the platform footer (everything after the
    // FOOTER_DELIMITER), UNCONDITIONALLY — prod included, NOT gated by isDevMode
    // like result_text above. The full tool output is never persisted by this
    // path. NULL when the response carried no footer.
    const footer = input.resultText
      ? splitToolResult(input.resultText).footer
      : null;
    const footerText = footer ? clip(footer, MAX_FOOTER_TEXT_LENGTH) : null;
    // The TRUE length, before any clipping. Without it a clipped row is
    // indistinguishable from a short one in aggregate, which is precisely how the
    // envelope's worst case came to be understated by ~7k (spec-538 dec-2 c-2) and
    // how spec-510 ac-6's measurement gate ends up biased against its own promise.
    // Clipped <=> footer_text_length > length(footer_text): arithmetic, not
    // string-matching the "…[truncated N]" suffix.
    const footerTextLength = footer ? footer.length : null;
    // spec-552 t-1 (dec-1): the TRUE length of the WHOLE response — body,
    // delimiter and footer — before any clipping, and with NO isDevMode()
    // gate. `resultText` is already in hand on every prod call (splitToolResult
    // consumes it above); only its SIZE was being thrown away, which is why
    // production could see the guidance half of a payload and not the answer.
    // Deliberately measured off the raw input, never off the clipped
    // `resultText` local: a length that tracked the stored text would report
    // the cap and understate exactly the largest payloads — the defect
    // spec-538 fixed for footer_text_length, which this must not reintroduce.
    const resultTextLength = input.resultText ? input.resultText.length : null;
    // Derive org_id from memex_id at insert time so analytics queries
    // don't need a 3-table join every time. lookupOrgForMemex returns
    // null for personal-kind memexes (no owning org).
    const memexId = input.memexId ?? null;
    const orgId = memexId ? await lookupOrgForMemex(memexId) : null;
    const [row] = await db.insert(mcpToolCalls).values({
      sessionId: input.sessionId,
      userId: input.userId,
      memexId,
      orgId,
      toolName: input.toolName,
      argsJson: input.args ?? {},
      durationMs: input.durationMs,
      error,
      resultText,
      footerText,
      footerTextLength,
      resultTextLength,
      verb: input.verb ?? null,
      resource: input.resource ?? null,
      retiredName: input.retiredName ?? null,
    }).returning({ id: mcpToolCalls.id });
    // spec-562 ac-11: the id lets a deadline breach carry the work's TRUE elapsed
    // time into the row once it is known. Null on a swallowed failure, which the
    // caller must treat as "no row to update" rather than retrying.
    return row?.id ?? null;
  } catch (err) {
    log("logToolCall failed", { toolName: input.toolName, err });
    return null;
  }
}

/**
 * spec-562 ac-11 — carry a timed-out call's TRUE elapsed time into its row.
 *
 * `logToolCall` writes at the moment the caller is answered, which on a deadline
 * breach is the deadline itself. The work runs on; only when it finally settles is
 * its real cost known. Without this update the row says the call took exactly the
 * deadline, which is the caller's truth but not the system's — and it is what makes
 * a breach indistinguishable from a genuinely slow-but-complete call in aggregate.
 *
 * Error-swallowing, like its sibling: telemetry must never bubble into the tool
 * path. Cost (std-39): one extra UPDATE by primary key, and ONLY on a breach —
 * measured at zero per day in prod on 2026-09-13, so the write amplification is
 * nil in the healthy case and bounded by the breach rate in the unhealthy one.
 */
export async function recordDeadlineElapsed(
  rowId: string,
  elapsedMs: number,
  error?: unknown,
): Promise<void> {
  try {
    const suffix = error ? `; the work then failed: ${clip(String(error), 500)}` : "";
    await db
      .update(mcpToolCalls)
      .set({
        durationMs: elapsedMs,
        error: clip(
          `mcp-deadline: caller answered UNKNOWN at the deadline; the work settled after ${elapsedMs}ms${suffix}`,
          MAX_ERROR_LENGTH,
        ),
      })
      .where(eq(mcpToolCalls.id, rowId));
  } catch (err) {
    log("recordDeadlineElapsed failed", { rowId, err });
  }
}
