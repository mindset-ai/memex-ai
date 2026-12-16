// spec-366 (sol-1 of audit spec-345, umbrella spec-354): shared handler
// infrastructure extracted from agent/tool-specs.ts. Holds the ToolCtx/ToolSpec
// types, the request-context bridge, and the rendering + guidance-envelope
// helpers every per-domain handler module leans on. tool-specs.ts re-exports the
// externally-imported symbols so no import site moved (std-12 bounded
// components; std-16 tool contract unchanged).

// doc-2 t-1: Single-source tool catalogue used by both surfaces.
//
// Today the MCP server (`mcp/tools.ts`) and the React-UI agent (`agent/tools.ts`)
// each carry their own switch dispatch over the same `services/*` layer. This
// file lifts the shared 30 tools to one canonical spec list, with a per-call
// `verbose` flag deciding whether to assemble full markdown (MCP) or a terse
// status string (the in-app agent loop). Both adapters wrap these specs.
//
// Tool count breakdown (per dec-4 of doc-14):
//   - This file: 30 specs (the shared surface).
//   - MCP-only: `list_memexes` (registered inline in mcp/tools.ts).
//   - Agent-only: 6 `render_*` UI tools (defined in agent/tools.ts).
//
// Adding/changing a tool:
//   - Edit the spec here — both surfaces inherit it.
//   - Update the regression test in `__regression__/tools-coverage.regression.test.ts`
//     if the catalogue shape changes (e.g. a new MCP-only tool).

import { afterCommit } from "../../services/after-commit.js";
import { z, type ZodRawShape } from "zod";
import {
  assertRefNotUuid,
} from "../../mcp/refs.js";
import type { ResolvedEntity } from "../../services/resolver.js";
import type { AgentOnlyToolName } from "../tool-specs.js";
import {
  type AcKind,
} from "../../services/acs.js";
import type { RequestCtx } from "../../services/mutate.js";
import type { AccessibleMemex } from "../../services/skills/skills-service.js";
import { ArchivedDocError, NotFoundError, ValidationError } from "../../types/errors.js";
import { parseRef } from "../../services/refs.js";
import { milestonesEnabled } from "../../services/milestones/index.js";
import { type SketchAc } from "../../mcp/ac-test-sketch.js";
import { getOrgIdForMemex } from "../../services/memexes.js";
import { listOrgScaffoldAdditionsCached } from "../../services/scaffold-additions-cache.js";
import { filterOrgBlocksForMemex } from "../../services/scaffold-additions.js";
import {
  MILESTONE_PAUSE_PROSE,
  operationsOf,
  resolveOperation,
  verbArgOf,
  type GuidanceBlock,
  type ToolName,
  type ToolOperation,
} from "@memex/shared";
import type { MemexSearchHit } from "../../services/memex-search.js";
// Codebase-intelligence service + formatter imports removed per doc-24 dec-1
// alongside the commented-out tool block below. Restore from
// `../mcp/codebase-formatters.js`, `../services/{code-search,repos,files,symbols,endpoints,imports,calls,repo-meta}.js`
// when the tools come back.

// ══════════════════════════════════════
// Tool context
// ══════════════════════════════════════
//
// Both surfaces inject a ctx so the spec can be agnostic about *how* a
// memex is resolved (membership checks for MCP, bound-and-validated for
// the in-app agent) and *what* shape the response should take (full
// markdown vs. terse status string).

export type EntityKind = "doc" | "section" | "decision" | "task" | "comment";

/**
 * b-36 T-6: an entity resolved from a canonical ref, packaged together with
 * the parent doc + namespace/memex slugs so a tool handler can both mutate
 * via the service layer (memexId + entity id) and emit a `ref:` line on the
 * way out (slugs + doc + child seq) without re-querying the DB.
 */
export interface ResolvedRef {
  /** Full entity discriminated union from the resolver. */
  entity: ResolvedEntity;
  /** The owning memex's UUID — same as `entity.row.memexId`, surfaced for ergonomics. */
  memexId: string;
  /** The parent doc — same row as `entity.row` for doc-level kinds. */
  doc: import("../../db/schema.js").Doc;
  /** Namespace + memex slugs, ready to feed into `buildDocRef` / `buildChildRef`. */
  slugs: { namespace: string; memex: string };
}

/**
 * spec-219 Phase 2 (sole-author): the structured signal a handler parks in
 * `ctx.footerSlot` to tell `composeGuidanceEnvelope` WHAT just happened. The
 * handler passes DATA only; `composeGuidanceEnvelope` (via `renderFooterSignal`)
 * owns every WORD. New event shapes get a new variant here — never prose in a
 * handler.
 */
