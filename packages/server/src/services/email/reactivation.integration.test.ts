// spec-635 t-3 (dec-2): two lifecycle families, two audiences, two comms types.
//   ac-10  the early nudge: verified, never connected, days 3 to 29, no Spec
//   ac-11  reactivation: exactly spec-633's dormant rule, logged as reactivation.dormant
//   ac-2   the two are told apart in comms_log, and each is capped at one
// A capturing sender stands in for Postmark and records into comms_log as the real one does.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import {
  commsLog,
  documents,
  lifecycleSends,
  mcpSessions,
  memexes,
  namespaces,
  orgMemberships,
  orgs,
  usageEvents,
  users,
} from "../../db/schema.js";
import { recordEmailComm } from "../comms-log.js";
import { createOrgForUser } from "../orgs.js";
import { setEmailSender, type EmailMessage } from "./sender.js";
import { selectDripCandidates, sendActivationEmailForUser, type CandidateUser } from "./activation-drip.js";
import { REACTIVATION_COMMS_KEY, runReactivationPass, selectReactivationCandidates } from "./reactivation.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const DAY = 86_400_000;
const NOW = new Date();
const daysAgo = (d: number) => new Date(NOW.getTime() - d * DAY);

const created = { users: [] as string[], namespaces: [] as string[], orgs: [] as string[] };
let sent: EmailMessage[];
const savedEnv = { ...process.env };

async function seedUser(opts: { verifiedAt?: Date; createdAt?: Date; status?: string } = {}): Promise<CandidateUser> {
  const [u] = await db
    .insert(users)
    .values({
      email: `s635-r-${randomUUID().slice(0, 8)}@example.test`,
      emailVerifiedAt: opts.verifiedAt ?? daysAgo(60),
      createdAt: opts.createdAt ?? opts.verifiedAt ?? daysAgo(60),
      ...(opts.status ? { status: opts.status } : {}),
    })
    .returning({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt });
  created.users.push(u!.id);
  return u!;
}

async function seedSpec(userId: string): Promise<void> {
  const slug = `s635-${randomUUID().slice(0, 8)}`;
  const [ns] = await db.insert(namespaces).values({ slug, kind: "user", ownerUserId: userId } as never).returning();
  created.namespaces.push(ns!.id);
  const [mx] = await db.insert(memexes).values({ name: "Personal", slug: "personal", namespaceId: ns!.id } as never).returning();
  await db.insert(documents).values({
    memexId: mx!.id,
    handle: "spec-1",
    title: "My first Spec",
    docType: "spec",
    createdByUserId: userId,
  } as never);
}

beforeEach(() => {
  sent = [];
  setEmailSender({
    send: async (m) => {
      sent.push(m);
      await recordEmailComm({ to: m.to, userId: m.userId, commsType: m.commsType, subject: m.subject, messageId: `s635r-${randomUUID()}` });
    },
  });
  process.env.ACTIVATION_EMAILS_ENABLED = "1";
  process.env.APP_BASE_URL = "https://int.memex.ai";
});

afterEach(async () => {
  setEmailSender(null);
  process.env = { ...savedEnv };
  const ids = created.users.splice(0);
  if (ids.length) {
    const nsIds = created.namespaces.splice(0);
    if (nsIds.length) {
      const mx = await db.select({ id: memexes.id }).from(memexes).where(inArray(memexes.namespaceId, nsIds));
      if (mx.length) await db.delete(documents).where(inArray(documents.memexId, mx.map((m) => m.id))).catch(() => {});
      await db.delete(memexes).where(inArray(memexes.namespaceId, nsIds)).catch(() => {});
      await db.delete(namespaces).where(inArray(namespaces.id, nsIds)).catch(() => {});
    }
    await db.delete(orgMemberships).where(inArray(orgMemberships.userId, ids)).catch(() => {});
    const orgIds = created.orgs.splice(0);
    if (orgIds.length) await db.delete(orgs).where(inArray(orgs.id, orgIds)).catch(() => {});
    await db.delete(mcpSessions).where(inArray(mcpSessions.userId, ids)).catch(() => {});
    await db.delete(commsLog).where(inArray(commsLog.userId, ids)).catch(() => {});
    await db.delete(usageEvents).where(inArray(usageEvents.actorUserId, ids)).catch(() => {});
    await db.delete(users).where(inArray(users.id, ids)).catch(() => {});
  }
});

describe("spec-635 early nudge: days 3 to 29, no Spec (ac-10)", () => {
  it("sends the 'two steps' email under activation.signed_in_dormant to a verified, unconnected user with no Spec", async () => {
    tagAc(AC(10));
    tagAc(AC(2));
    const u = await seedUser({ verifiedAt: daysAgo(10) });
    const r = await sendActivationEmailForUser(u, NOW);
    expect(r.reason).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.commsType).toBe("activation.signed_in_dormant");
    expect(sent[0]!.subject).toBe("You're two steps from your first Spec");
  });

  it("does not select a user who has authored a Spec", async () => {
    tagAc(AC(10));
    const u = await seedUser({ verifiedAt: daysAgo(10) });
    await seedSpec(u.id);
    const r = await sendActivationEmailForUser(u, NOW);
    expect(r.reason).toBe("no_cohort");
    expect(sent).toHaveLength(0);
  });

  it("does not select a user 30+ days past verification", async () => {
    tagAc(AC(10));
    const u = await seedUser({ verifiedAt: daysAgo(30) });
    const r = await sendActivationEmailForUser(u, NOW);
    expect(r.reason).toBe("window_closed");
    expect(sent).toHaveLength(0);
  });

  it("still waits out the 3-day dwell", async () => {
    tagAc(AC(10));
    const u = await seedUser({ verifiedAt: daysAgo(2) });
    expect((await sendActivationEmailForUser(u, NOW)).reason).toBe("dwell_pending");
  });
});

