// spec-635 t-5 (dec-5): one rule for who an address belongs to, in two forms that must
// agree: classifyRecipient (TypeScript, used by the sender) and email_recipient_class()
// (SQL, used by the comms_log trigger, the metrics and Backstage).
//   ac-18  every comms_log row records a recipient_class from that one rule
//   ac-5   test recipients are kept out of prod sends or marked, by one shared rule
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { commsLog, users } from "../db/schema.js";
import { recordComm } from "./comms-log.js";
import { classifyRecipient, externalUserCondition, recipientClassSql, type RecipientClass } from "./external-users.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;

const TABLE: Array<[string | null, RecipientClass]> = [
  ["someone@acme.com", "external"],
  ["Someone@Acme.CO.UK", "external"],
  ["dev@example-corp.io", "external"],
  ["a@b@acme.com", "external"],
  ["barrie+demo@mindset.ai", "internal"],
  ["team@MEMEX.AI", "internal"],
  ["x@example.com", "test"],
  ["x@example.org", "test"],
  ["x@example.net", "test"],
  ["x@example.co.uk", "test"],
  ["x@acme.test", "test"],
  ["x@acme.invalid", "test"],
  ["x@test.local", "test"],
  ["x@box.localhost", "test"],
  ["x@acme.example", "test"],
  ["x@localhost", "test"],
  ["no-domain", "test"],
  ["", "test"],
  [null, "test"],
];

const created: string[] = [];
afterEach(async () => {
  if (created.length) await db.delete(users).where(inArray(users.id, created.splice(0)));
});

describe("spec-635: the recipient class rule (ac-18, ac-5)", () => {
  it.each(TABLE)("classifyRecipient(%s) = %s", (email, expected) => {
    tagAc(AC(18));
    tagAc(AC(5));
    expect(classifyRecipient(email)).toBe(expected);
  });

  it("the SQL function agrees with classifyRecipient on every address", async () => {
    tagAc(AC(18));
    tagAc(AC(5));
    for (const [email, expected] of TABLE) {
      const rows = (await db.execute(sql`SELECT ${recipientClassSql(sql`${email}::text`)} AS c`)) as unknown as Array<{ c: string }>;
      expect(rows[0]!.c, String(email)).toBe(expected);
    }
  });

  it("a new comms_log row is classified from the recipient's address, with no writer passing it", async () => {
    tagAc(AC(18));
    const make = async (email: string) => {
      const [u] = await db.insert(users).values({ email }).returning({ id: users.id });
      created.push(u!.id);
      return u!.id;
    };
    const ext = await make(`s635-${randomUUID().slice(0, 6)}@acme-fixture.com`);
    const int = await make(`s635-${randomUUID().slice(0, 6)}@mindset.ai`);
    const tst = await make(`s635-${randomUUID().slice(0, 6)}@acme.test`);
    for (const userId of [ext, int, tst]) await recordComm({ userId, channel: "email", type: "transactional" });

    const rows = await db
      .select({ userId: commsLog.userId, cls: commsLog.recipientClass })
      .from(commsLog)
      .where(inArray(commsLog.userId, [ext, int, tst]));
    const byUser = new Map(rows.map((r) => [r.userId, r.cls]));
    expect(byUser.get(ext)).toBe("external");
    expect(byUser.get(int)).toBe("internal");
    expect(byUser.get(tst)).toBe("test");
  });

  it("an external user is an active account with an external address", async () => {
    tagAc(AC(18));
    const ids: Record<string, string> = {};
    for (const [tag, email, status] of [
      ["ext", `s635-${randomUUID().slice(0, 6)}@acme-fixture.com`, "active"],
      ["tst", `s635-${randomUUID().slice(0, 6)}@acme.test`, "active"],
      ["off", `s635-${randomUUID().slice(0, 6)}@acme-fixture.com`, "disabled"],
    ] as const) {
      const [u] = await db.insert(users).values({ email, status }).returning({ id: users.id });
      created.push(u!.id);
      ids[tag] = u!.id;
    }
    const rows = (await db.execute(
      sql`SELECT u.id FROM users u WHERE u.id IN (${ids.ext}, ${ids.tst}, ${ids.off}) AND ${externalUserCondition("u")}`,
    )) as unknown as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual([ids.ext]);
  });

  it("comms_log.recipient_class is NOT NULL and CHECKed in the database", async () => {
    tagAc(AC(18));
    const [u] = await db.insert(users).values({ email: `s635-${randomUUID().slice(0, 6)}@acme-fixture.com` }).returning({ id: users.id });
    created.push(u!.id);
    await expect(
      db.insert(commsLog).values({ userId: u!.id, channel: "email", type: "transactional", sentAt: new Date(), recipientClass: "bogus" as never }),
    ).rejects.toThrow();
    const [row] = await db.insert(commsLog).values({ userId: u!.id, channel: "email", type: "transactional", sentAt: new Date() }).returning();
    expect(row!.recipientClass).toBe("external");
    await db.delete(commsLog).where(eq(commsLog.userId, u!.id));
  });
});
