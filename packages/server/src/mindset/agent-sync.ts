// spec-585 (dec-7, std-11 cl-3/cl-4): push the repo's agent definitions to one
// Mindset Environment through the admin MCP, and prove every agent is live.
//
// The rules this module exists to hold:
//  - Dry run unless `apply` (ac-32). The plan is computed the same way either way.
//  - Idempotent (ac-33): an agent whose live fields already equal its definition
//    gets no write at all.
//  - Every `update_agent` carries the agent's CURRENT resources: a wording-only
//    edit that omits them can silently re-activate an older resource version
//    (mindset-four spec-649 issue-3).
//  - "Saved" is not "live" (spec-326's two-activations trap): after applying, each
//    agent is read back and must be `available` with the embed surface on, or the
//    sync fails naming the agent and Mindset's reasons (ac-34).
//  - No agent holds a connection: Memex data reaches the agents only as page tools
//    run with the user's own session (dec-3, ac-23).
import type { AdminClient, ToolResult } from "./admin-mcp.js";
import { PROMPT_FIELDS, type AgentDefinition } from "./agent-definitions.js";

/** The config fields whose change mints a configuration version (needs `activation`). */
const CONFIG_FIELDS = ["name", "llmModel", ...PROMPT_FIELDS] as const;
type ConfigField = (typeof CONFIG_FIELDS)[number];

/** The agent as get_agent reports it — only what the sync reads. */
interface LiveAgent {
  handle: string;
  name?: string | null;
  description?: string | null;
  llmModel?: string | null;
  purpose?: string | null;
  personality?: string | null;
  background?: string | null;
  policyRules?: string | null;
  outputFormatting?: string | null;
  activeVersionNumber?: number | null;
  available?: boolean;
  unavailableBecause?: string[];
  availability?: Record<string, boolean>;
  status?: string;
}

export type AgentAction =
  | { kind: "create"; handle: string }
  | { kind: "update"; handle: string; changed: string[]; activate: boolean }
  | { kind: "make-available"; handle: string }
  | { kind: "unchanged"; handle: string };

export interface SyncReport {
  readonly env: string;
  readonly applied: boolean;
  readonly actions: AgentAction[];
  /** Per-agent problems after apply (empty on success). */
  readonly failures: { handle: string; reason: string }[];
  /** Steps only a human org admin can take, reported, never retried. */
  readonly humanSteps: { handle: string; step: string }[];
}

const SURFACES_ON = { embed: true } as const;
const SURFACES_OFF = { hub: false, delegation: false, schedules: false, triggers: false, api: false } as const;

function text(r: ToolResult): string {
  return r.texts.join("\n");
}

/** A refusal Mindset reserves for a human org admin (spec-326 dec-3) reads as `forbidden`
 *  naming org admins. It is reported as a human step, never retried. */
class HumanStepRequired extends Error {}

function refuse(tool: string, handle: string, r: ToolResult): never {
  const msg = `${tool} ${handle}: ${text(r)}`;
  if (/forbidden|org admins only|admin authority/i.test(text(r))) throw new HumanStepRequired(msg);
  throw new Error(msg);
}

async function getAgent(client: AdminClient, handle: string): Promise<LiveAgent | null> {
  const r = await client.call("get_agent", { handle });
  if (r.isError) {
    if (/not[ _]found|no such agent|404/i.test(text(r))) return null;
    throw new Error(`get_agent ${handle}: ${text(r)}`);
  }
  const d = r.data as LiveAgent | { agent?: LiveAgent };
  return "agent" in d && d.agent ? d.agent : (d as LiveAgent);
}

function changedConfigFields(def: AgentDefinition, live: LiveAgent): ConfigField[] {
  const want: Record<ConfigField, string> = { name: def.name, llmModel: def.llmModel, ...def.fields };
  return CONFIG_FIELDS.filter((f) => (live[f] ?? "") !== want[f]);
}

function needsAvailability(live: LiveAgent): boolean {
  const a = live.availability ?? {};
  return a.embed !== true || Object.entries(SURFACES_OFF).some(([k]) => a[k] === true);
}

/** Plan one agent from its live state (null = absent). Pure. */
export function planAgent(def: AgentDefinition, live: LiveAgent | null): AgentAction {
  if (!live) return { kind: "create", handle: def.handle };
  const changed: string[] = changedConfigFields(def, live);
  if ((live.description ?? "") !== def.description) changed.push("description");
  const neverActive = live.activeVersionNumber == null;
  if (changed.length > 0 || neverActive) {
    return { kind: "update", handle: def.handle, changed, activate: neverActive || changed.some((f) => f !== "description") };
  }
  if (needsAvailability(live) || live.available !== true) return { kind: "make-available", handle: def.handle };
  return { kind: "unchanged", handle: def.handle };
}

/** The agent's current resource id-lists from its config draft, to carry on every
 *  update_agent (spec-649 issue-3). */