describe("spec-635 reactivation: spec-633's dormant rule, its own type (ac-11, ac-2)", () => {
  it("selects dormant, unconnected, org-less users, and no one else", async () => {
    tagAc(AC(11));
    const dormant = await seedUser({ verifiedAt: daysAgo(60) });
    const recent = await seedUser({ verifiedAt: daysAgo(60) });
    await db.insert(usageEvents).values({ actorUserId: recent.id, name: "doc.viewed", source: "backend", env: "test", occurredAt: daysAgo(5) });
    const signInOnly = await seedUser({ verifiedAt: daysAgo(60) });
    // A sign-in's own events are not the person using the product (spec-633).
    await db.insert(usageEvents).values({ actorUserId: signInOnly.id, name: "auth.login", source: "backend", env: "test", occurredAt: daysAgo(1) });
    const agent = await seedUser({ verifiedAt: daysAgo(60) });
    await db.insert(mcpSessions).values({ sessionId: randomUUID(), userId: agent.id, startedAt: daysAgo(55), lastSeenAt: daysAgo(55) } as never);
    const member = await seedUser({ verifiedAt: daysAgo(60) });
    const { org } = await createOrgForUser({ slug: `s635-${randomUUID().slice(0, 8)}`, name: "Team", userId: member.id });
    created.orgs.push(org.id);
    const young = await seedUser({ verifiedAt: daysAgo(10) });
    const disabled = await seedUser({ verifiedAt: daysAgo(60), status: "disabled" });

    const picked = new Set((await selectReactivationCandidates()).map((c) => c.id));
    expect(picked.has(dormant.id)).toBe(true);
    expect(picked.has(signInOnly.id)).toBe(true);
    for (const u of [recent, agent, member, young, disabled]) expect(picked.has(u.id)).toBe(false);
  });

  it("sends the Win-back once, logged as reactivation.dormant, distinct from the early nudge", async () => {
    tagAc(AC(11));
    tagAc(AC(2));
    const u = await seedUser({ verifiedAt: daysAgo(60) });

    const first = await runReactivationPass(undefined, [u]);
    expect(first.sent).toBe(1);
    expect(sent[0]!.commsType).toBe(REACTIVATION_COMMS_KEY);
    expect(sent[0]!.subject).toBe("Ground your specs in your actual codebase");

    const second = await runReactivationPass(undefined, [u]);
    expect(second.sent).toBe(0);
    expect(sent).toHaveLength(1);

    const logged = await db.select({ type: commsLog.type }).from(commsLog).where(eq(commsLog.userId, u.id));
    expect(logged.map((r) => r.type)).toEqual(["reactivation.dormant"]);
    const record = await db.select({ key: lifecycleSends.key }).from(lifecycleSends).where(eq(lifecycleSends.userId, u.id));
    expect(record.map((r) => r.key)).toEqual(["reactivation.dormant"]);
  });

  it("does not select someone already recorded for reactivation.dormant (spec-635 issue-1)", async () => {
    tagAc(AC(11));
    const had = await seedUser({ verifiedAt: daysAgo(60) });
    const assumed = await seedUser({ verifiedAt: daysAgo(60) });
    const fresh = await seedUser({ verifiedAt: daysAgo(60) });
    await db.insert(lifecycleSends).values([
      { userId: had.id, key: REACTIVATION_COMMS_KEY, status: "sent" },
      { userId: assumed.id, key: REACTIVATION_COMMS_KEY, status: "assumed" },
    ]);
    const picked = new Set((await selectReactivationCandidates()).map((c) => c.id));
    expect(picked.has(had.id)).toBe(false);
    expect(picked.has(assumed.id)).toBe(false);
    expect(picked.has(fresh.id)).toBe(true);
  });

  it("sends nothing while ACTIVATION_EMAILS_ENABLED is off", async () => {
    tagAc(AC(11));
    process.env.ACTIVATION_EMAILS_ENABLED = "0";
    const u = await seedUser({ verifiedAt: daysAgo(60) });
    expect(await runReactivationPass(undefined, [u])).toEqual({ evaluated: 0, sent: 0, errors: 0 });
    expect(sent).toHaveLength(0);
  });
});

describe("spec-635 issue-1: the drip only evaluates people inside a drip window", () => {
  it("selects the recently verified and the recently connected, not people past every window", async () => {
    tagAc(AC(10));
    tagAc(AC(23));
    const recent = await seedUser({ verifiedAt: daysAgo(10) });
    const oldButJustConnected = await seedUser({ verifiedAt: daysAgo(90) });
    await db.insert(usageEvents).values({ actorUserId: oldButJustConnected.id, name: "mcp.connected", source: "backend", env: "test", occurredAt: daysAgo(5) });
    const old = await seedUser({ verifiedAt: daysAgo(45) });
    const oldConnectedLongAgo = await seedUser({ verifiedAt: daysAgo(90) });
    await db.insert(usageEvents).values({ actorUserId: oldConnectedLongAgo.id, name: "mcp.connected", source: "backend", env: "test", occurredAt: daysAgo(60) });

    const picked = new Set((await selectDripCandidates()).map((c) => c.id));
    expect(picked.has(recent.id)).toBe(true);
    expect(picked.has(oldButJustConnected.id)).toBe(true);
    expect(picked.has(old.id)).toBe(false);
    expect(picked.has(oldConnectedLongAgo.id)).toBe(false);
  });
});
