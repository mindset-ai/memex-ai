// spec-635 t-1: lifecycle email is sent once, ever, and stays that way after comms_log
// retention prunes the evidence. This file is the regression for spec-597, where the
// 90-day prune deleted the rows hasComm relied on and about 440 emails went out again.
//
// A capturing sender stands in for Postmark and, like PostmarkEmailSender, records each
// send into comms_log. Deleting a user's comms_log rows therefore simulates the prune
// exactly.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { users, usageEvents, commsLog, lifecycleSends } from "../../db/schema.js";
import { recordEmailComm, pruneCommsLog } from "../comms-log.js";
import { setEmailSender, type EmailMessage } from "./sender.js";
import { sendActivationEmailForUser, type CandidateUser } from "./activation-drip.js";
import { runConnectPeoplePass } from "./connect-people.js";
import { sendWelcomeEmail } from "./welcome-send.js";
import { sendOnce } from "./lifecycle-sends.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const DAY = 86_400_000;
const NOW = new Date();
const daysAgo = (d: number) => new Date(NOW.getTime() - d * DAY);

const created: string[] = [];
let sent: EmailMessage[];
let sendDelayMs = 0;
let failNext = false;
const savedEnv = { ...process.env };

async function seedUser(
  email: string,
  opts: { verifiedAt?: Date; createdAt?: Date } = {},
): Promise<CandidateUser> {
  const [u] = await db
    .insert(users)
    .values({
      email,
      emailVerifiedAt: opts.verifiedAt ?? new Date(),
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt });
  created.push(u!.id);
  return u!;
}

/** The prune, as it lands on one user: every comms_log row of theirs is gone. */
async function pruneAllCommsFor(userId: string): Promise<void> {
  await db.delete(commsLog).where(eq(commsLog.userId, userId));
}

beforeEach(() => {
  sent = [];
  sendDelayMs = 0;
  failNext = false;
  setEmailSender({
    send: async (m) => {
      if (sendDelayMs) await new Promise((r) => setTimeout(r, sendDelayMs));
      if (failNext) {
        failNext = false;
        throw new Error("Postmark send failed (500)");
      }
      sent.push(m);
      await recordEmailComm({ to: m.to, userId: m.userId, commsType: m.commsType, subject: m.subject, messageId: `s635-${sent.length}-${Math.random()}` });
    },
  });
  process.env.ACTIVATION_EMAILS_ENABLED = "1";
  process.env.APP_BASE_URL = "https://int.memex.ai";
});

afterEach(async () => {
  setEmailSender(null);
  process.env = { ...savedEnv };
  if (created.length) {
    await db.delete(commsLog).where(inArray(commsLog.userId, created)).catch(() => {});
    await db.delete(usageEvents).where(inArray(usageEvents.actorUserId, created)).catch(() => {});
    await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    created.length = 0;
  }
});

describe("spec-635: comms_log retention never deletes lifecycle rows", () => {
  it("an old lifecycle row survives the prune; an old transactional row of the same age does not (ac-7)", async () => {
    tagAc(AC(7));
    const u = await seedUser("s635-prune@example.test");
    const old = { userId: u.id, channel: "email", status: "sent", sentAt: daysAgo(200), createdAt: daysAgo(200) } as const;
    const rows = await db
      .insert(commsLog)
      .values([
        { ...old, type: "welcome" },
        { ...old, type: "activation.signed_in_dormant" },
        { ...old, type: "activation.connect_people" },
        { ...old, type: "reactivation.dormant" },
        { ...old, type: "transactional" },
      ])
      .returning({ id: commsLog.id, type: commsLog.type });

    await pruneCommsLog(90);

    const left = await db.select({ type: commsLog.type }).from(commsLog).where(inArray(commsLog.id, rows.map((r) => r.id)));
    expect(left.map((r) => r.type).sort()).toEqual([
      "activation.connect_people",
      "activation.signed_in_dormant",
      "reactivation.dormant",
      "welcome",
    ]);
  });
});

