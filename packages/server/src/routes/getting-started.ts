// spec-693 dec-1: the setup token behind the Claude Code one-paste command on Getting Started.
//
// POST /api/getting-started/setup-command (SETUP_COMMAND_PATH) is the ONLY thing that mints
// it, and the page calls it when the person clicks Copy: loading Getting Started mints
// nothing. It answers SetupCommandResponse — the raw `mxt_` token (returned once), the
// command carrying it, and when it stops working if never used.
//
// Session-only (a web session JWT; an `mxt_` bearer is not accepted here). Anyone the page
// does not exist for — no Getting Started, hidden, or an invited person whose agent has
// already acted — and anyone unverified gets 404 (std-7), and nothing is written.

import { Hono } from "hono";
import { claudeCodeSetupCommand, type SetupCommandResponse } from "@memex/shared";
import { sessionMiddleware, type SessionEnv } from "../middleware/session.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { afterCommit } from "../services/after-commit.js";
import { rateLimit } from "../services/auth-rate-limit.js";
import { recordSetupTokenMinted } from "../services/funnel-events.js";
import { mintSetupToken } from "../services/mcp-tokens.js";
import { hasAgentActed } from "../services/mcp-connection.js";
import { gettingStartedFor } from "../services/new-experience.js";
import { restCtx } from "./_actor-ctx.js";
import { publicBaseUrl } from "./well-known.js";

type Env = MemexResolverEnv & SessionEnv;

// A person may click Copy a few times; each click revokes the last unused token, so this
// only bounds how fast one account can churn tokens.
const SETUP_TOKEN_LIMIT = { max: 10, windowMs: 60 * 60 * 1000 };

export const gettingStartedRouter = new Hono<Env>();

gettingStartedRouter.use("/*", sessionMiddleware);

/** Only someone who sees Getting Started's connect step may mint: `full` or `connect`. */
async function hasSetupStep(user: Parameters<typeof hasAgentActed>[0] & Parameters<typeof gettingStartedFor>[0]) {
  const given = gettingStartedFor(user);
  if (given === "full") return true;
  // As the session reads it (auth.ts resolveGettingStarted): an invited person's step goes
  // once their agent has acted, and only they pay for that read.
  return given === "connect" && gettingStartedFor(user, await hasAgentActed(user)) === "connect";
}

gettingStartedRouter.post("/setup-command", async (c) => {
  const user = c.get("user");
  if (!user.emailVerifiedAt || !(await hasSetupStep(user))) return c.json({ error: "Not found" }, 404);

  const limit = await rateLimit("getting-started-setup-token", user.id, SETUP_TOKEN_LIMIT);
  if (!limit.ok) {
    c.header("Retry-After", String(limit.retryAfterSec ?? 3600));
    return c.json({ error: "Too many requests" }, 429);
  }

  const { raw, expiresAt } = await mintSetupToken(user.id, restCtx(c));
  // Advisory only: losing the event loses a count, never the token the person is holding.
  await afterCommit("getting_started.setup_token_minted", () => recordSetupTokenMinted(user.id));

  // The host that serves the app serves /mcp too (std-9). APP_BASE_URL is the public host
  // each deployed env declares; without it (local dev) the request's own host is the answer.
  const mcpUrl = `${process.env.APP_BASE_URL ?? publicBaseUrl(c)}/mcp`;
  const body: SetupCommandResponse = {
    token: raw,
    command: claudeCodeSetupCommand(mcpUrl, raw),
    expiresAt: expiresAt.toISOString(),
  };
  c.header("Cache-Control", "no-store");
  return c.json(body);
});
