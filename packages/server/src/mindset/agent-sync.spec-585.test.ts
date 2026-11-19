// spec-585 t-2: the agent sync, against an in-memory stand-in for the Mindset-Admin
// MCP that keeps agent state the way Mindset does (a created agent's first version is
// saved but NOT active; `activation: "activate"` makes it live; availability needs a
// surface AND an active version).
import { describe, it, expect, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import type { AdminClient, ToolResult } from "./admin-mcp.js";
import { createAdminMcpClient } from "./admin-mcp.js";
import { syncAgents, planAgent } from "./agent-sync.js";
import type { AgentDefinition } from "./agent-definitions.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-585";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

function def(handle: string, overrides: Partial<AgentDefinition["fields"]> = {}): AgentDefinition {
  return {
    handle,
    name: `Name of ${handle}`,
    llmModel: "claude-sonnet-5",
    description: `Catalogue line for ${handle}`,
    fields: {
      purpose: `Purpose of ${handle}`,
      personality: "Calm and precise.",
      background: "Memex is a Spec-driven development workspace.",
      policyRules: "Confirm before every write.",
      outputFormatting: "Markdown.",
      ...overrides,
    },
  };
}

type Agent = Record<string, unknown> & {
  handle: string;
  activeVersionNumber: number | null;
  versions: number;
  availability: Record<string, boolean>;
  switchedOn: boolean;
  resources: Record<string, string[]>;
};

/** A stand-in Mindset Environment. `refuse` lets a test make one tool answer like
 *  Mindset's human-only refusal. */
function fakeMindset(opts: { refuse?: string; attachConnection?: string } = {}) {
  const agents = new Map<string, Agent>();
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const ok = (data: unknown): ToolResult => ({ data, texts: [JSON.stringify(data)], isError: false });
  const err = (msg: string): ToolResult => ({ data: msg, texts: [msg], isError: true });
  const view = (a: Agent) => {
    const { versions: _v, switchedOn, resources: _r, ...rest } = a;
    const available = switchedOn && a.activeVersionNumber != null && Object.values(a.availability).some(Boolean);
    const unavailableBecause = [
      ...(a.activeVersionNumber == null ? ["no_active_version"] : []),
      ...(!Object.values(a.availability).some(Boolean) ? ["no_surface"] : []),
      ...(!switchedOn ? ["switched_off"] : []),
    ];
    return { ...rest, available, unavailableBecause };
  };
  const client: AdminClient = {
    async call(tool, args) {
      calls.push({ tool, args: { ...args } });
      if (opts.refuse === tool) return err("forbidden: this action is available to Org admins only");
      const handle = args.handle as string;
      switch (tool) {
        case "get_agent": {
          const a = agents.get(handle);
          return a ? ok(view(a)) : err(`not_found: no such agent @${handle}`);
        }
        case "create_agent": {
          if (!agents.has(handle)) {
            const { idempotencyKey: _k, ...fields } = args;
            agents.set(handle, {
              ...fields,
              handle,
              activeVersionNumber: null,
              versions: 1,
              availability: { hub: false, embed: false, delegation: false, schedules: false, triggers: false, api: false },
              switchedOn: false,
              resources: { connections: opts.attachConnection === handle ? ["conn-1"] : [], widgets: [], functions: [], agents: [], connectionOperations: [] },
            });
          }
          return ok(view(agents.get(handle)!));
        }
        case "update_agent": {
          const a = agents.get(handle);
          if (!a) return err("not_found");
          const { handle: _h, activation, availability, available, resources, ...fields } = args as Record<string, unknown>;
          // Mindset's update_agent refuses an unknown resources key (seen live: camelCase).
          const allowed = ["connections", "widgets", "functions", "agents", "connection_operations"];
          const bad = Object.keys((resources ?? {}) as object).filter((k) => !allowed.includes(k));
          if (bad.length) return err(`validation_error: unrecognized_keys ${bad.join(",")}`);
          const config = ["name", "llmModel", "purpose", "personality", "background", "policyRules", "outputFormatting"];
          if (Object.keys(fields).some((k) => config.includes(k)) && !activation) return err("activation is required");
          Object.assign(a, fields);
          if (Object.keys(fields).some((k) => config.includes(k))) {
            a.versions += 1;
            if (activation === "activate") a.activeVersionNumber = a.versions;
          }
          if (availability) Object.assign(a.availability, availability);
          if (available !== undefined) a.switchedOn = available as boolean;
          return ok(view(a));
        }
        case "agent_config_admin": {
          const a = agents.get(handle);
          if (!a) return err("not_found");
          // Mindset's get_draft shape: camelCase lists plus scalar metadata.
          return ok({ agentId: "uuid", baseVersionId: "uuid", ...a.resources });
        }
        default:
          return err(`unknown tool ${tool}`);
      }
    },
  };
  return { client, agents, calls };
}

const DEFS = [def("memex-spec"), def("memex-skills")];
const writes = (calls: { tool: string; args: Record<string, unknown> }[]) => calls.filter((c) => ["create_agent", "update_agent"].includes(c.tool));

describe("dry run (the default)", () => {
  it("plans every agent and writes nothing", async () => {
    tagAc(AC(32));
    const m = fakeMindset();
    const report = await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: false });
    expect(report.applied).toBe(false);
    expect(report.actions.map((a) => a.kind)).toEqual(["create", "create"]);
    expect(writes(m.calls)).toHaveLength(0);
    expect(m.calls.every((c) => c.tool === "get_agent")).toBe(true);
  });
});