// spec-546: two variants below used `Awaited<ReturnType<typeof
// relatedIssuesForDecision>>`, which made this module depend on
// related-issues.ts while related-issues.ts depends on ToolCtx/ResolvedRef
// here — a cycle. That derived type resolves to exactly MemexSearchHit[], so
// naming it directly removes the edge. Types only, erased at runtime.
export type FooterSignal =
  | {
      kind: "decision_resolved";
      decRef: string;
      // spec-656 (ac-3): the Spec's phase, so the nudge only says "can't move into
      // build" while that is still true (specify).
      phase: string;
      linkedAcs: SketchAc[];
      issueHits: MemexSearchHit[];
    }
  | { kind: "task_completed"; allComplete: boolean; remaining: number }
  | { kind: "doc_transition"; beforeStatus: string; target: string; docType: string }
  | { kind: "doc_created"; docRef: string; docType: string }
  | { kind: "decision_created"; issueHits: MemexSearchHit[] }
  | {
      kind: "ac_created";
      acKind: AcKind;
      sameKindCount: number;
      // implementation-kind only: the build-gate picture, so the footer can push
      // toward build the moment every resolved decision is covered (and name the
      // remaining gaps until then). open/uncovered are dec-N handles.
      coverage?: { phase: string; resolvedCount: number; uncovered: string[]; open: string[] };
    };

/** The single channel from a handler to `composeGuidanceEnvelope`: a structured
 *  `signal` carrying the DATA of what just happened. composeGuidanceEnvelope
 *  (renderFooterSignal) owns the words. A handler never puts prose here. */
export interface FooterSlot {
  signal?: FooterSignal;
  /**
   * spec-560 dec-2 — the same signal, DEFERRED.
   *
   * Deriving a signal usually costs one or more DB reads, and every handler that
   * does so has already committed its row. Computed eagerly, a transient in those
   * reads throws out of the handler and the caller is told the write failed —
   * over a row that exists. Park a thunk instead: `composeGuidanceEnvelope` runs
   * it behind `afterCommit`, so the worst case is a footer that says less.
   *
   * A thunk rather than relocated code on purpose: the derivation needs the
   * handler's locals (`doc`, `kind`, the freshly created row), and a closure keeps
   * them without threading context through the seat.
   *
   * Prefer this over `signal` for anything that must READ to build itself. `signal`
   * stays correct for data the handler already holds in hand.
   */
  compute?: () => Promise<FooterSignal | undefined>;
}

/**
 * spec-560 dec-2 — the ONE way to get a signal out of a slot.
 *
 * A slot carries either a signal in hand or a thunk that must read to build one.
 * Callers must not branch on which: the thunk runs post-commit, so it is resolved
 * behind `afterCommit` and a failure yields `undefined` (a footer that says less)
 * rather than an exception that would report a committed write as failed.
 *
 * `composeGuidanceEnvelope` is the production caller. Tests that assert what a
 * handler produced use this too, rather than reaching for `.signal` directly —
 * otherwise a handler that legitimately defers its read looks like a handler that
 * produced nothing.
 */
export async function resolveFooterSignal(
  slot: FooterSlot | undefined,
): Promise<FooterSignal | undefined> {
  if (slot?.signal) return slot.signal;
  if (!slot?.compute) return undefined;
  const computed = await afterCommit("footer signal derivation", slot.compute);
  return computed.ok ? computed.value : undefined;
}

/** spec-660: an image a handler hands back as MCP image content (base64 bytes). */
export interface ToolImage {
  data: string;
  mimeType: string;
}

