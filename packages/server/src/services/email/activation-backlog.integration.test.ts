// spec-427 t-8 — the backlog batch against the real DB. Two things it must get right:
//  1. selectBacklogCandidates targets only signups whose users.created_at predates the
//     go-live cutoff (ac-9);
//  2. running the backlog set through the shared drip sends the correct single email per
//     still-stalled user, skips anyone already carrying the key, and — run a second time
//     (the evergreen hand-off) — re-sends to nobody (ac-5, ac-9).
// The send path is t-7's runActivationDrip over an EXPLICIT candidate set (isolation:
// the whole-table selection is asserted separately, never used to actually send here).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { users, usageEvents, commsLog } from "../../db/schema.js";
import { recordComm, recordEmailComm } from "../comms-log.js";
import { setEmailSender, type EmailMessage } from "./sender.js";
import { runActivationDrip, type CandidateUser } from "./activation-drip.js";
import { selectBacklogCandidates } from "./activation-backlog.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-427/acs/ac-${n}`;
// spec-480 dec-9/dec-10: the backlog blast now sends the win-back (activation.signed_in_dormant) to
// signed_in_dormant only; connected_inactive is deferred (not sent in v1).
const AC480 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-480/acs/ac-${n}`;
// spec-487 revived connected_inactive (dec-1) — it now sends in the drip AND the one-time
// backlog blast (Fred 2026-07-17, reversing spec-480 dec-10).
const AC487 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-487/acs/ac-${n}`;
const NOW = new Date("2026-06-20T00:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);

const created: string[] = [];
let sent: EmailMessage[];
const savedEnv = { ...process.env };

async function seedUser(
  email: string,
  opts: { createdAt?: Date; verifiedAt?: Date | null; name?: string } = {},
): Promise<CandidateUser> {
  const verifiedAt = "verifiedAt" in opts ? opts.verifiedAt ?? null : new Date();
  const [u] = await db
    .insert(users)
    .values({ email, name: opts.name ?? null, emailVerifiedAt: verifiedAt })
    .returning({ id: users.id, email: users.email, name: users.name });
  created.push(u!.id);
  // created_at defaults to now(); override explicitly when the test needs an age.
  if (opts.createdAt) {
    await db.update(users).set({ createdAt: opts.createdAt }).where(inArray(users.id, [u!.id]));
  }
  return u!;
}
async function seedMcpConnected(userId: string, at: Date, tool = false): Promise<void> {
  const rows = [{ actorUserId: userId, name: "mcp.connected", source: "backend", env: "test", occurredAt: at }];
  if (tool) rows.push({ actorUserId: userId, name: "mcp.tool_called", source: "backend", env: "test", occurredAt: at });
  await db.insert(usageEvents).values(rows);
}

beforeEach(() => {
  sent = [];
  setEmailSender({
    send: async (m) => {
      sent.push(m);
      await recordEmailComm({ to: m.to, userId: m.userId, commsType: m.commsType, subject: m.subject, messageId: `t8-${sent.length}` });
    },
  });
  process.env.ACTIVATION_EMAILS_ENABLED = "1";
  process.env.APP_BASE_URL = "https://int.memex.ai";
  process.env.EMAIL_ACTIVATION_FROM = "The Memex AI team <support@memex.ai>";
  process.env.EMAIL_ACTIVATION_REPLY_TO = "support@memex.ai";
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

describe("selectBacklogCandidates — the go-live cutoff (ac-9)", () => {
  it("includes verified signups before the cutoff; excludes post-cutoff and unverified", async () => {
    tagAc(AC(9));
    const cutoff = daysAgo(10);
    const preVerified = await seedUser("t8-pre@example.test", { createdAt: daysAgo(30) });
    const postCutoff = await seedUser("t8-post@example.test", { createdAt: daysAgo(5) });
    const preUnverified = await seedUser("t8-pre-unverified@example.test", { createdAt: daysAgo(30), verifiedAt: null });

    const ids = (await selectBacklogCandidates(cutoff)).map((c) => c.id);
    expect(ids).toContain(preVerified.id);
    expect(ids).not.toContain(postCutoff.id); // signed up AFTER go-live → drip's job, not backlog
    expect(ids).not.toContain(preUnverified.id); // never verified → not a candidate
  });
});

describe("backlog send over the candidate set (ac-5, ac-9)", () => {
  it("blast sends the win-back to signed-in-dormant AND the Day-2 to connected-inactive; dedups the already-emailed; skips activated; no re-fire on the evergreen hand-off (ac-5, ac-9, spec-487 ac-5)", async () => {
    tagAc(AC(5));
    tagAc(AC(9));
    tagAc(AC487(5));
    // A — connected-inactive, stalled long ago → NOW SENDS its Day-2 (spec-487 revive).
    const a = await seedUser("t8-a@example.test", { createdAt: daysAgo(60) });
    // spec-635 dec-8: inside the Day-2 email's 30-day window.
    await seedMcpConnected(a.id, daysAgo(10));
    // B — verified long ago, never connected. spec-635 dec-2: past day 29 the early nudge
    // window is closed, so the drip sends nothing; B belongs to the reactivation pass.
    const b = await seedUser("t8-b@example.test", { createdAt: daysAgo(60), verifiedAt: daysAgo(60) });
    // C — verified 10 days ago, never connected → the early nudge.
    const c = await seedUser("t8-c@example.test", { createdAt: daysAgo(10), verifiedAt: daysAgo(10) });
    // D — connected-inactive but ALREADY emailed the Day-2 → deduped on its key, no re-send.
    const d = await seedUser("t8-d@example.test", { createdAt: daysAgo(60) });
    await seedMcpConnected(d.id, daysAgo(10));
    await recordComm({ userId: d.id, channel: "email", type: "activation.connected_inactive", subject: "sent earlier" });
    // E — activated (called a tool) → no cohort, nothing.
    const e = await seedUser("t8-e@example.test", { createdAt: daysAgo(60) });
    await seedMcpConnected(e.id, daysAgo(50), true);

    const backlog = [a, b, c, d, e];
    const s1 = await runActivationDrip(NOW, undefined, backlog);
    // A (connected_inactive) + C (signed_in_dormant) send; B past the window; D deduped; E activated.
    expect(s1.sent).toBe(2);
    const byUser = new Map(sent.map((m) => [m.to, m.commsType]));
    expect(byUser.get(a.email!)).toBe("activation.connected_inactive"); // revived Day-2
    expect(byUser.get(c.email!)).toBe("activation.signed_in_dormant");
    expect(byUser.has(b.email!)).toBe(false); // spec-635: early nudge window closed
    expect(byUser.has(d.email!)).toBe(false); // already emailed → deduped
    expect(byUser.has(e.email!)).toBe(false); // activated

    // Evergreen hand-off: switching the daily drip on afterwards must NOT re-send to A or B
    // (both now carry their stable keys), and still never re-sends the deduped cohort.
    sent = [];
    const s2 = await runActivationDrip(NOW, undefined, backlog);
    expect(s2.sent).toBe(0);
    expect(sent).toHaveLength(0);
  });
});