describe("apply", () => {
  it("creates, activates and switches on the embed surface only — then every agent reads back live", async () => {
    tagAc(AC(1));
    tagAc(AC(34));
    const m = fakeMindset();
    const report = await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: true });
    expect(report.failures).toEqual([]);
    for (const d of DEFS) {
      const a = m.agents.get(d.handle)!;
      expect(a.activeVersionNumber).not.toBeNull();
      expect(a.availability).toEqual({ hub: false, embed: true, delegation: false, schedules: false, triggers: false, api: false });
      expect(a.personality).toBe(d.fields.personality);
    }
  });

  it("is idempotent: a second apply against unchanged definitions issues no create, update, publish or activate", async () => {
    tagAc(AC(33));
    tagAc(AC(1));
    const m = fakeMindset();
    await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: true });
    m.calls.length = 0;
    const second = await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: true });
    expect(second.actions.map((a) => a.kind)).toEqual(["unchanged", "unchanged"]);
    expect(writes(m.calls)).toHaveLength(0);
    expect(m.calls.filter((c) => c.tool === "agent_config_admin" && ["publish", "activate", "set_assignments"].includes(c.args.verb as string))).toHaveLength(0);
  });

  it("carries the agent's current resources on EVERY update_agent (spec-649 issue-3)", async () => {
    tagAc(AC(33));
    const m = fakeMindset();
    await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: true });
    await syncAgents({ client: m.client, env: "original", definitions: [def("memex-spec", { personality: "Changed." }), DEFS[1]], apply: true });
    const updates = m.calls.filter((c) => c.tool === "update_agent");
    expect(updates.length).toBeGreaterThanOrEqual(3);
    for (const u of updates) expect(u.args.resources).toEqual({ connections: [], widgets: [], functions: [], agents: [], connection_operations: [] });
  });

  it("re-activates a changed definition and leaves the other agent untouched", async () => {
    tagAc(AC(33));
    const m = fakeMindset();
    await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: true });
    const before = m.agents.get("memex-spec")!.activeVersionNumber!;
    m.calls.length = 0;
    const report = await syncAgents({ client: m.client, env: "original", definitions: [def("memex-spec", { policyRules: "New rule." }), DEFS[1]], apply: true });
    expect(report.actions[0]).toMatchObject({ kind: "update", changed: ["policyRules"], activate: true });
    expect(report.actions[1].kind).toBe("unchanged");
    expect(m.agents.get("memex-spec")!.activeVersionNumber!).toBeGreaterThan(before);
    expect(writes(m.calls).every((c) => c.args.handle === "memex-spec")).toBe(true);
  });

  it("uses a stable idempotency key per (Environment, handle) so a retried create cannot mint a duplicate", async () => {
    tagAc(AC(33));
    const m = fakeMindset();
    await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: true });
    const keys = m.calls.filter((c) => c.tool === "create_agent").map((c) => c.args.idempotencyKey);
    expect(keys).toEqual(["memex-spec-585:create:original:memex-spec", "memex-spec-585:create:original:memex-skills"]);
  });
});

