// spec-635 t-2 (dec-1, ac-9): the lifecycle_sends backfill (drizzle/0212), run as the real
// migration SQL against a fixture shaped like prod: a 90-day comms_log horizon, users
// whose eligibility began before it with no surviving row, users with surviving rows,
// and recent users the backfill must leave alone.
//
// The SQL is global (it scans every user), so each case runs inside a transaction that
// is rolled back. The backfill's writes for other workers' users never commit, and
// the horizon is pinned inside the transaction by clearing older comms_log rows.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { and, eq, lt, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, type Db } from "../../db/connection.js";
import { users, usageEvents, commsLog, lifecycleSends } from "../../db/schema.js";
import { setEmailSender, type EmailMessage } from "./sender.js";
import { sendActivationEmailForUser } from "./activation-drip.js";
import { runReactivationPass } from "./reactivation.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const BACKFILL_SQL = readFileSync(
  new URL("../../../drizzle/0212_spec635_lifecycle_sends_backfill.sql", import.meta.url),
  "utf8",
);
const DAY = 86_400_000;
const NOW = new Date();
const daysAgo = (d: number) => new Date(NOW.getTime() - d * DAY);
const HORIZON = daysAgo(90);

class Rollback extends Error {}

/** Run `body` in a transaction that never commits. */
async function inRolledBackTx(body: (tx: Db) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      // Pin the pruned horizon: nothing older than 90 days survives, as in prod.
      await tx.delete(commsLog).where(lt(commsLog.createdAt, HORIZON));
      await body(tx as unknown as Db);
      throw new Rollback();
    })
    .catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
}

