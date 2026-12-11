// spec-693 dec-7 (t-5): the daily lifecycle run, against real Postgres.
//   ac-16  connected at least an hour ago + the Memex has no first agent result (tool calls
//          or not) → the connected email, once; a second run sends nothing more.
//   ac-17  copied the command at least an hour ago + never connected → the not-yet-connected
//          variant, once; neither goes to an unsubscribed person, someone with a first agent
//          result, or while ACTIVATION_EMAILS_ENABLED is off.
//   ac-6   a new person who connects and has no first result gets exactly one email.
// A capturing sender stands in for Postmark and records comms_log as the real one does.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { AGENT_PHRASES, setupLine } from "@memex/shared";
import { db } from "../../db/connection.js";
import {
  commsLog,
  lifecycleSends,
  memexes,
  namespaces,
  orgs,
  usageEvents,
  userJourneyMilestones,
  users,
} from "../../db/schema.js";
import { recordEmailComm } from "../comms-log.js";
import { markEmailVerified, upsertUserByEmail } from "../users.js";
import { createWorkspaceForUser } from "../workspace-setup.js";
import { setEmailSender, type EmailMessage } from "./sender.js";
import { runActivationDrip, selectDripCandidates, type CandidateUser } from "./activation-drip.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const HOUR = 60 * 60 * 1000;
const CONNECTED_KEY = "activation.connected_inactive";
const COPIED_KEY = "activation.copied_not_connected";

const userIds: string[] = [];
const namespaceIds: string[] = [];
let sent: EmailMessage[];
const savedEnv = { ...process.env };

beforeEach(() => {
  sent = [];
  setEmailSender({
    send: async (m) => {
      // Signing up and verifying send mail of their own; only lifecycle sends are under test.
      if (!/^(activation|reactivation)\./.test(m.commsType ?? "")) return;
      sent.push(m);
      await recordEmailComm({ to: m.to, userId: m.userId, commsType: m.commsType, subject: m.subject, messageId: `s693-${sent.length}` });
    },
  });
  process.env.ACTIVATION_EMAILS_ENABLED = "1";
  process.env.APP_BASE_URL = "https://int.memex.ai";
});
afterEach(() => {
  setEmailSender(null);
  process.env = { ...savedEnv };
});
afterAll(async () => {
  if (userIds.length) {
    await db.delete(lifecycleSends).where(inArray(lifecycleSends.userId, userIds));
    await db.delete(commsLog).where(inArray(commsLog.userId, userIds));
    await db.delete(usageEvents).where(inArray(usageEvents.actorUserId, userIds));
  }
  if (namespaceIds.length) {
    await db.delete(orgs).where(inArray(orgs.namespaceId, namespaceIds));
    await db.delete(namespaces).where(inArray(namespaces.id, namespaceIds));
  }
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
});

async function newPerson(): Promise<CandidateUser & { memexId: string; memexRef: string }> {
  const user = await upsertUserByEmail(`s693-${randomUUID()}@outside.test`, { experience: "new" });
  userIds.push(user.id);
  await markEmailVerified(user.id);
  const ws = await createWorkspaceForUser(user.id, {
    name: "Sam Example",
    orgName: `Harbour ${randomUUID().slice(0, 8)}`,
    memexName: "Main",
  });
  namespaceIds.push(ws.namespace.id);
  return {
    id: user.id,
    email: user.email,
    name: "Sam Example",
    memexId: ws.memex.id,
    memexRef: `${ws.namespace.slug}/${ws.memex.slug}`,
  };
}

async function event(userId: string, name: string, at: Date, props?: Record<string, unknown>) {
  await db.insert(usageEvents).values({ actorUserId: userId, name, source: name.startsWith("connect.") ? "frontend" : "backend", env: "test", occurredAt: at, props });
}
const connected = (userId: string, at: Date) => event(userId, "mcp.connected", at);
const toolCalled = (userId: string, at: Date) => event(userId, "mcp.tool_called", at);
const copied = (userId: string, at: Date) =>
  event(userId, "connect.install_action", at, { client: "claude-code", action: "copy_command", surface: "getting_started" });

async function giveFirstAgentResult(memexId: string) {
  await db
    .update(memexes)
    .set({ featureState: sql`coalesce(${memexes.featureState}, '{}'::jsonb) || jsonb_build_object('firstAgentResultAt', now()::text)` })
    .where(eq(memexes.id, memexId));
}

const ago = (ms: number) => new Date(Date.now() - ms);
const drip = (people: CandidateUser[]) => runActivationDrip(new Date(), undefined, people);
const keysSentTo = (userId: string) => sent.filter((m) => m.userId === userId).map((m) => m.commsType);