describe("saved is not live — the read-back", () => {
  it("fails naming the agent and Mindset's reasons when an agent is not available after apply", async () => {
    tagAc(AC(34));
    const m = fakeMindset();
    // An update_agent that never switches the agent on: a broken apply path.
    const real = m.client.call;
    m.client.call = async (tool, args) =>
      real(tool, tool === "update_agent" ? { ...args, available: false } : args);
    const report = await syncAgents({ client: m.client, env: "original", definitions: [DEFS[0]], apply: true });
    expect(report.failures).toEqual([{ handle: "memex-spec", reason: expect.stringContaining("switched_off") }]);
  });

  it("fails when an agent holds a connection — Memex agents hold none (dec-3)", async () => {
    tagAc(AC(23));
    const m = fakeMindset({ attachConnection: "memex-skills" });
    const report = await syncAgents({ client: m.client, env: "original", definitions: DEFS, apply: true });
    expect(report.failures).toEqual([{ handle: "memex-skills", reason: expect.stringContaining("connection") }]);
  });

  it("reports a step only a human org admin can take, and does not retry it", async () => {
    tagAc(AC(34));
    const m = fakeMindset({ refuse: "update_agent" });
    const report = await syncAgents({ client: m.client, env: "original", definitions: [DEFS[0]], apply: true });
    expect(report.humanSteps).toEqual([{ handle: "memex-spec", step: expect.stringContaining("Org admins only") }]);
    expect(report.failures).toEqual([]);
    expect(m.calls.filter((c) => c.tool === "update_agent")).toHaveLength(1);
  });
});

describe("planAgent", () => {
  it("activates a never-activated agent even when its fields already match", () => {
    tagAc(AC(34));
    const d = DEFS[0];
    const live = { handle: d.handle, name: d.name, description: d.description, llmModel: d.llmModel, ...d.fields, activeVersionNumber: null };
    expect(planAgent(d, live)).toEqual({ kind: "update", handle: d.handle, changed: [], activate: true });
  });

  it("a description-only change mints no activation", () => {
    tagAc(AC(33));
    const d = DEFS[0];
    const live = { handle: d.handle, name: d.name, description: "old", llmModel: d.llmModel, ...d.fields, activeVersionNumber: 3, available: true, availability: { embed: true } };
    expect(planAgent(d, live)).toEqual({ kind: "update", handle: d.handle, changed: ["description"], activate: false });
  });
});

describe("the admin MCP client never leaks the key", () => {
  it("sends the key only in x-api-key and keeps it out of every error", async () => {
    tagAc(AC(32));
    const KEY = "msk_secret_value_for_test";
    const fetchMock = vi.fn(async () => new Response("no such org", { status: 404 }));
    const client = createAdminMcpClient({ host: "eu.mindset.ai", org: "memex-ai", env: "original", apiKey: KEY, fetch: fetchMock });
    await expect(client.call("get_agent", { handle: "x" })).rejects.toThrow(/HTTP 404/);
    try {
      await client.call("get_agent", { handle: "x" });
    } catch (e) {
      expect(String(e)).not.toContain(KEY);
    }
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://eu.mindset.ai/api/v1/orgs/memex-ai/envs/original/mcp");
    expect(new Headers(init.headers).get("x-api-key")).toBe(KEY);
    expect(new Headers(init.headers).get("authorization")).toBeNull();
  });

  it("parses an SSE-framed tools/call answer", async () => {
    tagAc(AC(32));
    const body = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"handle":"memex-spec"}' }, { type: "text", text: "Answered for Org 'memex-ai'." }] } })}\n\n`;
    const client = createAdminMcpClient({ host: "h", org: "o", env: "e", apiKey: "k", fetch: async () => new Response(body) });
    const r = await client.call("get_agent", { handle: "memex-spec" });
    expect(r.data).toEqual({ handle: "memex-spec" });
    expect(r.isError).toBe(false);
  });
});
