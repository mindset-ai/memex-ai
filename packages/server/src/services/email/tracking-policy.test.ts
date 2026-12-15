// spec-635 dec-4 (t-4): the tracking policy, asserted on the request body Postmark
// actually receives for every email Memex builds.
//   - TrackOpens is false on every send. Opens are never tracked.
//   - Lifecycle emails (welcome, activation.*) are click-tracked: TrackLinks=HtmlAndText.
//   - Auth emails (verification, magic link, password reset) are never tracked:
//     TrackLinks=None, so their sign-in links never pass through Postmark's redirect.
// Every value is explicit, so Postmark's server-level defaults (which tracked opens in
// prod, including on sign-in mail) can never apply.
import { afterEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../comms-log.js", () => ({ recordEmailComm: vi.fn().mockResolvedValue(null) }));
import { PostmarkEmailSender, type EmailMessage } from "./sender.js";
import {
  buildConnectPeopleEmail,
  buildConnectedInactiveEmail,
  buildCopiedNotConnectedEmail,
  buildMagicLinkEmail,
  buildPasswordResetEmail,
  buildSignedInDormantEmail,
  buildVerificationEmail,
  buildVerifiedMilestoneEmail,
  buildWelcomeEmail,
  buildWinbackEmail,
} from "./templates.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const to = "someone@acme.test";
const app = "https://int.memex.ai";

const LIFECYCLE: Array<[string, EmailMessage]> = [
  ["welcome", buildWelcomeEmail({ to, appUrl: app })],
  ["connected inactive", buildConnectedInactiveEmail({ specOffer: true,  to, gettingStartedUrl: app, memexRef: "a/b" })],
  ["copied not connected", buildCopiedNotConnectedEmail({ to, gettingStartedUrl: app })],
  ["signed-in dormant", buildSignedInDormantEmail({ to, appUrl: app })],
  ["win-back", buildWinbackEmail({ to, connectUrl: app })],
  ["verified milestone", buildVerifiedMilestoneEmail({ to, appUrl: app })],
  ["connect people", buildConnectPeopleEmail({ to })],
];
const AUTH: Array<[string, EmailMessage]> = [
  ["verification", buildVerificationEmail({ to, verifyUrl: `${app}/verify?t=x` })],
  ["magic link", buildMagicLinkEmail({ to, loginUrl: `${app}/auth/magic?t=x` })],
  ["password reset", buildPasswordResetEmail({ to, resetUrl: `${app}/reset-password?t=x` })],
];

async function postmarkBody(message: EmailMessage): Promise<Record<string, unknown>> {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ MessageID: "pm-1" }) });
  vi.stubGlobal("fetch", fetchMock);
  await new PostmarkEmailSender("tok", "from@memex.ai", "broadcast-tok").send(message);
  return JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
}

afterEach(() => vi.unstubAllGlobals());

describe("spec-635 tracking policy (ac-16, ac-5)", () => {
  it.each(LIFECYCLE)("%s: TrackOpens=false, TrackLinks=HtmlAndText", async (_name, message) => {
    tagAc(AC(16));
    tagAc(AC(5));
    const body = await postmarkBody(message);
    expect(body.TrackOpens).toBe(false);
    expect(body.TrackLinks).toBe("HtmlAndText");
  });

  it.each(AUTH)("%s: TrackOpens=false, TrackLinks=None", async (_name, message) => {
    tagAc(AC(16));
    tagAc(AC(5));
    const body = await postmarkBody(message);
    expect(body.TrackOpens).toBe(false);
    expect(body.TrackLinks).toBe("None");
  });
});
