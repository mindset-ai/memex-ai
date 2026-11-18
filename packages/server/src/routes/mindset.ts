// spec-585 (dec-1, std-11): the in-app agent session route — the ONLY holder of the
// Mindset org API key.
//
//   GET /api/<ns>/<mx>/mindset/session?agent=<handle>
//
// The browser's `<mindset-agent>` calls this through its `getSession`. We mint an
// end-user agent session on Mindset for the signed-in Memex user and hand the
// response body back UNCHANGED: it is `{ session, enabledFeatures }`, and dropping
// `enabledFeatures` silently disables anything behind a Mindset release flag. The
// credential is end-user tier, one agent, run-only; we never decode, persist or log
// it, and we never log the key (std-14).
//
// Path-prefixed (std-5): the attribution labels name the Memex the session serves,
// so there is no flat mount — a call that cannot say which Memex it is for is refused.
import { Hono } from "hono";
import { MINDSET_AGENTS, mindsetAgentByHandle, type MindsetAgentMode } from "@memex/shared";
import type { SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { requireMemexId } from "./shared.js";
import { z } from "zod/v4";
import { mindsetConfig } from "../mindset/config.js";
import { clearAgentConversation, getAgentConversation, setAgentConversation } from "../services/agent-conversations.js";
import { logMindset } from "../mindset/logger.js";

type Env = MemexResolverEnv & SessionEnv;

export const mindsetRouter = new Hono<Env>();

/** spec-585 t-7: the e2e double. With MEMEX_MINDSET_FAKE=1 (never honoured in
 *  production) the UI loads an in-repo fake `<mindset-agent>` and the session route
 *  answers a dummy credential without calling Mindset — the Anthropic-fake pattern. */
export function mindsetFakeEnabled(): boolean {
  return process.env.MEMEX_MINDSET_FAKE === "1" && process.env.NODE_ENV !== "production";
}

/** spec-585 t-6 (ac-17): the server-owned per-mode engine switch. Every mode runs on
 *  Mindset when it is configured, except the modes listed in MINDSET_LEGACY_MODES
 *  (comma-separated) — the rollback lever, flipped per environment with no code
 *  deploy. With Mindset unconfigured every mode stays on the legacy engine until the
 *  legacy engine is removed. */
function agentEngines(mindsetAvailable: boolean): Record<MindsetAgentMode, "mindset" | "legacy"> {
  const legacy = new Set((process.env.MINDSET_LEGACY_MODES ?? "").split(",").map((m) => m.trim()).filter(Boolean));
  const out = {} as Record<MindsetAgentMode, "mindset" | "legacy">;
  for (const { mode } of MINDSET_AGENTS) out[mode] = mindsetAvailable && !legacy.has(mode) ? "mindset" : "legacy";
  return out;
}

// GET /api/<ns>/<mx>/mindset/config — what the UI needs to mount agents: whether
// Mindset is on, the host to load the SDK from, and which engine each surface uses.
// Never carries the org key, org slug or Environment.
mindsetRouter.get("/config", (c) => {
  const config = mindsetConfig();
  const fake = mindsetFakeEnabled();
  const on = fake || config.status === "on";
  c.header("cache-control", "no-store");
  return c.json({
    status: on ? "on" : "off",
    ...(fake ? { fake: true } : config.status === "on" ? { host: config.host } : {}),
    engines: agentEngines(on),
  });
});

mindsetRouter.get("/session", async (c) => {
  if (mindsetFakeEnabled()) {
    if (!mindsetAgentByHandle(c.req.query("agent") ?? "")) return c.json({ error: "Not found" }, 404);
    c.header("cache-control", "no-store");
    return c.json({ session: "fake-session", enabledFeatures: [] });
  }
  const config = mindsetConfig();
  if (config.status === "off") {
    return c.json({ error: "In-app agents are not configured on this server.", code: "mindset_not_configured" }, 503);
  }

  // std-7: an agent that is not one of Memex's own is indistinguishable from one
  // that does not exist, and Mindset is never asked.
  const agent = mindsetAgentByHandle(c.req.query("agent") ?? "");
  if (!agent) return c.json({ error: "Not found" }, 404);

  const user = c.get("user");
  const memexId = requireMemexId(c);
  const namespace = `${c.req.param("namespace")}/${c.req.param("memex")}`;

  const url = `https://${config.host}/api/v1/orgs/${encodeURIComponent(config.org)}/envs/${encodeURIComponent(config.env)}/agent-sessions`;
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: "POST",
      headers: { "x-api-key": config.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        user: { externalId: user.id },
        agent: agent.handle,
        createUserIfNeeded: true,
        attribution: { memex_id: memexId, namespace, mode: agent.mode },
      }),
    });
  } catch (err) {
    logMindset("session.mint.unreachable", { agent: agent.handle, error: err instanceof Error ? err.name : "unknown" });
    return c.json({ error: "Could not start an assistant session." }, 502);
  }

  if (!upstream.ok) {
    // Mindset's 404 is deliberately identical for a wrong org, env, handle or key
    // scope — the status is all there is to log, and all we may.
    logMindset("session.mint.refused", { agent: agent.handle, status: upstream.status });
    return c.json({ error: "Could not start an assistant session." }, 502);
  }

  logMindset("session.mint.ok", { agent: agent.handle });
  c.header("cache-control", "no-store");
  return c.body(await upstream.arrayBuffer(), 200, { "content-type": "application/json" });
});