export interface ToolCtx {
  userId: string;
  /**
   * spec-660 (dec-2): hand an image back with this call's result, as an MCP image
   * content block after the text. Set per call by the MCP surface; undefined on the
   * in-app agent, where a handler lists the asset instead. A handler checks for it.
   */
  attachImage?: (image: ToolImage) => void;
  /**
   * spec-203 Layer 2 (dec-2): the MCP `Mcp-Session-Id` for this call, threaded
   * from the dispatch layer (`createMcpServer`). The centralized footer machine
   * (`formatState`) keys its once-per-(user, session, spec, phase) full-handoff
   * delivery on it. Present only on the MCP surface; undefined for the in-app
   * agent (which is primed via the shared_nudge channel, spec-123 dec-8) and for
   * hand-rolled test ctxes — both keep the compressed-essence footer path.
   */
  sessionId?: string;
  /**
   * spec-156 ac-19: the surface invoking this handler — `mcp` for the MCP
   * server wrap (`mcp/tools.ts`), `in_app_agent` for the React agent loop
   * (`agent/tools.ts` → `buildAgentCtx`). Handlers that thread a channel into a
   * downstream `mutate()`/`RequestCtx` (e.g. spec(verb: update)'s tag writes) MUST read
   * it here instead of hardcoding — otherwise Pulse misattributes agent-driven
   * activity as MCP. Optional + defaults to `mcp` at the call site so the many
   * hand-rolled test ctxes (which never set it) keep their historic behaviour.
   */
  channel?: "mcp" | "in_app_agent";
  /**
   * Display name of the acting user, set ONLY on the in-app agent path (the
   * agent acts on behalf of the signed-in human). When present, user-authored
   * artifacts like comments are attributed to this name with source='human'
   * (spec-126 change-10). The MCP path leaves it undefined and keeps the
   * historic 'Memex agent' / source='agent' attribution.
   */
  userName?: string;
  /**
   * MCP: resolveMemexFromEntity-bound — looks up the entity and asserts
   * the user is an active member of its memex.
   * Agent: validates the entity belongs to the pre-bound memexId; throws
   * NotFoundError otherwise (defence-in-depth against tenant cross-talk).
   *
   * Legacy — used only by callers that haven't migrated to ref-based
   * resolution. New code calls `resolveRef` instead.
   */
  resolveMemexFromEntity: (kind: EntityKind, id: string) => Promise<string>;
  /**
   * MCP: resolveWorkspace-bound — picks the user's memex by namespace slug.
   * Agent: returns the pre-bound memexId, ignoring the `memex` arg.
   */
  resolveMemex: (memex?: string) => Promise<string>;
  /**
   * spec-692 t-4 (dec-2): whether this caller is a MEMBER of a Memex it has already resolved
   * (canWriteMemex, with the surface's own scope). Measured Outcome numbers are shown to
   * members only, so a read that can serve a non-member of a public Memex asks this before
   * it renders them. The MCP surface binds it with the OAuth token's Org filter; where it is
   * unset, the reader falls back to the plain membership predicate.
   */
  isMemberOf?: (memexId: string) => Promise<boolean>;
  /**
   * spec-300 dec-25: enumerate the Memexes this caller may read, for the
   * cross-Memex skills union (`list_skills({ all_memexes: true })`). This is the
   * authorization seam — the handler never decides which Memexes are visible.
   * MCP binds it to the org-scoped membership list (std-4 + the OAuth Org-scope
   * filter); the in-app agent binds it to the single Memex its chat is scoped to.
   *
   * Optional for the same reason as `getOrgBlocksForNudge` below: the many
   * hand-rolled test ctxes never set it. BOTH real surfaces do, so it is always
   * present in production; the `all_memexes` handler guards on its absence.
   */
  listAccessibleMemexes?: () => Promise<readonly AccessibleMemex[]>;
  /**
   * b-36 T-6: resolve a canonical ref (`<ns>/<mx>/<doc-type>/<handle>[/...]`)
   * to its entity row, parent doc, and namespace/memex slugs — and assert
   * the caller has membership on the owning memex. Throws on parse error,
   * missing entity, or membership denial.
   */
  resolveRef: (ref: string) => Promise<ResolvedRef>;
  /**
   * Build a tenant URL (`${origin(APP_BASE_URL)}/${namespace}/${memex}`) for
   * verbose output. Path-based per std-2, host-agnostic. Agent passes a no-op
   * (returns empty string) since terse output never renders URLs.
   */
  workspaceUrl: (memexId: string) => Promise<string>;
  /**
   * Selects response shape:
   *   true  → assemble full doc state and format via the existing
   *           formatters (MCP).
   *   false → return a terse status string compatible with the agent's
   *           current `executeServerTool` returns (UI agent loop).
   */
  verbose: boolean;
  /**
   * spec-538 dec-12 A: the length of the body the handler rendered, set by the
   * choke point (`runToolWithSpecTraffic`) on the ctx it hands the seat, so the
   * seat can tell whether the full guidance blocks still fit under the declared
   * ceiling before it claims them. Absent everywhere else, which keeps the
   * seat's behaviour from before dec-12.
   */
  responseBodyChars?: number;
  /**
   * The doc UUID the agent is currently editing, if any. Set by the in-app
   * agent when the chat is bound to a specific doc; unset for the creation
   * phase (no doc yet) and for the MCP surface (no bound doc). Used by
   * `search_memex` to exclude self-hits by default — the agent already has
   * the current doc in its Document Context system block, so search
   * regurgitating it adds noise without signal.
   */
  currentDocId?: string;
  /**
   * b-68 t-8 / ac-29: name of the tool currently dispatching this handler.
   * Threaded into the nudge channel so `toNudge({ tool, ... })` picks up
   * per-tool Org additions targeting this exact tool. Both surfaces (the
   * MCP server in `mcp/tools.ts` and the React agent in `agent/tools.ts`)
   * MUST populate this — it's the load-bearing signal that keeps both
   * surfaces composing identical nudge text for the same (tool, phase)
   * pair.
   */
  toolName?: string;
  /**
   * spec-511 t-12: the `"<tool>:<verb>"` operation this call performs, resolved
   * from the manifest by runToolWithSpecTraffic (the seam both surfaces share).
   * Keys the per-operation footer steer, so a steer for one verb of a folded tool
   * never fires on its siblings. Unset outside that seam, and for a verb the tool
   * does not declare.
   */
  toolOperation?: string;
  /**
   * spec-511 t-15: set by a read that DELEGATES to a named tool's handler —
   * `get(view: content)` on a document, section, decision or task ref runs
   * get_doc's — so the envelope treats the response as that tool's for the
   * orient overview (spec-249), and `get` answers byte-identically to get_doc
   * (ac-26). Unset everywhere else, where `toolName` decides.
   */
  readAs?: ServerToolName;
  /**
   * b-68 t-8 / ac-29: lazy fetcher for the principal's Org's enabled
   * `org_scaffold_additions`, threaded into the nudge channel so
   * `toNudge({ orgBlocks, ... })` can merge Org overlay blocks with the
   * base `BASE_SCAFFOLD` content. Both surfaces populate this with the
   * cached `listOrgScaffoldAdditionsCached` reader (per b-68 t-11) so the
   * hot path stays O(1) inside the 30s TTL.
   *
   * Lazy — only invoked when a handler reaches a spec doc state
   * formatter. Most tool calls (search, list, comments) don't need it, so
   * we don't pay the lookup cost up front. Returns `[]` when the bound
   * memex has no Org context (personal namespaces).
   */
  getOrgBlocksForNudge?: () => Promise<readonly GuidanceBlock[]>;
  /**
   * spec-510 t-10 (ac-22): the key spec-510's guidance cadence claims against —
   * ONE resolver, both surfaces, so the seat has a single thing to call and no
   * branching on channel.
   *
   *   MCP     → the `Mcp-Session-Id` (see `mcpCadenceKey`)
   *   in-app  → the React agent's conversation/thread id
   *             (`conversationCadenceKey`)
   *
   * LAZY for the same reason `getOrgBlocksForNudge` is: the in-app half is a DB
   * read, and most tool calls never reach a Spec footer. Resolving it eagerly in
   * `buildAgentCtx` would put a query on the hot path of every in-app call.
   *
   * WHY NOT REUSE `sessionId`: that field is a plain string, so the in-app
   * surface would have to resolve eagerly to populate it. WHY NOT A SECOND PLAIN
   * FIELD: every consumer would then have to know which of the two to read. One
   * thunk avoids both.
   *
   * Resolves to undefined where the surface genuinely has no key — a stateless
   * MCP path, a chat not bound to a document, or a conversation whose row does
   * not exist yet. The documented fallback is to emit guidance IN FULL, i.e. the
   * pre-spec-510 behaviour; never fabricate a key.
   *
   * NOT the same as `sessionId`, which stays MCP-only and keeps its existing
   * consumers (the spec-203 handoff claim, checkout's `thread`).
   */
  cadenceKey?: () => Promise<string | undefined>;
  /**
   * spec-219 dec-3 (t-3): the stable slot a handler parks its dynamic footer
   * nugget in — the result-reporting / steering text it used to inject as a
   * `{ zone: "footer" }` block on its own `formatState` call. The single seat
   * (`composeGuidanceEnvelope`) reads it and folds it into the footer, so the
   * choke point lands it AFTER `FOOTER_DELIMITER` and the telemetry split
   * persists it to `mcp_tool_calls.footer_text` (it never was while the nugget
   * rode the body, before the delimiter). A shared mutable holder: the choke
   * point (`runToolWithSpecTraffic`) creates one, threads it into the handler's
   * ctx, and reads it back when it composes the envelope. Absent on hand-rolled
   * test ctxes that bypass the choke — there the nugget is simply not delivered,
   * exactly as any footer needs the choke to attach it.
   */
  footerSlot?: FooterSlot;
  /**
   * spec-219 Phase 2, renamed by spec-598 dec-9: this response is about this
   * document; compose its envelope. For a tool that resolved no ref to it, so the
   * normal `resolveRef` target capture never fired: `create_doc` (the doc it just
   * made) and the milestone writes (they take the milestone by handle). The choke
   * sets this; handlers call it.
   */
  recordTargetDoc?: (memexId: string, docId: string) => void;
  /**
   * spec-598 dec-3: the slugs of the ref the call resolved, set by the choke point
   * on the ctx it hands the seat, so a Spec's milestone line names the milestone's
   * canonical ref without a slug lookup [per std-39]. Absent when nothing resolved.
   */
  targetSlugs?: { namespace: string; memex: string };
  /**
   * spec-656 dec-3: set by the choke point when this is a read-only call whose
   * primary `ref` is an item of a Spec (a decision, task, AC, section, comment or
   * issue), so the seat names that Spec's phase rather than handing the caller the
   * Spec's working prompt ("You are now in …").
   */
  readsItem?: boolean;
}

