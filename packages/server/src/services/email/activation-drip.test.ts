// spec-427 t-7 — the daily drip evaluator, unit level: the priority ladder, dwell
// timers, and comms_log dedup, with the DB-touching deps (cohort eval, comms read,
// send chokepoint, flag) mocked. Real-DB behaviour is covered in the .integration test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-427/acs/ac-${n}`;
// spec-480 amended the win-back orchestration (dec-9/dec-10): signed_in_dormant → the
// video win-back keyed activation.signed_in_dormant; connected_inactive deferred (not sent in v1).
const AC480 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-480/acs/ac-${n}`;
// spec-693 dec-7: the connected email goes an hour after connecting; the copied variant is new.
const AC693 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;

// ── mock the DB-touching collaborators ──────────────────────────────────────
const evaluateActivationState = vi.fn();
const hasComm = vi.fn();
const sendLifecycleEmail = vi.fn();
const activationEmailsEnabled = vi.fn();

vi.mock("../activation-cohort.js", () => ({
  evaluateActivationState: (...a: unknown[]) => evaluateActivationState(...a),
}));
// spec-635: dedup moved from hasComm(comms_log) to sendOnce(lifecycle_sends). The stub keeps
// `hasComm` as the "already recorded?" stand-in, so these unit assertions are unchanged.
vi.mock("./lifecycle-sends.js", () => ({
  sendOnce: async (userId: string, key: string, send: () => Promise<boolean>, conn?: unknown) =>
    (await hasComm(userId, key, conn)) ? "already_sent" : (await send()) ? "sent" : "not_sent",
  // spec-635 t-10: the passes call sendWithinRun; with no run it is sendOnce.
  sendWithinRun: async (_run: unknown, userId: string, key: string, send: () => Promise<boolean>, conn?: unknown) =>
    (await hasComm(userId, key, conn)) ? "already_sent" : (await send()) ? "sent" : "not_sent",
}));
vi.mock("./lifecycle-send.js", () => ({
  sendLifecycleEmail: (...a: unknown[]) => sendLifecycleEmail(...a),
  gettingStartedUrl: () => "https://int.memex.ai/home",
}));
vi.mock("./activation-flag.js", () => ({ activationEmailsEnabled: () => activationEmailsEnabled() }));

import {
  ACTIVATION_COMMS_KEY,
  dwellElapsed,
  runActivationDrip,
  sendActivationEmailForUser,
  type CandidateUser,
} from "./activation-drip.js";
import type { Db } from "../../db/connection.js";

// The send path itself touches no DB (cohort, once-only and send are all mocked).
const fakeConn = {} as unknown as Db;

const USER: CandidateUser = { id: "u1", email: "u1@example.test", name: "Ada Lovelace" };
const NOW = new Date("2026-06-20T00:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60 * 1000);
const savedEnv = { ...process.env };

beforeEach(() => {
  hasComm.mockResolvedValue(false);
  sendLifecycleEmail.mockResolvedValue(true);
  activationEmailsEnabled.mockReturnValue(true);
  process.env.APP_BASE_URL = "https://int.memex.ai";
});
afterEach(() => {
  vi.clearAllMocks();
  process.env = { ...savedEnv };
});

describe("dwellElapsed", () => {
  it("the connected email and the copied variant wait one hour, not two days (spec-693 ac-16, ac-17)", () => {
    tagAc(AC693(16));
    tagAc(AC693(17));
    for (const cohort of ["connected_inactive", "copied_not_connected"] as const) {
      expect(dwellElapsed(cohort, minutesAgo(59), NOW)).toBe(false);
      expect(dwellElapsed(cohort, minutesAgo(60), NOW)).toBe(true);
    }
  });
  it("the win-back fires at ~3 days in signed-in-dormant, not before (spec-480 ac-12)", () => {
    tagAc(AC(2));
    // spec-480 dec-7: 3 days (anchored to email_verified_at) is now the SOLE win-back dwell.
    tagAc(AC480(12));
    expect(dwellElapsed("signed_in_dormant", daysAgo(2), NOW)).toBe(false);
    expect(dwellElapsed("signed_in_dormant", daysAgo(3), NOW)).toBe(true);
  });
});

describe("sendActivationEmailForUser — ladder + dwell + dedup", () => {
  it("connected-inactive past dwell → the 'here is what to say' email, keyed activation.connected_inactive, naming their Memex (spec-693 ac-16)", async () => {
    tagAc(AC693(16));
    evaluateActivationState.mockResolvedValue({ cohort: "connected_inactive", enteredAt: daysAgo(1), memexRef: "acme/main" });
    const out = await sendActivationEmailForUser(USER, NOW, fakeConn);
    expect(out).toMatchObject({ cohort: "connected_inactive", sent: true, reason: "sent" });
    const [, msg] = sendLifecycleEmail.mock.calls[0]!;
    expect(msg.commsType).toBe("activation.connected_inactive");
    expect(msg.commsType).toBe(ACTIVATION_COMMS_KEY.connected_inactive);
    expect(msg.subject).toBe("Your agent is connected to Memex. Here's what to ask it");
    expect(msg.text).toContain("Your coding agent is connected to acme/main");
  });

  it("copied-not-connected past dwell → its own key and subject (spec-693 ac-17)", async () => {
    tagAc(AC693(17));
    evaluateActivationState.mockResolvedValue({ cohort: "copied_not_connected", enteredAt: minutesAgo(90) });
    const out = await sendActivationEmailForUser(USER, NOW, fakeConn);
    expect(out).toMatchObject({ cohort: "copied_not_connected", sent: true, reason: "sent" });
    const [, msg] = sendLifecycleEmail.mock.calls[0]!;
    expect(msg.commsType).toBe("activation.copied_not_connected");
    expect(msg.commsType).toBe(ACTIVATION_COMMS_KEY.copied_not_connected);
    expect(msg.subject).toBe("You copied the Memex command. Here is how to finish");
  });

  // spec-635 dec-2 supersedes spec-480 dec-8 here: the early nudge sends the "two steps"
  // email under activation.signed_in_dormant; the Win-back moved to reactivation.dormant.
  it("signed-in-dormant past dwell → sends the 'two steps' early nudge, keyed activation.signed_in_dormant (ac-2, spec-635 ac-10)", async () => {
    tagAc(AC(2));
    tagAc("mindset-prod/memex-building-itself/specs/spec-635/acs/ac-10");
    evaluateActivationState.mockResolvedValue({ cohort: "signed_in_dormant", enteredAt: daysAgo(4) });
    const out = await sendActivationEmailForUser(USER, NOW);
    expect(out).toMatchObject({ cohort: "signed_in_dormant", sent: true, reason: "sent" });
    const [, msg] = sendLifecycleEmail.mock.calls[0]!;
    expect(msg.commsType).toBe(ACTIVATION_COMMS_KEY.signed_in_dormant);
    expect(msg.subject).toBe("You're two steps from your first Spec");
  });

  it("signed-in-dormant on day 30 or later → window_closed, no send (spec-635 ac-10)", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-635/acs/ac-10");
    evaluateActivationState.mockResolvedValue({ cohort: "signed_in_dormant", enteredAt: daysAgo(30) });
    const out = await sendActivationEmailForUser(USER, NOW);
    expect(out.reason).toBe("window_closed");
    expect(sendLifecycleEmail).not.toHaveBeenCalled();
  });

  it("dwell not yet elapsed → no send (spec-480 ac-12: single 3-day win-back dwell)", async () => {
    tagAc(AC480(12));
    // signed_in_dormant is the sole v1 cohort; its dwell is 3 days (email_verified_at).
    evaluateActivationState.mockResolvedValue({ cohort: "signed_in_dormant", enteredAt: daysAgo(2) });
    const out = await sendActivationEmailForUser(USER, NOW);
    expect(out.reason).toBe("dwell_pending");
    expect(sendLifecycleEmail).not.toHaveBeenCalled();
  });

  it("no cohort (activated / ineligible) → no send", async () => {
    evaluateActivationState.mockResolvedValue({ cohort: null, enteredAt: null });
    const out = await sendActivationEmailForUser(USER, NOW);
    expect(out.reason).toBe("no_cohort");
    expect(sendLifecycleEmail).not.toHaveBeenCalled();
  });

  it("already sent the win-back → deduped, no re-send (ac-3, spec-480 ac-13)", async () => {
    tagAc(AC(3));
    tagAc(AC480(13));
    evaluateActivationState.mockResolvedValue({ cohort: "signed_in_dormant", enteredAt: daysAgo(4) });
    hasComm.mockResolvedValue(true);
    const out = await sendActivationEmailForUser(USER, NOW);
    expect(out.reason).toBe("already_sent");
    expect(sendLifecycleEmail).not.toHaveBeenCalled();
  });

  it("dedup counts the stable comms KEY (activation.signed_in_dormant), never the subject line (ac-14, spec-480 ac-13)", async () => {
    tagAc(AC(14));
    tagAc(AC480(13));
    evaluateActivationState.mockResolvedValue({ cohort: "signed_in_dormant", enteredAt: daysAgo(4) });
    await sendActivationEmailForUser(USER, NOW);
    // The dedup read is keyed on the stable win-back key `activation.signed_in_dormant` (dec-8),
    // NOT the human subject line "You signed up, then vanished" (which dedup never sees).
    expect(hasComm).toHaveBeenCalledWith(USER.id, "activation.signed_in_dormant", expect.anything());
    const dedupKeys = hasComm.mock.calls.map((c) => c[1] as string);
    expect(dedupKeys).not.toContain("You signed up, then vanished");
  });

  it("live re-eval rolls a user into connected-inactive → sends the connected email (ac-4)", async () => {
    tagAc(AC(4));
    // Live re-eval (ac-4): a user who has since connected is now connected_inactive.
    evaluateActivationState.mockResolvedValue({ cohort: "connected_inactive", enteredAt: daysAgo(3) });
    hasComm.mockResolvedValue(false);
    const out = await sendActivationEmailForUser(USER, NOW, fakeConn);
    expect(out).toMatchObject({ cohort: "connected_inactive", sent: true, reason: "sent" });
    expect(sendLifecycleEmail).toHaveBeenCalledTimes(1);
  });

  it("a user with no email is skipped", async () => {
    const out = await sendActivationEmailForUser({ ...USER, email: null }, NOW);
    expect(out.reason).toBe("no_email");
    expect(evaluateActivationState).not.toHaveBeenCalled();
  });
});

describe("runActivationDrip — batch", () => {
  it("evaluates at most one email per user per run; one bad send never aborts the run (ac-3)", async () => {
    tagAc(AC(3));
    const users: CandidateUser[] = [
      { id: "ok1", email: "ok1@example.test", name: null },
      { id: "boom", email: "boom@example.test", name: null },
      { id: "ok2", email: "ok2@example.test", name: null },
    ];
    evaluateActivationState.mockResolvedValue({ cohort: "signed_in_dormant", enteredAt: daysAgo(5) });
    sendLifecycleEmail.mockImplementation(async (u: { id: string }) => {
      if (u.id === "boom") throw new Error("Postmark 500");
      return true;
    });
    const summary = await runActivationDrip(NOW, undefined, users);
    expect(summary.evaluated).toBe(3);
    expect(summary.sent).toBe(2); // ok1 + ok2 despite boom throwing
    expect(summary.errors).toBe(1);
    expect(summary.byCohort.signed_in_dormant).toBe(2);
  });

  it("does nothing when ACTIVATION_EMAILS_ENABLED is off — no scan, no send (ac-3)", async () => {
    tagAc(AC(3));
    activationEmailsEnabled.mockReturnValue(false);
    const summary = await runActivationDrip(NOW, undefined, [USER]);
    expect(summary).toMatchObject({ evaluated: 0, sent: 0 });
    expect(evaluateActivationState).not.toHaveBeenCalled();
    expect(sendLifecycleEmail).not.toHaveBeenCalled();
  });
});
