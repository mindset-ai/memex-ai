// doc-2 t-1: thin MCP adapter over the canonical tool-specs catalogue.
//
// The shared 30 tools come from `agent/tool-specs.ts`. This file now only
// owns:
//   - The MCP-only `list_memexes` tool (registered inline, no spec).
//   - The McpServer instructions (`MEMEX_AGENT_INSTRUCTIONS`).
//   - A Memex-URL helper to feed verbose formatters.
//   - Adapter glue: build the ctx, register each spec via `server.tool(...)`,
//     map exceptions → MCP error results.
//
// Per dec-4 of doc-14 the regression test in
// `__regression__/tools-coverage.regression.test.ts` enforces parity between
// this surface and the agent's getToolDefinitions(). Don't add MCP-only
// tools here without bumping that test's MCP_ONLY whitelist.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MILESTONE_DONE_CODE, MILESTONE_PEOPLE_ONLY_TEXT, resolveOperation } from "@memex/shared";
import { McpServer } from "@modelcontextprotocol/server";
import { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { memexSkillSource } from "./skill-source.js";
import { listMemberships } from "../services/users.js";
import { ArchivedDocError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../types/errors.js";
import { archivedDocIdentity, formatArchivedDocStub } from "../services/archived-docs.js";
import { formatMemexList } from "./formatters.js";
import { DECLARED_CLIENT_RESULT_CEILING_CHARS } from "./response-budget.js";
import { listTopics } from "../services/guidance.js";
import {
  McpAuthError,
  READ_ONLY_PUBLIC_MESSAGE,
  assertReadAccessForMemex,
  resolveWorkspaceForRead,
  resolveMemexFromEntityForRead,
  canWriteMemex,
} from "./auth.js";
import { buildTenantUrl } from "../services/shared/tenant-url.js";
import { memexSlugsById } from "./refs.js";
import {
  toolSpecs,
  AGENT_ONLY_SERVER_TOOLS,
  buildNudgeOrgBlocksGetter,
  mcpCadenceKey,
  type ToolCtx,
  type ResolvedRef,
} from "../agent/tool-specs.js";
import { applyPhaseDescriptionOverrides } from "./phase-descriptions.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";
import { parseRef } from "../services/refs.js";
import { logToolCall, recordDeadlineElapsed } from "../services/mcp-telemetry.js";
import { stalePluginNoticeFor } from "../services/stale-plugin-notice.js";
import { recordMcpToolCalled } from "../services/funnel-events.js";
import {
  forgetMcpOnboarding,
  withOnboardingFooter,
  type McpOnboarding,
} from "../services/mcp-onboarding.js";
import { runToolWithSpecTraffic } from "../services/spec-traffic.js";
import { memexContext, runWithMemexId } from "../db/connection.js";
import { bus } from "../services/bus.js";
import { deriveActivity } from "../agent/derive-activity.js";
import type { ToolSpec } from "../agent/tool-specs.js";
import type { ToolImage } from "../agent/handlers/tool-contract.js";
import {
  MCP_DISPATCH_DEADLINE_MS,
  withDispatchDeadline,
  dispatchTimeoutMessage,
} from "./dispatch-deadline.js";

export const MEMEX_AGENT_INSTRUCTIONS = `# Memex MCP — overview

Memex hosts **Specs** (living docs of purpose, decisions, tasks), scoped to a **Memex** (workspace).

## Reference docs

The detail — the five phases, phase mechanics, AC emission, decisions-vs-tasks, stuck/escalation, rule-overrides, milestones (\`ms-N\`) — is in **\`get_information\`**: no args returns the topic index, \`topic='<slug>'\` returns one topic (\`topic='phases'\` covers the pipeline).

## How Memex is organised

1. **Memexes.** \`list_memexes()\` returns the user's Memexes; scoped tools take \`memex=<namespace>/<memex>\`. Which one a change lands in is the user's choice; none is assumed.
2. **Current state.** \`list_docs()\` / \`get_doc(handle)\` show what exists before anything changes. \`list_docs()\` shows ACTIVE Specs only.
3. **Phase moves.** \`assess_spec({mode:'phase', target:<phase>})\` returns the readiness check for a forward phase move, for the user to review.
4. **Decisions that touch code** are resolved against the source they name, not against CLAUDE.md or prior knowledge.

## Two lifecycle rules

1. **Tasks only in \`build\`.** Memex accepts tasks only on Specs in \`build\`; decisions are resolved before then.
2. **\`complete\` means verified** — tests have run and the changed path was exercised. Closing a Spec (\`done\`) is a person's action.

## Assets

Attach what you publish or receive for the Spec checked out to you (page, doc, design, diagram, screenshot, link) with \`spec({verb:'attach'})\`, unasked; ask which Spec if unsure.

## Skills

Memex also hosts reusable **Skills**: \`list({of: 'skills', all_memexes:true})\` finds a Skill by name across the user's Memexes, and \`get_skill(ref)\` returns the Skill's content for the user's task. If a name collides across Memexes, the user picks which one.`;

function errorResult(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

/** spec-660: a tool result's content — the text, then any images a handler handed back
 *  (an asset's screenshot or design), as MCP image content blocks. */
type ResultContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function textResult(text: string, images: readonly ToolImage[] = []) {
  const content: ResultContent[] = [{ type: "text", text }];
  for (const image of images) content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  return { content };
}

/** spec-660: what a dispatched handler produced — plain text, or text plus images. */
type HandlerOutput = string | { text: string; images: ToolImage[] };

/**
 * spec-591 t-7: a coded refusal's message in words an agent can act on. A Done
 * milestone's refusal ends "Reopen the milestone to change this.", which an agent would
 * read as an instruction it can follow; reopening is a person's act (std-34), so it says so.
 */
function agentWords(err: ConflictError | ForbiddenError): string {
  if (err.code !== MILESTONE_DONE_CODE) return err.message;
  const what = err.message.replace(/\s*Reopen the milestone to change this\.\s*$/, "");
  return `${what} Reopening it: ${MILESTONE_PEOPLE_ONLY_TEXT}.`;
}

// Last-resort handler — Anthropic Connectors Directory (b-31 W4) requires
// unknown errors to surface a structured message with a request ID so users
// can ask support to look up the underlying failure, instead of a generic
// "Internal Server Error". The actual error is logged server-side; the
// response carries only the request ID (no stack, no DB text).
// Exported for unit testing — the createMcpServer path is integration-only.
export function handleError(err: unknown) {
  if (err instanceof McpAuthError) return errorResult(err.message);
  // spec-521 (ac-2): the archived-doc stub is emitted VERBATIM — no `Not found:`
  // prefix. The stub's whole job is to say "this Spec exists, someone parked it, and
  // here is why", so prefixing it with a contradiction would defeat it. Must sit
  // ABOVE the NotFoundError branch to stay reachable if ArchivedDocError is ever
  // reparented.
  if (err instanceof ArchivedDocError) return errorResult(err.message);
  if (err instanceof NotFoundError) return errorResult(`Not found: ${err.message}`);
  if (err instanceof ValidationError) return errorResult(`Validation error: ${err.message}`);
  // spec-591 t-7: a CODED conflict or forbidden is a deliberate, worded refusal (a Done
  // milestone, someone else's evidence note, …) and is shown. An UNCODED one stays on the
  // unexpected path below: some carry ids in their message (services/acs.ts), std-10.
  if ((err instanceof ConflictError || err instanceof ForbiddenError) && err.code) {
    return errorResult(`Refused: ${agentWords(err)}`);
  }
  const requestId = randomUUID();
  // Log to stderr so Cloud Run picks it up — the only place the real error
  // lives. Includes the request ID so a support request can correlate.
  console.error(`[MCP unexpected error] request=${requestId}`, err);
  return errorResult(
    `Unexpected server error; please report — request ID ${requestId}`,
  );
}

/**
 * spec-156 ac-15: emit a read/advisory Pulse activity for a NON-mutating MCP
 * tool invocation. This is the MCP analog of `emitInAppAgentActivity`
 * (services/conversations.ts) — same shared `deriveActivity` mapping, but the
 * event carries `channel: "mcp"`. Mutating tools already emit through mutate()
 * inside their service handlers, so `deriveActivity` returns null for them and
 * we stay silent (no double-emit).
 *
 * Fully advisory: it is called only after the tool's `fn` has RESOLVED (a
 * failed call emits nothing), and is wrapped so a derivation/emit bug can never
 * perturb the tool result. The MCP surface has no doc-bound conversation, so
 * `docId`/`clientId` stay undefined (unlike the in-app path).
 */
export function emitMcpActivity(
  spec: ToolSpec,
  memexId: string | undefined,
  userId: string,
  input: Record<string, unknown>,
): void {
  try {
    const activity = deriveActivity(spec, spec.name, input);
    if (!activity) return;
    // Activity is keyed to a Memex; without a resolved memexId there is no
    // tenancy to attribute it to, so we stay silent.
    if (!memexId) return;
    bus.emit({
      memexId,
      userId,
      entity: activity.entity,
      action: activity.action,
      narrative: activity.narrative,
      channel: "mcp",
      payload: activity.payload,
    });
  } catch {
    // No-op — activity emission is never on the tool's critical path.
  }
}

/**
 * b-31 dec-8: filter a user's full membership list down to what the OAuth
 * token covers. PAT callers pass `undefined` and get every membership back
 * (no regression). Exported for unit testing — the rule is small but a
 * silent break would invisibly leak cross-Org memexes to a scoped token.
 */
export function filterMembershipsForOrgScope<
  T extends { kind: "personal" | "team"; orgId?: string | null }
>(memberships: T[], orgFilter: string | null | undefined): T[] {
  if (orgFilter === undefined) return memberships; // PAT — full surface
  return memberships.filter((m) => {
    if (m.kind === "personal") return true; // personal always granted
    if (orgFilter === null) return false; // personal-only token
    return m.orgId === orgFilter; // org-scoped token
  });
}

async function workspaceUrl(memexId: string): Promise<string> {
  // Build the canonical path-based tenant URL: `${host}/<namespace>/<memex>`.
  // Formatters append `/briefs/<handle>` etc. on top. Per [std-2] tenant
  // routing is path-based; no subdomain prefixing.
  const slugs = await memexSlugsById(memexId);
  return slugs ? buildTenantUrl(slugs) : "";
}

// spec-618 dec-1: the most array elements + object members one tools/call may
// carry in its arguments. The SDK leaves this off by default (GHSA-46jr-4wx8-v453:
// "upgrading alone changes nothing"), and an unconstrained zod array still builds
// one issue per failing element — this cap is what bounds that. The largest /mcp
// request seen in prod (30 days to 2026-11-02) was 69 KB, well under it.
const MAX_TOOL_INPUT_ELEMENTS = 10_000;

/**
 * Create a fresh MCP server instance bound to a single user.
 *
 * `orgFilter` (b-31 dec-8):
 *   - `undefined` → PAT (`mxt_`) caller. No Org-scope filter applied; full
 *     user surface visible. Asserted by a regression test — must remain
 *     undefined for PAT callers.
 *   - `null` → OAuth caller for a personal-only grant.
 *   - `<orgId>` → OAuth caller for the chosen Org.
 *
 * The filter shapes:
 *   - `list_memexes` output (filtered to in-scope memexes).
 *   - Every resolveWorkspace / resolveMemexFromEntity call (memex must be
 *     in-scope; otherwise the standard "not a member" error fires).
 *
 * `sessionId` (mcp telemetry):
 *   - `undefined` → no telemetry rows written (tests, ad-hoc uses).
 *   - `<sessionId>` → every tool call writes one mcp_tool_calls row under
 *     this session. Required by the /mcp request handler; supplied from
 *     the Mcp-Session-Id header (or the server-minted UUID).
 */
export function createMcpServer(
  userId: string,
  orgFilter?: string | null,
  sessionId?: string,
  // spec-511 t-9 (dec-4): set when `app.ts` rewrote the retired name `retiredName`
  // to `tool`. That tool's response — success, error or timeout alike — leads
  // with `notice`, and its telemetry row records `retiredName` (t-10).
  alias?: { tool: string; notice: string; retiredName: string },
  // spec-663 dec-1: which protocol era this instance serves. `modern` is
  // 2026-07-28 (per-request envelope); `legacy` is every 2025-era revision.
  // Tools are identical in both; only modern instances carry extensions.
  era: "legacy" | "modern" = "legacy",
  // spec-693 dec-3: set when the caller is in the onboarding window (resolved once per
  // request in app.ts, services/mcp-onboarding.ts). Its guidance follows the unchanged
  // MEMEX_AGENT_INSTRUCTIONS, and its block ends every tool response's platform footer.
  onboarding?: McpOnboarding | null,
): McpServer {
  const instructions = onboarding
    ? `${MEMEX_AGENT_INSTRUCTIONS}\n\n${onboarding.instructions}`
    : MEMEX_AGENT_INSTRUCTIONS;
  const server = new McpServer(
    { name: "memex", version: "0.4.0" },
    { instructions, maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS },
  );

  // spec-300 dec-25: the Memexes this caller may read — the org-scoped
  // membership list (std-4 + the OAuth Org filter), the same set list_memexes
  // surfaces. Shared by the cross-Memex skills union (list of:'skills') and the
  // Skills extension source (spec-663 dec-2), so both ways in see one set.
  const listAccessibleMemexes = async () => {
    const memberships = await listMemberships(userId);
    const filtered = filterMembershipsForOrgScope(memberships, orgFilter);
    return filtered.map((m) => ({
      memexId: m.memexId,
      ref: `${m.slug}/${m.memexSlug}`,
      memexName: m.memexName,
    }));
  };

  // spec-663 dec-2: modern (2026-07-28) instances serve Memex Skills natively
  // through the Skills extension (SEP-2640). Legacy instances never carry it, so
  // a 2025-era client's surface is exactly what it was; every client keeps the
  // skill tools (list of:'skills', get_skill, skill_file) regardless.
  // Per-user content: cached privately, briefly.
  if (era === "modern") {
    new SkillsExtension({
      source: memexSkillSource(listAccessibleMemexes),
      cacheHint: { ttlMs: 60_000, cacheScope: "private" },
    }).attach(server);
  }

  // spec-663 dec-1 (backward compatibility): SDK v2 publishes every tool's input
  // schema in the JSON Schema 2020-12 dialect. SDK v1, which served every client
  // until spec-663, published draft-07 — and a 2025-era client whose validator
  // only knows draft-07 (Ajv's default class) cannot compile a schema whose
  // `$schema` names 2020-12. So a LEGACY instance keeps publishing draft-07: the
  // schema body is the same (verified against a pre-migration tools/list dump),
  // only the dialect URI differs. Modern instances publish 2020-12, which the
  // 2026-07-28 revision mandates.
  const forEra = <S extends z.ZodType>(schema: S): S => {
    if (era === "modern") return schema;
    const std = schema["~standard"] as unknown as {
      jsonSchema: { input: (o: { target: string }) => object; output: (o: { target: string }) => object };
    };
    const draft07 = { target: "draft-07" };
    return {
      "~standard": {
        ...schema["~standard"],
        jsonSchema: {
          input: (o: object) => std.jsonSchema.input({ ...o, ...draft07 }),
          output: (o: object) => std.jsonSchema.output({ ...o, ...draft07 }),
        },
      },
    } as unknown as S;
  };
  // The one wire difference a legacy client can see: SDK v1 stamped every tool
  // with `execution: { taskSupport: 'forbidden' }`; v2 omits `execution`. On
  // 2025-11-25 an absent taskSupport MEANS forbidden, so no client behaves
  // differently (dec-5: Memex declares no task support in either era).

  // Telemetry wrap shared by every tool registered below (including the
  // MCP-only list_memexes and every shared-catalogue spec). Captures
  // duration + outcome and writes one mcp_tool_calls row per invocation.
  // Logging is error-swallowing inside logToolCall — telemetry NEVER
  // breaks the tool path. Skipped when sessionId is undefined (tests).
  //
  // Error capture (b-mcp-telemetry follow-up): the wrap OWNS both telemetry
  // and the agent-facing error envelope. `fn` simply returns a string on
  // success or throws on failure — the wrap calls handleError to produce the
  // redacted, agent-safe response, AND captures the FULL original error
  // (name + message + stack) into the mcp_tool_calls.error column. This way
  // the telemetry row has enough information to debug a failure without
  // hunting through Cloud Run logs by request-id correlation; the agent
  // still sees only the redacted message.
  //
  // `getMemexId` is supplied by the caller — for shared-catalogue specs it
  // reads a closure variable that the ctx resolvers write into (resolveMemex
  // / resolveRef / resolveMemexFromEntity). For MCP-only tools that don't
  // resolve a memex (list_memexes), the caller passes `undefined` and the
  // row is written with memex_id NULL.
  type TelemetryFn<I> = (input: I) => Promise<HandlerOutput>;
  type WrappedFn<I> = (input: I) => Promise<{
    isError?: boolean;
    content: ResultContent[];
  }>;
  const formatErrorForTelemetry = (err: unknown): string => {
    if (err instanceof Error) {
      const head = `${err.name}: ${err.message}`;
      // Stack includes the head line in V8; if present, prefer the stack so
      // we get the call site that produced the error (this is the whole
      // point of capturing it richer than handleError redacts).
      return err.stack ?? head;
    }
    return String(err);
  };
  const withTelemetry = <I>(
    toolName: string,
    fn: TelemetryFn<I>,
    getMemexId?: () => string | undefined,
    // spec-156 ac-15: the catalogue spec backing this tool. When supplied, the
    // wrap emits a read/advisory bus event (channel 'mcp') on SUCCESS for every
    // non-mutating tool — the single MCP site that completes std-8's spec-60
    // "one site per channel" amendment. Omitted for MCP-only tools with no spec
    // (list_memexes), which carry no catalogue activity mapping.
    activitySpec?: ToolSpec,
    // spec-471 dec-3: getter for the auto-pick disclosure line the ctx resolver
    // set (loop-scoped, same pattern as getMemexId). Undefined for MCP-only tools
    // that never resolve a memex, so they never emit a notice.
    getAutoPickNotice?: () => string | undefined,
  ): WrappedFn<I> => {
    const run: WrappedFn<I> = async (input: I) => {
      const started = Date.now();
      let resultText: string | undefined;
      let errorMessage: string | undefined;
      // spec-562 ac-11: the `finally` below fires when the RACE settles — at the
      // deadline, NOT when the work finishes. So the row it writes carries the
      // caller-observed duration and must be MARKED as a breach; otherwise a
      // timed-out call is indistinguishable in mcp_tool_calls from one that
      // genuinely completed in that time, which is the original defect relocated
      // into the telemetry. The work's true elapsed time is only known later
      // (onLateSettle) and reaches the row through a subsequent update.
      let deadlineBreached = false;
      // ac-11: the row is written at the deadline, before the work's real cost is
      // known. Holding its id lets the late settlement update it — see below.
      let rowIdPromise: Promise<string | null> | undefined;
      try {
        // spec-562 dec-3 — bound how long this call may run before the caller is
        // answered. The deadline does NOT cancel the work: Postgres keeps going and
        // the write may land after we have replied, which is why the response says
        // UNKNOWN rather than failed (ac-10). True elapsed time is reported by
        // onLateSettle when the abandoned work finally lands, so a breach is never
        // recorded as a fast success (ac-11).
        const outcome = await withDispatchDeadline(fn(input), {
          toolName,
          onLateSettle: ({ elapsedMs, error }) => {
            // ac-12: today this failure writes NOTHING to prod stderr, because
            // nothing throws. The error OBJECT is logged, not String(err), so its
            // stack survives (std-14).
            console.error(
              `[mcp-deadline] ${toolName} exceeded ${MCP_DISPATCH_DEADLINE_MS}ms — the caller was answered UNKNOWN at the deadline; the work settled after ${elapsedMs}ms`,
              error ?? "(settled without error)",
            );
            // ac-11: carry the TRUE elapsed time into the row. `rowIdPromise` is
            // assigned in the `finally`, which has already run by the time any late
            // settlement can occur — the deadline fires first, by construction.
            void rowIdPromise?.then((rowId) => {
              if (rowId) void recordDeadlineElapsed(rowId, elapsedMs, error);
            });
          },
        });
        if (outcome.timedOut) {
          deadlineBreached = true;
          return textResult(dispatchTimeoutMessage(toolName));
        }
        const output = outcome.value;
        const text = typeof output === "string" ? output : output.text;
        const images = typeof output === "string" ? [] : output.images;
        resultText = text;
        // Emit AFTER a successful call only (a failed/throwing tool emits no
        // activity). Advisory + non-throwing — see emitMcpActivity.
        if (activitySpec) {
          emitMcpActivity(
            activitySpec,
            getMemexId?.(),
            userId,
            input as Record<string, unknown>,
          );
        }
        // spec-471 dec-3: if the read path auto-picked a workspace, prepend the
        // disclosure line so the default is transparent. Set by ctx.resolveMemex;
        // absent for explicit-`memex=` calls and non-resolving tools.
        const notice = getAutoPickNotice?.();
        // spec-658: spec-511's `⟦memex checkout: ref⟧` block is no longer appended.
        // Only memex-checkout 0.3.x/0.4.x hooks read it, and they nagged on every edit.
        return textResult(notice ? `${notice}\n\n${text}` : text, images);
      } catch (err) {
        // Capture the FULL error for telemetry BEFORE handleError redacts.
        errorMessage = formatErrorForTelemetry(err);
        return handleError(err);
      } finally {
        // spec-297 (funnel stage 4): one mcp.tool_called usage_event per invocation
        // (dec-3 — every call, not deduped). Direct, advisory emission, independent
        // of the mcp_sessions audit row above. memex_id is the resolved Memex (NULL
        // for the Memex-agnostic tools list_memexes / get_information); tool_name
        // rides as a low-cardinality, non-PII prop. distinct_id is the acting user.
        void recordMcpToolCalled(userId, toolName, getMemexId?.());
        if (sessionId) {
          // spec-511 t-10 (ac-13): the operation as the manifest declares it for
          // the tool this call ran as — the same resolution the phase and checkout
          // gates use — so an aliased call and its direct twin log one identity.
          const operation = resolveOperation(toolName, (input ?? {}) as Record<string, unknown>);
          rowIdPromise = logToolCall({
            sessionId,
            userId,
            memexId: getMemexId?.() ?? null,
            toolName,
            args: input as unknown,
            // The caller-observed duration, which on a breach IS the deadline.
            // The work's TRUE elapsed time is not known yet and reaches the row
            // through a later update — see the breach branch below.
            durationMs: Date.now() - started,
            error: deadlineBreached
              ? (errorMessage ??
                `mcp-deadline: exceeded ${MCP_DISPATCH_DEADLINE_MS}ms; outcome UNKNOWN`)
              : (errorMessage ?? null),
            resultText: resultText ?? null,
            resource: operation?.resource ?? null,
            verb: operation?.verb ?? null,
            retiredName: alias?.tool === toolName ? alias.retiredName : null,
          });
        }
      }
    };
    // spec-693: every tool response to a caller in the onboarding window — success, refusal
    // or timeout — ends its platform footer with the onboarding block. A tool call is where
    // a first agent result comes from, so the person's window is decided afresh next time.
    const served: WrappedFn<I> = onboarding
      ? async (input: I) => {
          const result = await run(input);
          forgetMcpOnboarding(userId);
          return {
            ...result,
            content: result.content.map((part, i) =>
              i === 0 && part.type === "text"
                ? { ...part, text: withOnboardingFooter(part.text, onboarding.footer) }
                : part,
            ),
          };
        }
      : run;
    if (alias?.tool !== toolName) return served;
    const { notice } = alias;
    return async (input: I) => {
      const result = await served(input);
      return {
        ...result,
        content: result.content.map((part, i) =>
          i === 0 && part.type === "text" ? { ...part, text: `${notice}\n\n${part.text}` } : part,
        ),
      };
    };
  };

  // ── MCP-only: Memex discovery ──────────────────────────────
  //
  // spec-538 issue-5: this was the POSITIONAL `server.tool(name, description,
  // shape, annotations, handler)` overload, which has no `_meta` parameter — so
  // it shipped `_meta: null` while the other 70 tools carried the declared
  // ceiling, and the comment at the catalogue's registration site claiming the
  // declaration was uniform was false on the wire. Registered through
  // `registerTool` now, carrying the same `_meta` as every other tool.
  //
  // A tool added through the positional overload silently inherits the client's
  // own default ceiling. The guard in `response-budget.delivery.spec-538.test.ts`
  // asserts over the server's registered tool list (not the source text) with an
  // exact equality, so the next one reds the suite instead of going unnoticed.
  server.registerTool(
    "list_memexes",
    {
      description:
        "List the Memexes this user is a member of, grouped by namespace. Identifiers come back in `<namespace>/<memex>` form (e.g. `mindset/website-rewrite`) — the same string scoped tools expect as their `memex` argument. Each entry carries its `kind`. Users often belong to several Memexes, so this list is how the user chooses which one a change applies to; none is assumed.",
      inputSchema: forEra(z.object({})),
      annotations: { title: "List Memexes", readOnlyHint: true, destructiveHint: false },
      _meta: {
        "anthropic/maxResultSizeChars": DECLARED_CLIENT_RESULT_CEILING_CHARS,
      },
    },
    withTelemetry("list_memexes", async () => {
      const memberships = await listMemberships(userId);
      const filtered = filterMembershipsForOrgScope(memberships, orgFilter);
      // Piggy-back the guidance topic index on this orient call so the
      // topic names land in the agent's context during normal
      // orientation, raising the prior on the agent calling
      // get_information(topic) at activation moments later. If the
      // guidance directory is missing or unreadable for any reason,
      // fall through silently — the orient call still succeeds.
      // withTelemetry handles error wrapping; the inner try here only
      // swallows the best-effort appendix.
      let topics: Awaited<ReturnType<typeof listTopics>> = [];
      try {
        topics = await listTopics();
      } catch {
        // intentionally swallowed — appendix is best-effort
      }
      return formatMemexList(filtered, topics);
    }),
  );

  // ── Shared catalogue (30 tools) ────────────────────────────
  // Each spec gets the same ctx: full membership-resolving auth helpers.
  // The OAuth Org-scope (b-31 dec-8) is carried via closure into every
  // resolve call so the membership check applies the same filter.
  // Per dec-1 of doc-20 the default response shape is TERSE — the call
  // input carries the optional `verbose` flag (see VERBOSE_FIELD in
  // tool-specs.ts) that opts in to the full markdown surface. The agent can
  // pass `verbose: true` when it wants the full state right after a mutation.
  //
  // spec-538 t-8 (ac-6): this comment used to claim the flip meant "the MCP
  // surface no longer overflows the agent's tool-result budget on a large doc".
  // That was measurably false, and believing it is part of why the overflow went
  // unfixed for two months — the terse default is not the path anyone uses to
  // orient, so the mitigation existed and the only sensible usage bypassed it.
  // Measured: 23 spilled `get_doc` payloads across 14 Specs, 70,794–137,269
  // chars, and a lost sensitivity warning (spec-535 issue-5).
  //
  // What holds the bound now is spec-538's budget, enforced inside `formatState`
  // so every one of its call sites inherits it — see mcp/response-budget.ts. Do
  // not re-assert a bound here: a comment cannot hold one, and this file is the
  // reason that lesson has a Spec attached to it.
  // handleError flattens domain errors to MCP error results and lets
  // unknown errors bubble (the MCP transport will turn those into a
  // JSON-RPC error response).
  //
  // b-33 t-5: per-phase description overrides are read from
  // `agent/phases/<phase>/mcp-descriptions.md`. The merge mechanism is in
  // place; today we pass `phase: undefined` (passthrough) because the MCP
  // server is constructed per-request in app.ts without a resolved Spec —
  // the agent picks a spec inside a tool call, not at server init. The
  // stub files are currently comment-only, so even when phase-awareness
  // lands the behaviour is unchanged until someone adds an override. See
  // `mcp/phase-descriptions.ts` for the format and merge semantics.
  // TODO(phase-aware-mcp): plumb the per-request Spec phase down to here
  // and pass it instead of `undefined`.
  const resolvedSpecs = applyPhaseDescriptionOverrides(toolSpecs, undefined);
  for (const spec of resolvedSpecs) {
    // spec-360: agent-only server tools (propose_scaffold_change) are never
    // registered on the MCP surface — they only make sense inside an in-app
    // agent mode. Skip them here; the manifest parity check excludes them too.
    if (AGENT_ONLY_SERVER_TOOLS.has(spec.name)) continue;
    // Per-call closure: each ctx resolver records the memexId it resolved
    // into this variable, and the telemetry wrap reads it in its finally
    // block to stamp memex_id on the mcp_tool_calls row. Safe under
    // concurrency because createMcpServer is constructed per-request — the
    // closure scope belongs to one tool invocation.
    let resolvedMemexId: string | undefined;
    // spec-471 dec-3: when the read path auto-picks a memex (no `memex=` arg on a
    // multi-workspace caller), the resolver sets this to a one-line disclosure the
    // telemetry wrap prepends to the tool result — a TRANSPARENT default, never
    // silent. Same per-request closure safety as resolvedMemexId above.
    let autoPickNotice: string | undefined;
    // spec-111 t-4: every read entrypoint reports whether the caller has write
    // access to the resolved memex. Once any resolver fires we know the gate;
    // `enforceWriteGate` rejects a write tool (readOnlyHint === false) the
    // moment a non-member (readOnly === true) has resolved a public memex.
    // Reads (readOnlyHint === true) pass through for any canReadMemex caller,
    // including anonymous on public memexes.
    const enforceWriteGate = (readOnly: boolean) => {
      if (readOnly && !spec.annotations.readOnlyHint) {
        throw new McpAuthError(READ_ONLY_PUBLIC_MESSAGE);
      }
    };
    const handler = withTelemetry(
      spec.name,
      async (input: Record<string, unknown>) => {
        // spec-199 t-14: RLS requires app.memex_id set in the rlsClient proxy
        // before any DB query on a tenant table. The memexId is known only
        // AFTER one of the resolvers fires (inside the handler), so we can't
        // call memexContext.run() with a memexId up front — and enterWith()
        // inside a resolver doesn't propagate upward to the handler's parent
        // async context.
        //
        // Fix: start with a mutable store object and wrap the entire handler in
        // memexContext.run(rlsStore, ...). memexContext.run stores a REFERENCE,
        // not a copy, so when a resolver mutates rlsStore.memexId the proxy's
        // subsequent getStore() calls on this async subtree see the updated
        // value. Workspace-resolution queries (memexes, org_memberships) run
        // while memexId is still empty and correctly fall through the proxy's
        // `!ctx?.memexId` guard with no RLS injection.
        const rlsStore: { memexId: string } = { memexId: "" };
        // spec-660 (dec-2): images a handler hands back with this call's text.
        const images: ToolImage[] = [];
        const ctx: ToolCtx = {
          userId,
          attachImage: (image) => {
            images.push(image);
          },
          // spec-203 Layer 2 (dec-2): thread the dispatch-layer session id into
          // ctx so the centralized footer machine can key its once-per-(user,
          // session, spec, phase) full-handoff delivery on it. Undefined in
          // stateless/test paths (createMcpServer's sessionId param), which is
          // exactly when the footer falls back to the compressed essence.
          sessionId,
          // spec-510 t-10 (ac-22): the same cadence key the in-app surface
          // exposes, so the seat calls one thing and branches on nothing. Here
          // it is just the session id above — the dispatch layer already
          // resolved it, so there is nothing to look up. Undefined on the
          // stateless/test paths, which the seat reads as "emit in full".
          cadenceKey: mcpCadenceKey(sessionId),
          // spec-156 ac-19: this is the MCP surface. Handlers that derive a
          // mutate() channel from ctx (spec(verb: update)'s tag writes) read this so
          // Pulse attributes MCP-driven activity to the `mcp` channel.
          channel: "mcp",
          // spec-692 t-4 (dec-2): membership for members-only measured data, with this
          // token's Org scope, so an OAuth grant never sees numbers outside its scope.
          isMemberOf: (memexId) => canWriteMemex(userId, memexId, undefined, orgFilter),
          resolveMemex: async (memex) => {
            const { memexId, readOnly, autoPicked, autoPickedRef } =
              await resolveWorkspaceForRead(userId, memex, orgFilter);
            resolvedMemexId = memexId;
            // spec-471 dec-3: disclose an auto-picked workspace on the result.
            if (autoPicked && autoPickedRef) {
              autoPickNotice = `Defaulted to memex ${autoPickedRef} (your most recently used). Pass memex=<namespace>/<memex> to choose another.`;
            }
            enforceWriteGate(readOnly);
            rlsStore.memexId = memexId;
            return memexId;
          },
          // spec-300 dec-25: the cross-Memex skills union enumerates exactly the
          // Memexes this caller may read — the org-scoped membership list (std-4
          // + the OAuth Org filter), the same set list_memexes surfaces. No single
          // tenant is resolved here (the union spans several), so it never touches
          // resolvedMemexId / rlsStore — the service scopes each Memex's read under
          // its own runWithMemexId (std-36).
          listAccessibleMemexes,
          resolveMemexFromEntity: async (kind, id) => {
            const { memexId, readOnly } = await resolveMemexFromEntityForRead(
              userId,
              kind,
              id,
              orgFilter,
            );
            resolvedMemexId = memexId;
            enforceWriteGate(readOnly);
            rlsStore.memexId = memexId;
            return memexId;
          },
          resolveRef: async (ref) => {
            // spec-199 t-14 needed the RLS tenant set before the canonical resolver
            // queries the RLS-gated `documents` table. That used to be a best-effort
            // resolveWorkspaceForRead here, ahead of resolveRefForUser; since
            // spec-590 dec-14 resolveRefForUser looks the Memex up and gates it
            // first, then resolves under that Memex's runWithMemexId itself — so each
            // resolve does the lookup and the read check once, not twice (t-21 review).
            // That is per RESOLVE, not per tool call: a checkout- or phase-gated write
            // reaches this hook from its gates as well as its handler, so one call can
            // still resolve the same ref up to three times.
            const result = await resolveRefForUser(userId, ref, orgFilter);
            resolvedMemexId = result.memexId;
            enforceWriteGate(result.readOnly);
            rlsStore.memexId = result.memexId;
            return result;
          },
          workspaceUrl,
          verbose: input.verbose === true,
          // b-68 t-8 / ac-29: same nudge-channel plumbing as the React
          // surface. `toolName` is the spec name dispatching this handler;
          // `getOrgBlocksForNudge` resolves the principal's Org-overlay
          // blocks at call time (after the ctx resolvers have populated
          // `resolvedMemexId`). Both surfaces composing nudge text via this
          // identical pair is the load-bearing parity guarantee.
          toolName: spec.name,
          getOrgBlocksForNudge: buildNudgeOrgBlocksGetter(
            () => resolvedMemexId,
          ),
        };
        // Throw on error — withTelemetry catches, captures the FULL error
        // (name + message + stack) into mcp_tool_calls.error, then calls
        // handleError to produce the redacted agent-facing envelope.
        //
        // spec-189: handler execution goes through the channel-neutral
        // traffic seam — after a SUCCESSFUL call, the Spec the call resolved
        // to may auto-advance phase and auto-assign the caller (see
        // services/spec-traffic.ts). Identical wiring on the in-app agent
        // surface (agent/tools.ts → executeServerTool) per dec-5.
        //
        // spec-199 t-14: wrap in memexContext.run so the RLS proxy sees
        // rlsStore on every getStore() call in this async subtree.
        const text = await memexContext.run(rlsStore, () => runToolWithSpecTraffic(spec, input, ctx));
        // spec-658: a person still on memex-checkout 0.3.x / 0.4.x is told, once per
        // session, to switch to the memex plugin (services/stale-plugin-notice.ts).
        // spec-511's broader notice stays retired (40132524).
        const staleNotice = await stalePluginNoticeFor(userId, sessionId);
        const finalText = staleNotice ? `${staleNotice}\n\n${text}` : text;
        return images.length > 0 ? { text: finalText, images } : finalText;
      },
      () => resolvedMemexId,
      // spec-156 ac-15: pass the spec so the wrap emits a 'mcp'-channel
      // read/advisory bus event for non-mutating tools on success.
      spec,
      // spec-471 dec-3: the auto-pick disclosure line, if the read path set one.
      () => autoPickNotice,
    );
    // spec-499 dec-1: register the shape as a LOOSE object so an argument the
    // schema doesn't declare SURVIVES validation and reaches the handler.
    //
    // Zod objects strip unknown keys by default, and that strip is what made the
    // forced-facet-ballot failure undiagnosable: a ballot sent as `facet_ballot`
    // and a ballot never sent at all arrived at the handler as the identical
    // state (`input.facetBallot === undefined`), so the server could only report
    // "none was supplied" for both. Preserving the key lets requireLead() name
    // what actually arrived (services/facet-ballot.ts).
    //
    // Safe across every tool: handlers read named fields off `input`, so a
    // surviving unknown key is inert unless a handler deliberately looks for it.
    // Not a contract change either — the published JSON Schema still declares
    // every field and the same `required` set; only `additionalProperties`
    // becomes permissive, which is now an accurate description of the server.
    //
    // Registered via `registerTool` (the config-object API) rather than the
    // positional `tool(...)` overload: that overload accepts ONLY a raw shape and
    // rejects a constructed schema outright ("expected a Zod schema or
    // ToolAnnotations, but received an unrecognized object" — isZodRawShapeCompat
    // returns false for schema instances). `registerTool` runs the same
    // `_createRegisteredTool` path with the same `taskSupport: 'forbidden'`, and
    // passes a schema instance straight through via getZodSchemaObject.
    server.registerTool(
      spec.name,
      {
        description: spec.description,
        inputSchema: forEra(z.looseObject(spec.schema as z.ZodRawShape)),
        annotations: spec.annotations,
        // spec-538 dec-9 option (c): declare the result ceiling instead of
        // guessing at the client's. A property of the transport, not a per-tool
        // classification, which is why it is NOT a `toolManifest` field [per
        // std-16: the manifest is the one source of the tool CONTRACT;
        // `readOnlyHint` lives there because the mutate-coverage gate derives
        // behaviour from it, and nothing here does].
        //
        // This comment used to claim the declaration was "uniform across every
        // tool". It was not: `list_memexes` is registered outside this loop and
        // shipped `_meta: null` for a day (issue-5) while the claim sat here
        // unchallenged, because the guard that was supposed to check it read
        // source text instead of the tool list. Uniformity is now asserted over
        // the server's registered tools, so it is a fact rather than a comment.
        _meta: {
          "anthropic/maxResultSizeChars": DECLARED_CLIENT_RESULT_CEILING_CHARS,
        },
      },
      handler,
    );
  }

  return server;
}

// b-36 T-6: shared ref-resolution path for MCP-side tool calls.
//
// Steps:
//   1. Parse the ref string (so we can recover the namespace/memex slugs
//      without an extra DB hop after the resolver returns).
//   2. Apply the spec-111 read gate to the Memex the ref NAMES, before anything
//      inside it is looked up (spec-590 dec-14, spec-596 t-4, std-7): an
//      unreadable Memex and a missing one get one refusal, whether the ref
//      inside exists or not. Held until the redirect check (step 3).
//   3. Run the canonical resolver. `redirected` propagates as an error
//      message — the resolver caller is expected to retry with newRef.
//   4. Confirm the read gate on the resolved entity's owning memex (a no-op
//      reuse of step 2 in practice) and surface the `readOnly` write flag.
//   5. Compose ResolvedRef for the spec.
// Exported for the resolve-ref-org-scope regression test — verifies that the
// orgFilter passes through to the membership check so OAuth tokens scoped to
// Org A can't reach Org B's entities by canonical ref.
//
// spec-111 t-4: returns ResolvedRef extended with `readOnly`. The dispatch
// wrapper reads it to gate write tools; the value is stripped back to a plain
// ResolvedRef before it reaches the spec handler (which never sees readOnly).
// spec-596 t-4: run a workspace gate and hand back its std-7 refusal instead of
// throwing it, so the caller can decide when to surface it. Any other error throws.
async function refusalOf(gate: () => Promise<unknown>): Promise<McpAuthError | null> {
  const outcome = await readGateOf(gate);
  return outcome instanceof McpAuthError ? outcome : null;
}

// The same, keeping what an admitted gate returned (the named Memex and its write flag),
// so resolveRefForUser looks the Memex up and read-checks it exactly once.
async function readGateOf<T>(gate: () => Promise<T>): Promise<T | McpAuthError> {
  try {
    return await gate();
  } catch (err) {
    if (err instanceof McpAuthError) return err;
    throw err;
  }
}

export async function resolveRefForUser(
  userId: string,
  ref: string,
  orgFilter?: string | null,
): Promise<ResolvedRef & { readOnly: boolean }> {
  const parsed = parseRef(ref);
  if (!parsed.ok) {
    throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
  }
  // std-10 cl-23/cl-47/cl-52 (drift std-10/comments/c-4) — `memexLabel` is the label
  // auth.ts interpolates into its refusals. The caller supplied these slugs in the ref,
  // so echoing them back reveals nothing, whereas an internal UUID is something the
  // caller did NOT hold. The `<namespace>/<memex>` form is also cl-34's `memex`
  // argument shape, so the message is round-trippable per cl-48.
  const memexLabel = `${parsed.ref.namespace}/${parsed.ref.memex}`;
  // READ ACCESS FIRST — ONE gate (spec-590 dec-14, ac-46, ac-37; spec-596 t-4) [per
  // std-7]. The Memex the ref NAMES is looked up and read-gated BEFORE anything inside
  // it is resolved. The resolver takes no caller identity and its not-found `reason`
  // names which part was missing, so letting it answer first was an existence oracle
  // over every ref kind (Spec, doc, Standard, milestone, every child) and over private
  // Memexes themselves. A Memex the caller cannot read and one that does not exist both
  // get resolveWorkspaceForRead's one `memexNotFound` refusal, whether the ref inside
  // exists or not.
  //
  // A refused gate is held, not thrown at once: an old path after a namespace / Memex
  // rename names no Memex, and only the resolver's redirect lookup can say where it
  // went. That answer is gated in turn below — the redirect is told only to a caller
  // who can read its TARGET, so it never names a private Memex's new home to a
  // stranger (std-7 drift c-4).
  const gate = await readGateOf(() => resolveWorkspaceForRead(userId, memexLabel, orgFilter));
  const refused = gate instanceof McpAuthError ? gate : null;
  const namedGate = gate instanceof McpAuthError ? null : gate;
  // The resolver reads the RLS-gated `documents` table, so it runs under the tenant the
  // gate just admitted [per std-36 cl-4]. On a refused gate there is no tenant to set:
  // RLS then fails closed (no rows, never an error), the only answer that can leave
  // this function is the held refusal or a gated redirect, and the owner connection
  // reaches the same answer. (`await resolveCanonicalRef(` is the shape spec-521's
  // ac-11 scan looks for.)
  const result = await runWithMemexId(namedGate?.memexId, async () => await resolveCanonicalRef(parsed.ref));
  if ("redirected" in result) {
    const target = parseRef(result.newRef);
    const targetRefused = target.ok
      ? await refusalOf(() =>
          resolveWorkspaceForRead(userId, `${target.ref.namespace}/${target.ref.memex}`, orgFilter),
        )
      : refused;
    if (targetRefused) {
      // Unreadable source: its own refusal. Readable source moved into a Memex
      // the caller can't read: answer like a missing ref — the target's refusal
      // would name the private destination.
      throw refused ?? new NotFoundError(`Ref "${ref}" not found (${result.missReason})`);
    }
    throw new ValidationError(
      `Ref redirected: "${ref}" now lives at "${result.newRef}". Retry with the new ref.`,
    );
  }
  if (refused) throw refused;
  if ("notFound" in result) {
    throw new NotFoundError(`Ref "${ref}" not found (${result.reason})`);
  }
  // The archived-doc stub is rendered LAST, below every authorization guard — see
  // the ordering note before the `archivedDoc` branch. The demo and read-access
  // guards must therefore be able to inspect the doc for an archived result too,
  // which carries its row directly instead of a ResolvedEntity.
  const guardDoc = "archivedDoc" in result
    ? result.doc
    : "doc" in result.entity
      ? result.entity.doc
      : result.entity.row;
  // spec-178 t-11 / dec-11 (ac-37): a handhold demo spec is inert to the MCP
  // surface — a coding agent must not be able to read it (get_doc/export_doc)
  // or mutate against it (spec(verb: "update"), section(verb: "add"), decision/task writes, …),
  // and every one of those tools resolves its target ref through here. Treat a
  // demo doc as not-found (std-7: missing, not forbidden) so the agent gets the
  // same answer as for a ref that doesn't exist. The board's REST getDoc path
  // is untouched — it never goes through resolveRefForUser.
  if (guardDoc.isDemo) {
    throw new NotFoundError(`Ref "${ref}" not found.`);
  }
  const memexId = guardDoc.memexId;
  // orgFilter (b-31 dec-8) — undefined for PAT (skip), null for personal-only
  // OAuth, <orgId> for Org-scoped OAuth. The read gate enforces it (a private
  // memex outside the OAuth scope falls through to the membership check and
  // surfaces the std-7 "not found" error). `readOnly` is true for a non-member
  // on a public memex.
  //
  // BACKSTOP. The gate already admitted the Memex the ref names, which is the Memex the
  // resolver found the entity in (it walks the same slugs). It runs again only if the
  // two disagree (a Memex renamed or re-created between the two reads), so the entity's
  // own Memex is always the one authorised — never weaker than the single
  // post-resolution check this path used to make.
  const { readOnly } =
    namedGate && namedGate.memexId === memexId
      ? namedGate
      : await assertReadAccessForMemex(userId, memexId, memexLabel, orgFilter);

  // spec-521 dec-2 (ac-1, ac-2, ac-3) — the DOC ref of an archived document on the
  // coding-agent surface. Identical treatment to the in-app agent
  // (agent/tools.ts::resolveRefForAgent) because both inherit the SAME guard from the
  // canonical resolver (dec-1) and share ONE stub formatter. That symmetry is the
  // point of the Spec: the defect was one surface carrying a guard the other lacked,
  // so neither surface decides this for itself.
  //
  // ORDERING IS LOAD-BEARING: this sits BELOW `assertReadAccessForMemex` above, and
  // must stay there. `resolveCanonicalRef` resolves purely from the caller-supplied
  // ref string (namespace slug + memex slug + handle, `services/resolver.ts`) and
  // takes no caller identity, so the read gate is the ONLY thing standing between a
  // caller and another tenant's document — including the `orgFilter` scope this
  // function exists to enforce (an Org-A token must not reach an Org-B entity by
  // canonical ref). The stub emits real content — title, archiving actor, and the
  // free-text reason — so rendering it above the gate would leak that to any
  // authenticated caller who can guess a slug and a sequential `spec-N` handle.
  // An archived doc the caller cannot read must be plain not-found, as a live one is.
  if ("archivedDoc" in result) {
    throw new ArchivedDocError(formatArchivedDocStub(result.doc, ref), undefined, archivedDocIdentity(result.doc));
  }

  // Slugs come from the parsed ref itself — no DB lookup needed for the
  // common case. memexSlugsById is the fallback for callers that build a
  // ResolvedRef from outside the parse path.
  const slugs = { namespace: parsed.ref.namespace, memex: parsed.ref.memex };
  return { entity: result.entity, memexId, doc: guardDoc, slugs, readOnly };
}

// Suppress unused-import warning — `memexSlugsById` is part of the public
// helper surface, exercised in tests.
void memexSlugsById;