/**
 * spec-122 dec-5 — turn a ToolCtx into the RequestCtx the source-table services
 * thread into mutate() and stamp onto the activity contract columns. Carries WHO
 * (actorUserId; actorName when the surface knows it — the in-app agent does, the
 * MCP surface leaves it for the service to resolve) and HOW (channel defaults to
 * 'mcp' for the same reason the dispatch layer does — a hand-rolled test ctx
 * without a channel is the MCP server) plus the per-client session id.
 */
// The return type names the channel as always present (it is: defaulted to 'mcp'
// below), so services that require a threaded channel — spec-589's PauseCtx — accept it.
export function reqCtx(ctx: ToolCtx): RequestCtx & { readonly channel: NonNullable<RequestCtx["channel"]> } {
  return {
    actorUserId: ctx.userId,
    ...(ctx.userName !== undefined ? { actorName: ctx.userName } : {}),
    channel: ctx.channel ?? "mcp",
    ...(ctx.sessionId !== undefined ? { clientId: ctx.sessionId } : {}),
  };
}

/**
 * b-68 t-8 / ac-29: lazy fetcher for the principal Org's enabled
 * `org_scaffold_additions`, used by both surfaces (MCP + React) to populate
 * `ToolCtx.getOrgBlocksForNudge`. Pulling this helper through one shared
 * function keeps the merge contract identical across surfaces — both call
 * `listOrgScaffoldAdditionsCached(orgId, { enabledOnly: true })` exactly
 * the way the runtime nudge composer expects.
 *
 * Personal namespaces (memexes with no owning Org) return `[]` — the nudge
 * composer is shaped to accept an empty Org-blocks list (per ac-25), so the
 * caller doesn't need to special-case "no org" anywhere downstream.
 *
 * `getMemexId` is a thunk so the fetcher resolves the memexId at call time
 * (after the spec handler has resolved a ref / memex). On surfaces where
 * the memexId isn't known until a resolveMemex/resolveRef hop fires, this
 * lets us bind the getter into the ctx up-front without depending on the
 * resolution order.
 */
