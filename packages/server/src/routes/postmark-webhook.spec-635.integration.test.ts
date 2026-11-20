// spec-635 t-6 (dec-3): the Postmark webhook for the broadcast (lifecycle) stream.
//   ac-13  Delivery, Bounce, SpamComplaint and Click for broadcast messages persist to
//          comms_event, matched by source_ref, the same as for outbound messages
//   ac-14  SubscriptionChange with SuppressSending=true on the broadcast stream sets the
//          matched user's lifecycle_email_unsubscribed_at; the next lifecycle send skips them
//   ac-3   unsubscribes in Postmark are reflected in Memex's own email preference
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { commsEvent, users } from "../db/schema.js";
import { recordComm } from "../services/comms-log.js";
import { sendLifecycleEmail } from "../services/email/lifecycle-send.js";
import { setEmailSender, type EmailMessage } from "../services/email/sender.js";
import { postmarkWebhookRouter } from "./postmark-webhook.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const TOKEN = "test-pm-token-spec635";
const auth = { Authorization: `Basic ${Buffer.from(`postmark:${TOKEN}`).toString("base64")}` };
const saved = { ...process.env };

let userId: string;
let otherId: string;

const post = (body: unknown) =>
  postmarkWebhookRouter.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth },
    body: JSON.stringify(body),
  });

async function seedLifecycleSend(forUser: string, type = "reactivation.dormant"): Promise<string> {
  const ref = `pm635-${randomUUID()}`;
  await recordComm({ userId: forUser, channel: "email", type, status: "sent", sourceRef: ref });
  return ref;
}

async function eventsFor(ref: string, atLeast: number): Promise<string[]> {
  for (let i = 0; i < 40; i++) {
    const rows = await db.select({ t: commsEvent.eventType }).from(commsEvent).where(eq(commsEvent.sourceRef, ref));
    if (rows.length >= atLeast) return rows.map((r) => r.t);
    await new Promise((r) => setTimeout(r, 25));
  }
  return (await db.select({ t: commsEvent.eventType }).from(commsEvent).where(eq(commsEvent.sourceRef, ref))).map((r) => r.t);
}

const unsubscribedAt = async (id: string) =>
  (await db.select({ at: users.lifecycleEmailUnsubscribedAt }).from(users).where(eq(users.id, id)))[0]!.at;

beforeAll(async () => {
  process.env.POSTMARK_WEBHOOK_TOKEN = TOKEN;
  const [a] = await db.insert(users).values({ email: `s635-pm-${randomUUID().slice(0, 6)}@acme-fixture.com` }).returning({ id: users.id });
  const [b] = await db.insert(users).values({ email: `s635-pm-${randomUUID().slice(0, 6)}@acme-fixture.com` }).returning({ id: users.id });
  userId = a!.id;
  otherId = b!.id;
});
beforeEach(async () => {
  await db.update(users).set({ lifecycleEmailUnsubscribedAt: null }).where(eq(users.id, userId));
  await db.update(users).set({ lifecycleEmailUnsubscribedAt: null }).where(eq(users.id, otherId));
});
afterAll(async () => {
  await db.delete(users).where(eq(users.id, userId)).catch(() => {});
  await db.delete(users).where(eq(users.id, otherId)).catch(() => {});
  process.env = { ...saved };
});

describe("spec-635: broadcast-stream events persist like outbound ones (ac-13)", () => {
  it("Delivery, Bounce, SpamComplaint and Click on a broadcast message each land in comms_event", async () => {
    tagAc(AC(13));
    tagAc(AC(3));
    const ref = await seedLifecycleSend(userId);
    const base = { MessageID: ref, MessageStream: "broadcast" };
    await post({ ...base, RecordType: "Delivery", DeliveredAt: "2026-11-20T10:00:00Z" });
    await post({ ...base, RecordType: "Click", ReceivedAt: "2026-11-20T10:05:00Z" });
    await post({ ...base, RecordType: "Bounce", BouncedAt: "2026-11-20T10:06:00Z", Type: "HardBounce", Description: "gone" });
    await post({ ...base, RecordType: "SpamComplaint", BouncedAt: "2026-11-20T10:07:00Z" });
    expect((await eventsFor(ref, 4)).sort()).toEqual(["Bounce", "Click", "Delivery", "SpamComplaint"]);
  });
});

describe("spec-635: a Postmark unsubscribe becomes Memex's lifecycle unsubscribe (ac-14, ac-3)", () => {
  it("SuppressSending=true on the broadcast stream stamps the matched user, and the next lifecycle send skips them", async () => {
    tagAc(AC(14));
    tagAc(AC(3));
    const ref = await seedLifecycleSend(userId);
    const res = await post({
      RecordType: "SubscriptionChange",
      MessageID: ref,
      MessageStream: "broadcast",
      SuppressSending: true,
      SuppressionReason: "ManualSuppression",
      ChangedAt: "2026-11-20T11:00:00Z",
      // An address in the payload is never used to pick the user.
      Recipient: "someone-else@acme-fixture.com",
    });
    expect(await res.json()).toMatchObject({ applied: true });
    expect(await unsubscribedAt(userId)).not.toBeNull();
    expect(await unsubscribedAt(otherId)).toBeNull();
    expect(await eventsFor(ref, 1)).toContain("SubscriptionChange");

    const sent: EmailMessage[] = [];
    setEmailSender({ send: async (m) => void sent.push(m) });
    process.env.ACTIVATION_EMAILS_ENABLED = "1";
    try {
      const [u] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, userId));
      expect(await sendLifecycleEmail(u!, { to: u!.email!, subject: "x", text: "x" })).toBe(false);
      expect(sent).toHaveLength(0);
    } finally {
      setEmailSender(null);
      delete process.env.ACTIVATION_EMAILS_ENABLED;
    }
  });

  it("with no MessageStream, a lifecycle comms type still counts as the broadcast stream", async () => {
    tagAc(AC(14));
    const ref = await seedLifecycleSend(userId, "activation.signed_in_dormant");
    await post({ RecordType: "SubscriptionChange", MessageID: ref, SuppressSending: true, ChangedAt: "2026-11-20T11:30:00Z" });
    expect(await unsubscribedAt(userId)).not.toBeNull();
  });

  it("a suppression on the transactional stream leaves the lifecycle preference alone", async () => {
    tagAc(AC(14));
    const ref = await seedLifecycleSend(userId, "transactional");
    const res = await post({ RecordType: "SubscriptionChange", MessageID: ref, MessageStream: "outbound", SuppressSending: true, ChangedAt: "2026-11-20T12:00:00Z" });
    expect(await res.json()).toMatchObject({ applied: false });
    expect(await unsubscribedAt(userId)).toBeNull();
  });

  it("a resubscribe (SuppressSending=false) or an unknown message changes nothing", async () => {
    tagAc(AC(14));
    const ref = await seedLifecycleSend(userId);
    await post({ RecordType: "SubscriptionChange", MessageID: ref, MessageStream: "broadcast", SuppressSending: false, ChangedAt: "2026-11-20T13:00:00Z" });
    await post({ RecordType: "SubscriptionChange", MessageID: "pm635-unknown", MessageStream: "broadcast", SuppressSending: true, ChangedAt: "2026-11-20T13:01:00Z" });
    expect(await unsubscribedAt(userId)).toBeNull();
  });
});
