// spec-585 t-3 (dec-3, std-38 cl-6): the in-app agent tool surface — the ONE place an
// in-app agent's tool call is authorised and executed.
//
//   GET  …/definitions?mode=<mode>  the tool definitions a mode may call (page-tool schemas)
//   POST …/execute                  run one tool call as the signed-in user
//
// Mounted twice: under /api/<ns>/<mx>/agent-tools for the Mindset agents' page tools,
// and under /llm/tools for the legacy engine until it is deleted (spec-585 t-8), so
// both engines pass through the same gates.
//
// Every gate is re-derived here on every request and never trusted from the client —
// a Mindset page tool runs model-chosen arguments in the browser, so the server is the
// only place authority can live (dec-3):
//   1. write capability   (canWriteMemex — non-writers are read-only everywhere)
//   1b. in-app availability (spec-603 — `milestone` is MCP-only, on every path)
//   2. mode scope         (MODE_TOOLS / the creation surface; spec is governed by 3+4)
//   3. done-phase guard   (no mutation while bound to a done Spec — was client-only)
//   4. reviewer role      (doc_members)
// A blocked call never reaches a handler, mutate() or the bus [per std-8].
import { Hono } from "hono";
import { z } from "zod/v4";
import { verbArgOf } from "@memex/shared";
import {
  executeServerTool,
  getToolDefinitions,
  isOperationAllowedInCreation,
  isOperationAllowedInMode,
  isReadOnlyTool,
  isToolAllowedForReviewer,
  isToolAllowedInMode,
  isToolAvailableInApp,
  isUiTool,
} from "../agent/tools.js";
import { logToolExecution } from "../agent/logger.js";
import type { SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { requireMemexId } from "./shared.js";
import { canWriteMemex, READ_ONLY_PUBLIC_MESSAGE } from "../mcp/auth.js";
import { resolveBoundDoc, resolveRole } from "../services/doc-members.js";
import { buildAgentContext } from "../mindset/agent-context.js";
import { HOST_READS, hostReadDefinitions } from "../mindset/host-reads.js";
import { panelToolDefinitions } from "../mindset/onboarding-panel-tools.js";
import { readOnboardingState, readWaitingDecisions } from "../mindset/onboarding-state.js";

type Env = MemexResolverEnv & SessionEnv;

const MODES = ["spec", "creation", "drift", "scaffold", "standards", "issues", "skills", "onboarding"] as const;

export const agentToolsRouter = new Hono<Env>();

// ──────────────────────────────────────────────
// GET /definitions?mode=<mode>&reviewer=<bool>
// ──────────────────────────────────────────────

/** The host-page tools the Memex page implements itself (std-38 cl-1). Every other
 *  render_* UI tool belonged to the legacy chat renderer and is not offered. */
const HOST_PAGE_TOOLS = new Set(["render_navigate", "render_confirmation", "render_handoff"]);

agentToolsRouter.get("/definitions", async (c) => {
  const mode = z.enum(MODES).safeParse(c.req.query("mode") ?? "spec");
  if (!mode.success) return c.json({ error: "Unknown mode" }, 400);
  const reviewer = c.req.query("reviewer") === "true";
  const tools = getToolDefinitions({ reviewer, mode: mode.data })
    .filter((t) => !isUiTool(t.name) || HOST_PAGE_TOOLS.has(t.name))
    .map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.input_schema }));
  // The mode's Memex-wide reads (mindset/host-reads.ts): host-page tools answered by
  // GET /read below, never by /execute. They replace lists that outgrew situational
  // awareness's cap on a real Memex.
  // spec-643: the onboarding agent's action-panel render tools, answered by its page.
  const all = [...tools, ...hostReadDefinitions(mode.data), ...panelToolDefinitions(mode.data)];
  return c.json({ mode: mode.data, tools: all });
});

// ──────────────────────────────────────────────
// GET /onboarding-state
// ──────────────────────────────────────────────
// spec-643: the next-step resolver's answer for the signed-in user in this Memex, for the
// Getting Started B page — the same answer the agent reads through onboarding_state, plus
// the titles and options of the decisions waiting on them so the panel can show one.