/**
 * spec-510 t-10 (ac-22): the MCP surface's `cadenceKey`. Trivial by design — the
 * dispatch layer already threaded the session id in, so there is nothing to
 * resolve. It exists as a named builder rather than an inline arrow so both
 * surfaces read the same way at their construction sites, and so the
 * "no session → no key → emit in full" branch has one place to be tested.
 */
export function mcpCadenceKey(
  sessionId: string | undefined,
): () => Promise<string | undefined> {
  return async () => sessionId;
}

/**
 * spec-510 t-13 (ac-27): the in-app surface's `cadenceKey`, MEMOISED.
 *
 * Why it moved here from an inline arrow at the construction site. The cadence
 * key is now resolved TWICE per response — once at the seat, to decide
 * suppression, and once at the choke point, to record what the response cost.
 * On this surface the resolver reads the database, so an un-memoised thunk would
 * put a second query on the hot path of every in-app tool call [per std-39] to
 * answer a question it already answered.
 *
 * Memoised on the THUNK, not on the underlying function: the thunk is built once
 * per request ctx, so the cache lives exactly as long as the request and cannot
 * leak a conversation id across users or turns. A module-level cache on
 * `conversationCadenceKey` would have to be keyed and invalidated, which is the
 * kind of correctness someone eventually gets wrong.
 *
 * The promise is cached, not the value — two callers in the same tick share one
 * in-flight read rather than starting two.
 */
export function memoisedCadenceKey(
  resolve: () => Promise<string | undefined>,
): () => Promise<string | undefined> {
  let pending: Promise<string | undefined> | undefined;
  return () => (pending ??= resolve());
}

export function buildNudgeOrgBlocksGetter(
  getMemexId: () => string | undefined,
): () => Promise<readonly GuidanceBlock[]> {
  return async () => {
    const memexId = getMemexId();
    if (!memexId) return [];
    const orgId = await getOrgIdForMemex(memexId);
    if (!orgId) return [];
    // spec-193 t-5: the cache holds every enabled row for the Org (account-wide
    // + per-memex). Filter to this memex's view — account-wide rows plus the
    // rows scoped to THIS memex — so a per-memex override never bleeds into a
    // sibling memex under the same namespace.
    const all = await listOrgScaffoldAdditionsCached(orgId, { enabledOnly: true });
    return filterOrgBlocksForMemex(all, memexId);
  };
}

// MCP `ToolAnnotations` hints — surfaced to clients (Claude) so they can vary
// behaviour (e.g. ask the user to confirm before calling a destructive tool).
// Required by the Anthropic Connectors Directory (b-31 W2): every tool must
// carry `title`, `readOnlyHint`, and `destructiveHint`. Misclassifying a
// destructive tool as readOnly means Claude calls it without confirmation, so
// these are kept verbatim in `__regression__/tool-annotations.regression.test.ts`.
interface ToolAnnotations {
  /** Human-readable display name shown in tool pickers. */
  title: string;
  /** True if the tool does not modify any state. */
  readOnlyHint: boolean;
  /**
   * True if the tool performs an irreversible mutation (delete, hard drop, etc.).
   * False for reversible mutations (update_*, create_* — all can be reverted by
   * a follow-up tool call).
   */
  destructiveHint: boolean;
}

/** spec-511 t-1 (ac-17): every name a server tool can carry — the MCP manifest's
 *  names plus the in-app-only tools that are deliberately absent from it. */
export type ServerToolName = ToolName | AgentOnlyToolName;

/** spec-511 t-1 (ac-17): build a tool-name allow-list whose members are checked
 *  against the real catalogue at compile time. A renamed or misspelled tool fails
 *  `tsc` here instead of silently dropping out of the set. The result is typed
 *  `ReadonlySet<string>` so callers keep testing arbitrary incoming names. */
export function toolNameSet(names: readonly ServerToolName[]): ReadonlySet<string> {
  return new Set(names);
}

/** spec-511 t-8 (dec-6, ac-16): one operation a server tool performs — a
 *  manifest `"<tool>:<verb>"`, or the bare name of an in-app-only tool (those are
 *  off the manifest and dispatch no verb). The grain every gate and allow-list
 *  decides at, so folding several operations into one tool cannot widen a gate. */