// ──────────────────────────────────────────────
// /conversation — the resume pointer (spec-585 t-5, dec-5)
// ──────────────────────────────────────────────
// GET    ?agent&subject           → { conversationId | null }
// PUT    { agent, subject, conversationId }
// DELETE ?agent&subject           (Clear)
// Always the signed-in user's own pointer; an unknown handle is 404 (std-7).

const subjectSchema = z.string().min(1).max(300);
const conversationIdSchema = z.string().min(1).max(200).regex(/^[A-Za-z0-9_:.-]+$/);

function pointerKey(c: { get(k: "user"): { id: string } }, memexId: string, agent: string | undefined, subject: unknown) {
  const entry = mindsetAgentByHandle(agent ?? "");
  const s = subjectSchema.safeParse(subject);
  if (!entry || !s.success) return null;
  return { memexId, userId: c.get("user").id, agentHandle: entry.handle, subjectRef: s.data };
}

mindsetRouter.get("/conversation", async (c) => {
  const key = pointerKey(c, requireMemexId(c), c.req.query("agent"), c.req.query("subject"));
  if (!key) return c.json({ error: "Not found" }, 404);
  c.header("cache-control", "no-store");
  return c.json({ conversationId: await getAgentConversation(key) });
});

mindsetRouter.put("/conversation", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { agent?: string; subject?: unknown; conversationId?: unknown } | null;
  const key = pointerKey(c, requireMemexId(c), body?.agent, body?.subject);
  const id = conversationIdSchema.safeParse(body?.conversationId);
  if (!key) return c.json({ error: "Not found" }, 404);
  if (!id.success) return c.json({ error: "Invalid conversationId" }, 400);
  const user = c.get("user");
  await setAgentConversation({ channel: "rest_ui", actorUserId: user.id, actorName: user.name ?? user.email }, key, id.data);
  return c.json({ ok: true });
});

mindsetRouter.delete("/conversation", async (c) => {
  const key = pointerKey(c, requireMemexId(c), c.req.query("agent"), c.req.query("subject"));
  if (!key) return c.json({ error: "Not found" }, 404);
  const user = c.get("user");
  await clearAgentConversation({ channel: "rest_ui", actorUserId: user.id, actorName: user.name ?? user.email }, key);
  return c.json({ ok: true });
});