agentToolsRouter.get("/onboarding-state", async (c) => {
  const memexId = requireMemexId(c);
  const memex = `${c.req.param("namespace")}/${c.req.param("memex")}`;
  const state = await readOnboardingState({ memexId, memex, userId: c.get("user").id });
  const decisions = await readWaitingDecisions(memexId, memex, state.facts.specs);
  c.header("cache-control", "no-store");
  return c.json({ ...state, decisions });
});

// ──────────────────────────────────────────────
// GET /read?mode=<mode>&tool=<read>&section=<word>
// ──────────────────────────────────────────────
// What a host read returns (mindset/host-reads.ts). Each read belongs to one mode and
// is refused for any other; all of them read data any member who can open the Memex
// may already see.

agentToolsRouter.get("/read", async (c) => {
  const mode = z.enum(MODES).safeParse(c.req.query("mode"));
  if (!mode.success) return c.json({ error: "Unknown mode" }, 400);
  const name = c.req.query("tool") ?? "";
  const read = Object.hasOwn(HOST_READS, name) ? HOST_READS[name] : undefined;
  if (!read || read.mode !== mode.data) {
    return c.json({ error: `"${name}" is not a read the ${mode.data} agent can call.` }, 403);
  }
  const section = z.string().max(80).optional().safeParse(c.req.query("section") || undefined);
  if (!section.success) return c.json({ error: "Invalid section" }, 400);
  c.header("cache-control", "no-store");
  const result = await read.run({
    memexId: requireMemexId(c),
    memex: `${c.req.param("namespace")}/${c.req.param("memex")}`,
    userId: c.get("user").id,
    section: section.data,
  });
  return c.json({ result });
});

// ──────────────────────────────────────────────
// GET /context?mode=<mode>&docId=<uuid>
// ──────────────────────────────────────────────
// The agent's situational awareness, derived server-side for the signed-in user
// (std-11 cl-8). The host page sets it on the element; values are context, never
// authority — /execute re-derives every gate regardless.

agentToolsRouter.get("/context", async (c) => {
  const mode = z.enum(MODES).safeParse(c.req.query("mode") ?? "spec");
  if (!mode.success) return c.json({ error: "Unknown mode" }, 400);
  const docId = z.uuid().optional().safeParse(c.req.query("docId") || undefined);
  if (!docId.success) return c.json({ error: "Invalid docId" }, 400);
  const context = await buildAgentContext({
    memexId: requireMemexId(c),
    memex: `${c.req.param("namespace")}/${c.req.param("memex")}`,
    userId: c.get("user").id,
    mode: mode.data,
    docId: docId.data,
  });
  if (!context) return c.json({ error: "Not found" }, 404);
  c.header("cache-control", "no-store");
  return c.json({ context });
});

// ──────────────────────────────────────────────
// POST /execute
// ──────────────────────────────────────────────

const toolExecSchema = z.object({
  toolName: z.string(),
  input: z.record(z.string(), z.unknown()),
  /** The Spec the agent is bound to (the Spec page agent). Threaded into the tool ctx so
   *  search_memex excludes self-hits (b-34 T-12), and drives the reviewer + done gates. */
  docId: z.uuid().optional(),
  /** The agent's mode. Absent is the legacy Spec agent (= `spec`). */
  mode: z.enum(MODES).optional(),
});