async function seedUser(tx: Db, tag: string, opts: { verifiedAt?: Date | null; createdAt?: Date }) {
  const [u] = await tx
    .insert(users)
    .values({
      email: `s635-bf-${tag}-${Math.random().toString(36).slice(2)}@example.test`,
      emailVerifiedAt: opts.verifiedAt === undefined ? null : opts.verifiedAt,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning({ id: users.id, email: users.email, name: users.name, createdAt: users.createdAt });
  return u!;
}

async function rowsFor(tx: Db, userId: string) {
  const rows = await tx
    .select({ key: lifecycleSends.key, status: lifecycleSends.status, firstSentAt: lifecycleSends.firstSentAt })
    .from(lifecycleSends)
    .where(eq(lifecycleSends.userId, userId));
  return Object.fromEntries(rows.map((r) => [r.key, r]));
}

const runBackfill = (tx: Db) => tx.execute(sql.raw(BACKFILL_SQL));

describe("spec-635 t-2: lifecycle_sends backfill (ac-9)", () => {
  it("turns every surviving comms_log lifecycle row into a 'sent' row at its earliest time", async () => {
    tagAc(AC(9));
    await inRolledBackTx(async (tx) => {
      // Horizon row: the oldest survivor, as in prod.
      const anchor = await seedUser(tx, "anchor", { verifiedAt: daysAgo(5), createdAt: daysAgo(5) });
      await tx.insert(commsLog).values({ userId: anchor.id, channel: "email", type: "transactional", status: "sent", sentAt: daysAgo(89), createdAt: daysAgo(89) });

      const u = await seedUser(tx, "survivor", { verifiedAt: daysAgo(20), createdAt: daysAgo(20) });
      const base = { userId: u.id, channel: "email", status: "sent" } as const;
      await tx.insert(commsLog).values([
        { ...base, type: "activation.signed_in_dormant", sentAt: daysAgo(15), createdAt: daysAgo(15) },
        { ...base, type: "activation.signed_in_dormant", sentAt: daysAgo(3), createdAt: daysAgo(3) },
        { ...base, type: "welcome", sentAt: daysAgo(20), createdAt: daysAgo(20) },
        { ...base, type: "transactional", sentAt: daysAgo(20), createdAt: daysAgo(20) },
      ]);

      await runBackfill(tx);
      const rows = await rowsFor(tx, u.id);
      expect(rows["welcome"]?.status).toBe("sent");
      expect(rows["activation.signed_in_dormant"]?.status).toBe("sent");
      expect(rows["activation.signed_in_dormant"]?.firstSentAt?.getTime()).toBe(daysAgo(15).getTime());
      expect(rows["transactional"]).toBeUndefined();
      // Everyone with the old Win-back key has had the reactivation email's template.
      expect(rows["reactivation.dormant"]?.status).toBe("assumed");
      // Verified 20 days ago, so eligibility began after the horizon: nothing assumed.
      expect(rows["activation.connect_people"]).toBeUndefined();
    });
  });

  it("writes 'assumed' rows for users eligible before the horizon, none for recent users", async () => {
    tagAc(AC(9));
    await inRolledBackTx(async (tx) => {
      const anchor = await seedUser(tx, "anchor", { verifiedAt: daysAgo(5), createdAt: daysAgo(5) });
      await tx.insert(commsLog).values({ userId: anchor.id, channel: "email", type: "transactional", status: "sent", sentAt: daysAgo(89), createdAt: daysAgo(89) });

      const old = await seedUser(tx, "old", { verifiedAt: daysAgo(200), createdAt: daysAgo(200) });
      const connector = await seedUser(tx, "connector", { verifiedAt: daysAgo(160), createdAt: daysAgo(160) });
      await tx.insert(usageEvents).values({ actorUserId: connector.id, name: "mcp.connected", source: "backend", env: "test", occurredAt: daysAgo(150) });
      const recent = await seedUser(tx, "recent", { verifiedAt: daysAgo(10), createdAt: daysAgo(10) });

      await runBackfill(tx);

      const o = await rowsFor(tx, old.id);
      expect(Object.keys(o).sort()).toEqual([
        "activation.connect_people",
        "activation.signed_in_dormant",
        "reactivation.dormant",
        "welcome",
      ]);
      expect(Object.values(o).every((r) => r.status === "assumed" && r.firstSentAt === null)).toBe(true);

      const c = await rowsFor(tx, connector.id);
      expect(c["activation.connected_inactive"]?.status).toBe("assumed");
      expect(c["activation.signed_in_dormant"]).toBeUndefined();

      expect(await rowsFor(tx, recent.id)).toEqual({});
    });
  });

  it("is idempotent and never downgrades a 'sent' row", async () => {
    tagAc(AC(9));
    await inRolledBackTx(async (tx) => {
      const anchor = await seedUser(tx, "anchor", { verifiedAt: daysAgo(5), createdAt: daysAgo(5) });
      await tx.insert(commsLog).values({ userId: anchor.id, channel: "email", type: "transactional", status: "sent", sentAt: daysAgo(89), createdAt: daysAgo(89) });
      const u = await seedUser(tx, "both", { verifiedAt: daysAgo(200), createdAt: daysAgo(200) });
      await tx.insert(commsLog).values({ userId: u.id, channel: "email", type: "activation.signed_in_dormant", status: "sent", sentAt: daysAgo(30), createdAt: daysAgo(30) });

      await runBackfill(tx);
      const first = await rowsFor(tx, u.id);
      await runBackfill(tx);
      const second = await rowsFor(tx, u.id);
      expect(second).toEqual(first);
      expect(second["activation.signed_in_dormant"]?.status).toBe("sent");
    });
  });

  it("with no comms_log rows at all, writes no 'assumed' rows (nothing was pruned)", async () => {
    tagAc(AC(9));
    await inRolledBackTx(async (tx) => {
      await tx.delete(commsLog);
      const old = await seedUser(tx, "empty", { verifiedAt: daysAgo(200), createdAt: daysAgo(200) });
      await runBackfill(tx);
      expect(await rowsFor(tx, old.id)).toEqual({});
    });
  });

  it("after the backfill, a tick selects none of the pruned-era users (dry run, nothing sent)", async () => {
    tagAc(AC(9));
    tagAc(AC(1));
    const sent: EmailMessage[] = [];
    setEmailSender({ send: async (m) => void sent.push(m) });
    const saved = process.env.ACTIVATION_EMAILS_ENABLED;
    process.env.ACTIVATION_EMAILS_ENABLED = "1";
    try {
      await inRolledBackTx(async (tx) => {
        const anchor = await seedUser(tx, "anchor", { verifiedAt: daysAgo(5), createdAt: daysAgo(5) });
        await tx.insert(commsLog).values({ userId: anchor.id, channel: "email", type: "transactional", status: "sent", sentAt: daysAgo(89), createdAt: daysAgo(89) });
        const old = await seedUser(tx, "tick", { verifiedAt: daysAgo(200), createdAt: daysAgo(200) });

        await runBackfill(tx);
        // Verified 200 days ago: past the early nudge's window, and dormant by spec-633's
        // rule, so the reactivation pass is the one that would have picked them up.
        expect((await sendActivationEmailForUser(old, NOW, tx)).sent).toBe(false);
        expect((await runReactivationPass(tx, [old])).sent).toBe(0);
        expect(
          await tx.select().from(lifecycleSends).where(and(eq(lifecycleSends.userId, old.id), eq(lifecycleSends.status, "sent"))),
        ).toHaveLength(0);
      });
      expect(sent).toHaveLength(0);
    } finally {
      setEmailSender(null);
      if (saved === undefined) delete process.env.ACTIVATION_EMAILS_ENABLED;
      else process.env.ACTIVATION_EMAILS_ENABLED = saved;
    }
  });
});
