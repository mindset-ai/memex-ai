import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

// spec-428 t-3 / t-4 — sendWelcomeEmail behaviour. comms-log is mocked so this is a
// pure unit test (no DB); the real idempotency read is covered by the integration test.
const hasComm = vi.hoisted(() => vi.fn());
// spec-635: dedup moved from hasComm(comms_log) to sendOnce(lifecycle_sends). The stub keeps
// `hasComm` as the "already recorded?" stand-in, so these unit assertions are unchanged.
vi.mock("./lifecycle-sends.js", () => ({
  sendOnce: async (userId: string, key: string, send: () => Promise<boolean>, conn?: unknown) =>
    (await hasComm(userId, key, conn)) ? "already_sent" : (await send()) ? "sent" : "not_sent",
}));
import { setEmailSender, type EmailMessage } from "./sender.js";
import { sendWelcomeEmail } from "./welcome-send.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-428/acs/ac-${n}`;

let sent: EmailMessage[];
beforeEach(() => {
  sent = [];
  hasComm.mockResolvedValue(false);
  setEmailSender({
    send: async (m) => {
      sent.push(m);
    },
  });
});
afterEach(() => setEmailSender(null));

describe("sendWelcomeEmail", () => {
  it("sends the welcome with the user's first name, the welcome comms key, and userId", async () => {
    tagAc(AC(1)); // every new user receives the welcome
    await sendWelcomeEmail({ id: "u1", email: "sam@acme.test", name: "Sam Smith" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("sam@acme.test");
    expect(sent[0]!.commsType).toBe("welcome");
    expect(sent[0]!.userId).toBe("u1");
    expect(sent[0]!.html).toContain("Hi Sam,");
  });

  it("sends regardless of the ACTIVATION_EMAILS_ENABLED flag (transactional, dec-5)", async () => {
    tagAc(AC(10));
    const prev = process.env.ACTIVATION_EMAILS_ENABLED;
    delete process.env.ACTIVATION_EMAILS_ENABLED; // the 427 drip flag is OFF
    await sendWelcomeEmail({ id: "u9", email: "flag@acme.test", name: "Flag" });
    if (prev !== undefined) process.env.ACTIVATION_EMAILS_ENABLED = prev;
    expect(sent).toHaveLength(1);
  });

  it("is idempotent — skips when a welcome was already logged (dec-7)", async () => {
    tagAc(AC(2));
    hasComm.mockResolvedValue(true);
    await sendWelcomeEmail({ id: "u1", email: "sam@acme.test", name: "Sam" });
    expect(sent).toHaveLength(0);
  });

  it("degrades to a nameless greeting when the user has no name", async () => {
    await sendWelcomeEmail({ id: "u2", email: "x@y.test", name: null });
    expect(sent[0]!.html).toContain("Hi there,");
  });

  it("never throws — a send failure is swallowed (advisory, dec-1)", async () => {
    setEmailSender({
      send: async () => {
        throw new Error("postmark down");
      },
    });
    await expect(
      sendWelcomeEmail({ id: "u3", email: "z@y.test", name: "Zoe" }),
    ).resolves.toBeUndefined();
  });

  it("is never sent by a self-hosted Community instance (spec-673)", async () => {
    const prev = process.env.MEMEX_SELF_HOSTED;
    process.env.MEMEX_SELF_HOSTED = "1";
    try {
      await sendWelcomeEmail({ id: "u4", email: "self@host.test", name: "Self" });
    } finally {
      if (prev === undefined) delete process.env.MEMEX_SELF_HOSTED;
      else process.env.MEMEX_SELF_HOSTED = prev;
    }
    expect(sent).toHaveLength(0);
  });
});