agentToolsRouter.post("/execute", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = toolExecSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }

  const { toolName, input, docId, mode } = parsed.data;
  const user = c.get("user");
  const userId = user.id;
  const memexId = requireMemexId(c);

  // 1. spec-126 ac-15/ac-16 — the WRITE-CAPABILITY gate, independent of and before
  // role: a viewer who cannot write the Memex is read-only everywhere, including the
  // reviewer allow-list. Fail closed. [per std-4] membership is the write ceiling.
  const canWrite = await canWriteMemex(userId, memexId).catch(() => false);
  if (!canWrite && !isReadOnlyTool(toolName)) {
    logToolExecution(toolName, input, { error: READ_ONLY_PUBLIC_MESSAGE });
    return c.json({ error: READ_ONLY_PUBLIC_MESSAGE }, 403);
  }

  // 1b. spec-603 t-1 (spec-590 dec-7) — a tool no in-app agent may run (`milestone`)
  // is refused on EVERY path, so a hand-crafted call cannot run what the definitions
  // never offer. MCP keeps it.
  if (!isToolAvailableInApp(toolName)) {
    const message = `Tool "${toolName}" is not available to the in-app agent. Manage milestones from the milestone page, or from a coding agent connected over MCP.`;
    logToolExecution(toolName, input, { error: message });
    return c.json({ error: message }, 403);
  }

  // 2. spec-389 t-3 / spec-511 t-8 — the per-mode surface, per (tool, verb).
  if (mode && !isOperationAllowedInMode(mode, toolName, input)) {
    const verbArg = verbArgOf(toolName);
    const requested = input[verbArg];
    const verb =
      typeof requested === "string" && isToolAllowedInMode(mode, toolName) ? ` (${verbArg}: "${requested}")` : "";
    const message = `Tool "${toolName}"${verb} is not available in ${mode} mode. Each in-app agent is scoped to its own function — search and read are always available, but authoring is limited to the agent's domain.`;
    logToolExecution(toolName, input, { error: message });
    return c.json({ error: message }, 403);
  }

  // 2b. spec-589 t-3 — no bound doc and no mode is the legacy creation path
  // (/llm/tools/execute from NewSpecModal). Its definitions never offer pause /
  // unpause / proceed; refuse them here too. The Mindset creation agent sends
  // mode=creation and is pinned by gate 2, which applies the same exclusion.
  if (!docId && !mode && !isOperationAllowedInCreation(toolName, input)) {
    const verbArg = verbArgOf(toolName);
    const message = `Tool "${toolName}" (${verbArg}: "${String(input[verbArg])}") is not available while creating a Spec. Pausing, unpausing and proceeding act on an existing Spec: do it from that Spec.`;
    logToolExecution(toolName, input, { error: message });
    return c.json({ error: message }, 403);
  }

  if (docId) {
    // 3. spec-585 t-3 — the done-phase guard, moved server-side from the legacy graph's
    // client-only doneToolsNode. A closed Spec is reference material: the agent may read
    // and answer, never edit it out from under the user. A doc outside this Memex is
    // not-found (std-7), and no tool runs.
    const bound = await resolveBoundDoc(memexId, docId);
    if (bound === null) {
      logToolExecution(toolName, input, { error: "bound document not found" });
      return c.json({ error: "Not found" }, 404);
    }
    if (bound.status === "done" && !isReadOnlyTool(toolName)) {
      const message = `This Spec is done (closed). The assistant can read and answer questions about it, but "${toolName}" would change it. Reopening a done Spec is the Spec owner's call.`;
      logToolExecution(toolName, input, { error: message });
      return c.json({ error: message }, 403);
    }

    // 4. spec-126 dec-3 — the authoritative review enforcement, role re-derived
    // server-side from doc_members. No .catch: if the role can't be resolved the
    // request errors and nothing mutates (fail closed).
    const role = await resolveRole(memexId, docId, userId);
    if (role === "reviewer" && !isToolAllowedForReviewer(toolName, input)) {
      const message = `Tool "${toolName}" is not permitted in review mode — reviewers can read, search, comment, @mention, and raise Issues, but cannot make forward-driving changes.`;
      logToolExecution(toolName, input, { error: message });
      return c.json({ error: message }, 403);
    }
  }

  try {
    // userId is the UUID (services write createdByUserId); the display name attributes
    // user-authored artifacts to the person (spec-126 change-10). The ctx stamps
    // channel: in_app_agent (std-32).
    const userName = user.name ?? user.email;
    const result = await executeServerTool(memexId, toolName, input, userId, docId, userName);
    logToolExecution(toolName, input, { result });
    return c.json({ result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logToolExecution(toolName, input, { error: message });
    return c.json({ error: message }, 400);
  }
});