export type ServerOperation = ToolOperation | AgentOnlyToolName;

/** spec-511 t-8: build an operation allow-list, checked against the manifest at
 *  compile time like `toolNameSet`. Test membership with `operationAllowed`. */
export function operationSet(operations: readonly ServerOperation[]): ReadonlySet<string> {
  return new Set(operations);
}

/** spec-511 t-8: does `allowed` admit this call? The call's operation is
 *  resolved from the manifest (a single-verb tool's one verb, else `input.verb`).
 *  A verb the tool does not declare is admitted only when EVERY verb of the tool
 *  is — the handler's schema then rejects it exactly as before, and a partially
 *  allowed tool still fails closed. An off-manifest name is looked up as is. */
export function operationAllowed(
  allowed: ReadonlySet<string>,
  toolName: string,
  input: Readonly<Record<string, unknown>>,
): boolean {
  const operation = resolveOperation(toolName, input);
  if (operation) return allowed.has(operation.key);
  const declared = operationsOf(toolName);
  if (declared.length > 0) return declared.every((key) => allowed.has(key));
  return allowed.has(toolName);
}

/** spec-511 t-8: does `allowed` admit at least one operation of this tool? The
 *  definition filter's question — which tools a surface should SEE. */
export function anyOperationAllowed(allowed: ReadonlySet<string>, toolName: string): boolean {
  const declared = operationsOf(toolName);
  if (declared.length === 0) return allowed.has(toolName);
  return declared.some((key) => allowed.has(key));
}