async function currentResources(client: AdminClient, handle: string): Promise<Record<string, string[]>> {
  const r = await client.call("agent_config_admin", { verb: "get_draft", handle });
  if (r.isError) refuse("agent_config_admin get_draft", handle, r);
  const draft = (r.data ?? {}) as Record<string, unknown>;
  const lists = (draft.draft ?? draft) as Record<string, unknown>;
  // get_draft answers camelCase (`connectionOperations`); update_agent's `resources`
  // takes the entity-type names (`connection_operations`). Translate, keep only lists.
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(lists)) {
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) continue;
    out[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = value as string[];
  }
  return out;
}

async function applyAgent(client: AdminClient, env: string, def: AgentDefinition, action: AgentAction): Promise<void> {
  if (action.kind === "unchanged") return;

  if (action.kind === "create") {
    const r = await client.call("create_agent", {
      // One key per (Environment, handle) creation intent; resent verbatim on retry.
      idempotencyKey: `memex-spec-585:create:${env}:${def.handle}`,
      name: def.name,
      handle: def.handle,
      description: def.description,
      llmModel: def.llmModel,
      ...def.fields,
    });
    if (r.isError) refuse("create_agent", def.handle, r);
  }

  // A just-created agent's first configuration version is saved but NOT active, so a
  // create always continues into an activating update (spec-326 issue-2's remedy).
  const activate = action.kind === "create" || (action.kind === "update" && action.activate);
  const needsWrite = action.kind === "create" || action.kind === "update";
  const resources = await currentResources(client, def.handle);
  const update = (personActs: boolean) =>
    client.call("update_agent", {
      handle: def.handle,
      ...(needsWrite
        ? {
            name: def.name,
            description: def.description,
            llmModel: def.llmModel,
            ...def.fields,
            ...(personActs && activate ? { activation: "activate" } : {}),
          }
        : {}),
      resources,
      ...(personActs ? { availability: { ...SURFACES_OFF, ...SURFACES_ON }, available: true } : {}),
    });
  const r = await update(true);
  if (!r.isError) return;
  // spec-643: Mindset now reserves activating a version and enabling an agent for a person in
  // its web UI, and refuses the WHOLE call ("Nothing was written") when it asks for either.
  // Save the configuration alone, as the refusal instructs, then report the person's step.
  if (needsWrite && isPersonOnlyAct(r)) {
    const saved = await update(false);
    if (saved.isError) refuse("update_agent", def.handle, saved);
    throw new HumanStepRequired(
      `update_agent ${def.handle}: saved a new configuration version, NOT active. Activate it in the Mindset console: Agents → ${def.handle} → Versions & Availability → "Activate version N" on the newest version.`,
    );
  }
  refuse("update_agent", def.handle, r);
}

function isPersonOnlyAct(r: ToolResult): boolean {
  const t = text(r);
  return /forbidden/i.test(t) && /person_only|person's act|personOnly/i.test(t);
}

/** Read back one agent after apply: live, embeddable, nothing else open, no connections. */
async function verifyAgent(client: AdminClient, handle: string): Promise<string | null> {
  const live = await getAgent(client, handle);
  if (!live) return "not found after apply";
  if (live.available !== true) {
    return `not available (unavailableBecause: ${(live.unavailableBecause ?? []).join(", ") || "unknown"})`;
  }
  if (live.availability?.embed !== true) return "embed surface is off";
  const resources = await currentResources(client, handle);
  const connections = [...(resources.connections ?? []), ...(resources.connection_operations ?? [])];
  if (connections.length > 0) return `has ${connections.length} connection(s) attached; Memex agents must hold none (dec-3)`;
  return null;
}

export async function syncAgents(opts: {
  client: AdminClient;
  env: string;
  definitions: readonly AgentDefinition[];
  apply: boolean;
}): Promise<SyncReport> {
  const { client, env, definitions, apply } = opts;
  const actions: AgentAction[] = [];
  for (const def of definitions) actions.push(planAgent(def, await getAgent(client, def.handle)));

  const failures: SyncReport["failures"] = [];
  const humanSteps: SyncReport["humanSteps"] = [];
  if (!apply) return { env, applied: false, actions, failures, humanSteps };

  for (const [i, def] of definitions.entries()) {
    try {
      await applyAgent(client, env, def, actions[i]);
    } catch (err) {
      if (err instanceof HumanStepRequired) humanSteps.push({ handle: def.handle, step: err.message });
      else failures.push({ handle: def.handle, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const def of definitions) {
    if (failures.some((f) => f.handle === def.handle) || humanSteps.some((h) => h.handle === def.handle)) continue;
    const problem = await verifyAgent(client, def.handle);
    if (problem) failures.push({ handle: def.handle, reason: problem });
  }
  return { env, applied: true, actions, failures, humanSteps };
}