describe("the connected email (ac-16, ac-6)", () => {
  it("goes once to a person connected over an hour ago with no first result, even after tool calls; a second run sends nothing", async () => {
    tagAc(AC(16));
    tagAc(AC(6));
    const p = await newPerson();
    await connected(p.id, ago(2 * HOUR));
    await toolCalled(p.id, ago(90 * 60 * 1000)); // the old cohort excluded this person

    const first = await drip([p]);
    expect(first.sent).toBe(1);
    expect(keysSentTo(p.id)).toEqual([CONNECTED_KEY]);
    const [m] = sent;
    expect(m!.subject).toBe("Your agent is connected to Memex. Here is what to say.");
    expect(m!.text).toContain(`Your coding agent is connected to ${p.memexRef}`);
    for (const phrase of AGENT_PHRASES) expect(m!.text).toContain(phrase);
    expect(m!.html).toContain("Open Getting Started");
    expect(m!.listUnsubscribeUrl).toBeTruthy();

    const second = await drip([p]);
    expect(second.sent).toBe(0);
    expect(keysSentTo(p.id)).toEqual([CONNECTED_KEY]);
  });

  it("waits until the connection is an hour old", async () => {
    tagAc(AC(16));
    const p = await newPerson();
    await connected(p.id, ago(20 * 60 * 1000));
    expect((await drip([p])).sent).toBe(0);
  });

  it("the once-only record outlives comms_log's 90-day prune", async () => {
    tagAc(AC(16));
    tagAc(AC(6));
    const p = await newPerson();
    await connected(p.id, ago(3 * HOUR));
    expect((await drip([p])).sent).toBe(1);
    await db.delete(commsLog).where(eq(commsLog.userId, p.id)); // what the prune does
    expect((await drip([p])).sent).toBe(0);
    expect(keysSentTo(p.id)).toEqual([CONNECTED_KEY]);
  });
});

describe("the not-yet-connected variant (ac-17)", () => {
  it("goes once to a new person who copied the command over an hour ago and never connected, with no token", async () => {
    tagAc(AC(17));
    const p = await newPerson();
    await copied(p.id, ago(2 * HOUR));

    expect((await drip([p])).sent).toBe(1);
    expect(keysSentTo(p.id)).toEqual([COPIED_KEY]);
    const [m] = sent;
    expect(m!.subject).toBe("You copied the Memex command. Here is how to finish");
    expect(m!.text).toContain(setupLine());
    expect(m!.html).toContain("Open Getting Started");
    expect(`${m!.text}${m!.html}`).not.toMatch(/mxt_|Bearer |Authorization/);

    expect((await drip([p])).sent).toBe(0);
    expect(keysSentTo(p.id)).toEqual([COPIED_KEY]);
  });

  it("is not sent within the hour, and gives way to the connected email once they connect", async () => {
    tagAc(AC(17));
    const p = await newPerson();
    await copied(p.id, ago(10 * 60 * 1000));
    expect((await drip([p])).sent).toBe(0);

    await connected(p.id, ago(2 * HOUR));
    expect((await drip([p])).sent).toBe(1);
    expect(keysSentTo(p.id)).toEqual([CONNECTED_KEY]);
  });

  it("is not sent to someone who predates the new experience", async () => {
    tagAc(AC(17));
    const user = await upsertUserByEmail(`s693-${randomUUID()}@outside.test`, { experience: null });
    userIds.push(user.id);
    await markEmailVerified(user.id);
    await copied(user.id, ago(2 * HOUR));
    await drip([{ id: user.id, email: user.email, name: null }]);
    expect(keysSentTo(user.id)).not.toContain(COPIED_KEY);
  });
});

describe("who never gets either (ac-17)", () => {
  it("nobody with a first agent result: on their Memex, or recorded on their ladder", async () => {
    tagAc(AC(17));
    tagAc(AC(16));
    const viaMemex = await newPerson();
    await connected(viaMemex.id, ago(5 * HOUR));
    await giveFirstAgentResult(viaMemex.memexId);

    const viaLadder = await newPerson();
    await copied(viaLadder.id, ago(5 * HOUR));
    await db.insert(userJourneyMilestones).values({ userId: viaLadder.id, milestone: "first_agent_result" });

    expect((await drip([viaMemex, viaLadder])).sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("nobody who unsubscribed", async () => {
    tagAc(AC(17));
    const a = await newPerson();
    await connected(a.id, ago(5 * HOUR));
    const b = await newPerson();
    await copied(b.id, ago(5 * HOUR));
    await db.update(users).set({ lifecycleEmailUnsubscribedAt: new Date() }).where(inArray(users.id, [a.id, b.id]));

    expect((await drip([a, b])).sent).toBe(0);
    expect(sent).toHaveLength(0);
    // Not recorded as sent, so a later resubscribe is not silently skipped.
    const rows = await db.select().from(lifecycleSends).where(inArray(lifecycleSends.userId, [a.id, b.id]));
    expect(rows.map((r) => r.key).filter((k) => k === CONNECTED_KEY || k === COPIED_KEY)).toEqual([]);
  });

  it("nobody while ACTIVATION_EMAILS_ENABLED is off", async () => {
    tagAc(AC(17));
    const a = await newPerson();
    await connected(a.id, ago(5 * HOUR));
    const b = await newPerson();
    await copied(b.id, ago(5 * HOUR));
    delete process.env.ACTIVATION_EMAILS_ENABLED;

    const s = await drip([a, b]);
    expect(s.sent).toBe(0);
    expect(sent).toHaveLength(0);
  });
});

describe("the daily candidate set", () => {
  it("includes a person who copied the command recently even if they verified long ago", async () => {
    tagAc(AC(17));
    const p = await newPerson();
    await db.update(users).set({ emailVerifiedAt: ago(60 * 24 * HOUR) }).where(eq(users.id, p.id));
    await copied(p.id, ago(2 * HOUR));
    const ids = (await selectDripCandidates()).map((c) => c.id);
    expect(ids).toContain(p.id);
  });
});