export interface ToolSpec {
  name: ServerToolName;
  description: string;
  schema: ZodRawShape;
  /** MCP tool annotations (b-31 W2). */
  annotations: ToolAnnotations;
  /** Returns the response text. Adapters wrap into MCP/agent shapes. */
  handler: (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;
}

/** spec-511 t-15: a read `get(ref, view)` dispatches to — a former tool's
 *  handler, unchanged, so each view answers exactly as the tool it replaced. Its
 *  name, annotations and schema left with the tool: `get` declares its own. */
export type ReadView = Pick<ToolSpec, "handler">;

// ══════════════════════════════════════
// Shared description fragments
// ══════════════════════════════════════

export const MEMEX_DESC =
  'Memex identifier in `<namespace>/<memex>` form (e.g. "mindset/website-rewrite") — same string the user types in the browser. ' +
  "Optional if you have only one Memex; required otherwise. " +
  "Which Memex a change lands in is the user's choice: users often belong to several, and the personal one is not a default. " +
  "list_memexes() returns the values.";

/**
 * Per dec-1 of doc-20: every shared tool spec accepts an optional `verbose`
 * input flag. Default (unset / false) returns a terse confirmation; true
 * routes through the existing markdown formatters to return the full doc
 * state. Exported as a single shared zod fragment so naming + description
 * stay consistent across all 30 specs (per §4 Risks R1) — every
 * `spec.schema.verbose` references THIS instance by identity, enforced by
 * the audit suite.
 */
export const VERBOSE_FIELD = z
  .boolean()
  .optional()
  .describe(
    "When true, return the full markdown response (doc state + formatters). " +
      "Default false returns a terse confirmation.",
  );

/**
 * spec-565 dec-1 / ac-4 — the CONTENT-bearing optional parameter names of a tool's
 * schema, in declaration order. This is the ONE place the `verbose` exclusion is
 * stated; every caller derives from here rather than hand-listing names.
 *
 * Why derive rather than hand-list: the ballot refusal names every absent optional,
 * and a hand-kept list silently goes stale the day a verb gains a parameter — the
 * message then describes a contract that no longer exists. spec-565 t-5 planned a
 * std-16-style parity test binding list to schema; Zod 4's `.isOptional()` lets them
 * be deduped instead, which is strictly better: a parity test reports a disagreement,
 * derivation makes one unrepresentable.
 *
 * `verbose` is dropped by IDENTITY against VERBOSE_FIELD, not by name — the same
 * invariant the tool-spec audit already enforces on `spec.schema.verbose`. A
 * name-based check would drop a genuine content optional that happened to be called
 * `verbose`, and keep a VERBOSE_FIELD bound under any other name.
 */
export function contentOptionalsOf(shape: ZodRawShape): string[] {
  return Object.entries(shape)
    .filter(([, field]) => {
      if (field === VERBOSE_FIELD) return false;
      // Zod 4 types a raw shape's values as `$ZodType`, which does not carry
      // `isOptional()` at the type level even though every `ZodType` has it at
      // runtime. Narrowed here, once, rather than loosening the parameter type.
      return (field as unknown as z.ZodType).isOptional();
    })
    .map(([name]) => name);
}

// ══════════════════════════════════════
// Helpers
// ══════════════════════════════════════

// ──────────────────────────────────────────────────────────────────────────
// spec-249 — the live spec-status overview that orients a cold picker-upper.
//
// One synthesized line — phase + a FULL state census + the single next action —
// pushed onto EVERY orientation read (get_doc / list_acs / assess_spec), on both
// terse and verbose reads (ORIENT_READ_TOOLS, below). It is PUSHED, not pulled:
// the cold agent never opts in, and (the lesson that reopened this spec) cannot
// be depended on to set `verbose` or to read through any one tool. Pure data,
// read from current state, so the line is LIVE — it changes every call as
// decisions resolve, tasks complete, and ACs pass or fail (ac-3). No phase prose
// lives here; the phase essence in the same footer is the single source (ac-6).
// ──────────────────────────────────────────────────────────────────────────

// `pathLikeForDomain` removed per doc-24 dec-1 — only the codebase-intelligence
// tools called it.

// ══════════════════════════════════════
// Specs
// ══════════════════════════════════════
//
// b-67 t-2 [per std-19]: the CANONICAL tool list + its presentation metadata
// (summary / args / group) live in `@memex/shared/tool-manifest.ts`. This
// array is the runtime half of that contract — it supplies the Zod schema +
// handler + MCP annotations for each tool, plus the rich `description` strings
// the live MCP / agent surfaces emit. The manifest carries the terse reference
// metadata the React UI Init Prompt renders.
//
// The two halves are NOT physically deduped (this matches the existing
// MCP ↔ agent parity pattern in this codebase — parity is enforced by test,
// not by a single physical source). The b-67 regression test in
// `__regression__/tools-coverage.regression.test.ts` asserts the manifest's
// tool-name set equals the registered MCP surface, so adding / removing /
// renaming a tool here forces a matching edit in the manifest. `list_memexes`
// is the one tool registered inline in `mcp/tools.ts` (not in this array), so
// the cross-check below excludes it — see `manifestVsSpecsDiff`.

// ══════════════════════════════════════
// Internal helper: canonical-ref resolution at tool boundary
// ══════════════════════════════════════
//
// b-36 D-7 / T-6: tool inputs accept canonical refs only — no UUIDs, no
// `<prefix>-N` handles in isolation. This helper enforces the boundary,
// delegates to `ctx.resolveRef` (which runs the resolver + membership), and
// optionally asserts the resolved kind matches what the tool expects.
//
// Expected kinds for ref-acting tools:
//   - doc-level CRUD (`get_doc`, `spec`, `section(verb: "add")`, `decision(verb: "create")`,
//     `task(verb: "create")`, `list_tasks`, `list_comments` with docId, `assess_spec`)
//     expect kind ∈ {spec, doc, standard, execution-plan}.
//   - section CRUD (`section(verb: "update")`) expects kind === 'section'.
//   - decision verbs (`decision(verb: "update")`, `decision(verb: "resolve")`,
//     `decision(verb: "approve")`, `decision(verb: "reject")`) expect kind === 'decision'.
//   - task verbs (`task(verb: "update")`, `task_delete`) expect kind === 'task'.
//   - comment(verb: "resolve") expects kind === 'comment'.
//   - comment(verb: "add") / `list_comments` accept any of {section, decision, task}.

// spec-590: a milestone is doc-like, so the existing `section` and `comment` verbs
// accept a milestone ref (its need is written in ordinary doc sections).
type DocLikeKind = "spec" | "doc" | "standard" | "execution-plan" | "milestone";
const DOC_LIKE_KINDS = new Set<DocLikeKind>(["spec", "doc", "standard", "execution-plan", "milestone"]);

export function isDocLikeKind(kind: ResolvedEntity["kind"]): kind is DocLikeKind {
  return DOC_LIKE_KINDS.has(kind as DocLikeKind);
}

export async function resolveRefArg(
  ctx: ToolCtx,
  ref: string,
  argName = "ref",
): Promise<ResolvedRef> {
  if (typeof ref !== "string" || ref.length === 0) {
    throw new ValidationError(`${argName} is required.`);
  }
  assertRefNotUuid(ref, argName);
  let resolved: ResolvedRef;
  try {
    resolved = await ctx.resolveRef(ref);
  } catch (err) {
    // An archived milestone's doc ref renders the archive stub (spec-521), which
    // names the milestone — so with the switch off it too must read as absent. So
    // must a MISSING child of a hidden milestone (t-12 review M1): the resolver's
    // "section_not_found: s-99 on doc ms-1" would confirm ms-1 exists.
    if (err instanceof ArchivedDocError || err instanceof NotFoundError) {
      await assertMilestoneRefVisible(ctx, ref);
    }
    throw err;
  }
  if (resolved.doc.docType === "milestone") await guardMilestoneRef(ctx, ref, resolved);
  return resolved;
}

// ══════════════════════════════════════
// spec-590: milestone refs at the ref boundary
// ══════════════════════════════════════
//
// Every ref-taking handler resolves through resolveRefArg, so the two rules a
// milestone ref (`…/milestones/ms-N`, or any child of one) needs live here, once:
//
//   1. SWITCHED OFF (ac-38, ac-10). The tool list is the same for every Memex, so
//      a Memex with Milestones off must answer a milestone ref exactly as it answers
//      a ref that does not exist: the resolver's own not-found, word for word. Read
//      access has already been checked by the surface's resolver (std-7), so this
//      reveals nothing a member could not already see.
//   2. SPEC-ONLY VERBS (t-4's finding). `milestone` is a doc-like kind so that
//      `section` and `comment` accept it, which also lets every kind-only check pass
//      a milestone ref. One table names the operations that apply to Specs only and,
//      for each, the path that does apply — keyed by the "<tool>:<verb>" the shared
//      seam resolved (ToolCtx.toolOperation), so no handler carries its own guard.

/** The canonical not-found an absent `ms-N` gets from the ref resolver — the
 *  `doc_not_found` reason both surfaces interpolate (services/resolver.ts). */
function absentMilestoneRef(ref: string): NotFoundError {
  const parsed = parseRef(ref);
  const where = parsed.ok
    ? `${parsed.ref.docType}/${parsed.ref.docHandle} in ${parsed.ref.namespace}/${parsed.ref.memex}`
    : ref;
  return new NotFoundError(`Ref "${ref}" not found (doc_not_found: ${where})`);
}

/** A milestone ref the resolver refused (archived, or a missing child): with the
 *  switch off, answer exactly as an absent milestone does. Any other ref, or a Memex
 *  with the switch on, keeps the resolver's own error. */
async function assertMilestoneRefVisible(ctx: ToolCtx, ref: string): Promise<void> {
  const parsed = parseRef(ref);
  if (!parsed.ok || parsed.ref.docType !== "milestones") return;
  // A Memex the caller cannot reach keeps the resolver's original not-found (std-7):
  // this check only ever narrows an answer inside a readable Memex.
  const memexId = await ctx.resolveMemex(`${parsed.ref.namespace}/${parsed.ref.memex}`).catch(() => null);
  if (memexId && !(await milestonesEnabled(memexId))) throw absentMilestoneRef(ref);
}

const MILESTONE_AC_PATH = 'Milestone ACs are added and edited with milestone(verb: "ac").';
const MILESTONE_HAS_NO_PHASE =
  "A milestone has no phase lifecycle: it moves from Plan to In progress when a person starts it on its page.";
// spec-592 t-5 (dec-5): a milestone pauses through its own verbs, which can pause its
// Specs with it, on the person's go-ahead; a milestone has no `proceed`, since its own
// pause stops no agent call. The words are the Scaffold's, with the rest of the pause prose.
const MILESTONE_PAUSE_PATH = MILESTONE_PAUSE_PROSE.specPauseOnMilestone;
const MILESTONE_PROCEED_PATH = MILESTONE_PAUSE_PROSE.specProceedOnMilestone;

/** The operations that act on Specs only, and what to do with a milestone instead. */
const SPEC_ONLY_OPERATIONS: ReadonlyMap<ServerOperation, string> = new Map<ServerOperation, string>([
  ["ac:create", MILESTONE_AC_PATH],
  ["ac:update", MILESTONE_AC_PATH],
  ["ac:link", MILESTONE_AC_PATH],
  ["ac_delete:delete", `${MILESTONE_AC_PATH} A milestone AC is never hard-deleted.`],
  ["task:create", "A milestone has no tasks: its work is its Specs. Create the task on one of them."],
  ["decision:create", "A milestone has no decisions: record the decision on one of its Specs."],
  [
    "spec:update",
    'Change its title, owner, assignees, target or references with milestone(verb: "update"); archive it with milestone(verb: "archive").',
  ],
  ["spec:supersede", MILESTONE_HAS_NO_PHASE],
  ["spec:override", MILESTONE_HAS_NO_PHASE],
  // spec-589 t-3: a pause is set on Specs. No Spec handle here [per std-22].
  ["spec:pause", MILESTONE_PAUSE_PATH],
  ["spec:unpause", MILESTONE_PAUSE_PATH],
  ["spec:proceed", MILESTONE_PROCEED_PATH],
  ["assess_spec:assess", MILESTONE_HAS_NO_PHASE],
  ["ground_spec:ground", "Code-grounding is recorded on Specs; ground the milestone's Specs instead."],
  ["set_sensitive:set-sensitive", "The sensitive flag is set on Specs; set it on one of the milestone's Specs."],
  ["list:acs", "Read a milestone's ACs with get({ ref }) on the milestone."],
  ["list:tasks", "A milestone has no tasks: list the tasks of one of its Specs."],
  ["list:issues", "A milestone has no Issues: list the Issues of one of its Specs."],
]);

/** `ac(verb: "create")`, or the bare name of a single-verb tool. */
function operationLabel(operation: string): string {
  const [tool, verb] = operation.split(":");
  return operationsOf(tool).length > 1 ? `${tool}(${verbArgOf(tool)}: "${verb}")` : tool;
}

async function guardMilestoneRef(ctx: ToolCtx, ref: string, resolved: ResolvedRef): Promise<void> {
  if (!(await milestonesEnabled(resolved.memexId))) throw absentMilestoneRef(ref);
  const operation = ctx.toolOperation;
  const remedy = operation ? SPEC_ONLY_OPERATIONS.get(operation as ServerOperation) : undefined;
  if (operation && remedy) {
    throw new ValidationError(`${operationLabel(operation)} does not apply to a milestone (${ref}). ${remedy}`);
  }
}