describe("spec-635: once-only survives the loss of comms_log rows", () => {
  it("win-back: send, prune the user's comms_log, tick again → already_sent, one email (ac-8, ac-1)", async () => {
    tagAc(AC(8));
    tagAc(AC(1));
    const u = await seedUser("s635-winback@example.test", { verifiedAt: daysAgo(10) });

    const first = await sendActivationEmailForUser(u, NOW);
    expect(first.reason).toBe("sent");
    await pruneAllCommsFor(u.id);

    const second = await sendActivationEmailForUser(u, NOW);
    expect(second.reason).toBe("already_sent");
    expect(sent).toHaveLength(1);
    const rec = await db.select().from(lifecycleSends).where(eq(lifecycleSends.userId, u.id));
    expect(rec).toMatchObject([{ key: "activation.signed_in_dormant", status: "sent" }]);
  });

  it("connect-people: send, prune, next pass → no second email (ac-8, ac-1)", async () => {
    tagAc(AC(8));
    tagAc(AC(1));
    const u = await seedUser("s635-connect@example.test", { createdAt: daysAgo(20), verifiedAt: daysAgo(20) });
    const goLive = daysAgo(30);

    // The pass scans every candidate in the test DB, so assert on this user's sends only.
    const mine = () => sent.filter((m) => m.to === u.email);
    await runConnectPeoplePass(goLive, NOW);
    expect(mine()).toHaveLength(1);
    await pruneAllCommsFor(u.id);
    await runConnectPeoplePass(goLive, NOW);
    expect(mine()).toHaveLength(1);
  });

  it("welcome: send, prune, verify again → no second welcome (ac-8, ac-1)", async () => {
    tagAc(AC(8));
    tagAc(AC(1));
    const u = await seedUser("s635-welcome@example.test");
    const who = { id: u.id, email: u.email!, name: null };
    await sendWelcomeEmail(who);
    await pruneAllCommsFor(u.id);
    await sendWelcomeEmail(who);
    expect(sent.filter((m) => m.commsType === "welcome")).toHaveLength(1);
  });

  it("a legacy comms_log row (pre-backfill environment) still blocks the send (ac-8)", async () => {
    tagAc(AC(8));
    const u = await seedUser("s635-legacy@example.test", { verifiedAt: daysAgo(10) });
    await db.insert(commsLog).values({ userId: u.id, channel: "email", type: "activation.signed_in_dormant", status: "sent", sentAt: daysAgo(5) });
    const r = await sendActivationEmailForUser(u, NOW);
    expect(r.reason).toBe("already_sent");
    expect(sent).toHaveLength(0);
  });
});

describe("spec-635: the claim is taken before the send", () => {
  it("two concurrent ticks for the same eligible user produce exactly one send (ac-12)", async () => {
    tagAc(AC(12));
    const u = await seedUser("s635-race@example.test", { verifiedAt: daysAgo(10) });
    sendDelayMs = 50; // hold the first send open while the second tick runs

    const [a, b] = await Promise.all([sendActivationEmailForUser(u, NOW), sendActivationEmailForUser(u, NOW)]);
    expect([a.reason, b.reason].sort()).toEqual(["already_sent", "sent"]);
    expect(sent).toHaveLength(1);
  });

  it("a failed send releases the claim, so the next tick can send (ac-12)", async () => {
    tagAc(AC(12));
    const u = await seedUser("s635-fail@example.test", { verifiedAt: daysAgo(10) });
    failNext = true;
    await expect(sendActivationEmailForUser(u, NOW)).rejects.toThrow(/Postmark/);
    expect(await db.select().from(lifecycleSends).where(eq(lifecycleSends.userId, u.id))).toHaveLength(0);

    const retry = await sendActivationEmailForUser(u, NOW);
    expect(retry.reason).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("a skipped send (flag off) releases the claim and records nothing (ac-12)", async () => {
    tagAc(AC(12));
    const u = await seedUser("s635-off@example.test");
    const r = await sendOnce(u.id, "activation.test_key", async () => false);
    expect(r).toBe("not_sent");
    const rec = await db
      .select()
      .from(lifecycleSends)
      .where(and(eq(lifecycleSends.userId, u.id), eq(lifecycleSends.key, "activation.test_key")));
    expect(rec).toHaveLength(0);
  });
});
