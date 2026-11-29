// spec-631: Home in the new experience. Only the setup email needs the server: the page's
// goals, prompts and install steps are all built in the browser.
//
// The email goes to the signed-in user's own verified address. It carries a goal only as a
// listed id, so words typed under "Something else" never reach this route. With no listed
// goal it lists all four (spec-652).

import { Hono } from "hono";
import {
  HOME_GOALS,
  claudeCodeAddCommand,
  homeGoalCopy,
  homeGoalPrompt,
  isHomeGoalId,
  newestOpenSpec,
  type HomeGoalMemex,
  type HomeGoalSpec,
} from "@memex/shared";
import { listDocs } from "../services/documents.js";
import type { MemexResolverEnv } from "../middleware/memex-resolver.js";
import { sessionMiddleware, type SessionEnv } from "../middleware/session.js";
import { rateLimit } from "../services/auth-rate-limit.js";
import { getEmailSender } from "../services/email/sender.js";
import { buildHomeSetupEmail, type HomeSetupEmailGoal } from "../services/email/templates.js";
import { recordConnectSetupEmailed } from "../services/funnel-events.js";
import { isInNewExperience } from "../services/new-experience.js";
import { requireMemexId } from "./shared.js";

type Env = MemexResolverEnv & SessionEnv;

const SETUP_EMAIL_LIMIT = { max: 3, windowMs: 60 * 60 * 1000 };

export const firstRunHomeRouter = new Hono<Env>();

firstRunHomeRouter.use("/*", sessionMiddleware);

/**
 * spec-652: the four goals as the email lists them, from the same copy and prompts as the
 * page. `spec` is the Memex's newest open Spec, which "Build a Spec" names.
 */
function listedGoals(memex: HomeGoalMemex, spec: HomeGoalSpec | null): HomeSetupEmailGoal[] {
  return HOME_GOALS.flatMap((goal) => {
    if (goal.id === "custom") return [];
    const copy = homeGoalCopy(goal.id, spec);
    const prompt = homeGoalPrompt(goal.id, memex, "", spec);
    return prompt ? [{ label: goal.label, say: copy.say, gets: copy.gets, prompt }] : [];
  });
}

firstRunHomeRouter.post("/setup-email", async (c) => {
  const memexId = requireMemexId(c);
  const user = c.get("user");
  // Home does not exist for anyone else, so neither does this action (std-7).
  if (!isInNewExperience(user) || !user.emailVerifiedAt) return c.json({ error: "Not found" }, 404);

  const limit = await rateLimit("home-setup-email", user.id, SETUP_EMAIL_LIMIT);
  if (!limit.ok) {
    c.header("Retry-After", String(limit.retryAfterSec ?? 3600));
    return c.json({ error: "Too many requests" }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const goal = body?.goal;
  const base = process.env.APP_BASE_URL ?? "https://memex.ai";
  const memexRef = `${c.req.param("namespace")}/${c.req.param("memex")}`;
  const memex = { ref: memexRef, url: `${base}/${memexRef}` };
  const listed = isHomeGoalId(goal) && goal !== "custom" ? goal : null;
  // spec-652 dec-2: Build names the newest open Spec, read from the same Spec list the
  // Specs page reads. Only the Build goal and the full list need it.
  const spec = listed === null || listed === "build" ? newestOpenSpec(await listDocs(memexId, "spec")) : null;
  // spec-634: the emailed prompt names the same Memex as the one Home copies.
  const prompt = listed ? homeGoalPrompt(listed, memex, "", spec) : null;
  const mcpUrl = `${base}/mcp`;
  const message = buildHomeSetupEmail({
    to: user.email,
    userId: user.id,
    homeUrl: `${base}/${memexRef}/home`,
    mcpUrl,
    installCommand: claudeCodeAddCommand(mcpUrl),
    prompt,
    goals: prompt ? [] : listedGoals(memex, spec),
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
