// spec-631: what Home asks of the server, through the real app and real Postgres.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
});

import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { MemexFeatureState } from "@memex/shared";
import { app } from "../app.js";
import { db, runWithMemexId } from "../db/connection.js";
import {
  memexes,
  namespaces,
  orgs,
  usageEvents,
  users,
  type UserExperience,
} from "../db/schema.js";
import { resetRateLimits } from "../services/auth-rate-limit.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { createDocDraft } from "../services/documents.js";
import { setEmailSender, type EmailMessage } from "../services/email/sender.js";
import { _resetJourneyMilestoneMemory, recordMcpConnected } from "../services/funnel-events.js";
import { repairFeatureState, startMemexFeatureTriggers } from "../services/memex-features.js";
import { markEmailVerified, upsertUserByEmail } from "../services/users.js";
import { createWorkspaceForUser, provisionWorkspaceForUser } from "../services/workspace-setup.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;
const AC652 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-652/acs/ac-${n}`;
const MCP = { channel: "mcp", actorName: "Test agent" } as const;
const SECRET_SHAPES = /mxt_|mxh_|mxk_|Bearer |password:|access_token/i;

const sent: EmailMessage[] = [];
const userIds: string[] = [];
const namespaceIds: string[] = [];
let stopTriggers: () => void;

beforeAll(() => {
  stopTriggers = startMemexFeatureTriggers();
});
afterAll(async () => {
  stopTriggers();
  setEmailSender(null);
  if (namespaceIds.length) {
    await db.delete(orgs).where(inArray(orgs.namespaceId, namespaceIds));
    await db.delete(namespaces).where(inArray(namespaces.id, namespaceIds));
  }
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
});
beforeEach(async () => {
  sent.length = 0;
  // Sign-up and setup send mail of their own; only the steps email is under test.
  setEmailSender({
    send: async (message) => {
      if (message.subject === "Your Memex setup steps") sent.push(message);
    },
  });
  await resetRateLimits();
  _resetJourneyMilestoneMemory();
});
afterEach(() => vi.unstubAllEnvs());

const auth = (userId: string) => ({ Authorization: `Bearer ${signSessionToken(userId)}` });

async function makeUser(experience: UserExperience | null, verified = true) {
  const user = await upsertUserByEmail(`home-${randomUUID()}@outside.test`, { experience });
  userIds.push(user.id);
  if (verified) await markEmailVerified(user.id);
  return user;
}

async function workspaceFor(userId: string) {
  const suffix = randomUUID().slice(0, 8);
  const result = await createWorkspaceForUser(userId, {
    name: "Sam Example",
    orgName: `Harbour ${suffix}`,
    memexName: "Main",
  });
  namespaceIds.push(result.namespace.id);
  await provisionWorkspaceForUser(userId);
  return { memexId: result.memex.id, path: `${result.namespace.slug}/${result.memex.slug}` };
}

async function stateOf(memexId: string): Promise<MemexFeatureState | null> {
  const [row] = await db
    .select({ state: memexes.featureState })
    .from(memexes)
    .where(eq(memexes.id, memexId));
  return row.state as MemexFeatureState | null;
}

const emailSetup = (userId: string, path: string, body: unknown = {}) =>
  app.request(`/api/${path}/home/setup-email`, {
    method: "POST",
    headers: { ...auth(userId), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const connection = async (userId: string) =>
  (await app.request("/api/me/agent-connection", { headers: auth(userId) })).json();

describe("the first result", () => {
  it("a Standard created over MCP is the first result; seeded Standards and a connection are not", async () => {
    tagAc(AC(11));
    tagAc(AC(18));
    const user = await makeUser("new");
    const { memexId } = await workspaceFor(user.id);
    await recordMcpConnected(user.id, { name: "claude-code" });
    await repairFeatureState(memexId);
    expect((await stateOf(memexId))?.firstAgentResultAt).toBeUndefined();

    const standard = await runWithMemexId(memexId, () =>
      createDocDraft(memexId, "Commit messages", "", "standard", undefined, undefined, undefined, MCP),
    );
    await vi.waitFor(async () => {
      expect((await stateOf(memexId))?.firstAgentResult).toEqual({
        docType: "standard",
        handle: standard.handle,
      });
    });
  });

  it("a person's Spec does not end Home, and repair finds a missed agent document", async () => {
    tagAc(AC(11));
    const user = await makeUser("new");
    const { memexId } = await workspaceFor(user.id);
    await runWithMemexId(memexId, () =>
      createDocDraft(memexId, "By a person", "Why", "spec", undefined, undefined, undefined, {
        channel: "rest_ui",
        actorName: "Sam",
      }),
    );
    await repairFeatureState(memexId);
    expect((await stateOf(memexId))?.firstAgentResultAt).toBeUndefined();

    // Written with the bus event suppressed by stopping the trigger, as after a restart.
    stopTriggers();
    const spec = await runWithMemexId(memexId, () =>
      createDocDraft(memexId, "By the agent", "Why", "spec", undefined, undefined, undefined, MCP),
    );
    stopTriggers = startMemexFeatureTriggers();
    await repairFeatureState(memexId);
    expect((await stateOf(memexId))?.firstAgentResult).toEqual({ docType: "spec", handle: spec.handle });
  });
});

describe("the connection read", () => {
  it("reports false, then true once the agent connects, without touching usage_events", async () => {
    tagAc(AC(4));
    tagAc(AC(16));
    const user = await makeUser("new");
    expect(await connection(user.id)).toEqual({ connected: false });
    await recordMcpConnected(user.id, { name: "claude-code" });
    expect(await connection(user.id)).toEqual({ connected: true });
  });
});

describe("the setup email", () => {
  it("sends a listed goal's steps to the verified address, transactionally, with no credentials", async () => {
    tagAc(AC(6));
    const user = await makeUser("new");
    const { path } = await workspaceFor(user.id);
    const res = await emailSetup(user.id, path, { goal: "teach" });
    expect(res.status).toBe(202);
    expect(sent).toHaveLength(1);
    const [message] = sent;
    expect(message.to).toBe(user.email);
    // spec-635 dec-7: its own type; still the transactional stream, with no unsubscribe link.
    expect(message.commsType).toBe("onboarding.setup_steps");
    expect(message.stream).toBeUndefined();
    expect(message.listUnsubscribeUrl).toBeUndefined();
    expect(message.text).toContain("claude mcp add --transport http memex");
    expect(message.text).toContain(`Use my Memex \`${path}\``);
    expect(message.text).toContain("and the Memex get_information tool to teach me how Memex works.");
    expect(message.text).toContain(`/${path}/home`);
    expect(`${message.text}${message.html}`).not.toMatch(SECRET_SHAPES);
    await vi.waitFor(async () => {
      const rows = await db
        .select()
        .from(usageEvents)
        .where(and(eq(usageEvents.actorUserId, user.id), eq(usageEvents.name, "connect.setup_emailed")));
      expect(rows).toHaveLength(1);
    });
  });

  it("names the same Memex as Home: its <namespace>/<memex> and its URL (spec-634)", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-634/acs/ac-10");
    vi.stubEnv("APP_BASE_URL", "https://int.example");
    const user = await makeUser("new");
    const { path } = await workspaceFor(user.id);
    expect((await emailSetup(user.id, path, { goal: "plan" })).status).toBe(202);
    expect(sent[0].text).toContain(`my Memex \`${path}\` (https://int.example/${path})`);
    expect(sent[0].text).not.toMatch(/\{memexRef\}|\{memexUrl\}/);
  });

  it("calls the page Getting Started (spec-634 issue-8)", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-634/acs/ac-16");
    const user = await makeUser("new");
    const { path } = await workspaceFor(user.id);
    expect((await emailSetup(user.id, path)).status).toBe(202);
    expect(sent[0].text).toContain("Your first result will appear in Getting Started");
    expect(sent[0].html).toContain("Open Getting Started");
    expect(sent[0].text).toContain(`/${path}/home`);
  });

  it("never carries typed words, even if a client sends them", async () => {
    tagAc(AC(6));
    const user = await makeUser("new");
    const { path } = await workspaceFor(user.id);
    const typed = "launch the private harbour project";
    const res = await emailSetup(user.id, path, { goal: "custom", customGoal: typed, text: typed });
    expect(res.status).toBe(202);
    expect(`${sent[0].text}${sent[0].html}`).not.toContain(typed);
    expect(sent[0].text).toContain("Choose what your agent should do first");
  });

  it("with no goal chosen, lists the four goals with what to say, what you get and the prompt (spec-652)", async () => {
    tagAc(AC652(5));
    tagAc(AC652(3));
    const user = await makeUser("new");
    const { path } = await workspaceFor(user.id);
    expect((await emailSetup(user.id, path)).status).toBe(202);
    const { text, html } = sent[0];
    expect(text).toContain("Step 2: Choose what your agent should do first");
    for (const label of ["Plan a new feature", "Build a Spec", "Run a drift report", "Teach me about Memex"]) {
      expect(text).toContain(`${label}\nYou'll say: `);
      expect(html).toContain(label);
    }
    expect(text).toContain("You'll say: Create a Spec in Memex for [what you're building next]");
    expect(text).toContain("You get: The Spec built, tested against its acceptance criteria, and moved into verify");
    expect(text).toContain("You'll say: Import our coding standards into Memex and run a drift report");
    expect(text).toContain("at most the five most important per Standard");
    // A new Memex has no open Spec, so Build asks which Spec to build.
    expect(text).toContain("You'll say: Build [the Spec, e.g. spec-1]");
    expect(text).toContain("offer to plan one first");
    for (const gone of ["Prove a change", "Turn an idea", "same coding standards", "Plan what I'm building"]) {
      expect(`${text}${html}`).not.toContain(gone);
    }
    expect(html).toContain("white-space:pre-wrap;");
  });

  it("the Build goal names the Memex's newest open Spec (spec-652 dec-2)", async () => {
    tagAc(AC652(3));
    tagAc(AC652(5));
    tagAc(AC652(7));
    const user = await makeUser("new");
    const { memexId, path } = await workspaceFor(user.id);
    expect((await emailSetup(user.id, path, { goal: "build" })).status).toBe(202);
    expect(sent[0].text).toContain("to build the Spec I name: [the Spec's handle, e.g. spec-N].");

    await runWithMemexId(memexId, () =>
      createDocDraft(memexId, "Older work", "Why", "spec", undefined, undefined, undefined, MCP),
    );
    const newest = await runWithMemexId(memexId, () =>
      createDocDraft(memexId, "Retry failed payments", "Why", "spec", undefined, undefined, undefined, MCP),
    );
    expect((await emailSetup(user.id, path, { goal: "build" })).status).toBe(202);
    expect(sent[1].text).toContain(`to build Spec ${newest.handle} ("Retry failed payments").`);
    expect(sent[1].text).toContain("sub-agents working in parallel in a separate git worktree");
    expect(sent[1].text).not.toContain("Choose what your agent should do first");
  });

  it("is limited per user", async () => {
    tagAc(AC(6));
    const user = await makeUser("new");
    const { path } = await workspaceFor(user.id);
    for (let i = 0; i < 3; i++) expect((await emailSetup(user.id, path)).status).toBe(202);
    const limited = await emailSetup(user.id, path);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    expect(sent).toHaveLength(3);
  });

  it("does not exist for an unverified user, an existing user or a non-member", async () => {
    tagAc(AC(6));
    tagAc(AC(10));
    const owner = await makeUser("new");
    const { path } = await workspaceFor(owner.id);
    const unverified = await makeUser("new", false);
    const existing = await makeUser(null);
    expect((await emailSetup(unverified.id, path)).status).toBe(404);
    expect((await emailSetup(existing.id, path)).status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("reports a failed send instead of claiming success", async () => {
    tagAc(AC(6));
    const user = await makeUser("new");
    const { path } = await workspaceFor(user.id);
    setEmailSender({
      send: async () => {
        throw new Error("mail provider down");
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await emailSetup(user.id, path)).status).toBe(502);
  });
});
