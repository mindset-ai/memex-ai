// spec-635 dec-8 (t-10): resuming onboarding emails without a burst.
//   ac-23  a one-off stale pass writes 'skipped_stale' rows for people eligible but past
//          each email's useful window; a tick sends at most LIFECYCLE_DAILY_SEND_LIMIT
//          emails and leaves the rest for later ticks
//   ac-6   the catch-up backlog is handled deliberately, not sent as one batch
// The dry run is the counts-only tick that runs before the flag is flipped.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { commsLog, lifecycleSends, usageEvents, users } from "../../db/schema.js";
import { setEmailSender, type EmailMessage } from "./sender.js";
import { runActivationDrip, type CandidateUser } from "./activation-drip.js";
import { runReactivationPass } from "./reactivation.js";
import { newLifecycleRun } from "./lifecycle-sends.js";
import { runStalePass } from "./stale-pass.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const NOW = new Date();
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const saved = { ...process.env };
const created: string[] = [];
let sent: EmailMessage[];

async function seedUser(verifiedDaysAgo: number): Promise<CandidateUser> {
  const [u] = await db
    .insert(users)
    .values({
      email: `s635-res-${randomUUID().slice(0, 8)}@acme-fixture.com`,
      emailVerifiedAt: daysAgo(verifiedDaysAgo),
      createdAt: daysAgo(verifiedDaysAgo),
    })
    .returning({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt });
  created.push(u!.id);
  return u!;
}

const statusOf = async (userId: string, key: string) =>
  (await db.select({ s: lifecycleSends.status }).from(lifecycleSends).where(and(eq(lifecycleSends.userId, userId), eq(lifecycleSends.key, key))))[0]?.s;

beforeEach(() => {
  sent = [];
  setEmailSender({ send: async (m) => void sent.push(m) });
  process.env.ACTIVATION_EMAILS_ENABLED = "1";
  process.env.APP_BASE_URL = "https://int.memex.ai";
});
afterEach(async () => {
  setEmailSender(null);
  process.env = { ...saved };
  const ids = created.splice(0);
  if (ids.length) {
    await db.delete(commsLog).where(inArray(commsLog.userId, ids)).catch(() => {});
    await db.delete(usageEvents).where(inArray(usageEvents.actorUserId, ids)).catch(() => {});
    await db.delete(users).where(inArray(users.id, ids)).catch(() => {});
  }
});

describe("spec-635: the stale pass (ac-23)", () => {
  it("marks people past each email's window 'skipped_stale', leaves the in-window alone, and never overwrites", async () => {
    tagAc(AC(23));
    tagAc(AC(6));
    const stale = await seedUser(45); // early nudge window (days 3-29) long gone
    const fresh = await seedUser(10); // still inside it
    const connectedLongAgo = await seedUser(60);
    await db.insert(usageEvents).values({ actorUserId: connectedLongAgo.id, name: "mcp.connected", source: "backend", env: "test", occurredAt: daysAgo(40) });
    const alreadySent = await seedUser(50);
    await db.insert(lifecycleSends).values({ userId: alreadySent.id, key: "activation.signed_in_dormant", status: "sent" });
    const goLive = daysAgo(100);

    const first = await runStalePass(NOW, goLive);
    expect(await statusOf(stale.id, "activation.signed_in_dormant")).toBe("skipped_stale");
    expect(await statusOf(stale.id, "activation.connect_people")).toBe("skipped_stale");
    expect(await statusOf(connectedLongAgo.id, "activation.connected_inactive")).toBe("skipped_stale");
    expect(await statusOf(fresh.id, "activation.signed_in_dormant")).toBeUndefined();
    expect(await statusOf(fresh.id, "activation.connect_people")).toBeUndefined();
    expect(await statusOf(alreadySent.id, "activation.signed_in_dormant")).toBe("sent");
    expect(first.marked["activation.signed_in_dormant"]).toBeGreaterThanOrEqual(1);

    // Idempotent: a second run marks nothing new for these people.
    await runStalePass(NOW, goLive);
    expect(await statusOf(stale.id, "activation.signed_in_dormant")).toBe("skipped_stale");
    expect(sent).toHaveLength(0);
  });
});

describe("spec-635: the daily send limit (ac-23)", () => {
  it("a tick sends at most the limit across passes; the rest go on later ticks", async () => {
    tagAc(AC(23));
    tagAc(AC(6));
    const nudges = [await seedUser(5), await seedUser(6), await seedUser(7)];
    const dormant = [await seedUser(60), await seedUser(61)];

    const day1 = newLifecycleRun({ limit: 2 });
    await runActivationDrip(NOW, undefined, nudges, day1);
    await runReactivationPass(undefined, dormant, day1);
    expect(sent).toHaveLength(2);
    expect(day1.deferred).toBe(3);

    const day2 = newLifecycleRun({ limit: 2 });
    await runActivationDrip(NOW, undefined, nudges, day2);
    await runReactivationPass(undefined, dormant, day2);
    expect(sent).toHaveLength(4);

    const day3 = newLifecycleRun({ limit: 2 });
    await runActivationDrip(NOW, undefined, nudges, day3);
    await runReactivationPass(undefined, dormant, day3);
    expect(sent).toHaveLength(5);
    expect(day3.deferred).toBe(0);
    // Each person got exactly one email.
    expect(new Set(sent.map((m) => m.to)).size).toBe(5);
  });

  it("reads LIFECYCLE_DAILY_SEND_LIMIT, defaulting to 50", () => {
    tagAc(AC(23));
    delete process.env.LIFECYCLE_DAILY_SEND_LIMIT;
    expect(newLifecycleRun().remaining).toBe(50);
    process.env.LIFECYCLE_DAILY_SEND_LIMIT = "7";
    expect(newLifecycleRun().remaining).toBe(7);
  });
});

describe("spec-635: the dry run", () => {
  it("counts who would be sent what, even with the flag off, and sends and claims nothing", async () => {
    tagAc(AC(6));
    process.env.ACTIVATION_EMAILS_ENABLED = "0";
    const nudge = await seedUser(5);
    const gone = await seedUser(60);

    const run = newLifecycleRun({ dryRun: true, limit: 10 });
    await runActivationDrip(NOW, undefined, [nudge], run);
    await runReactivationPass(undefined, [gone], run);
    expect(run.byKey).toEqual({ "activation.signed_in_dormant": 1, "reactivation.dormant": 1 });
    expect(sent).toHaveLength(0);
    expect(await db.select().from(lifecycleSends).where(inArray(lifecycleSends.userId, [nudge.id, gone.id]))).toHaveLength(0);
  });
});
