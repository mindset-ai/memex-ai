// spec-631: Home in the new experience. Only the setup email needs the server: the page's
// install steps are built in the browser.
//
// The email goes to the signed-in user's own verified address. spec-693 dec-6: it carries
// no goals and reads nothing from the request body, so words typed on the page never
// reach this route. It holds the token-free install step and the line to say.

import { Hono } from "hono";
import { claudeCodeAddCommand } from "@memex/shared";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { sessionMiddleware, type SessionEnv } from "../middleware/session.js";
import { rateLimit } from "../services/auth-rate-limit.js";
import { getEmailSender } from "../services/email/sender.js";
import { buildHomeSetupEmail } from "../services/email/templates.js";
import { recordConnectSetupEmailed } from "../services/funnel-events.js";
import { isInNewExperience, specOfferOn } from "../services/new-experience.js";
import { requireMemexId } from "./shared.js";

type Env = MemexResolverEnv & SessionEnv;

const SETUP_EMAIL_LIMIT = { max: 3, windowMs: 60 * 60 * 1000 };

export const firstRunHomeRouter = new Hono<Env>();

firstRunHomeRouter.use("/*", sessionMiddleware);

firstRunHomeRouter.post("/setup-email", async (c) => {
  // A Memex the person can reach, or the resolver has already answered 404 (std-7).
  requireMemexId(c);
  const user = c.get("user");
  // Home does not exist for anyone else, so neither does this action (std-7).
  if (!isInNewExperience(user) || !user.emailVerifiedAt) return c.json({ error: "Not found" }, 404);

  const limit = await rateLimit("home-setup-email", user.id, SETUP_EMAIL_LIMIT);
  if (!limit.ok) {
    c.header("Retry-After", String(limit.retryAfterSec ?? 3600));
    return c.json({ error: "Too many requests" }, 429);
  }

  const base = process.env.APP_BASE_URL ?? "https://memex.ai";
  const memexRef = `${c.req.param("namespace")}/${c.req.param("memex")}`;
  const mcpUrl = `${base}/mcp`;
  const message = buildHomeSetupEmail({
    to: user.email,
    userId: user.id,
    homeUrl: `${base}/${memexRef}/home`,
    mcpUrl,
    // Never claudeCodeSetupCommand: that one carries a setup token (spec-693 dec-1).
    installCommand: claudeCodeAddCommand(mcpUrl),
    memexRef,
    specOffer: specOfferOn(user),
  });

  try {
    await getEmailSender().send(message);
  } catch (err) {
    console.error("[first-run-home] setup email failed:", err);
    return c.json({ error: "Could not send the email" }, 502);
  }
  void recordConnectSetupEmailed(user.id);
  return c.json({ sent: true }, 202);
});
