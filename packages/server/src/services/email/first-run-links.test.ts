// spec-635 dec-7 (t-9): lifecycle emails fit the new first run.
//   ac-21  no rendered lifecycle email contains "/personal/", "?new=1" or "Integrations";
//          every app call-to-action resolves to Getting Started (the global /home, which
//          lands on the person's default Memex)
//   ac-22  the Home "Email me these steps" send is typed onboarding.setup_steps
// The emails are built by the real send paths, with a capturing sender in place of Postmark.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../users.js", () => ({ isLifecycleEmailUnsubscribed: vi.fn().mockResolvedValue(false) }));
vi.mock("./lifecycle-sends.js", () => ({
  sendOnce: async (_u: string, _k: string, send: () => Promise<boolean>) => ((await send()) ? "sent" : "not_sent"),
  sendWithinRun: async (_r: unknown, _u: string, _k: string, send: () => Promise<boolean>) =>
    ((await send()) ? "sent" : "not_sent"),
}));
const evaluateActivationState = vi.fn();
vi.mock("../activation-cohort.js", () => ({ evaluateActivationState: (...a: unknown[]) => evaluateActivationState(...a) }));

import { setEmailSender, type EmailMessage } from "./sender.js";
import { sendActivationEmailForUser } from "./activation-drip.js";
import { runReactivationPass } from "./reactivation.js";
import { buildHomeSetupEmail, buildVerifiedMilestoneEmail, buildWelcomeEmail } from "./templates.js";
import { gettingStartedUrl } from "./lifecycle-send.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const USER = { id: "00000000-0000-0000-0000-000000000635", email: "someone@acme.com", name: "Ada Lovelace" };
const NOW = new Date("2026-11-20T00:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const saved = { ...process.env };
let sent: EmailMessage[];

beforeEach(() => {
  sent = [];
  setEmailSender({ send: async (m) => void sent.push(m) });
  process.env.ACTIVATION_EMAILS_ENABLED = "1";
  process.env.APP_BASE_URL = "https://memex.ai";
});
afterEach(() => {
  setEmailSender(null);
  process.env = { ...saved };
  vi.clearAllMocks();
});

const ctaHref = (html: string) => {
  const m = /<a href="([^"]+)" style="display:inline-block;padding:12px 24px/.exec(html);
  return m ? m[1]!.replace(/&amp;/g, "&") : null;
};
const pathOf = (url: string) => {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
};

async function renderedLifecycleEmails(): Promise<EmailMessage[]> {
  evaluateActivationState.mockResolvedValueOnce({ cohort: "connected_inactive", enteredAt: daysAgo(3) });
  await sendActivationEmailForUser(USER, NOW);
  evaluateActivationState.mockResolvedValueOnce({ cohort: "signed_in_dormant", enteredAt: daysAgo(5) });
  await sendActivationEmailForUser(USER, NOW);
  await runReactivationPass(undefined, [USER]);
  const home = gettingStartedUrl();
  return [
    ...sent,
    buildWelcomeEmail({ to: USER.email, appUrl: home }),
    buildVerifiedMilestoneEmail({ to: USER.email, appUrl: home }),
  ];
}

describe("spec-635: lifecycle emails fit the new first run (ac-21, ac-4)", () => {
  it("no lifecycle email names a Personal Memex, ?new=1 or Settings > Integrations", async () => {
    tagAc(AC(21));
    tagAc(AC(4));
    const emails = await renderedLifecycleEmails();
    expect(emails.map((m) => m.commsType).sort()).toEqual([
      "activation.connected_inactive",
      "activation.signed_in_dormant",
      "activation.verified_milestone",
      "reactivation.dormant",
      "welcome",
    ]);
    for (const m of emails) {
      for (const body of [m.text, m.html ?? ""]) {
        expect(body, m.commsType).not.toContain("/personal/");
        expect(body, m.commsType).not.toContain("?new=1");
        expect(body, m.commsType).not.toContain("Integrations");
      }
    }
  });

  it("every app call-to-action opens Getting Started", async () => {
    tagAc(AC(21));
    tagAc(AC(4));
    for (const m of await renderedLifecycleEmails()) {
      const href = ctaHref(m.html!);
      expect(href, m.commsType).not.toBeNull();
      expect(pathOf(href!), m.commsType).toBe("https://memex.ai/home");
    }
  });
});

describe("spec-635: the Home setup email has its own type (ac-22)", () => {
  it("is logged as onboarding.setup_steps", () => {
    tagAc(AC(22));
    const m = buildHomeSetupEmail({ specOffer: true, 
      to: USER.email,
      userId: USER.id,
      homeUrl: "https://memex.ai/acme/main/home",
      mcpUrl: "https://memex.ai/mcp",
      installCommand: "claude mcp add memex https://memex.ai/mcp",
      memexRef: "acme/main",
    });
    expect(m.commsType).toBe("onboarding.setup_steps");
  });
});
