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
import { mindsetAgentByHandle } from "@memex/shared";
import type { SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { requireMemexId } from "./shared.js";
import { mindsetConfig } from "../mindset/config.js";
import { logMindset } from "../mindset/logger.js";

type Env = MemexResolverEnv & SessionEnv;

export const mindsetRouter = new Hono<Env>();

mindsetRouter.get("/session", async (c) => {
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
